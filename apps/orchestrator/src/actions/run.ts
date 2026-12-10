import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { actionFile, executeScript, scrub, type Secrets } from '@halfdesk/host';
import { loadSuite, ONE_STEP_ID, renderArgs, renderValue, withheldFor, type RunRecord, type StepResult, type Suite, type SuiteAction } from '@halfdesk/suite';
import type { InputValues, RecordFields } from '@halfdesk/types';
import { callUpstreamTool } from '../mcp-proxy';
import type { SuiteEntry } from '../suites/store';
import { effectiveForRun } from '../runs/approve-all';
import { readSetup } from '../suites/setup';
import { oneStepVersion, removeResult, runDir, saveResult } from '../runs/files';
import { connectFirst } from '../runs/connect';
import { approvesAll, askCard, cleared, nextCallGateId, noteAction, noteAllowed, passGate } from '../runs/gates';
import { declaredKeyValues } from '../runs/keys';
import { trackCall, type Live, type RunKit } from '../runs/kit';
import type { RunOutcome } from '../runs/loop';
import { otherRunsOf } from '../runs/others';
import { watchWrites } from '../runs/writes';
import { ACTION_CHANGED, actionTarget, recordsInput, startedByAgent, toolOutput } from './index';
import { keyNamedIn } from './key-need';

/**
 * Tracked actions (M6d). Each goes, in order, through its pinned hash, its gate (`action:<name>#<k>`), Manual's card when
 * an agent started it (an approved gate already counts as the click), a fresh look at the files, only its own reserved
 * keys once cleared, the script or the MCP tool, and its record changes in the run's own log, so undo takes them away
 * with its files. Two ways in:
 * - your click, the chat or a schedule: a run of its own (kind `action`, `driveAction`), whose checkpoints `loop.ts` makes;
 * - an agent in a run (`callInRun`): a step of that run, under its gates and its checkpoint, and the run waits for it.
 */

export type ActionCallResult =
  | { status: 'ok'; summary: string | null; output: unknown; error: null }
  /** `needsKey`: the declared key it failed for, so the app can ask for it in place. */
  | { status: 'failed'; summary: string | null; output: unknown; error: string | null; needsKey?: string }
  | { status: 'rejected'; error: string }
  | { status: 'stopped'; error: string }
  | { status: 'refused'; error: string };

interface Invocation {
  name: string;
  inputs: InputValues;
  /** The row's fields with its id, for `{{record.<field>}}`. */
  fields: RecordFields | null;
  /** The step its card, output and record changes belong to. */
  stepId: string;
  gateId: string;
  /** An agent started it: Manual's card asks. */
  byAgent: boolean;
  logFile: string;
  /** Its step's live state, in the action's own run: while its gate waits, the step says so. */
  active: { waitingFor: string | null } | null;
}

const STEP = ONE_STEP_ID.action;

