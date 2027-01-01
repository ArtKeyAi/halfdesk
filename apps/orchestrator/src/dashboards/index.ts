import { posix } from 'node:path';
import { type Compiler, existingPath, importFiles, readParameters, summarize } from '@halfdesk/host';
import { isDashboardReview, type ChangeAuthor, type EditJob, type SuiteChange, type SuiteDetail } from '@halfdesk/types';
import { listChanges, recordChange, undoChange, type NewChange } from '../changes';
import type { CallOrigin, ServiceContext } from '../context';
import type { DecideGate } from '../runs';
import type { HandlerGroup } from '../handlers';
import { openCheckpoints, type Checkpoints } from '../suites/checkpoints';
import { noteAppWrite } from '../suites/edit/app-writes';
import { createWriteBatch, DASHBOARD_WRITE_DELAY_MS } from '../suites/edit/batch';
import { previewBundle } from '../suites/edit/preview';
import { findReview } from '../suites/edit/reviews';
import { createBuilds, type Builds } from './build';
import { dashboardCall } from './call';
import { createEdits } from './edits';
import { createFrames } from './events';
import { retireOldDashboards } from './retire';
import { createSecrets } from './secrets';
import { yieldSuggestions } from '../suggestions';
import { draftBundle } from '../suggestions/store';
import { ONLY_YOU_CONTEXT } from '../user-context';
import type { DevHooks } from '../devmode/log';

/**
 * Dashboards, parameters, the changes API (M5 task 5; the history itself is `../changes`) and the edit jobs that make
 * changes (task 6, `edits/`). M6: a dashboard's own file writes are gathered into "Dashboard edits" changes.
 */

export type DashboardMethods =
  | 'suites.create'
  | 'dashboards.get'
  | 'dashboards.change'
  | 'dashboards.stop'
  | 'dashboards.bundle'
  | 'dashboards.preview'
  | 'dashboards.filePath'
  | 'dashboards.call'
  | 'system.importFiles'
  | 'suites.parameters'
  | 'suites.setParameters'
  | 'suites.changes'
  | 'suites.undoChange';

/** What the edit jobs use. */
export interface DashboardInternals {
  detail(suiteId: string): Promise<SuiteDetail>;
  /** The suite's checkpoints, with the repository ready. */
  checkpoints(suiteId: string): Promise<Checkpoints>;
  /** Records a change the caller has committed with `commitPaths`, and tells the dashboard and the app. */
  recordChange(suiteId: string, change: NewChange): Promise<SuiteChange>;
  builds: Builds;
  /** The edit job each suite shows (running, or the last one while it's fresh). Call `jobChanged` after a change. */
  jobs: Map<string, EditJob>;
  jobChanged(suiteId: string): void;
  /** Suites with an edit job running: undoing a change waits for it. */
  editing: Set<string>;
}

/**
 * Who an edit job's change is by: you in the app, the chat, a dashboard (its parameter form is your typing there), or
 * another agent through the MCP doorway.
 */
export function authorOf(origin: CallOrigin | undefined): ChangeAuthor {
  return origin?.by === 'chat' ? 'chat' : origin?.by === 'dashboard' ? 'dashboard' : origin?.by === 'agent' ? 'agent' : 'you';
}

export interface DashboardServiceOptions {
  /** From the runs (wired in `service.ts`). */
  runs: { decide: DecideGate };
  compiler?: Compiler;
  classes?: ReadonlySet<string> | null;
  /** How long a dashboard's writes gather before they're committed as one change (tests shorten it). */
  writeDelayMs?: number;
  /** M6b: remove old-template dashboards once at start (default on; a test that drives the removal itself turns it off). */
  retireOnStart?: boolean;
  /** M8b: the developer log, for suites in developer mode: each SDK call and `net.fetch`. */
  dev?: DevHooks;
}

/**
 * M8b: a suite in developer mode logs each SDK call with its answer or error, timed. Refusals (`checkCall`) included:
 * they're thrown before the call's own scrub, so the log takes the key values out itself.
 */
async function logCall(dev: DevHooks | undefined, request: { suiteId: string; method: string; params: unknown }, call: () => Promise<unknown>): Promise<unknown> {
  if (!dev?.active(request.suiteId)) return call();
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  try {
    const result = await call();
    dev.write(request.suiteId, (clean) => ({ type: 'call', method: request.method, params: summarize(clean(request.params ?? {})), ok: true, result: summarize(clean(result ?? null)), error: null, ms: ms() }));
    return result;
  } catch (error) {
    dev.write(request.suiteId, (clean) => ({ type: 'call', method: request.method, params: summarize(clean(request.params ?? {})), ok: false, result: null, error: clean((error as Error).message), ms: ms() }));
    throw error;
  }
}

