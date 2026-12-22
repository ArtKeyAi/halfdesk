import { loadSuite, type RunRecord } from '@halfdesk/suite';
import { DEFAULT_WORKFLOW } from '@halfdesk/types';
import { driveAction } from '../actions/run';
import type { Checkpoints } from '../suites/checkpoints';
import { flushPendingWrites } from '../suites/edit/batch';
import { connectFirst } from './connect';
import { guarded, holdAtStart } from './hold';
import { checkpointsOf, newLive, problemText, type Live, type RunKit } from './kit';
import { driveSolo, soloSpec, soloWork } from './one-step';
import { driveOrchestrator, orchestratorSpec } from './orchestrator';

/**
 * The run loop and its dispatch (M6d: the orchestrator is the only runner):
 * - a workflow's run (kind `suite`: the SOP by default, or a saved task) goes to the orchestrator; with no subagents,
 *   the orchestrator works alone, as a solo run with one step;
 * - a task goes to the orchestrator with its subagents, or runs solo without any;
 * - a tracked action goes to `driveAction`.
 */

export type RunOutcome = 'stopped' | 'rejected' | { ok: boolean; error: string | null };

/** Starts the loop for a run, unless it's already live. */
export function launch(kit: RunKit, record: RunRecord, prepare?: (checkpoints: Checkpoints) => Promise<void>): void {
  if (kit.live.has(record.id)) return;
  const state = newLive();
  kit.live.set(record.id, state);
  state.done = drive(kit, record, state, prepare)
    .catch((error: unknown) => {
      if (!state.closing && !state.held) kit.finish(record, 'failed', state.blocked ?? (error as Error).message);
    })
    .finally(() => {
      kit.live.delete(record.id);
      if (!state.closing) kit.emitRun(record);
    });
}

async function drive(kit: RunKit, record: RunRecord, state: Live, prepare?: (checkpoints: Checkpoints) => Promise<void>): Promise<void> {
  const item = kit.entry(record.suiteId);
  const checkpoints = checkpointsOf(kit.dataDir, item);
  await checkpoints.ensureRepo();
  if (prepare) await prepare(checkpoints);

  const loaded = await loadSuite(item.folder);
  if (!loaded.ok) return kit.finish(record, 'failed', problemText(loaded.problems));
  const suite = loaded.suite;
  // Every way into the loop (a start, a resume, an approval after a restart) checks what the run needs first. M11: a key
  // or a sign-in the user can connect now is waited for; anything else still fails the run.
  const ready = await connectFirst(kit, record, state);
  if (ready === 'stopped') {
    if (!state.closing) kit.finish(record, 'stopped', null);
    return;
  }
  if (ready !== 'ready') return kit.finish(record, 'failed', ready.refusal);

  const id = record.workflow ?? DEFAULT_WORKFLOW;
  const workflow = record.kind === 'suite' ? (suite.workflows.find((candidate) => candidate.id === id) ?? null) : null;
  if (record.kind === 'suite' && !workflow) return kit.finish(record, 'failed', `The workflow "${id}" isn't in the suite any more.`);
  const orchestrated = orchestratorSpec(record, workflow);
  const solo = orchestrated ? null : soloSpec(record, workflow);

  if (record.kind !== 'action') {
    // M6: a scheduled run that will use its agent holds at its start while a plan window is used up. M6b: a solo run
    // routes at its session, so it holds on the agent that session routes to, on a fresh reading of the preferred agent.
    if (solo && guarded(record)) {
      const { registry, routing } = kit.context;
      await registry.limits.fresh(item.settings.agentId ?? registry.defaultAgent() ?? record.agentId).catch(() => null);
      const agentId = (await routing.pick(soloWork(record, item, suite, solo)).catch(() => null))?.agentId ?? record.agentId;
      if (await holdAtStart(kit, record, state, agentId)) return;
    } else if (await holdAtStart(kit, record, state)) return;
  }

  let outcome: RunOutcome;
  if (record.kind === 'action') outcome = await driveAction(kit, record, state, suite, item);
  else if (orchestrated) outcome = await driveOrchestrator(kit, record, state, suite, item, orchestrated);
  else if (solo) outcome = await driveSolo(kit, record, state, suite, item, solo);
  else throw new Error('This run has nothing to run.');

  // What a dashboard saved meanwhile becomes a change of its own, so undoing the run leaves it.
  if (!state.closing) await flushPendingWrites(record.suiteId);
  if (outcome === 'stopped') {
    // On shutdown the record stays as it is: a gate wait survives, a running step becomes "stopped" at startup.
    // A held run stays `running` with `held` saved, for the scheduler to continue. A run stopped before a gate because
    // something it needs went missing fails, saying what.
    if (state.blocked) kit.finish(record, 'failed', state.blocked);
    else if (!state.closing && !state.held) kit.finish(record, 'stopped', null);
  } else if (outcome === 'rejected') {
    kit.finish(record, 'stopped', record.error);
  } else if (outcome.ok) {
    record.checkpoints.run = await checkpoints.checkpoint(`Run ${record.number}`);
    kit.finish(record, 'completed', null);
  } else {
    kit.finish(record, 'failed', outcome.error);
  }
}