async function invoke(kit: RunKit, record: RunRecord, state: Live, first: Suite, call: Invocation): Promise<ActionCallResult> {
  const { name, inputs, fields, stepId, gateId } = call;
  const stopped: ActionCallResult = { status: 'stopped', error: 'The run was stopped.' };
  const refused = (error: string): ActionCallResult => ({ status: 'refused', error });
  const target = actionTarget(name);
  const found = (suite: Suite) => suite.actions.find((action) => action.name === name) ?? null;
  if (!found(first)) return refused(`The action "${name}" isn't in the suite any more.`);
  // A key it can't run without is asked for before its gate: nothing waits for approval that couldn't run. M11: the run
  // waits for the user to connect it (the action's `needs` included, even when the suite lists the key as optional).
  const declared = found(first)!;
  const ready = await connectFirst(kit, record, state, { before: declared.title, also: declared.needs });
  if (ready === 'stopped') return stopped;
  if (ready !== 'ready') return refused(ready.refusal);
  let effective = await effectiveForRun(kit, record, first);
  if (effective.changedActions.has(name)) return refused(ACTION_CHANGED);
  const spec = effective.gate(target);

  // In the form a step at its gate has (`runSteps`), so the step reads "waiting", not "working".
  const { active } = call;
  const pass = await passGate(
    kit,
    record,
    state,
    gateId,
    spec,
    () => {
      if (!active || !spec) return;
      active.waitingFor = `approval: ${spec.label ?? spec.kind}`;
      kit.emitRun(record);
    },
    // The card shows what the call will send or change; key values never reach the record.
    spec ? cardInputs(inputs, await kit.secrets.forSuite(record.suiteId)) : undefined,
  );
  if (active?.waitingFor) {
    active.waitingFor = null;
    kit.emitRun(record);
  }
  if (pass === 'stopped') return stopped;
  if (pass === 'rejected') {
    const gate = record.gates.find((entry) => entry.stepId === gateId);
    return { status: 'rejected', error: `Rejected at "${spec?.label ?? name}"${gate?.comment ? `: ${gate.comment.replace(/[.!?]+$/, '')}` : ''}.` };
  }

  // The files may have changed during the wait: read them again right before it runs.
  const item = kit.entry(record.suiteId);
  const fresh = await loadSuite(item.folder);
  if (!fresh.ok) return refused(`The suite doesn't load: ${fresh.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  const suite = fresh.suite;
  const action = found(suite);
  if (!action) return refused(`The action "${name}" isn't in the suite any more.`);
  effective = await effectiveForRun(kit, record, suite);
  if (effective.changedActions.has(name)) return refused(ACTION_CHANGED);

  const secrets = await kit.secrets.forSuite(record.suiteId);
  // Manual's card, only for an agent's call (your answer 3). Your own click never asks; Accept edits and Auto don't either.
  if (call.byAgent && pass !== 'approved' && record.mode === 'manual') {
    const what = action.mcp ? `${action.mcp.tool} · ${action.mcp.server}` : [action.run, ...renderArgs(action.args, inputs, fields)].join(' ');
    const card = { title: scrub(`Run ${action.title}`, secrets).slice(0, 300), detail: scrub(what, secrets).slice(0, 300) };
    if (approvesAll(record)) {
      noteAllowed(kit, record, { requestId: `${stepId}:${randomUUID().slice(0, 8)}`, target, ...card }, secrets);
    } else {
      const answer = await askCard(kit, record, state, { type: 'permission', stepId, toolName: 'action', kind: 'execute', ...card, paths: action.run ? [action.run] : [] });
      if (answer === 'stopped') return stopped;
      if (answer.type !== 'permission' || answer.decision !== 'allow') return { status: 'rejected', error: `You declined to run ${action.title}.` };
    }
  }
  noteAction(kit, record, { gateId, target, spec, pass });

  if (action.mcp) {
    try {
      // With the run, the proxy passes the tool's own gate there too.
      const result = await callUpstreamTool(kit.context, record.suiteId, action.mcp.server, action.mcp.tool, renderValue(action.mcp.args, inputs, fields) as Record<string, unknown>, record.id);
      const { output, error } = toolOutput(scrub(result, secrets));
      return error ? { status: 'failed', summary: null, output: null, error } : { status: 'ok', summary: null, output, error: null };
    } catch (error) {
      return { status: 'failed', summary: null, output: null, error: scrub((error as Error).message, secrets) };
    }
  }
  // Only its own reserved keys, and only once its gate is cleared; never another holder's.
  const withheld = withheldFor({ keys: effective.reservedKeys, servers: effective.reservedServers }, { kind: 'action', name }, cleared(record, pass)).keys;
  return runTrackedScript(kit, record, state, suite, item, action, call, { withheld, secrets });
}

/** The most of one input value a gate keeps for its card. */
const CARD_VALUE_MAX = 2000;

function cardInputs(inputs: InputValues, secrets: Secrets): InputValues {
  return Object.fromEntries(
    Object.entries(scrub(inputs, secrets)).map(([key, value]) => [key, typeof value === 'string' && value.length > CARD_VALUE_MAX ? `${value.slice(0, CARD_VALUE_MAX - 1)}…` : value]),
  );
}

async function runTrackedScript(
  kit: RunKit,
  record: RunRecord,
  state: Live,
  suite: Suite,
  item: SuiteEntry,
  action: SuiteAction,
  call: Invocation,
  options: { withheld: string[]; secrets: Secrets },
): Promise<ActionCallResult> {
  const { secrets } = options;
  const { stepId } = call;
  const keys = await declaredKeyValues(suite.declares, readSetup(kit.dataDir, record.suiteId), kit.context.keychain, options.withheld);
  if (keys.problems.length > 0) return { status: 'failed', summary: null, output: null, error: `The action can't start: ${keys.problems.join(' ')}` };

  const folder = realpathSync.native(item.folder);
  let file: string;
  try {
    file = actionFile(folder, action.run as string);
  } catch (error) {
    return { status: 'refused', error: (error as Error).message };
  }
  const dir = join(runDir(kit.dataDir, record.suiteId, record.id), 'action');
  mkdirSync(dir, { recursive: true });
  // The suite's other active runs, as the agents' notes have them, beside the records files.
  const othersFile = join(dir, 'other-runs.json');
  writeFileSync(othersFile, `${JSON.stringify(otherRunsOf(kit, record, suite), null, 2)}\n`, 'utf8');
  const noteWrites = watchWrites(record.suiteId, folder);
  // M11: the connection helper, so the script reaches its services however the person connected them.
  const helper = await kit.context.servicesHelper?.grant({ suiteId: record.suiteId, before: action.title, withheld: options.withheld, run: { kit, record, state } });
  let result;
  try {
    result = await executeScript({
      folder,
      file,
      args: renderArgs(action.args, call.inputs, call.fields),
      env: { ...keys.values, HALFDESK_OTHER_RUNS: othersFile, ...helper?.env },
      ...(helper ? { clock: helper.setClock } : {}),
      hasBin: suite.declares.hasBin,
      records: recordsInput(folder, suite),
      dir,
      logFile: call.logFile,
      timeoutSeconds: action.timeoutSeconds,
      signal: state.abort.signal,
      secrets,
      // Output streams like an agent's text, so the run's card and the dashboard's stages show it live.
      onOutput: (delta) =>
        kit.context.emit({ name: 'runs.event', payload: { runId: record.id, suiteId: record.suiteId, event: { type: 'agent', stepId, event: { type: 'text', delta } } } }),
    });
  } finally {
    noteWrites();
    helper?.revoke();
  }
  if (result.status === 'stopped') return { status: 'stopped', error: 'The run was stopped.' };
  const { summary, output } = result;
  if (result.status === 'failed') {
    // A script that checks its keys by itself: when its words name a declared key it didn't get, the app asks for it.
    const unset = (key: string) => keys.values[key] === undefined && !options.withheld.includes(key);
    const needsKey = result.error ? keyNamedIn(result.error, suite.declares.keys, unset) : null;
    return { status: 'failed', summary, output, error: result.error, ...(needsKey ? { needsKey } : {}) };
  }
  // Its record changes go to the run's own log, so undo takes them away.
  const skipped = [
    ...result.problems,
    ...(await kit.records.applyChanges(record.suiteId, result.changes, { kind: 'script', runId: record.id, stepId }, { id: record.id, number: record.number })),
  ];
  if (skipped.length === 0) return { status: 'ok', summary, output, error: null };
  const note = `${skipped.length} record ${skipped.length === 1 ? 'change' : 'changes'} skipped: ${skipped.join('; ')}`;
  return { status: 'ok', summary: summary ? `${summary} (${note})` : note, output, error: null };
}

/**
 * An agent's tracked action inside its run (M6d: actions are the run's steps): the run's next per-call gate, Manual's
 * card in that run, the run's log and checkpoint. The run doesn't end before it does.
 */
export function callInRun(kit: RunKit, record: RunRecord, suite: Suite, call: { name: string; inputs: InputValues; stepId: string }): Promise<ActionCallResult> {
  const state = kit.live.get(record.id);
  if (!state) return Promise.resolve({ status: 'refused', error: "That run isn't going any more." });
  const logFile = join(runDir(kit.dataDir, record.suiteId, record.id), 'logs', `${call.stepId}-${call.name}-${randomUUID().slice(0, 8)}.log`);
  const gateId = nextCallGateId(record, actionTarget(call.name));
  return trackCall(state, invoke(kit, record, state, suite, { ...call, fields: null, gateId, byAgent: true, logFile, active: null }));
}

/** The action's gate in its own run: the one it already has (after a restart), else the first. */
function gateIdOf(record: RunRecord, name: string): string {
  const target = actionTarget(name);
  return record.gates.find((gate) => gate.stepId.startsWith(`${target}#`))?.stepId ?? nextCallGateId(record, target);
}

/** A tracked action's JSON output, kept beside its run. */
function saveOutput(kit: RunKit, record: RunRecord, output: unknown): void {
  if (output === null || output === undefined) return;
  const dir = join(runDir(kit.dataDir, record.suiteId, record.id), 'action');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'output.json'), `${JSON.stringify(output, null, 2)}\n`, 'utf8');
}

