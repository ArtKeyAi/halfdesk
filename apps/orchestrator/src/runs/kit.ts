import type { AgentSession, Detection } from '@halfdesk/agents';
import type { RunRecord, StepResult } from '@halfdesk/suite';
import type { AgentId, SuiteProblem, RequestAnswer, RouteInfo, RunRequest } from '@halfdesk/types';
import type { Registry } from '../agents/registry';
import type { ServiceContext } from '../context';
import type { SecretsCache } from '../dashboards/secrets';
import { openCheckpoints, type Checkpoints } from '../suites/checkpoints';
import type { ConnectDeps } from '../suites/requirements';
import type { SuiteEntry } from '../suites/store';
import type { Records } from '../records';
import type { ConnectResult } from './connect';
import type { History } from './history';
import type { Locks } from './locks';

/** What the runner's modules share: the live runs, the history, and the few helpers every part needs. */

/** How a step (a subagent's turn) ended. `text` is the agent's whole reply, which goes back to the orchestrator. */
export type StepOutcome = { result: StepResult; text?: string } | 'stopped' | 'rejected';
export type GateDecision = 'approved' | 'rejected' | 'stopped';

/** An open request: a step's agent asking for permission or answering a question, or an action's mode card (M5b). */
export interface OpenRequest {
  /** `request.requestId` is ours and unique in the run. */
  request: RunRequest;
  /** The agent session that asked, or null for an action's card. */
  session: AgentSession | null;
  /** The agent's own id, which repeats across steps (Codex numbers each session's requests from 0). */
  agentRequestId: string | null;
  answer(reply: RequestAnswer): Promise<void>;
}

/** A run the app is working on right now. */
export interface Live {
  abort: AbortController;
  /** Steps being worked on, by step id: a solo run's one, or the subagent turns an orchestrator runs side by side. */
  active: Map<string, { startedAt: number | null; waitingFor: string | null }>;
  requests: OpenRequest[];
  /** Gates the run waits at, by gate id. */
  gates: Map<string, { promise: Promise<GateDecision>; decide: (decision: GateDecision) => void }>;
  /** Orchestrator runs: subagent turns going in the background. */
  steps: Map<string, Promise<StepOutcome>>;
  /**
   * Bridge calls in flight (subagent turns, action calls), from the moment they start: an agent may end its turn while
   * one still waits at a gate, and the run must not end before it does.
   */
  calls: Set<Promise<unknown>>;
  /** Shutdown: leave the record as it is, for startup to label. */
  closing: boolean;
  /** M6: the usage guard held the run: its loop ends and the record stays `running` with `held` (see `hold.ts`). */
  held: boolean;
  /** Something the run needs went missing before a gate (`passGate`): the loop stops and the run fails with this. */
  blocked: string | null;
  /** M11: the run's wait for the user to connect what it needs (`connect.ts`), shared by every call that needs it. */
  connecting: Promise<ConnectResult> | null;
  /** While it waits: looks again at what's connected now (after "Run without it" for the browser). */
  recheck: (() => void) | null;
  /** browser-ready: while the run waits for the person in their browser (`askInBrowser`), their Done. */
  browserDone: (() => void) | null;
  done: Promise<void>;
  /** Files its agents reported editing, relative to the folder: the other runs' notes name them (best-effort). */
  touched: Set<string>;
  /** M6b: where each step's session runs (or ran) in this run, by step id, for `RunStep.route` while it works. */
  routes: Map<string, RouteInfo>;
}

/** Keeps a bridge call in the run's `calls` until it settles; returns it. */
export function trackCall<T>(state: Live, call: Promise<T>): Promise<T> {
  state.calls.add(call);
  void call.finally(() => state.calls.delete(call)).catch(() => {});
  return call;
}

/** What an orchestrator run waits for after its agent's turn: its subagent turns and its calls still going. */
export async function settleCalls(state: Live): Promise<void> {
  while (state.steps.size > 0 || state.calls.size > 0) await Promise.allSettled([...state.steps.values(), ...state.calls]);
}

export function newLive(): Live {
  return {
    abort: new AbortController(),
    active: new Map(),
    requests: [],
    gates: new Map(),
    steps: new Map(),
    calls: new Set(),
    closing: false,
    held: false,
    blocked: null,
    connecting: null,
    recheck: null,
    browserDone: null,
    done: Promise.resolve(),
    touched: new Set(),
    routes: new Map(),
  };
}

/** A live run is `waiting` while a gate or a connection (`record.connect`) waits, else `running`. */
export function syncWaiting(kit: RunKit, record: RunRecord, state: Live): void {
  const next = state.gates.size > 0 || record.connect ? 'waiting' : 'running';
  if (record.status === next || (record.status !== 'running' && record.status !== 'waiting')) return;
  record.status = next;
  kit.changed(record, true);
}

/** A run is active while it runs or waits, or while the runner holds it. */
export function runIsActive(live: ReadonlyMap<string, Live>, record: RunRecord): boolean {
  return record.status === 'running' || record.status === 'waiting' || live.has(record.id);
}

export interface RunKit {
  context: ServiceContext;
  dataDir: string;
  now: () => number;
  entry(suiteId: string): SuiteEntry;
  history: History;
  live: Map<string, Live>;
  locks: Locks;
  records: Records;
  /** Stored key values, to scrub from what runs save and send (M5 finding, M5b item 7). */
  secrets: SecretsCache;
  /** How long a bridge tool waits before it answers "still waiting, call again". */
  toolWaitMs: number;
  /** MCP sign-in and the source project, for the requirements check and the launches. */
  connect: ConnectDeps;
  /** Sends the run's state to the app, in order. */
  emitRun(record: RunRecord): void;
  /** Saves the record and sends it; a state change also refreshes the suites list. */
  changed(record: RunRecord, stateChange?: boolean): void;
  finish(record: RunRecord, status: 'completed' | 'failed' | 'stopped', error: string | null): void;
}

/** The orchestrator's own usage is saved as a result under this step id (M5b, the M4 gap). */
export const ORCHESTRATOR_ID = 'orchestrator';

/** A dashboard started the run, directly or through a chat turn its message started: it never gets a reserved key (M5b). */
export function dashboardStarted(record: RunRecord): boolean {
  return record.startedBy === 'dashboard' || record.fromDashboard === true;
}

export function problemText(problems: SuiteProblem[]): string {
  return problems.map((problem) => `${problem.file}${problem.line ? `:${problem.line}` : ''}: ${problem.message}`).join(' ');
}

export function checkpointsOf(dataDir: string, item: SuiteEntry): Checkpoints {
  return openCheckpoints({ dataDir, suiteId: item.id, folder: item.folder });
}

export async function detectionOf(registry: Registry, agentId: AgentId): Promise<Detection> {
  const detection = registry.detection(agentId) ?? (await registry.rescan(agentId), registry.detection(agentId));
  if (!detection?.installed) throw new Error(`${registry.info(agentId).name} isn't installed.`);
  return detection;
}
