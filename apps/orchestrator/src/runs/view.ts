import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  averageRuns,
  lastRuns,
  loadSuite,
  ONE_STEP_ID,
  runFlags,
  runOutputs,
  runSample,
  runStatus,
  runSteps,
  sumUsage,
  type EstimateTarget,
  type Suite,
  type RunRecord,
} from '@halfdesk/suite';
import { undoState, type CostEstimate, type InputValues, type RouteInfo, type RunInfo, type RunStep, type UndoFacts } from '@halfdesk/types';
import { keyNeedOf } from '../actions/key-need';
import type { ServiceContext } from '../context';
import type { ChangedFile, Checkpoints } from '../suites/checkpoints';
import { readSetup } from '../suites/setup';
import type { SuiteEntry } from '../suites/store';
import type { RoutedResult } from './files';
import type { History } from './history';
import { checkpointsOf, runIsActive, type Live } from './kit';
import { isYours } from './yours';

/** The latest messages a run shows (M5b), each cut to a length a card can show; the whole log stays on disk. */
const MESSAGES_SHOWN = 200;
const MESSAGE_SHOWN = 4_000;
const clip = (text: string, max = MESSAGE_SHOWN) => (text.length > max ? `${text.slice(0, max)}…` : text);
/** An action's input can be megabytes, and a run is sent again at every change: past this it's cut. `run.json` has it whole. */
const INPUT_SHOWN = 32_000;
const clipInputs = (inputs: InputValues): InputValues =>
  Object.fromEntries(Object.entries(inputs).map(([id, value]) => [id, typeof value === 'string' ? clip(value, INPUT_SHOWN) : value]));

export type UndoStates = Map<string, ReturnType<typeof undoState>>;