/** The run of a tracked action (kind `action`): its one step's result is saved like an agent step's. */
export async function driveAction(kit: RunKit, record: RunRecord, state: Live, suite: Suite, _item: SuiteEntry): Promise<RunOutcome> {
  const name = record.action?.name;
  if (!name) return { ok: false, error: 'This run names no action.' };
  removeResult(kit.dataDir, record.suiteId, record.id, STEP);
  kit.history.resultsOf(record).delete(STEP);
  delete record.needsKey;
  const startedAt = kit.now();
  const active: { startedAt: number; waitingFor: string | null } = { startedAt, waitingFor: null };
  state.active.set(STEP, active);
  kit.emitRun(record);
  try {
    const row = record.record ? await kit.records.rowOf(record.suiteId, record.record) : null;
    const call = await invoke(kit, record, state, suite, {
      name,
      inputs: record.inputs,
      fields: record.record && row ? { id: record.record.id, ...row } : null,
      stepId: STEP,
      gateId: gateIdOf(record, name),
      byAgent: startedByAgent(record.id),
      logFile: join(runDir(kit.dataDir, record.suiteId, record.id), 'logs', `${STEP}.log`),
      active,
    });
    if (call.status === 'stopped') return 'stopped';
    if (call.status === 'rejected') {
      record.error ??= call.error;
      return 'rejected';
    }
    if (call.status === 'refused') return { ok: false, error: call.error };
    if (call.status === 'failed' && call.needsKey) record.needsKey = call.needsKey;
    saveOutput(kit, record, call.output);
    const endedAt = kit.now();
    const result: StepResult = {
      version: 1,
      stepId: STEP,
      agent: STEP,
      ok: call.status === 'ok',
      summary: call.summary,
      error: call.error,
      outputs: [],
      usage: { inputTokens: null, outputTokens: null, costUsd: null, durationMs: endedAt - startedAt },
      agentId: record.agentId,
      model: null,
      stepVersion: oneStepVersion('action'),
      startedAt,
      endedAt,
    };
    saveResult(kit.dataDir, record.suiteId, record.id, result);
    kit.history.resultsOf(record).set(STEP, result);
    return { ok: result.ok, error: result.error };
  } finally {
    state.active.delete(STEP);
    kit.emitRun(record);
  }
}
