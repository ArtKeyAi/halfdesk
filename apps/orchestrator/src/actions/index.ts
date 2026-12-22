import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actionFile, argsProblem, executeScript, readCollectionFiles, scrub, type Secrets } from '@halfdesk/host';
import {
  checkInputs,
  foldLogs,
  loadSuite,
  recordsInText,
  renderArgs,
  renderValue,
  withheldFor,
  type CollectionSpec,
  type EffectiveSafety,
  type RecordChange,
  type RunRecord,
  type Suite,
  type SuiteAction,
} from '@halfdesk/suite';
import { effectiveAsk, type ActionOrigin, type ActionResult, type InputValues, type RecordFields, type RecordLink } from '@halfdesk/types';
import { appLevel } from '../ask';
import { HOST_ORIGIN, type CallOrigin, type ServiceContext } from '../context';
import { createSecrets, type SecretsCache } from '../dashboards/secrets';
import { callUpstreamTool } from '../mcp-proxy';
import { outcomesSpec } from '../records';
import { declaredKeyValues } from '../runs/keys';
import { needText } from './key-need';
import { watchWrites } from '../runs/writes';
import { effectiveFor } from '../suites/safety';
import { readSetup } from '../suites/setup';

/**
 * M6d actions: one code path, `callAction`, serves the dashboard (`actions.run`), every agent session (the bridge
 * tools), the chat and schedules. A quick action runs inline and leaves no trace; a tracked one is a run of kind
 * `action` (`driveAction`). Gates (through `passGate`), reserved keys and pinned hashes apply the same way everywhere.
 */

export interface ActionCall {
  suiteId: string;
  name: string;
  inputs: InputValues;
  record: RecordLink | null;
  /** Your click (`user`), an agent's tool call, or a schedule. Only an agent's tracked action gets Manual's card. */
  origin: ActionOrigin;
  /** The run an agent's call belongs to, if any. */
  runId?: string;
  /** Who made the call, as the API saw it: a tracked action's run is started by them. The app's own UI by default. */
  caller?: CallOrigin;
  /** A tracked action's run starts pre-approved, as `runs.start` does: only on your own word or your schedule's. */
  skipApproval?: boolean;
  /** "Approve everything" for a tracked action's run. For an agent's call in a run (`runId`): whether that run approves everything. */
  approveAll?: boolean;
}

export const ACTION_CHANGED = 'This action changed since you reviewed it; confirm the change in the app first.';
export const QUICK_TOOL_GATED = "This tool needs approval, so it can't be a quick action.";

/** What `callAction` needs from the runner to start a tracked action's run. `createRuns` provides it. */
export interface ActionRunner {
  /** Begins a run of kind `action` and returns its record as soon as it's begun, before its loop reaches the action. */
  start(
    params: { suiteId: string; name: string; inputs: InputValues; record: RecordLink | null; skipApproval?: boolean; approveAll?: boolean },
    caller: CallOrigin,
  ): Promise<RunRecord>;
}

const runners = new WeakMap<ServiceContext, ActionRunner>();
const secretsCaches = new WeakMap<ServiceContext, SecretsCache>();
/** Who started each tracked action's run, while the app runs. After a restart it's unknown, and Manual asks. */
const origins = new Map<string, ActionOrigin>();

export function provideActionRunner(ctx: ServiceContext, runner: ActionRunner): void {
  runners.set(ctx, runner);
}

/** Whether a tracked action's run was started by an agent (or is unknown, after a restart): Manual's card asks then. */
export function startedByAgent(runId: string): boolean {
  return (origins.get(runId) ?? 'agent') === 'agent';
}

function secretsOf(ctx: ServiceContext): SecretsCache {
  let cache = secretsCaches.get(ctx);
  if (!cache) secretsCaches.set(ctx, (cache = createSecrets(ctx)));
  return cache;
}

export const actionTarget = (name: string) => `action:${name}`;

export function findAction(suite: Suite, name: string): SuiteAction {
  const action = suite.actions.find((item) => item.name === name);
  if (!action) throw new Error(`This suite has no action "${name}".`);
  return action;
}

