import type {
  CollectionInfo,
  DashboardFile,
  DashboardSuite,
  EditJob,
  InputField,
  OutcomeValues,
  SuiteChange,
  SuiteParameters,
  RecordHistoryEntry,
  RecordRow,
  RecordWhere,
  RunId,
  RunInfo,
  Schedule,
  SetupState,
  StepEstimate,
  WorkflowInfo,
} from '@halfdesk/types';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { DEFAULT_RUNS, type Dashboard } from './dashboard';
import { approvalsOf, COORDINATOR, sortRuns, type Approval, type ChatState } from './live';
import type { ResourceState, Topic } from './store';

export const DashboardContext = createContext<Dashboard | null>(null);

/** The connected dashboard. Hooks only work inside `DashboardProvider` (the runtime adds it). */
export function useDashboard(): Dashboard {
  const dashboard = useContext(DashboardContext);
  if (!dashboard) throw new Error('Dashboard hooks need <DashboardProvider>. The runtime adds it around your App.');
  return dashboard;
}

/** What every data hook returns. `data` stays while the hook refetches, so nothing flashes. */
export interface Resource<T> extends ResourceState<T> {
  refresh: () => void;
}

const idle: ResourceState<never> = { data: undefined, error: null, loading: false };
const noop = () => {};

/** A cached call, refetched when one of its topics changes. Shared by the SDK's hook modules. */
export function useResource<T>(key: string | null, fetch: () => Promise<T>, topics: readonly Topic[]): Resource<T> {
  const dashboard = useDashboard();
  if (key) dashboard.store.use(key, fetch, topics);
  const subscribe = useCallback((listener: () => void) => (key ? dashboard.store.subscribe(key, listener) : noop), [dashboard, key]);
  const state = useSyncExternalStore(subscribe, () => (key ? dashboard.store.read<T>(key) : idle));
  const refresh = useCallback(() => key && dashboard.store.refresh(key), [dashboard, key]);
  return { ...state, refresh };
}

function useSnapshot() {
  const dashboard = useDashboard();
  return useSyncExternalStore(dashboard.subscribe, dashboard.snapshot);
}

/** The suite as `useSuite` gives it: the M5b lists are always there (empty when the suite has none). */
export type SuiteInfo = DashboardSuite & {
  workflows: WorkflowInfo[];
  agents: Array<{ name: string; description: string | null }>;
  collections: CollectionInfo[];
};

/**
 * The suite: name, steps, inputs, parameter fields, key names and scripts, plus its workflows (`default` first),
 * the subagents a task may use and its record collections with their row counts.
 */
export function useSuite(): Resource<SuiteInfo> {
  const { call } = useDashboard();
  return useResource(
    'suite',
    async (): Promise<SuiteInfo> => {
      const suite = await call('suite.get', {});
      return { ...suite, workflows: suite.workflows ?? [], agents: suite.agents ?? [], collections: suite.collections ?? [] };
    },
    ['suite'],
  );
}

/**
 * The suite's runs, newest first: suite runs, agent tasks and scripts (`run.kind`). Live: a run that starts,
 * moves or ends updates here at once.
 */
export function useRuns({ limit = DEFAULT_RUNS }: { limit?: number } = {}): Resource<RunInfo[]> {
  const dashboard = useDashboard();
  const snapshot = useSnapshot();
  useEffect(() => dashboard.loadRuns(limit), [dashboard, limit]);
  const byId = snapshot.runs.byId;
  const data = useMemo(() => sortRuns(Object.values(byId)).slice(0, limit), [byId, limit]);
  const { loaded, error } = snapshot.list;
  return { data: loaded || data.length > 0 ? data : undefined, error, loading: !loaded && !error, refresh: dashboard.retryRuns };
}

export interface LiveRun extends Resource<RunInfo> {
  /** What each running step's agent is doing right now (its latest tool), by step id. */
  activity: Readonly<Record<string, string>>;
  /** A coordinator run's own activity: what the coordinator is doing between steps. */
  lead: string | null;
}

/**
 * One run, followed live: its steps (which grow as a coordinator runs them), gates, requests and outputs, and what
 * each running step is doing now. Pass null for no run.
 */
