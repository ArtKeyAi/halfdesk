import type { AgentEvent, ChatItem, DashboardFrameEvent, GateState, RunId, RunInfo, RunRequest } from '@halfdesk/types';

/**
 * Runs as the dashboard sees them, folded from fetches and the host's events. Plain functions over immutable data.
 * A run's snapshot from an event always beats a fetch that answers later, so a run that moves while the page loads
 * never shows an older state.
 */

export interface LiveRuns {
  byId: Readonly<Record<RunId, RunInfo>>;
  /**
   * What each running step's agent is doing now (its latest tool), by run and step id. The orchestrator of a free
   * workflow or task streams under the step id `orchestrator`: that's the run's lead activity.
   */
  activity: Readonly<Record<RunId, Readonly<Record<string, string>>>>;
}

/** The step id the orchestrator streams under (M6d): the one lead of a run. */
export const ORCHESTRATOR = 'orchestrator';

/** @deprecated The coordinator is gone (M6d): the orchestrator is the lead. Kept so older dashboards still read it. */
export const COORDINATOR = ORCHESTRATOR;

export const emptyRuns: LiveRuns = { byId: {}, activity: {} };

export const isActive = (run: Pick<RunInfo, 'status'>) => run.status === 'running' || run.status === 'waiting';

/** Newest first: by start time, then by number. */
export function sortRuns(runs: Iterable<RunInfo>): RunInfo[] {
  return [...runs].sort((a, b) => b.startedAt - a.startedAt || b.number - a.number);
}

export function putRun(state: LiveRuns, run: RunInfo): LiveRuns {
  const byId = { ...state.byId, [run.id]: run };
  if (isActive(run) || !state.activity[run.id]) return { ...state, byId };
  // A run that ended has no live activity left.
  const { [run.id]: _ended, ...activity } = state.activity;
  return { byId, activity };
}

function foldActivity(current: Readonly<Record<string, string>>, stepId: string, event: AgentEvent): Readonly<Record<string, string>> {
  if (event.type === 'tool' && event.status === 'running') return { ...current, [stepId]: event.title };
  if (event.type === 'turnEnd' || event.type === 'exit') {
    const { [stepId]: _ended, ...rest } = current;
    return rest;
  }
  return current;
}

/** One host event applied to the runs. Events that aren't about runs leave the state as it is. */
export function foldRunEvent(state: LiveRuns, event: DashboardFrameEvent): LiveRuns {
  if (event.type === 'run') return putRun(state, event.run);
  if (event.type !== 'step') return state;
  const current = state.activity[event.runId] ?? {};
  const next = foldActivity(current, event.stepId, event.event);
  if (next === current) return state;
  return { ...state, activity: { ...state.activity, [event.runId]: next } };
}

/**
 * A fetched list merged into what events already said. `fresh` holds the runs an event updated while the fetch was
 * on its way: their event snapshot is newer than the fetched one.
 */
export function mergeFetched(state: LiveRuns, fetched: readonly RunInfo[], fresh: ReadonlySet<RunId>): LiveRuns {
  let next = state;
  for (const run of fetched) {
    if (!fresh.has(run.id)) next = putRun(next, run);
  }
  return next;
}

/** True when an event moved a run from active (or unknown) to ended: the next run's estimate may have changed. */
export function runEnded(before: RunInfo | undefined, after: RunInfo): boolean {
  return !isActive(after) && (before === undefined || isActive(before));
}

// ---- Approvals ---------------------------------------------------------------------------------

type PermissionRequest = Extract<RunRequest, { type: 'permission' }>;
type QuestionRequest = Extract<RunRequest, { type: 'question' }>;

/** Something a run waits for you to decide: a gate, or a step's permission or question request. */
export type Approval =
  | { type: 'gate'; key: string; run: RunInfo; stepTitle: string; gate: GateState }
  | { type: 'permission'; key: string; run: RunInfo; stepTitle: string; request: PermissionRequest }
  | { type: 'question'; key: string; run: RunInfo; stepTitle: string; request: QuestionRequest };

export function stepTitle(run: RunInfo, stepId: string): string {
  if (stepId === ORCHESTRATOR) return 'Orchestrator';
  return run.steps.find((step) => step.id === stepId)?.title ?? stepId;
}

/** Everything waiting for you across runs, oldest run first (the order they asked in). */
export function approvalsOf(runs: Iterable<RunInfo>): Approval[] {
  const list: Approval[] = [];
  const ordered = sortRuns(runs).reverse();
  for (const run of ordered) {
    if (!isActive(run)) continue;
    if (run.status === 'waiting') {
      for (const gate of run.gates) {
        if (gate.state !== 'pending') continue;
        list.push({ type: 'gate', key: `${run.id}:gate:${gate.stepId}`, run, stepTitle: stepTitle(run, gate.stepId), gate });
      }
    }
    for (const request of run.requests) {
      const base = { key: `${run.id}:${request.requestId}`, run, stepTitle: stepTitle(run, request.stepId) };
      list.push(request.type === 'permission' ? { ...base, type: 'permission', request } : { ...base, type: 'question', request });
    }
  }
  return list;
}

// ---- Chat --------------------------------------------------------------------------------------

export interface ChatState {
  busy: boolean;
  items: readonly ChatItem[];
}

/** A card's id: a newer item with the same id replaces it (confirm, key, and M9's plan, done and buttons). */
function cardId(item: ChatItem): string | null {
  if (item.type === 'confirm' || item.type === 'keyInput' || item.type === 'plan' || item.type === 'buttons') return item.requestId;
  return item.type === 'done' ? item.id : null;
}

/**
 * The chat's `chat` and `chatBusy` events. A card with the same id replaces the earlier one, of any card type: M9 turns
 * a turn's waiting confirm card into a plan card when a second card joins it.
 */
export function foldChatEvent(state: ChatState, event: DashboardFrameEvent): ChatState {
  if (event.type === 'chatBusy') return state.busy === event.busy ? state : { ...state, busy: event.busy };
  if (event.type !== 'chat') return state;
  const item = event.item;
  const id = cardId(item);
  if (id !== null) {
    const index = state.items.findIndex((other) => cardId(other) === id);
    if (index >= 0) return { ...state, items: state.items.map((other, i) => (i === index ? item : other)) };
  }
  return { ...state, items: [...state.items, item] };
}