/** A pinned MCP gate on the tool, else the manifest's own override: either one keeps it from being quick. */
export function toolGated(suite: Suite, effective: EffectiveSafety, server: string, tool: string): boolean {
  const override = suite.mcp.find((need) => need.name === server)?.tools[tool];
  return (override !== undefined && override !== 'read') || effective.gate(`mcp:${server}/${tool}`) !== null;
}

/** The row's fields with its id, for `{{record.<field>}}`; inputs the call didn't give come from fields of the same name. */
async function rowOf(ctx: ServiceContext, suiteId: string, link: RecordLink | null): Promise<RecordFields | null> {
  if (!link) return null;
  const row = await ctx.call('records.get', { suiteId, collection: link.collection, id: link.id });
  return { id: row.id, ...row.fields };
}

function inputsOf(action: SuiteAction, given: InputValues, row: RecordFields | null): InputValues {
  const filled: InputValues = { ...given };
  for (const field of action.inputs) {
    const value = row?.[field.id];
    if (filled[field.id] === undefined && value !== undefined && value !== null) filled[field.id] = value;
  }
  const checked = checkInputs(action.inputs, filled);
  if (!checked.ok) throw new Error(checked.problems.map((problem) => problem.message).join(' '));
  return checked.values;
}

/** `HALFDESK_RECORDS_IN`: every collection's rows (outcomes included), or null when the suite has none. */
export function recordsInput(folder: string, suite: Suite): { text: string; specs: CollectionSpec[] } | null {
  const outcomes = suite.declares.outcomes ?? [];
  const specs = outcomes.length > 0 ? [...suite.collections, outcomesSpec(outcomes)] : suite.collections;
  if (specs.length === 0) return null;
  const collections = specs.map((spec) => ({ name: spec.name, rows: foldLogs(spec, readCollectionFiles(folder, spec).files).rows }));
  return { text: recordsInText(collections), specs };
}

/**
 * An MCP tool's answer as an action's output: its structured content, else its text, parsed as JSON when it can be.
 * A tool error is the action's error.
 */
export function toolOutput(result: unknown): { output: unknown; error: string | null } {
  if (!result || typeof result !== 'object') return { output: result ?? null, error: null };
  const { structuredContent, content, isError } = result as { structuredContent?: unknown; content?: unknown; isError?: boolean };
  const text = Array.isArray(content)
    ? content
        .filter((part): part is { type: 'text'; text: string } => !!part && typeof part === 'object' && (part as { type?: unknown }).type === 'text')
        .map((part) => part.text)
        .join('\n')
    : null;
  if (isError) return { output: null, error: text?.trim() || 'The tool reported an error.' };
  if (structuredContent !== undefined) return { output: structuredContent, error: null };
  if (text === null) return { output: result, error: null };
  try {
    return { output: JSON.parse(text) as unknown, error: null };
  } catch {
    return { output: text, error: null };
  }
}

export type Quick = Extract<ActionResult, { kind: 'quick' }>;
const failed = (error: string, summary: string | null = null, output: unknown = null): Quick => ({ kind: 'quick', ok: false, summary, output, records: 0, error });

/** Applies a quick action's record changes; returns why any were skipped. */
export type ApplyChanges = (changes: RecordChange[]) => Promise<string[]>;

