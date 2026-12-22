import { inputsSchema, type RunRecord, type Suite, type SuiteAction } from '@halfdesk/suite';
import type { ActionResult, InputValues, RunInfo } from '@halfdesk/types';
import type { BridgeTool } from '../bridge';
import type { ServiceContext } from '../context';
import { approvesEverything } from '../runs/approve-all';
import { dashboardStarted, ORCHESTRATOR_ID, type RunKit } from '../runs/kit';
import { connectWaitText } from '../runs/connect';
import { createReentry } from '../runs/reentry';
import { callAction, prepareAction, runQuick } from './index';
import { callInRun, type ActionCallResult } from './run';

/** Bridge tools answer within this, then say "still waiting, call again" (agents cut calls off at 3 to 5 minutes). */
const TOOL_WAIT_MS = 120_000;
const ENDED = new Set<RunInfo['status']>(['completed', 'failed', 'stopped', 'undone']);

type Reply =
  | { ok: boolean; summary: string | null; output?: unknown; records?: number; error: string | null }
  | { ok: boolean; run: number; status: RunInfo['status']; summary: string | null; error: string | null };

/** The tool's name: `action_<name>`, with `-` as `_`. */
export const actionToolName = (name: string) => `action_${name.replaceAll('-', '_')}`;

function describe(action: SuiteAction, inRun: boolean): string {
  const what = action.description ?? action.title;
  const how = action.quick
    ? 'Quick: it returns its result at once and leaves no run and no undo.'
    : `Tracked: ${inRun ? 'it runs as a step of this run' : 'it runs as its own run, with undo in History'}${action.gate ? `, and waits for the user's approval first (${action.gate.kind}${action.gate.label ? `: ${action.gate.label}` : ''})` : ''}.`;
  return `${what} ${how} If it answers that it is still waiting, call it again with the same arguments.`;
}

/** Waits for a run to end, from its events; the first look catches one that already ended. */
function ended(ctx: ServiceContext, runId: string): Promise<RunInfo> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (run: RunInfo) => {
      if (done || !ENDED.has(run.status)) return;
      done = true;
      off();
      resolve(run);
    };
    const off = ctx.on((event) => {
      if (event.name === 'runs.event' && event.payload.runId === runId && event.payload.event.type === 'run') finish(event.payload.event.run);
    });
    ctx.call('runs.get', { runId }).then(finish, (error: unknown) => {
      off();
      reject(error as Error);
    });
  });
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The suite's id, from its folder, when the session didn't name it. */
async function suiteIdOf(ctx: ServiceContext, folder: string): Promise<string> {
  const found = (await ctx.call('suites.list', {})).find((item) => samePath(item.folder, folder));
  if (!found) throw new Error("This suite isn't in the app any more.");
  return found.id;
}

/** An agent's tracked call in its run, as the tool answers it. */
function stepReply(result: ActionCallResult): Reply {
  if (result.status === 'ok' || result.status === 'failed') return { ok: result.status === 'ok', summary: result.summary, output: result.output, error: result.error };
  return { ok: false, summary: null, error: result.error };
}

async function replyOf(ctx: ServiceContext, result: ActionResult): Promise<Reply> {
  if (result.kind === 'quick') return { ok: result.ok, summary: result.summary, output: result.output, records: result.records, error: result.error };
  const run = await ended(ctx, result.run.id);
  const step = run.steps.at(-1);
  return { ok: run.status === 'completed', run: run.number, status: run.status, summary: step?.summary ?? null, error: run.error };
}

/** The run an agent's session works in, and the step its calls belong to (the orchestrator's by default). */
export interface ActionToolsRun {
  kit: RunKit;
  record: RunRecord;
  stepId?: string;
}

/**
 * Each declared action as an agent's exact tool, `action_<name>`, with its inputs' JSON schema. A call is the agent's
 * (`origin: 'agent'`). A quick action answers inline. A tracked one, in a run, is a step of that run: its gate, Manual's
 * card, its log and its checkpoint are the run's, and the run waits for it. With no run (the chat), it's a run of its
 * own. Calls answer within the bridge's wait; one that waits at a gate answers "still waiting", and calling again with
 * the same arguments picks it up.
 */
export function actionTools(suite: Suite, ctx: ServiceContext, run?: ActionToolsRun, waitMs = run?.kit.toolWaitMs ?? TOOL_WAIT_MS): BridgeTool[] {
  return suite.actions.map((action) => {
    const reentry = createReentry<Reply>();
    const name = actionToolName(action.name);
    const call = async (inputs: InputValues): Promise<Reply> => {
      if (!run) {
        const suiteId = await suiteIdOf(ctx, suite.folder);
        return replyOf(ctx, await callAction(ctx, { suiteId, name: action.name, inputs, record: null, origin: 'agent' }));
      }
      const { kit, record } = run;
      // Started by the run's starter, so a dashboard's run stays a dashboard's (no reserved keys until a gate is approved).
      const caller = { by: record.startedBy ?? 'host', ...(dashboardStarted(record) ? { fromDashboard: true } : {}) };
      const prepared = await prepareAction(ctx, { suiteId: record.suiteId, name: action.name, inputs, record: null, origin: 'agent', runId: record.id, caller, approveAll: approvesEverything(record) });
      const stepId = run.stepId ?? ORCHESTRATOR_ID;
      if (prepared.quick) {
        return replyOf(ctx, await runQuick(ctx, record.suiteId, prepared, (changes) => kit.records.applyChanges(record.suiteId, changes, { kind: 'script', runId: record.id, stepId }, record)));
      }
      return stepReply(await callInRun(kit, record, prepared.suite, { name: action.name, inputs: prepared.inputs, stepId }));
    };
    return {
      name,
      description: describe(action, !!run),
      inputSchema: inputsSchema(action.inputs),
      async run(raw, signal) {
        const inputs = raw as InputValues;
        const start = () => call(inputs).catch((error: unknown): Reply => ({ ok: false, summary: null, error: (error as Error).message }));
        const outcome = await reentry.call(JSON.stringify(inputs), start, waitMs, signal);
        if (!outcome.done) return { status: 'waiting', message: (run && connectWaitText(run.record)) ?? `Still waiting for the user or for the action. Call ${name} again with the same arguments.` };
        return outcome.value;
      },
    };
  });
}