export function useRun(runId: RunId | null | undefined): LiveRun {
  const dashboard = useDashboard();
  const snapshot = useSnapshot();
  useEffect(() => {
    if (runId) dashboard.loadRun(runId);
  }, [dashboard, runId]);
  const refresh = useCallback(() => runId && dashboard.retryRun(runId), [dashboard, runId]);
  if (!runId) return { ...idle, activity: {}, lead: null, refresh };
  const run = snapshot.runs.byId[runId];
  const activity = snapshot.runs.activity[runId] ?? {};
  const error = run ? null : (snapshot.missing.get(runId) ?? null);
  return { data: run, error, loading: !run && !error, activity, lead: activity[COORDINATOR] ?? null, refresh };
}

/** Everything the suite's runs wait for you to decide: gates, and steps' permission and question requests. */
export function useApprovals(): Resource<Approval[]> {
  const runs = useRuns();
  const data = useMemo(() => (runs.data ? approvalsOf(runs.data) : undefined), [runs.data]);
  return { ...runs, data };
}

/** Files in the suite folder, optionally narrowed by a glob such as `out/**` or `data/*.json`. */
/** A text file of the suite folder (UTF-8, cut at 5 MB), kept current as the file changes. Null reads nothing. */
export function useFile(path: string | null): Resource<string> & { truncated: boolean } {
  const { call } = useDashboard();
  const file = useResource(path ? `file:${path}` : null, () => call('files.read', { path: path! }), ['files']);
  return { ...file, data: file.data?.text, truncated: file.data?.truncated ?? false };
}

/**
 * A JSON file, parsed. By convention a dashboard's own data lives in `data/<name>.json`; a collection of records is
 * an array of objects, each with a string `id` and an `updatedAt`.
 */
