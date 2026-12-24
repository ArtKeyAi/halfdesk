import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { detectSource } from '@halfdesk/importer';
import { summarize } from '@halfdesk/host';
import type { DashboardInfo, DevStatus, RunInfo } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import type { PullOutcome } from '../imports';
import type { SuiteInternals } from '../suites';
import { writeJsonAtomic } from '../runs/files';
import { appLogPath, type DevLogs } from './log';
import { watchSource } from './watch';

/**
 * M8b: developer mode. For a suite imported from a folder on this computer, the app watches that folder and pulls
 * each save in (`pullIn`: the update job, no agent; a save that needs the user's click waits in the import review),
 * and writes the developer log into the developer's project. It's kept on in `<data>/suites/<id>/dev.json` until
 * turned off, so it comes back on at the next start. Pulls of a suite go one at a time; saves made meanwhile, or while
 * a run is going or an update waits in the review, are pulled in together once it ends. The status and the log say what
 * they wait for.
 */

export type DevMethods = 'dev.status' | 'dev.start' | 'dev.stop' | 'dev.log' | 'dev.show' | 'dev.frameLog' | 'dev.openFolder';

const ONLY_YOU = "Only you turn on developer mode: a dashboard or a dashboard's message can't.";
const NOT_A_FOLDER = 'Developer mode needs a suite imported from a folder on this computer.';
/** A build that ends this soon after a pull applied counts as that save's reload. */
const RELOAD_WINDOW_MS = 60_000;
/** How soon a pull that found another one still on its way tries again (that one ends without telling anyone). */
const RETRY_MS = 1_000;
/** How soon a pull that found a run just ending tries again. */
const WIND_DOWN_MS = 100;

interface Watching {
  suiteId: string;
  close: () => void;
  pulling: boolean;
  /** Saved paths not pulled in yet. */
  saved: Set<string>;
  /** Saves arrived during a pull, or the pull was blocked: pull again once that ends. */
  again: boolean;
  blocked: 'run' | 'open' | null;
  waiting: DevStatus['waiting'];
  /** The run its saves wait for (`blocked` is 'run'), and why. */
  held: DevStatus['held'];
  /** The last applied pull, for the build that follows it. */
  applied: { at: number; files: string[] } | null;
  /** A build that ended during the pull, logged once the pull is. */
  after: (() => void) | null;
}

const devFile = (dataDir: string, suiteId: string) => join(dataDir, 'suites', suiteId, 'dev.json');
const sameFolder = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

const isGoing = (run: Pick<RunInfo, 'status'>) => run.status === 'running' || run.status === 'waiting';

/** Why a run holds the saves back. */
function whyHeld(run: RunInfo): string {
  if (run.gates.some((gate) => gate.state === 'pending') || run.requests.length > 0) return `Run ${run.number} waits for your approval`;
  return run.status === 'waiting' ? `Run ${run.number} waits for you` : `Run ${run.number} is still going`;
}

