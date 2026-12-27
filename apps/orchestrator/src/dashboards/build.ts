import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { buildSources, esbuildCompiler, readSources, shippedClasses, stopCompiler, type Compiler } from '@halfdesk/host';
import { DASHBOARD_DIR } from '@halfdesk/suite';
import type { DashboardInfo, EditJob } from '@halfdesk/types';
import { z } from 'zod';
import { writeJsonAtomic } from '../runs/files';

/**
 * A suite's dashboard builds (M5 "Building and serving"), each built by `@halfdesk/host`. Builds are cached by a hash
 * of the sources in `<data>/dashboards/<suiteId>/<hash>/`; the frame always gets the last good build, and a failed build
 * reports its problems beside it. While a dashboard is in use, a change on disk rebuilds it.
 */

/** Cached builds kept per suite, besides the last good one. */
const KEEP_BUILDS = 5;

const Stored = z.object({
  ok: z.boolean(),
  problems: z.array(z.object({ file: z.string(), line: z.number().nullable(), message: z.string() })),
  warnings: z.array(z.object({ file: z.string(), line: z.number().nullable(), message: z.string() })),
  builtAt: z.number(),
});
type Stored = z.infer<typeof Stored>;
const Good = z.object({ hash: z.string(), builtAt: z.number() });
type Good = z.infer<typeof Good>;