export function useJsonFile<T = unknown>(path: string | null): Resource<T> {
  const file = useFile(path);
  const parsed = useMemo((): { data: T | undefined; error: string | null } => {
    if (file.data === undefined) return { data: undefined, error: null };
    try {
      return { data: JSON.parse(file.data) as T, error: null };
    } catch (error) {
      return { data: undefined, error: `${path} isn't valid JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
  }, [file.data, path]);
  return { data: parsed.data, error: file.error ?? parsed.error, loading: file.loading, refresh: file.refresh };
}

export interface CollectionOptions {
  /** Only rows whose fields equal these values, such as `{ status: 'live' }`. */
  where?: RecordWhere;
  /** Rows per page, 1 to 1,000. Default 100. */
  limit?: number;
  /** The last row id of the previous page (its `next`), for the page after it. */
  cursor?: string;
}

export interface CollectionPage extends Resource<RecordRow[]> {
  /** Rows that match, across every page. */
  total: number | undefined;
  /** The cursor of the next page, or null on the last one. */
  next: string | null;
}

/**
 * A record collection's rows, newest change first, kept current as steps, scripts, agents or the dashboard change
 * them. `data` is the rows (`row.id`, `row.fields`, `row.updatedAt`, `row.by`); `total` and `next` sit beside it.
 * Null reads nothing.
 */
export function useCollection(name: string | null, { where, limit = 100, cursor }: CollectionOptions = {}): CollectionPage {
  const { call } = useDashboard();
  const page = useResource(
    name ? `records:${name}:${JSON.stringify([where ?? null, limit, cursor ?? null])}` : null,
    () => call('records.list', { collection: name!, limit, ...(where ? { where } : {}), ...(cursor ? { cursor } : {}) }),
    name ? [`records:${name}`] : [],
  );
  return { ...page, data: page.data?.rows, total: page.data?.total, next: page.data?.next ?? null };
}

/**
 * A collection's changes, oldest first: each says which fields changed from what to what, when and by whom (a step,
 * a script, the dashboard…, with its run). Narrow it to one row (`id`) or one field (`field`). Live. Null reads nothing.
 */
export function useRecordHistory(
  name: string | null,
  { id, field, since, limit }: { id?: string; field?: string; since?: number; limit?: number } = {},
): Resource<RecordHistoryEntry[]> {
  const { call } = useDashboard();
  return useResource(
    name ? `records-history:${name}:${JSON.stringify([id ?? null, field ?? null, since ?? null, limit ?? null])}` : null,
    () =>
      call('records.history', {
        collection: name!,
        ...(id !== undefined ? { id } : {}),
        ...(field !== undefined ? { field } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(limit !== undefined ? { limit } : {}),
      }),
    name ? [`records:${name}`] : [],
  );
}

/** The parameter fields and their saved values (from `preferences.md`). */
export function useParameters(): Resource<SuiteParameters> {
  const { call } = useDashboard();
  return useResource('parameters', () => call('parameters.get', {}), ['parameters']);
}

/**
 * M11: the suite's setup, as the app's shared setup chat runs it: its steps and progress (`progress`, "3 of 5"), what's
 * left (`left`: services to connect, questions, the profile), whether its checklist was dismissed and whether it's open
 * (`expanded`). Live: it reads again when a service is connected or a step is answered anywhere. `<SetupChecklist/>`
 * shows it; `open` opens the app's setup chat (at one item when given), where keys go in; `expand` keeps the checklist
 * open or folded for the suite.
 */
export function useSetup(): Resource<SetupState> & {
  open: (item?: string) => Promise<void>;
  dismiss: (dismissed?: boolean) => Promise<void>;
  expand: (expanded: boolean) => Promise<void>;
} {
  const { call } = useDashboard();
  const resource = useResource('setup', () => call('setup.get', {}), ['setup', 'suite']);
  return {
    ...resource,
    open: (item) => call('setup.open', item ? { item } : {}).then(() => undefined),
    dismiss: (dismissed = true) => call('setup.dismiss', { dismissed }).then(() => undefined),
    expand: (expanded) => call('setup.expand', { expanded }).then(() => undefined),
  };
}

/** The app's edits to this suite (Create, dashboard changes, parameter saves), newest first. */
export function useChanges(): Resource<SuiteChange[]> {
  const { call } = useDashboard();
  return useResource('changes', () => call('changes.list', {}), ['changes']);
}

/**
 * The suite's schedules (M6): each one's workflow (`target`), when it fires (`cron`, `nextFireAt`), whether it's
 * `on`, and what happened last (`events`). A proposal waits for you in the app (`proposal: 'pending'`). Live.
 */
export function useSchedules(): Resource<Schedule[]> {
  const { call } = useDashboard();
  return useResource('schedules', () => call('schedules.list', {}), ['schedules']);
}

/** What you can record on a run (the suite's `outcomes:` fields) and what's recorded on it so far. */
export interface Outcomes {
  fields: InputField[];
  values: OutcomeValues;
}

/**
 * The outcome recorded on a run (M6): `fields` are the suite's `outcomes:` (empty when it declares none), `values`
 * what's set. Each run's values are also its row of the `outcomes` collection (the row id is the run id), so
 * `useCollection('outcomes')` and `useRecordHistory('outcomes')` read them across runs. Live. Null reads nothing.
 */
export function useOutcomes(runId: RunId | null | undefined): Resource<Outcomes> {
  const { call } = useDashboard();
  return useResource(runId ? `outcomes:${runId}` : null, () => call('outcomes.get', { runId: runId! }), ['records:outcomes', 'suite']);
}

/** The rules the suite learned from your words, one line each, in `rules.md`'s order (M6). Read only. Live. */
export function useRules(): Resource<string[]> {
  const { call } = useDashboard();
  const rules = useResource('rules', () => call('rules.list', {}), ['rules']);
  return { ...rules, data: rules.data?.rules };
}

/** The suite chat: its items and whether the agent is working. Live. */
export function useChat(): Resource<ChatState> {
  const { call } = useDashboard();
  return useResource('chat', () => call('chat.get', {}), ['chat']);
}

/** The next run's expected agent usage per step, from earlier runs. Refetched when a run ends. */
export function useEstimate(): Resource<StepEstimate[]> {
  const { call } = useDashboard();
  return useResource('estimate', () => call('runs.estimate', {}), ['estimate']);
}

/** The suite's edit job (a parameter save, a dashboard change) while it runs and just after, or null. */
export function useJob(): EditJob | null {
  return useSnapshot().job;
}

/** The suggested update whose draft this frame runs (M6b): its id and title. */
export interface Draft {
  suggestionId: string;
  title: string;
}

/**
 * The suggested update whose draft this frame runs instead of the dashboard's own build, or null. The kit's
 * `Suggested` marks the drafted parts only then. Null outside the runtime's provider too.
 */
export function useDraft(): Draft | null {
  return useContext(DashboardContext)?.connection.hello.draft ?? null;
}

/** The current time, ticking every second while `active`: for elapsed times of running things. */
export function useNow(active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}