export function createDevMode({
  context,
  suites,
  pullIn,
  logs,
}: {
  context: ServiceContext;
  suites: SuiteInternals;
  pullIn: (suiteId: string) => Promise<PullOutcome>;
  logs: DevLogs;
}) {
  const { dataDir, suitesDir } = context;
  const watching = new Map<string, Watching>();
  /** Imports started from a `halfdesk://dev` link: developer mode goes on once each is accepted. */
  const opening = new Set<string>();
  /** What was logged of each run so far: its status and each gate's state. */
  const runs = new Map<string, { status: string; gates: Map<string, string> }>();
  /** Each suite's dashboard as last seen: its build, its status, and when the build going now started. */
  const builds = new Map<string, { buildId: string | null | undefined; status: string | undefined; started: number | null }>();
  /** Pulls going now, which closing waits for: a merge or an apply is never cut off. */
  const inflight = new Set<Promise<void>>();
  let closed = false;

  function sourceOf(suiteId: string): string | null {
    const record = suites.entry(suiteId).source;
    return record?.sourceDir && !record.market ? record.sourceDir : null;
  }

  function status(suiteId: string): DevStatus {
    const folder = sourceOf(suiteId);
    const on = watching.get(suiteId);
    return {
      suiteId,
      available: folder !== null,
      on: on !== undefined,
      folder,
      logPath: folder ? appLogPath(folder, suitesDir) : null,
      waiting: on?.waiting ?? null,
      held: on?.held ?? null,
      pulling: on?.pulling ?? false,
    };
  }

  const changed = (suiteId: string) => {
    try {
      context.emit({ name: 'dev.changed', payload: status(suiteId) });
    } catch {
      // The suite was removed meanwhile.
    }
  };

  /** An update of the suite already waiting in the review: later saves wait for it. */
  async function readyUpdate(suiteId: string): Promise<DevStatus['waiting']> {
    const ready = (await context.call('imports.list', {})).find((info) => info.updateOf === suiteId && info.status === 'ready');
    return ready ? { importId: ready.id, reason: 'An update of this suite waits in the review' } : null;
  }

  /** The run a suite's saves wait for, in words: the one that waits for the user first. Null when none is going any more. */
  async function goingRun(suiteId: string): Promise<DevStatus['held']> {
    const going = (await context.call('runs.list', { suiteId })).filter(isGoing);
    const run = going.find((item) => item.status === 'waiting') ?? going[0];
    return run ? { runId: run.id, reason: whyHeld(run) } : null;
  }

  function pull(entry: Watching): void {
    if (entry.pulling || closed) return;
    const running = pullOnce(entry).finally(() => inflight.delete(running));
    inflight.add(running);
  }

  async function pullOnce(entry: Watching): Promise<void> {
    entry.pulling = true;
    entry.again = false;
    entry.blocked = null;
    const files = [...entry.saved].sort();
    entry.saved.clear();
    changed(entry.suiteId);
    let outcome: PullOutcome;
    try {
      outcome = await pullIn(entry.suiteId);
    } catch (error) {
      outcome = { kind: 'failed', error: (error as Error).message };
    }
    entry.pulling = false;
    if (watching.get(entry.suiteId) !== entry) return;
    switch (outcome.kind) {
      case 'busy':
        for (const file of files) entry.saved.add(file);
        entry.blocked = outcome.why;
        if (outcome.why === 'open') {
          entry.waiting = await readyUpdate(entry.suiteId).catch(() => null);
          // No update waits for a click: one is still on its way (a pull from before a quick off and on). Look again soon.
          if (!entry.waiting) setTimeout(() => unblock(entry.suiteId, 'open'), RETRY_MS).unref?.();
        } else {
          const before = entry.held?.runId;
          entry.held = await goingRun(entry.suiteId).catch(() => null);
          if (entry.held && files.length > 0 && entry.held.runId !== before) {
            logs.write(entry.suiteId, { type: 'pull', files, applied: false, waiting: entry.held.reason, run: entry.held.runId, error: null });
          }
          // It ended, but was still winding down, and its last event may be past: look again at once.
          if (!entry.held) setTimeout(() => unblock(entry.suiteId, 'run'), WIND_DOWN_MS).unref?.();
        }
        break;
      case 'applied':
        entry.waiting = null;
        entry.applied = { at: Date.now(), files: outcome.files.length > 0 ? outcome.files : files };
        // A clash keeps the app's version of the file, so the save of it didn't land: the coding agent must hear it.
        logs.write(entry.suiteId, {
          type: 'pull',
          files: entry.applied.files,
          applied: true,
          waiting: null,
          run: null,
          error:
            outcome.clashes.length > 0
              ? `Kept the app's own version of ${outcome.clashes.join(', ')}: ${outcome.clashes.length === 1 ? 'it' : 'they'} changed in the app too (a run or an edit there), so your save of ${outcome.clashes.length === 1 ? 'it' : 'them'} wasn't pulled in. Merge by hand, or undo the app's change in History, then save again.`
              : null,
        });
        break;
      case 'waiting':
        entry.waiting = { importId: outcome.importId, reason: outcome.reason };
        entry.blocked = 'open';
        logs.write(entry.suiteId, { type: 'pull', files, applied: false, waiting: outcome.reason, run: null, error: null });
        break;
      case 'failed':
        logs.write(entry.suiteId, { type: 'pull', files, applied: false, waiting: null, run: null, error: outcome.error });
        break;
      case 'unchanged':
        break;
    }
    const after = entry.after;
    entry.after = null;
    after?.();
    changed(entry.suiteId);
    if (entry.again && entry.blocked === null) pull(entry);
  }

  function queue(suiteId: string, files: string[]): void {
    const entry = watching.get(suiteId);
    if (!entry) return;
    for (const file of files) entry.saved.add(file);
    if (entry.pulling || entry.blocked) entry.again = true;
    else pull(entry);
  }

  /** The run saves wait for came to its gate, or went on: the status says so. */
  function sayHeld(run: RunInfo): void {
    const held = watching.get(run.suiteId)?.held;
    if (held?.runId !== run.id || held.reason === whyHeld(run)) return;
    held.reason = whyHeld(run);
    changed(run.suiteId);
  }

  /** What stopped a pull has ended: pull what was saved meanwhile. */
  function unblock(suiteId: string, why: 'run' | 'open'): void {
    const entry = watching.get(suiteId);
    if (!entry || entry.blocked !== why) return;
    entry.blocked = null;
    if (why === 'open') entry.waiting = null;
    else entry.held = null;
    if (entry.again || entry.saved.size > 0) pull(entry);
    else changed(suiteId);
  }

  function watch(suiteId: string): void {
    const folder = sourceOf(suiteId);
    if (!folder || watching.has(suiteId) || closed) return;
    const record = suites.entry(suiteId).source!;
    logs.open(suiteId, appLogPath(folder, suitesDir));
    const watcher = watchSource(
      folder,
      record.repoRoot ?? folder,
      (paths) => queue(suiteId, paths),
      () => {
        logs.write(suiteId, { type: 'error', where: 'host', message: `The source folder ${folder} is gone, so developer mode stopped watching it.`, stack: null, file: null, line: null });
        stop(suiteId, false);
      },
    );
    const entry: Watching = { suiteId, close: () => watcher?.close(), pulling: false, saved: new Set(), again: false, blocked: null, waiting: null, held: null, applied: null, after: null };
    watching.set(suiteId, entry);
    if (!watcher) logs.write(suiteId, { type: 'error', where: 'host', message: `Couldn't watch ${folder}: saves aren't pulled in.`, stack: null, file: null, line: null });
    // Saves made while it was off (or the app was closed) come in at once.
    pull(entry);
  }

  function stop(suiteId: string, forget: boolean): void {
    const entry = watching.get(suiteId);
    entry?.close();
    watching.delete(suiteId);
    logs.close(suiteId);
    if (forget) rmSync(devFile(dataDir, suiteId), { force: true });
    changed(suiteId);
  }

  /** Turns it on, or, when it's on already, pulls the folder in now. */
  function start(suiteId: string): DevStatus {
    if (!sourceOf(suiteId)) throw new Error(NOT_A_FOLDER);
    if (watching.has(suiteId)) {
      queue(suiteId, []);
      return status(suiteId);
    }
    writeJsonAtomic(devFile(dataDir, suiteId), { version: 1, on: true });
    watch(suiteId);
    changed(suiteId);
    return status(suiteId);
  }

  // ---- What the log hears from the rest of the app ------------------------------------------------------------

  function onRun(run: RunInfo): void {
    if (!logs.active(run.suiteId)) return;
    const seen = runs.get(run.id) ?? { status: '', gates: new Map<string, string>() };
    runs.set(run.id, seen);
    for (const gate of run.gates) {
      const state = gate.state === 'pending' ? 'waiting' : gate.state;
      if (seen.gates.get(gate.stepId) === state) continue;
      seen.gates.set(gate.stepId, state);
      const target = run.kind === 'action' && run.action ? `action:${run.action.name}` : gate.stepId;
      logs.write(run.suiteId, { type: 'gate', target, kind: gate.spec.kind, label: gate.spec.label ?? null, state, runId: run.id });
    }
    if (seen.status === run.status) return;
    seen.status = run.status;
    logs.write(run.suiteId, { type: 'run', runId: run.id, kind: run.kind, workflow: run.workflow ?? null, status: run.status, simulated: false });
    const ended = run.status !== 'running' && run.status !== 'waiting';
    if (ended && run.kind === 'action' && run.action) {
      const step = run.steps[0];
      logs.write(run.suiteId, (clean) => ({
        type: 'action',
        name: run.action!.name,
        inputs: summarize(clean(run.inputs)),
        ok: run.status === 'completed',
        exitCode: null,
        ms: Math.max(0, (run.endedAt ?? Date.now()) - run.startedAt),
        summary: step?.summary ? summarize(clean(step.summary)) : null,
        stderr: run.error ?? step?.error ?? null,
        records: 0,
      }));
    }
    if (ended) runs.delete(run.id);
  }

  /**
   * A build ended: after `building`, or with another build id (one from the cache never says `building`). A new build
   * id is a new frame, so it's a reload too.
   */
  function onBuild(info: DashboardInfo): void {
    const { suiteId } = info;
    const seen = builds.get(suiteId) ?? { buildId: undefined, status: undefined, started: null };
    builds.set(suiteId, seen);
    if (info.status === 'building') {
      seen.started ??= Date.now();
      seen.status = info.status;
      return;
    }
    const previous = seen.buildId;
    const newBuild = previous !== undefined && info.buildId !== previous;
    const ended = (seen.status === 'building' || newBuild) && (info.status === 'ready' || info.status === 'failed');
    const started = seen.started;
    Object.assign(seen, { buildId: info.buildId, status: info.status, started: null });
    if (!ended || !logs.active(suiteId)) return;
    const ms = started === null ? 0 : Date.now() - started;
    const entry = watching.get(suiteId);
    const write = () => {
      logs.write(suiteId, { type: 'build', ok: info.status === 'ready', ms, problems: info.problems, warnings: info.warnings });
      if (info.status !== 'ready' || info.buildId === null || info.buildId === previous) return;
      const applied = entry?.applied && Date.now() - entry.applied.at < RELOAD_WINDOW_MS ? entry.applied : null;
      // A first build seen with no save before it is the dashboard opening, not a reload.
      if (previous === undefined && !applied) return;
      if (entry) entry.applied = null;
      logs.write(suiteId, { type: 'reload', reason: 'save', files: applied?.files ?? [] });
    };
    // The dashboard rebuilds as soon as the pull writes its files: it's logged after the pull, with the pull's files.
    if (entry?.pulling) entry.after = write;
    else write();
  }

  const off = context.on((event) => {
    switch (event.name) {
      case 'runs.event':
        if (event.payload.event.type !== 'run') return;
        onRun(event.payload.event.run);
        if (isGoing(event.payload.event.run)) sayHeld(event.payload.event.run);
        else unblock(event.payload.suiteId, 'run');
        return;
      case 'dashboards.changed':
        onBuild(event.payload);
        return;
      case 'imports.changed': {
        const info = event.payload;
        if (info.status === 'accepted' && info.suiteId && opening.delete(info.id)) {
          try {
            start(info.suiteId);
          } catch (error) {
            console.error(`[orchestrator] Couldn't turn on developer mode: ${(error as Error).message}`);
          }
        }
        if (['failed', 'discarded', 'upToDate'].includes(info.status)) opening.delete(info.id);
        if (info.updateOf && ['accepted', 'discarded', 'failed', 'upToDate'].includes(info.status)) unblock(info.updateOf, 'open');
        return;
      }
      case 'suites.changed': {
        const ids = new Set(event.payload.map((suite) => suite.id));
        for (const suiteId of [...watching.keys()]) if (!ids.has(suiteId)) stop(suiteId, false);
        return;
      }
      default:
        return;
    }
  });

  // ---- The link ---------------------------------------------------------------------------------------------

  /** The installed suite imported from that folder, if any. */
  async function suiteFrom(folder: string): Promise<string | null> {
    const wanted = real(folder);
    for (const suite of await context.call('suites.list', {})) {
      const source = sourceOf(suite.id);
      if (source && sameFolder(real(source), wanted)) return suite.id;
    }
    return null;
  }

  const handlers: HandlerGroup<DevMethods> = {
    'dev.status': ({ suiteId }) => status(suiteId),
    'dev.start': ({ suiteId }, origin?: CallOrigin) => {
      if (origin?.by === 'dashboard' || origin?.fromDashboard) throw new Error(ONLY_YOU);
      return start(suiteId);
    },
    'dev.stop': ({ suiteId }) => {
      suites.entry(suiteId);
      stop(suiteId, true);
      return status(suiteId);
    },
    // The chat's way to the Developer panel: the app opens it on the suite's dashboard.
    'dev.show': ({ suiteId }) => {
      if (!watching.has(suiteId)) throw new Error(`Developer mode is off for this suite. ${sourceOf(suiteId) ? 'Turn it on first (dev_start).' : NOT_A_FOLDER}`);
      context.emit({ name: 'dev.show', payload: { suiteId } });
      return {};
    },
    'dev.log': ({ suiteId, types, tail }) => {
      const { logPath } = status(suiteId);
      return { path: logPath, entries: logs.read(suiteId, logPath, types, tail) };
    },
    'dev.frameLog': ({ suiteId, entry }) => {
      if (!logs.active(suiteId)) return {};
      if (entry.type === 'console') {
        logs.write(suiteId, (clean) => ({ type: 'console', level: entry.level, message: summarize(clean(entry.message)) }));
      } else if (entry.type === 'error') {
        logs.write(suiteId, { type: 'error', where: 'frame', message: entry.message, stack: entry.stack, file: null, line: null });
      } else {
        logs.write(suiteId, (clean) => ({ type: 'call', method: entry.method, params: summarize(clean(entry.params ?? {})), ok: entry.ok, result: entry.ok ? '{}' : null, error: entry.error, ms: entry.ms }));
      }
      return {};
    },
    async 'dev.openFolder'({ folder }, origin?: CallOrigin) {
      if (origin && origin.by !== 'host') throw new Error('Only the app opens a folder in developer mode, after you confirm it.');
      if (!isAbsolute(folder)) throw new Error(`${folder} isn't a full path.`);
      // `halfdesk open` in a project gives its top folder: the suite is in `suite/`, as the CLI finds it.
      const nested = join(folder, 'suite');
      const target = !existsSync(join(folder, 'suite.yaml')) && existsSync(join(nested, 'suite.yaml')) ? nested : folder;
      const installed = await suiteFrom(target);
      if (installed) {
        start(installed);
        return { suiteId: installed, import: null };
      }
      // Only a folder that holds a suite: a link never starts an agent's import.
      const detected = existsSync(target) ? await detectSource(target).catch(() => null) : null;
      if (!detected?.ok || detected.detection.kind !== 'suite') throw new Error(`${target} doesn't hold an AI Suite that loads (its suite.yaml), so it can't be opened in developer mode.`);
      const info = await context.call('imports.start', { source: { type: 'folder', path: target } });
      opening.add(info.id);
      return { suiteId: null, import: info };
    },
  };

  return {
    handlers,
    /** Turns developer mode back on for the suites that had it on. Call once the handlers exist. */
    resume(): void {
      const dir = join(dataDir, 'suites');
      if (!existsSync(dir)) return;
      for (const suiteId of readdirSync(dir)) {
        if (!existsSync(devFile(dataDir, suiteId))) continue;
        try {
          watch(suiteId);
        } catch {
          // A suite that's gone: its data folder goes with it.
        }
      }
    },
    /** Stops watching, then waits for the pulls going now (an import's own close stops what can stop). */
    async close(): Promise<void> {
      closed = true;
      off();
      for (const entry of watching.values()) entry.close();
      watching.clear();
      await Promise.allSettled([...inflight]);
    },
  };
}