interface State {
  folder: string;
  /** False once the suite has no `dashboard/`. */
  exists: boolean;
  /** The sources the latest result is for. */
  hash: string | null;
  latest: Stored | null;
  good: Good | null;
  building: Promise<void> | null;
  again: boolean;
  watcher: FSWatcher | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface BuildsOptions {
  dataDir: string;
  /** Sends `dashboards.changed`. */
  emit(info: DashboardInfo): void;
  compiler?: Compiler;
  /** The kit's utility classes, for the class warning (default: the shipped `classes.json`); null skips it. */
  classes?: ReadonlySet<string> | null;
  /** The suite's edit job, from the edit jobs (task 6). */
  job?: (suiteId: string) => EditJob | null;
  /** Whether what's sent to the frames waits for the keyring's unlock prompt. */
  waiting?: () => boolean;
  debounceMs?: number;
  now?: () => number;
}

export function createBuilds({ dataDir, emit, compiler = esbuildCompiler, classes = shippedClasses(), job = () => null, waiting = () => false, debounceMs = 300, now = Date.now }: BuildsOptions) {
  const states = new Map<string, State>();
  const dir = (suiteId: string) => join(dataDir, 'dashboards', suiteId);
  const goodFile = (suiteId: string) => join(dir(suiteId), 'good.json');

  function readJson<T>(file: string, schema: z.ZodType<T>): T | null {
    try {
      return existsSync(file) ? schema.parse(JSON.parse(readFileSync(file, 'utf8'))) : null;
    } catch {
      return null;
    }
  }

  function stateOf(suiteId: string, folder: string): State {
    let state = states.get(suiteId);
    if (!state) {
      const good = readJson(goodFile(suiteId), Good);
      state = { folder, exists: true, hash: null, latest: null, good: good && existsSync(join(dir(suiteId), good.hash, 'bundle.js')) ? good : null, building: null, again: false, watcher: null, timer: null };
      states.set(suiteId, state);
    }
    state.folder = folder;
    return state;
  }

  function info(suiteId: string, state: State): DashboardInfo {
    const status = !state.exists ? 'none' : !state.latest ? 'building' : state.latest.ok ? 'ready' : 'failed';
    return {
      suiteId,
      status,
      buildId: state.exists ? (state.good?.hash ?? null) : null,
      builtAt: state.exists ? (state.good?.builtAt ?? null) : null,
      problems: state.exists ? (state.latest?.problems ?? []) : [],
      warnings: state.exists ? (state.latest?.warnings ?? []) : [],
      job: job(suiteId),
      ...(waiting() ? { waitingForKeyring: true } : {}),
    };
  }

  function prune(suiteId: string, keep: string | null): void {
    try {
      const builds = readdirSync(dir(suiteId), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({ name: entry.name, at: statSync(join(dir(suiteId), entry.name)).mtimeMs }))
        .sort((a, b) => b.at - a.at);
      for (const build of builds.slice(KEEP_BUILDS)) if (build.name !== keep) rmSync(join(dir(suiteId), build.name), { recursive: true, force: true });
    } catch {
      // Nothing to prune.
    }
  }

  /** Brings the build up to date with the files: from the cache, or by compiling. Emits when the info changes. */
  function refresh(suiteId: string, state: State): Promise<void> {
    if (state.building) {
      state.again = true;
      return state.building;
    }
    state.building = (async () => {
      do {
        state.again = false;
        const sources = readSources(state.folder, compiler.id);
        if (!sources) {
          if (state.exists) {
            Object.assign(state, { exists: false, hash: null, latest: null });
            stopWatching(state);
            emit(info(suiteId, state));
          }
          continue;
        }
        if (state.exists && sources.hash === state.hash) continue;
        Object.assign(state, { exists: true, hash: sources.hash, latest: null });
        const buildDir = join(dir(suiteId), sources.hash);
        let stored = readJson(join(buildDir, 'result.json'), Stored);
        if (!stored || (stored.ok && !existsSync(join(buildDir, 'bundle.js')))) {
          emit(info(suiteId, state));
          const result = await buildSources(state.folder, sources, compiler, classes);
          stored = { ok: result.ok && result.script !== null, problems: result.problems, warnings: result.warnings, builtAt: now() };
          mkdirSync(buildDir, { recursive: true });
          if (stored.ok) writeFileAtomic(join(buildDir, 'bundle.js'), result.script!);
          writeJsonAtomic(join(buildDir, 'result.json'), stored);
          prune(suiteId, state.good?.hash ?? null);
        }
        state.latest = stored;
        if (stored.ok) {
          state.good = { hash: sources.hash, builtAt: stored.builtAt };
          writeJsonAtomic(goodFile(suiteId), state.good);
        }
        emit(info(suiteId, state));
      } while (state.again);
    })()
      .catch((error: unknown) => console.error(`[orchestrator] The dashboard of ${suiteId} didn't build: ${(error as Error).message}`))
      .finally(() => {
        state.building = null;
      });
    return state.building;
  }

  function stopWatching(state: State): void {
    state.watcher?.close();
    state.watcher = null;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
  }

  /** Rebuilds on changes under `dashboard/` (your editor, an agent), debounced. */
  function watchFolder(suiteId: string, state: State): void {
    if (state.watcher || !state.exists) return;
    try {
      const watcher = watch(join(state.folder, DASHBOARD_DIR), { recursive: true }, () => {
        if (state.timer) clearTimeout(state.timer);
        state.timer = setTimeout(() => {
          state.timer = null;
          void refresh(suiteId, state);
        }, debounceMs);
        state.timer.unref?.();
      });
      // Deleting the folder (an undone Create) ends the watch with an error on Windows; the next refresh sees it gone.
      watcher.on('error', () => {
        stopWatching(state);
        void refresh(suiteId, state);
      });
      watcher.unref?.();
      state.watcher = watcher;
    } catch {
      // The folder went away between the check and the watch.
    }
  }

  return {
    /** The dashboard's state, built from the cache or building. Starts watching it, since its page is open. */
    async get(suiteId: string, folder: string): Promise<DashboardInfo> {
      const state = stateOf(suiteId, folder);
      // A cached or quick build answers at once; a slow one answers `building` and emits when it's done.
      await Promise.race([refresh(suiteId, state), new Promise((resolve) => setTimeout(resolve, 2_000).unref?.())]);
      watchFolder(suiteId, state);
      return info(suiteId, state);
    },
    /** The last good build's script. */
    async bundle(suiteId: string, folder: string): Promise<{ buildId: string; script: string }> {
      const state = stateOf(suiteId, folder);
      await refresh(suiteId, state);
      watchFolder(suiteId, state);
      if (!state.exists) throw new Error('This suite has no dashboard.');
      if (!state.good) throw new Error(`The dashboard hasn't built yet: ${state.latest?.problems.map((problem) => problem.message).join(' ') || 'it is building.'}`);
      return { buildId: state.good.hash, script: readFileSync(join(dir(suiteId), state.good.hash, 'bundle.js'), 'utf8') };
    },
    /** Checks the files again, for a dashboard in use (after an edit job or an undo, or when the suites change). */
    async refresh(suiteId: string, folder?: string): Promise<void> {
      const state = states.get(suiteId);
      if (!state) return;
      if (folder) state.folder = folder;
      await refresh(suiteId, state);
      watchFolder(suiteId, state);
    },
    /** Sends the current info again (an edit job changed). */
    emitInfo(suiteId: string): void {
      const state = states.get(suiteId);
      if (state) emit(info(suiteId, state));
    },
    inUse: () => [...states.keys()],
    async closeAll(): Promise<void> {
      for (const state of states.values()) stopWatching(state);
      await Promise.allSettled([...states.values()].map((state) => state.building));
      stopCompiler();
    },
  };
}

export type Builds = ReturnType<typeof createBuilds>;

function writeFileAtomic(file: string, text: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text, 'utf8');
  renameSync(temp, file);
}