/** A quick script action: run inline with no run. Its record changes go where `apply` puts them. */
async function quickScript(ctx: ServiceContext, folder: string, suite: Suite, action: SuiteAction, effective: EffectiveSafety, args: string[], apply: ApplyChanges, suiteId: string, secrets: Secrets): Promise<Quick> {
  // A quick action is never gated, so it holds no reserved key: every one is withheld.
  const withheld = withheldFor({ keys: effective.reservedKeys, servers: effective.reservedServers }, { kind: 'action', name: action.name }, false).keys;
  const keys = await declaredKeyValues(suite.declares, readSetup(ctx.dataDir, suiteId), ctx.keychain, withheld);
  if (keys.problems.length > 0) return failed(`The action can't start: ${keys.problems.join(' ')}`);
  // A key it can't run without (`needs`) that it didn't get: say which, and don't run it.
  const missing = action.needs.find((name) => keys.values[name] === undefined);
  const key = missing ? suite.declares.keys.find((item) => item.name === missing) : undefined;
  if (key) return failed(needText(action.title, key));
  const real = realpathSync.native(folder);
  const file = actionFile(real, action.run as string);
  const dir = mkdtempSync(join(tmpdir(), 'dash-act-'));
  const noteWrites = watchWrites(suiteId, real);
  // M11: the connection helper; a quick action has no run, so a service that isn't connected answers at once (409).
  const helper = await ctx.servicesHelper?.grant({ suiteId, before: action.title, withheld, run: null });
  try {
    const result = await executeScript({
      folder: real,
      file,
      args,
      env: { ...keys.values, ...helper?.env },
      hasBin: suite.declares.hasBin,
      records: recordsInput(real, suite),
      dir,
      logFile: join(dir, 'log.txt'),
      timeoutSeconds: action.timeoutSeconds,
      signal: new AbortController().signal,
      secrets,
      ...(helper ? { clock: helper.setClock } : {}),
    });
    if (result.status !== 'ok') return failed(result.error ?? 'The action was stopped.', result.summary, result.output);
    const skipped = [...result.problems, ...(await apply(result.changes))];
    const applied = result.changes.length - (skipped.length - result.problems.length);
    const note = skipped.length > 0 ? `${skipped.length} record ${skipped.length === 1 ? 'change was' : 'changes were'} skipped: ${skipped.join('; ')}` : null;
    const summary = note && result.summary ? `${result.summary} (${note})` : (note ?? result.summary);
    return { kind: 'quick', ok: true, summary, output: result.output, records: applied, error: null };
  } finally {
    noteWrites();
    helper?.revoke();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** Quick record changes go to the day's edits log, as the caller's, with no change record and no undo (your answer 4). */
async function applyToEditsLog(ctx: ServiceContext, suiteId: string, changes: RecordChange[], caller: CallOrigin): Promise<string[]> {
  const problems: string[] = [];
  for (const change of changes) {
    try {
      if (change.op === 'delete') await ctx.call('records.delete', { suiteId, collection: change.collection, id: change.id as string }, caller);
      else await ctx.call('records.upsert', { suiteId, collection: change.collection, ...(change.id ? { id: change.id } : {}), fields: (change.fields ?? {}) as RecordFields }, caller);
    } catch (error) {
      problems.push(`${change.collection}${change.id ? ` ${change.id}` : ''}: ${(error as Error).message}`);
    }
  }
  return problems;
}

/** A quick MCP action: one call of the tool, refused when the tool turns out gated. */
async function quickTool(ctx: ServiceContext, suiteId: string, mcp: NonNullable<SuiteAction['mcp']>, args: Record<string, unknown>, secrets: Secrets): Promise<Quick> {
  let result: unknown;
  try {
    result = await callUpstreamTool(ctx, suiteId, mcp.server, mcp.tool, args);
  } catch (error) {
    return failed(scrub((error as Error).message, secrets));
  }
  const { output, error } = toolOutput(scrub(result, secrets));
  return error ? failed(error) : { kind: 'quick', ok: true, summary: null, output, records: 0, error: null };
}

/** Who started an agent's call: the run it works in (so a dashboard's run stays a dashboard's), else the caller. */
async function callerOf(ctx: ServiceContext, call: ActionCall): Promise<CallOrigin> {
  if (call.origin === 'agent' && call.runId && !call.caller) {
    const parent = await ctx.call('runs.get', { runId: call.runId }).catch(() => null);
    const by = parent?.startedBy ?? 'host';
    return by === 'dashboard' ? { by, fromDashboard: true } : { by };
  }
  return call.caller ?? HOST_ORIGIN;
}

/** An action call checked and ready: its suite, its inputs (the row's fields filled in) and whether it's quick. */
export interface PreparedAction {
  folder: string;
  suite: Suite;
  action: SuiteAction;
  effective: EffectiveSafety;
  inputs: InputValues;
  row: RecordFields | null;
  caller: CallOrigin;
  /** Quick by the files and never gated by the pins: a gate the pins still hold keeps it tracked. */
  quick: boolean;
}

/**
 * Whether the call runs under Approve all: an agent's call in a run (`runId`) when that run approves everything, else
 * the new run's own "Approve everything" or the suite's "Approve all future runs" (which the run reads as it starts).
 * M9: "Nothing" for the suite counts as "Approve all future runs".
 */
const underApproveAll = (call: ActionCall, autoApprove: boolean): boolean => call.approveAll === true || (!call.runId && autoApprove);

export async function prepareAction(ctx: ServiceContext, call: ActionCall): Promise<PreparedAction> {
  const { suiteId, name } = call;
  const { folder, settings } = await ctx.call('suites.get', { suiteId });
  const loaded = await loadSuite(folder);
  if (!loaded.ok) throw new Error(`This suite doesn't load: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  const suite = loaded.suite;
  const action = findAction(suite, name);
  const effective = await effectiveFor(ctx.dataDir, suiteId, suite);
  // A changed action waits for your confirm, except under Approve all (your "Skip it too", 2026-11-30). Then it runs as
  // a run, never quick, so the run checks again and logs its old and new fingerprint (`effectiveForRun`).
  const changed = effective.changedActions.has(name);
  const autoApprove = settings.autoApprove || effectiveAsk(appLevel(ctx), settings.ask) === 'nothing';
  if (changed && !underApproveAll(call, autoApprove)) throw new Error(ACTION_CHANGED);
  const row = await rowOf(ctx, suiteId, call.record);
  const inputs = inputsOf(action, call.inputs, row);
  // Said before anything waits for approval: inputs its script can't take at all.
  const problem = action.run ? argsProblem(action.run, renderArgs(action.args, inputs, row)) : null;
  if (problem) throw new Error(problem);
  const caller = await callerOf(ctx, call);
  return { folder, suite, action, effective, inputs, row, caller, quick: action.quick && !changed && !effective.gate(actionTarget(name)) };
}

/**
 * A quick action, inline: no run, no checkpoint, no History entry and no undo. `apply`: an agent's call in a run puts
 * its record changes in that run's log, so the run's undo takes them back; by default they're the caller's own edits.
 */
export async function runQuick(ctx: ServiceContext, suiteId: string, prepared: PreparedAction, apply?: ApplyChanges): Promise<Quick> {
  const { folder, suite, action, effective, inputs, row, caller } = prepared;
  const secrets = await secretsOf(ctx).forSuite(suiteId);
  if (action.mcp) {
    if (toolGated(suite, effective, action.mcp.server, action.mcp.tool)) throw new Error(QUICK_TOOL_GATED);
    // No run: the proxy refuses a tool that its hints gate, rather than asking for it.
    return quickTool(ctx, suiteId, action.mcp, renderValue(action.mcp.args, inputs, row) as Record<string, unknown>, secrets);
  }
  return quickScript(ctx, folder, suite, action, effective, renderArgs(action.args, inputs, row), apply ?? ((changes) => applyToEditsLog(ctx, suiteId, changes, caller)), suiteId, secrets);
}

/**
 * Runs a declared action. A quick one answers inline; anything else starts a run of kind `action`, which passes the
 * action's gate and, when an agent started it, Manual's card. (An agent in a run calls it as a step of that run
 * instead: `actionTools`.)
 */
export async function callAction(ctx: ServiceContext, call: ActionCall): Promise<ActionResult> {
  const prepared = await prepareAction(ctx, call);
  if (prepared.quick) return runQuick(ctx, call.suiteId, prepared);
  const runner = runners.get(ctx);
  if (!runner) throw new Error("Tracked actions can't start yet.");
  const { skipApproval, approveAll } = call;
  const record = await runner.start({ suiteId: call.suiteId, name: call.name, inputs: prepared.inputs, record: call.record, skipApproval, approveAll }, prepared.caller);
  origins.set(record.id, call.origin);
  return { kind: 'run', run: await ctx.call('runs.get', { runId: record.id }) };
}