/** A "Dashboard edits" change's summary: the paths, the first few by name. */
function writesSummary(paths: string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return `The dashboard changed ${shown}${paths.length > 3 ? ` and ${paths.length - 3} more files` : ''}`;
}

export function createDashboardService(
  context: ServiceContext,
  options: DashboardServiceOptions,
): HandlerGroup<DashboardMethods> & { closeAll(): Promise<void> } {
  const { dataDir } = context;
  const jobs = new Map<string, EditJob>();
  let waiting = false;
  const builds = createBuilds({
    dataDir,
    emit: (info) => context.emit({ name: 'dashboards.changed', payload: info }),
    compiler: options.compiler,
    classes: options.classes,
    job: (suiteId) => jobs.get(suiteId) ?? null,
    waiting: () => waiting,
  });

  const detail = (suiteId: string) => context.call('suites.get', { suiteId });
  const reviewOf = (suiteId: string, reviewId: string) => {
    const review = findReview(dataDir, reviewId);
    if (!review || review.suiteId !== suiteId) throw new Error(`There is no change ${reviewId} waiting for this suite.`);
    return review;
  };
  // A dashboard that waits for the keyring's unlock prompt says so.
  const secrets = createSecrets(context, Date.now, (value) => {
    waiting = value;
    builds.inUse().forEach(builds.emitInfo);
  });
  const frames = createFrames(context, secrets);

  function emitSuites(): void {
    context
      .call('suites.list', {})
      .then((suites) => context.emit({ name: 'suites.changed', payload: suites }))
      .catch((error: unknown) => console.error(`[orchestrator] Couldn't list the suites: ${(error as Error).message}`));
  }

  /** After a change or its undo: the dashboard fetches again, rebuilds, and the app sees the suite anew. */
  function changed(suiteId: string, folder: string): void {
    frames.send(suiteId, { type: 'changed', what: 'changes' });
    frames.send(suiteId, { type: 'changed', what: 'parameters' });
    void builds.refresh(suiteId, folder);
    emitSuites();
  }

  const internals: DashboardInternals = {
    detail,
    async checkpoints(suiteId) {
      const { folder } = await detail(suiteId);
      const checkpoints = openCheckpoints({ dataDir, suiteId, folder });
      await checkpoints.ensureRepo();
      return checkpoints;
    },
    async recordChange(suiteId, change) {
      const { folder } = await detail(suiteId);
      const recorded = await recordChange(context, suiteId, change, await internals.checkpoints(suiteId));
      changed(suiteId, folder);
      return recorded;
    },
    builds,
    jobs,
    jobChanged(suiteId) {
      frames.send(suiteId, { type: 'job', job: jobs.get(suiteId) ?? null });
      builds.emitInfo(suiteId);
    },
    editing: new Set(),
  };

  const edits = createEdits({ context, internals, compiler: options.compiler, classes: options.classes });

  // A dashboard's files.write and files.delete, committed as one change once its writes pause, or before an edit job
  // starts and when the app closes. Paths a run's checkpoint took meanwhile commit nothing, and make no change.
  const writes = createWriteBatch(async (suiteId, saved) => {
    const checkpoints = await internals.checkpoints(suiteId);
    const paths = [...saved.keys()];
    const contents = new Map([...saved].flatMap(([path, data]) => (data === undefined ? [] : [[path, data] as const])));
    const commit = await checkpoints.commitPaths(paths, 'Dashboard edits', { contents });
    if (!commit) return;
    await internals.recordChange(suiteId, { kind: 'dashboardFiles', by: 'dashboard', summary: writesSummary(paths), request: null, commit });
  }, options.writeDelayMs ?? DASHBOARD_WRITE_DELAY_MS);
  /**
   * An edit job starts with the dashboard's writes recorded, so its own change holds only its edits. A suggestion job
   * working on the suite stops at once (M6b): yours never waits for it.
   */
  const startEdit = async (...args: Parameters<typeof edits.start>) => {
    yieldSuggestions(dataDir, args[1].suiteId);
    await writes.flush(args[1].suiteId);
    return edits.start(...args);
  };

  /**
   * A file the dashboard wrote, deleted or imported (its path in the folder): committed with its writes, and listed
   * again. `data`: what it wrote, or null for a deletion.
   */
  const dashboardWrote = (suiteId: string, path: string, data?: Buffer | null) => {
    const relative = posix.normalize(path.replaceAll('\\', '/'));
    // The app's own write: the chat's after-turn sweep leaves it alone.
    noteAppWrite(suiteId, [relative]);
    writes.add(suiteId, relative, data);
    frames.send(suiteId, { type: 'changed', what: 'files' });
    // suite.yaml may now differ from the pinned safety settings: the app reads them again and shows its card.
    if (relative.toLowerCase() === 'suite.yaml') emitSuites();
  };

  // Dashboards in use rebuild when their suite changes (a chat agent may have edited dashboard/).
  const inUse = new Set<string>();
  const off = frames.forward((suites) => {
    for (const suite of suites) if (inUse.has(suite.id)) void builds.refresh(suite.id, suite.folder);
  });

  // M6b (decision 2): once, at start, a dashboard still made from the old generic template is removed as one undoable
  // change. Deferred a tick, so every handler exists before it lists the suites.
  if (options.retireOnStart ?? true) setImmediate(() => void retireOldDashboards(context, internals));

  return {
    'suites.create': ({ suiteId, agentId, tier, model, effort }, origin?: CallOrigin) =>
      startEdit('create', { suiteId, agentId, tier, model, effort, by: authorOf(origin) }),
    'dashboards.change': ({ suiteId, request, agentId, tier, model, effort }, origin?: CallOrigin) =>
      startEdit('dashboard', { suiteId, request, agentId, tier, model, effort, by: authorOf(origin) }),
    'suites.setParameters': ({ suiteId, values, agentId, tier }, origin?: CallOrigin) =>
      startEdit('parameters', { suiteId, values, agentId, tier, by: authorOf(origin) }),
    async 'dashboards.stop'({ suiteId }) {
      await edits.stop(suiteId);
      return {};
    },

    async 'dashboards.get'({ suiteId }) {
      const { folder } = await detail(suiteId);
      inUse.add(suiteId);
      return builds.get(suiteId, folder);
    },
    async 'dashboards.bundle'({ suiteId, suggestionId, reviewId }) {
      const { folder } = await detail(suiteId);
      // M6b: a waiting suggestion's draft, built into its own folder.
      if (suggestionId) return draftBundle(dataDir, suiteId, suggestionId);
      // A waiting chat change's preview: its files over the dashboard, built into the review's folder.
      if (reviewId) return previewBundle(dataDir, reviewOf(suiteId, reviewId), folder, options.compiler);
      inUse.add(suiteId);
      return builds.bundle(suiteId, folder);
    },
    async 'dashboards.preview'({ suiteId, reviewId }) {
      await detail(suiteId);
      if (reviewId) {
        const review = reviewOf(suiteId, reviewId);
        if (review.state !== 'pending') throw new Error(`This change was ${review.state} already, so there's nothing to preview.`);
        if (!isDashboardReview(review)) throw new Error("This change doesn't touch the dashboard, so there's nothing to preview. Its card in the chat lists its files.");
      }
      context.emit({ name: 'dashboards.preview', payload: { suiteId, reviewId } });
      return {};
    },
    // Files the user picked in the app's Open dialog or dropped on the dashboard (main sends their paths): copied
    // into inbox/ and committed with the dashboard's own writes.
    async 'system.importFiles'({ suiteId, sources, accept }) {
      const { folder } = await detail(suiteId);
      const imported = await importFiles(folder, sources, accept);
      for (const file of imported) dashboardWrote(suiteId, file.path);
      return imported;
    },
    async 'dashboards.filePath'({ suiteId, path }) {
      return { path: existingPath((await detail(suiteId)).folder, path) };
    },
    'dashboards.call': (request) =>
      logCall(options.dev, request, () =>
        dashboardCall(
          {
            context,
            decide: options.runs.decide,
            dev: options.dev,
            secrets: (suiteId) => secrets.forSuite(suiteId),
            filesChanged: dashboardWrote,
          },
          request,
        ),
      ),
    async 'suites.parameters'({ suiteId }) {
      const suite = await detail(suiteId);
      return readParameters(suite.folder, suite.declares.parameters);
    },
    async 'suites.changes'({ suiteId }) {
      await detail(suiteId);
      return listChanges(dataDir, suiteId);
    },
    async 'suites.undoChange'({ suiteId, changeId }, origin?: CallOrigin) {
      if (internals.editing.has(suiteId)) throw new Error('An edit is still being made to this suite. Wait for it to finish, or stop it.');
      if (origin && (origin.by === 'dashboard' || origin.fromDashboard)) {
        // M6c: only you change context, so a dashboard (or a chat turn it started) can't undo a context change either.
        const changes = listChanges(dataDir, suiteId);
        const target = changeId ? changes.find((item) => item.id === changeId) : changes.find((item) => !item.undone);
        if (target?.kind === 'context') throw new Error(ONLY_YOU_CONTEXT);
      }
      yieldSuggestions(dataDir, suiteId);
      const { folder } = await detail(suiteId);
      const undone = await undoChange(context, suiteId, await internals.checkpoints(suiteId), changeId, folder);
      // Your undo is the app's own write: a chat turn going on now doesn't sweep it.
      noteAppWrite(
        suiteId,
        undone.files.map((file) => file.path),
      );
      changed(suiteId, folder);
      return undone;
    },
    async closeAll() {
      off();
      await writes.flushAll();
      await edits.closeAll();
      await builds.closeAll();
    },
  };
}