/** How a run looks to the app (`RunInfo`), and sending it in order as it changes. */
export function createRunView({
  context,
  entry,
  history,
  live,
}: {
  context: ServiceContext;
  entry: (suiteId: string) => SuiteEntry;
  history: History;
  live: Map<string, Live>;
}) {
  const changedCache = new Map<string, ChangedFile[]>();
  const emits = new Map<string, Promise<void>>();
  /** Each run's `canUndo` as last built, so a change another run makes to it is sent (`refreshUndo`). */
  const undoSent = new Map<string, boolean>();

  async function suiteOf(suiteId: string): Promise<Suite | null> {
    try {
      const loaded = await loadSuite(entry(suiteId).folder);
      return loaded.ok ? loaded.suite : null;
    } catch {
      return null;
    }
  }

  /** M6d: the average of the target's last five completed runs (a workflow's, or an action's tracked runs). */
  function estimateFor(suiteId: string, target: EstimateTarget): CostEstimate {
    return averageRuns(lastRuns(history.runsOf(suiteId).values(), target).map((record) => runSample(record, history.resultsOf(record).values())));
  }

  /** A gate's estimate: a gated action's (`action:<name>`, per call `#k`) from its runs. A subagent's turn has none. */
  function gateEstimate(suiteId: string, gateId: string): CostEstimate | null {
    const action = /^action:([^#]+)/.exec(gateId)?.[1];
    return action ? estimateFor(suiteId, { action }) : null;
  }

  /**
   * Where each step runs (M6b `RunStep.route`): a finished step's saved route, a running one's live route, null for an
   * action run's step. A step that hasn't started has none yet.
   */
  function withRoutes(record: RunRecord, steps: RunStep[], state: Live | null): RunStep[] {
    const done = history.resultsOf(record);
    return steps.map((step) => {
      if (record.kind === 'action') return { ...step, route: null };
      const saved = (done.get(step.id) as RoutedResult | undefined)?.route ?? undefined;
      const active = step.status === 'running' || step.status === 'waiting';
      const route: RouteInfo | undefined = active ? (state?.routes.get(step.id) ?? saved) : saved;
      return route ? { ...step, route } : step;
    });
  }

  /**
   * Files the run changed, without the user's own (`isYours`): from its commit, or from the folder while it has none yet (the suite's latest run, or one
   * going). Any other run without a commit changed nothing: its changes became its commit when the next run began.
   * The latest run, once it ended, is read against the last commit, which is what its Undo would commit and revert: a
   * commit made since it began (an older run's undo, an app edit) isn't its change (Windows QA M1).
   */
  async function changedFiles(record: RunRecord, checkpoints: Checkpoints): Promise<ChangedFile[]> {
    return (await allChanged(record, checkpoints)).filter((file) => !isYours(file.path));
  }

  async function allChanged(record: RunRecord, checkpoints: Checkpoints): Promise<ChangedFile[]> {
    const { before, run } = record.checkpoints;
    if (!before) return [];
    try {
      if (run) {
        // The commit alone: the user's saves between `before` and it are commits of their own.
        if (!changedCache.has(run)) changedCache.set(run, await checkpoints.changedFiles(`${run}~1`, run));
        return changedCache.get(run) ?? [];
      }
      if (record.status === 'completed' || record.status === 'undone') return [];
      const going = runIsActive(live, record);
      if (history.latest(record.suiteId)?.id !== record.id && !going) return [];
      return await checkpoints.pendingChanges(going ? before : ((await checkpoints.head()) ?? before));
    } catch {
      return [];
    }
  }

  /**
   * Whether each run of the suite can be undone now, and why not (`undoState`, M6e QA). Only the files of the newest
   * runs are read, down to the first that changed something and still stands, since every older run waits for it
   * (`notes`: read them all, so each older run's note names every run before it). While a run is going nothing can be
   * undone, so no files are read.
   */
  async function undoStates(suiteId: string, { notes = false } = {}): Promise<UndoStates> {
    let item: SuiteEntry | null = null;
    try {
      item = entry(suiteId);
    } catch {
      item = null;
    }
    const records = [...history.runsOf(suiteId).values()].sort((a, b) => b.number - a.number);
    let read = item !== null && !records.some((record) => runIsActive(live, record));
    const facts = new Map<string, UndoFacts>();
    for (const record of records) {
      const fact: UndoFacts = {
        number: record.number,
        status: runIsActive(live, record) ? 'running' : record.status,
        overlapped: (record.overlappedWith?.length ?? 0) > 0,
        madeChanges: read && item ? (await changedFiles(record, checkpointsOf(context.dataDir, item))).length > 0 : true,
      };
      facts.set(record.id, fact);
      if (!notes && fact.madeChanges && (fact.status !== 'undone' || fact.overlapped)) read = false;
    }
    const all = [...facts.values()];
    // A suite that's gone can't be undone.
    return new Map([...facts].map(([id, fact]) => [id, item ? undoState(fact, all) : { canUndo: false, note: null }]));
  }

  /** Sends the runs of the suite whose `canUndo` another run changed (it started, ended, or was undone). */
  async function refreshUndo(suiteId: string): Promise<void> {
    const states = await undoStates(suiteId);
    for (const record of history.runsOf(suiteId).values()) {
      const sent = undoSent.get(record.id);
      if (sent !== undefined && sent !== states.get(record.id)?.canUndo) emitRun(record);
    }
  }

  /** `undo`: the suite's undo states, when the caller already read them (a list). */
  async function info(record: RunRecord, loaded?: Suite | null, undo?: UndoStates): Promise<RunInfo> {
    const suite = loaded === undefined ? await suiteOf(record.suiteId) : loaded;
    const state = live.get(record.id) ?? null;
    const done = history.resultsOf(record);
    let item: SuiteEntry | null = null;
    try {
      item = entry(record.suiteId);
    } catch {
      item = null;
    }

    const view = state
      ? {
          active: [...state.active].map(([stepId, step]) => ({ stepId, ...step })),
          requests: state.requests.map(({ request }) => request),
          inFlight: [...state.steps.keys()],
        }
      : null;
    // M6d: no run declares outputs per step; it lists the files it changed (task 1 adds bundles and `outputs:`).
    const declared: string[] = [];
    // A solo run's step shows its task or workflow, an action run's its action; a subagent's turn shows the subagent.
    const workflowTitle = suite?.workflows.find((workflow) => workflow.id === record.workflow)?.title ?? null;
    const action = record.action ? { name: record.action.name, title: suite?.actions.find(({ name }) => name === record.action!.name)?.title ?? record.action.name } : null;
    const title = (agent: string) =>
      (agent === ONE_STEP_ID.task ? (record.task?.title ?? workflowTitle) : null) ??
      (record.kind === 'action' && agent === ONE_STEP_ID.action ? action?.title : null) ??
      suite?.agents.find((candidate) => candidate.name === agent)?.description ??
      agent;
    const messages = history.messagesOf(record);
    const changed = item ? await changedFiles(record, checkpointsOf(context.dataDir, item)) : [];
    const folder = item?.folder ?? null;
    const canUndo = (undo ?? (await undoStates(record.suiteId))).get(record.id)?.canUndo ?? false;
    undoSent.set(record.id, canUndo);

    return {
      id: record.id,
      suiteId: record.suiteId,
      kind: record.kind,
      number: record.number,
      status: runStatus(record, view),
      agentId: record.agentId,
      mode: record.mode,
      inputs: record.kind === 'action' ? clipInputs(record.inputs) : record.inputs,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      pausedMs: record.pausedMs ?? 0,
      steps: withRoutes(record, runSteps(record, done, view, title), state),
      gates: record.gates.map((gate) => ({
        ...gate,
        byDashboard: gate.byDashboard ?? false,
        decidedBy: gate.decidedBy === 'schedule' ? null : (gate.decidedBy ?? null),
        estimate: gateEstimate(record.suiteId, gate.stepId),
      })),
      requests: view?.requests ?? [],
      usage: sumUsage(done.values()),
      outputs: runOutputs(declared, changed, (path) => folder !== null && existsSync(join(folder, path))),
      feedback: record.feedback,
      error: record.error,
      ...runFlags(record, history.latest(record.suiteId)?.id === record.id, state !== null),
      canUndo,
      madeChanges: changed.length > 0,
      workflow: record.workflow ?? null,
      task: record.task
        ? { title: record.task.title, instruction: record.task.prompt, agents: record.task.agents ?? null, tier: record.task.tier, maxTurns: record.task.maxTurns ?? null }
        : null,
      action,
      record: record.record ?? null,
      startedBy: record.startedBy ?? null,
      messages: messages.slice(-MESSAGES_SHOWN).map((message) => ({ ...message, text: clip(message.text) })),
      messageCount: messages.length,
      agentsUsed: record.agentsUsed ?? [],
      turns: record.turns ?? null,
      actions: record.actions ?? [],
      overlapped: (record.overlappedWith?.length ?? 0) > 0,
      preApproved: record.preApproved ?? null,
      autoApprove: record.autoApprove === true,
      scheduleId: record.scheduleId ?? null,
      held: record.held ?? null,
      connect: record.connect ?? null,
      outcome: record.outcome ?? null,
      // Read live, so a key saved since (anywhere) says so here and the run offers to go again.
      needsKey:
        record.needsKey && suite && record.status === 'failed'
          ? keyNeedOf(suite, record.needsKey, readSetup(context.dataDir, record.suiteId), context.settings.get().keys.map((key) => key.name), record.action?.name ?? null)
          : null,
    };
  }

  /** Sends the run's state, in order: building it can wait on git. */
  function emitRun(record: RunRecord): void {
    const next = (emits.get(record.id) ?? Promise.resolve())
      .then(async () => {
        const run = await info(record);
        context.emit({ name: 'runs.event', payload: { runId: record.id, suiteId: record.suiteId, event: { type: 'run', run } } });
      })
      .catch((error: unknown) => console.error(`[orchestrator] Couldn't send run ${record.id}:`, error));
    emits.set(record.id, next);
  }

  return {
    info,
    emitRun,
    estimateFor,
    suiteOf,
    undoStates,
    refreshUndo,
    /** Resolves once every run state queued so far has been sent. */
    settled: () => Promise.all(emits.values()).then(() => {}),
  };
}

export type RunView = ReturnType<typeof createRunView>;
