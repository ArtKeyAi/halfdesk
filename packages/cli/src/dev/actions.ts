import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actionFile, executeScript, summarize } from '@halfdesk/host';
import { checkInputs, effectiveSafety, renderArgs, safetySettings, withheldFor, type Suite, type SuiteAction } from '@halfdesk/suite';
import type { DevLogInput, GateSpec, InputValues, RecordAuthor, RecordFields, RecordLink } from '@halfdesk/types';
import type { DevKeys } from './keys';
import type { DevRecords, RunRef } from './records';
import { removeFolder } from './scratch';
import { devServices, type DevServices } from './services';

/**
 * A script action run for real on the scratch copy, the way the app runs one (`apps/orchestrator/src/actions`): its
 * args and inputs (a row's fields fill the ones not given), its keys (a reserved key only after its own gate), the
 * `HALFDESK_RECORDS_*` files, and its record changes applied only when it succeeds. `dev`'s page and `run` share it.
 */

export const MCP_IN_APP = 'MCP actions run in the app: halfdesk dev starts no MCP servers.';
export const MCP_FIX = 'Run it in the app: "halfdesk open" imports the suite there in developer mode.';

export interface PreparedAction {
  action: SuiteAction;
  inputs: InputValues;
  row: RecordFields | null;
  /** Its gate, as the app would apply it with no pins: the manifest's. */
  gate: GateSpec | null;
  /** Quick and never gated: runs inline, with no run. */
  quick: boolean;
}

/** Gates and reservations with no pinned settings: every declared domain counts as confirmed. */
export const safetyOf = (suite: Suite) => effectiveSafety(null, safetySettings(suite));

export function prepareAction(suite: Suite, records: DevRecords, call: { name: string; inputs: InputValues; record?: RecordLink | null }): PreparedAction {
  const action = suite.actions.find((item) => item.name === call.name);
  if (!action) throw new Error(`This suite has no action "${call.name}". It has: ${suite.actions.map((item) => item.name).join(', ') || 'none'}.`);
  if (action.kind === 'mcp') throw new Error(MCP_IN_APP);
  const row: RecordFields | null = call.record ? { id: call.record.id, ...records.get(call.record.collection, call.record.id).fields } : null;
  const filled: InputValues = { ...call.inputs };
  for (const field of action.inputs) {
    const value = row?.[field.id];
    if (filled[field.id] === undefined && value !== undefined && value !== null) filled[field.id] = value;
  }
  const checked = checkInputs(action.inputs, filled);
  if (!checked.ok) throw new Error(checked.problems.map((problem) => problem.message).join(' '));
  const gate = safetyOf(suite).gate(`action:${action.name}`);
  return { action, inputs: checked.values, row, gate, quick: action.quick && !gate };
}

export interface ActionOutcome {
  ok: boolean;
  summary: string | null;
  output: unknown;
  error: string | null;
  exitCode: number | null;
  ms: number;
  /** The record changes applied. */
  changes: Array<{ collection: string; op: 'upsert' | 'delete'; id: string | null }>;
}

export async function executeAction({
  folder,
  suite,
  prepared,
  keys,
  records,
  approved,
  run,
  by,
  log,
}: {
  folder: string;
  suite: Suite;
  prepared: PreparedAction;
  keys: DevKeys;
  records: DevRecords;
  /** Its gate was approved (a person's click): its reserved keys are given. */
  approved: boolean;
  /** The run it belongs to: its record changes go to that run's log. Null: the day's edits log. */
  run: RunRef | null;
  by: RecordAuthor;
  log: (entry: DevLogInput) => void;
}): Promise<ActionOutcome> {
  const { action, inputs, row } = prepared;
  const started = Date.now();
  const safety = safetyOf(suite);
  const withheld = new Set(withheldFor({ keys: safety.reservedKeys, servers: safety.reservedServers }, { kind: 'action', name: action.name }, approved).keys);
  const env = Object.fromEntries(Object.entries(keys.values).filter(([name]) => !withheld.has(name)));
  const dir = mkdtempSync(join(tmpdir(), 'dash-dev-'));
  let outcome: ActionOutcome;
  let services: DevServices | null = null;
  try {
    services = await devServices(suite, keys, withheld);
    const real = realpathSync.native(folder);
    const result = await executeScript({
      folder: real,
      file: actionFile(real, action.run as string),
      args: renderArgs(action.args, inputs, row),
      env: { ...env, ...services?.env },
      hasBin: suite.declares.hasBin,
      records: records.scriptInput(),
      dir,
      logFile: join(dir, 'log.txt'),
      timeoutSeconds: action.timeoutSeconds,
      signal: new AbortController().signal,
      secrets: keys.secrets,
    });
    if (result.status === 'ok') {
      // Applied only on success, each checked again, as the app does; one that doesn't fit is skipped and said.
      const applied: ActionOutcome['changes'] = [];
      const skipped = [...result.problems];
      for (const change of result.changes) {
        try {
          const row =
            change.op === 'delete'
              ? await records.write(change.collection, { op: 'delete', id: change.id as string }, by, run)
              : await records.write(change.collection, { op: 'upsert', id: change.id, fields: change.fields ?? {} }, by, run);
          applied.push({ collection: change.collection, op: change.op, id: row?.id ?? change.id ?? null });
        } catch (cause) {
          skipped.push(`${change.collection}${change.id ? ` ${change.id}` : ''}: ${(cause as Error).message}`);
        }
      }
      const note = skipped.length > 0 ? `${skipped.length} record ${skipped.length === 1 ? 'change was' : 'changes were'} skipped: ${skipped.join('; ')}` : null;
      const summary = note && result.summary ? `${result.summary} (${note})` : (note ?? result.summary);
      outcome = { ok: true, summary, output: result.output, error: null, exitCode: 0, ms: Date.now() - started, changes: applied };
    } else {
      const error = result.error ?? 'The action was stopped.';
      outcome = { ok: false, summary: result.summary, output: result.output, error, exitCode: result.code ?? null, ms: Date.now() - started, changes: [] };
    }
  } catch (cause) {
    outcome = { ok: false, summary: null, output: null, error: (cause as Error).message, exitCode: null, ms: Date.now() - started, changes: [] };
  } finally {
    await services?.close();
    removeFolder(dir);
  }
  log({
    type: 'action',
    name: action.name,
    inputs: summarize(inputs),
    ok: outcome.ok,
    exitCode: outcome.exitCode,
    ms: outcome.ms,
    summary: outcome.summary,
    stderr: outcome.ok ? null : outcome.error,
    records: outcome.changes.length,
  });
  return outcome;
}
