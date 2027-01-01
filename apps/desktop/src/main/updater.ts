import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppApi, AppEvent, Handlers, OrchestratorApi, RestartCheck, UpdateRequest, UpdateSettings, UpdateStatus } from '@halfdesk/types';
import { app, session, shell } from 'electron';
import { autoUpdater, type AppUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import type { SettingsStore } from './app-settings';
import { build, serverUrl } from './launch-env';
import { launchArgs } from './login';
import {
  CHECK_EVERY_MS,
  checkWouldInterrupt,
  downloadKind,
  errorText,
  feedFile,
  feedOffersNothing,
  feedUrl,
  FIRST_CHECK_MS,
  initialStatus,
  installErrorText,
  needsManualDownload,
  nextStatus,
  readFeed,
  unsupportedReason,
  type UpdaterEvent,
} from './update-rules';

/**
 * M8: Halfdesk's own updates, on electron-updater against the server's feed (electron-builder's layout, one folder
 * per channel). Checks are on by default, 30 s after start and then every 4 hours. Nothing downloads until the user
 * clicks Download; the download runs in the background; "Restart to update" stops the orchestrator first and then
 * installs (the user's answer, 2026-11-30). The UI calls main; the chat asks through the orchestrator.
 */

/** The quick check waits this long for the feed before handing over to the full check. */
const QUICK_CHECK_MS = 10_000;

type UpdaterMethod = 'app.updates' | 'app.updatesCheck' | 'app.updatesDownload' | 'app.updatesInstall' | 'app.updatesSetSettings';

export interface Updater {
  handlers: Pick<Handlers<AppApi>, UpdaterMethod>;
  /** Answers the chat's `app.updateRequest` with `system.updateDone`. */
  answer(request: UpdateRequest): Promise<void>;
  /** Starts the automatic checks once the app is ready. */
  start(): void;
}

export interface UpdaterDeps {
  request: <M extends keyof OrchestratorApi>(method: M, params: unknown) => Promise<unknown>;
  broadcast: (event: AppEvent) => void;
  settings: SettingsStore;
  /**
   * Stops the orchestrator and lets the next quit through. The NSIS installer ends every process with the app's exe
   * name, the orchestrator's utility process included, so it must be gone first.
   */
  prepareQuit: () => Promise<void>;
  /** The installer couldn't start after `prepareQuit`: carry on as before. */
  cancelQuit: () => void;
  /**
   * Linux: the update put the new AppImage at another path (its file name holds the version). Called before the app
   * quits, or as it does, so it must finish at once.
   */
  appImageMoved: (path: string) => void;
}

/** Linux: how this copy was installed. Only an AppImage and the deb update themselves. */
function linuxPackage(): 'appimage' | 'deb' | null {
  if (process.platform !== 'linux') return null;
  if (process.env['APPIMAGE']) return 'appimage';
  try {
    return readFileSync(join(process.resourcesPath, 'package-type'), 'utf8').trim() === 'deb' ? 'deb' : null;
  } catch {
    return null;
  }
}

/**
 * Update requests carry only the app's version, the system and (in the feed's path) the channel. electron-updater
 * adds `x-user-staging-id` (a random id kept on this machine, for staged rollouts) to every request; it's removed
 * here, as are cookies. The rollout still works: the id is compared with the feed's percentage on this machine.
 */
const userAgent = () => `Halfdesk/${app.getVersion()} (${process.platform})`;

/** The same partition and options electron-updater opens (`getNetSession`), so this is the session it uses. */
const updatesSession = () => session.fromPartition('electron-updater', { cache: false });

function keepRequestsPrivate(): void {
  const updates = updatesSession();
  const agent = userAgent();
  updates.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(details.requestHeaders)) {
      const lower = name.toLowerCase();
      if (lower === 'x-user-staging-id' || lower === 'cookie' || lower === 'user-agent') continue;
      headers[name] = value;
    }
    headers['User-Agent'] = agent;
    callback({ requestHeaders: headers });
  });
}

/** electron-updater, set up for this app: no automatic download, private requests, the feed for this channel. */
export function prepareUpdater(feed: string): AppUpdater {
  const updater = autoUpdater;
  updater.autoDownload = false;
  // A download the user chose also installs when they quit Halfdesk (silently, once the orchestrator has stopped),
  // not only on "Restart to update". Not the .deb: it installs as root, so quitting would ask for the password with no
  // word on why. The self-test turns it off.
  updater.autoInstallOnAppQuit = linuxPackage() !== 'deb';
  updater.allowDowngrade = false;
  // A development run with a server override checks against it (it never installs).
  updater.forceDevUpdateConfig = !app.isPackaged;
  updater.logger = {
    info: (message?: unknown) => console.log(`[updater] ${String(message)}`),
    warn: (message?: unknown) => console.warn(`[updater] ${String(message)}`),
    error: (message?: unknown) => console.error(`[updater] ${String(message)}`),
    debug: () => {},
  };
  keepRequestsPrivate();
  updater.setFeedURL(feedConfig(feed));
  return updater;
}

/**
 * The server's feed answers one byte range with 206 but several with the whole file (200), so a differential download
 * asks for one range at a time.
 */
function feedConfig(url: string) {
  return { provider: 'generic' as const, url, useMultipleRangeRequest: false };
}

export function createUpdater(deps: UpdaterDeps): Updater {
  const server = serverUrl();
  const linux = linuxPackage();
  const manual = needsManualDownload(process.platform, build.macSigned);
  const unsupported = unsupportedReason({
    server,
    packaged: app.isPackaged,
    devOverride: !app.isPackaged && !!server,
    platform: process.platform,
    linuxUpdatable: linux !== null,
  });
  let status = initialStatus(app.getVersion(), deps.settings.get().updates, unsupported);
  let updater: AppUpdater | null = null;
  let checking: Promise<UpdateStatus> | null = null;
  /** Linux, from "Restart to update" to the quit: an error then is the install's, and the download stays ready. */
  let installing = false;
  let firstTimer: ReturnType<typeof setTimeout> | undefined;
  let everyTimer: ReturnType<typeof setInterval> | undefined;

  const feed = () => feedUrl(server!, status.settings.channel);

  function set(next: UpdateStatus): UpdateStatus {
    if (next === status) return status;
    status = next;
    deps.broadcast({ name: 'app.updates', payload: status });
    return status;
  }
  const apply = (event: UpdaterEvent) => set(nextStatus(status, event, Date.now()));

  /** Made on first use, so a build that can't update never loads it. */
  function get(): AppUpdater {
    if (updater) return updater;
    const made = prepareUpdater(feed());
    made.on('checking-for-update', () => apply({ type: 'checking' }));
    made.on('update-available', (info: UpdateInfo) =>
      apply({ type: 'available', update: readFeed(info, { feed: feed(), kind: downloadKind(process.platform, manual, linux), manual, arch: process.arch }) }),
    );
    made.on('update-not-available', () => apply({ type: 'none' }));
    made.on('download-progress', (progress: ProgressInfo) => {
      // Only whole percents reach the windows.
      if (status.phase !== 'downloading' || Math.floor(progress.percent) !== status.percent) apply({ type: 'progress', percent: progress.percent });
    });
    made.on('update-downloaded', () => apply({ type: 'downloaded' }));
    made.on('appimage-filename-updated', deps.appImageMoved);
    made.on('error', (error: Error) =>
      apply(installing ? { type: 'installFailed', message: installErrorText(error) } : { type: 'error', message: errorText(error) }),
    );
    updater = made;
    return made;
  }

  /**
   * The quick check reads the feed file twice at once, with Node's own HTTP (as curl does) and with Electron's network
   * in the updater's private session, and takes the first answer: on the test Mac the first check after a launch still
   * took 13–17 s although the feed answered within 2 s, and later ones about 1 s, so neither stack is trusted to be the
   * quick one. Only when the feed offers something newer, or both reads fail, does electron-updater's full check run
   * (the staged rollout, the download's details, the errors). Same privacy as the updater's own requests: the version
   * and system in the User-Agent, no id, no cookie. The log says which read answered, and how fast.
   */
  async function quickCheckSaysNone(): Promise<boolean> {
    const url = new URL(feedFile(process.platform, process.arch), feed()).toString();
    const stop = new AbortController();
    const init: RequestInit = {
      headers: { 'User-Agent': userAgent(), 'Cache-Control': 'no-cache' },
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(QUICK_CHECK_MS)]),
    };
    const started = Date.now();
    const read = async (via: string, get: (input: string, options: RequestInit) => Promise<Response>) => {
      const response = await get(url, init);
      if (!response.ok) throw new Error(`${via}: HTTP ${response.status}`);
      const none = feedOffersNothing((await response.text()).slice(0, 200_000), app.getVersion());
      if (none === null) throw new Error(`${via}: the feed names no version`);
      return { none, via };
    };
    try {
      const { none, via } = await Promise.any([
        read('Node', (input, options) => fetch(input, options)),
        read('Electron', (input, options) => updatesSession().fetch(input, options)),
      ]);
      console.log(`[updater] Quick check answered by ${via} in ${Date.now() - started} ms: ${none ? 'up to date' : 'a newer version is listed'}.`);
      return none;
    } catch (error) {
      const reasons = error instanceof AggregateError ? error.errors.map((each: unknown) => (each as Error).message).join('; ') : (error as Error).message;
      console.warn(`[updater] Quick check failed after ${Date.now() - started} ms (${reasons}); the full check runs.`);
      return false;
    } finally {
      stop.abort();
    }
  }

  function check(): Promise<UpdateStatus> {
    if (checking) return checking;
    if (unsupported || checkWouldInterrupt(status)) return Promise.resolve(status);
    checking = (async () => {
      apply({ type: 'checking' });
      if (await quickCheckSaysNone()) return apply({ type: 'none' });
      await get().checkForUpdates();
      return status;
    })()
      .catch((error: unknown) => apply({ type: 'error', message: errorText(error) }))
      .finally(() => {
        checking = null;
      });
    return checking;
  }

  function download(): UpdateStatus {
    if (unsupported) throw new Error(unsupported);
    if (status.phase === 'downloading' || status.phase === 'ready') return status;
    if (!status.version || (status.phase !== 'available' && status.phase !== 'error')) throw new Error("There's no update to download. Check for updates first.");
    if (status.manualUrl) {
      // macOS without a Developer ID: the browser downloads the new .dmg.
      void shell.openExternal(status.manualUrl);
      return status;
    }
    if (manual) throw new Error("This Mac can't install the update itself, and the update server gave no download link.");
    if (!app.isPackaged) throw new Error('A development run checks for updates but doesn’t download them.');
    get()
      .downloadUpdate()
      .catch((error: unknown) => apply({ type: 'error', message: errorText(error) }));
    return apply({ type: 'progress', percent: 0 });
  }

  async function restartCheck(): Promise<RestartCheck> {
    // With the orchestrator down, nothing runs that a restart would interrupt.
    return ((await deps.request('updates.restartCheck', {}).catch(() => null)) as RestartCheck | null) ?? { runs: 0, imports: 0 };
  }

  /** Throws when there's nothing to install, before anything stops. */
  function checkInstallable(): void {
    if (status.phase !== 'ready') throw new Error('No update is downloaded yet.');
    if (!app.isPackaged) throw new Error('A development run doesn’t install updates.');
  }

  async function install(): Promise<void> {
    const made = get();
    await deps.prepareQuit();
    // A failure to start the installer comes back as an error event, and the app keeps running.
    installing = linux !== null;
    const failed = () => {
      installing = false;
      deps.cancelQuit();
    };
    made.once('error', failed);
    // electron-updater starts the new AppImage with this environment and no arguments.
    if (launchArgs().length > 0) process.env['APPIMAGE_EXTRACT_AND_RUN'] = '1';
    made.quitAndInstall(true, true);
    setTimeout(() => {
      installing = false;
      made.off('error', failed);
    }, 10_000);
  }

  function schedule(): void {
    clearTimeout(firstTimer);
    clearInterval(everyTimer);
    if (unsupported || !status.settings.autoCheck) return;
    // A found update stays found: the next check waits until it's dealt with.
    const auto = () => {
      if (status.phase !== 'available') void check();
    };
    firstTimer = setTimeout(() => {
      auto();
      everyTimer = setInterval(auto, CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
  }

  function setSettings(patch: Partial<UpdateSettings>): UpdateStatus {
    const settings = { ...status.settings, ...patch };
    deps.settings.update({ updates: settings });
    const channelChanged = settings.channel !== status.settings.channel;
    let next: UpdateStatus = { ...status, settings };
    if (channelChanged && !unsupported) {
      updater?.setFeedURL(feedConfig(feedUrl(server!, settings.channel)));
      // What the other channel offered no longer applies; a download under way or ready stays.
      if (status.phase !== 'downloading' && status.phase !== 'ready') {
        next = { ...next, phase: 'idle', version: null, notes: null, bytes: null, manualUrl: null, percent: null, message: null };
      }
    }
    set(next);
    if (patch.autoCheck !== undefined || channelChanged) schedule();
    if (channelChanged && settings.autoCheck) void check();
    return status;
  }

  async function act(request: UpdateRequest): Promise<UpdateStatus> {
    switch (request.action) {
      case 'status':
        return status;
      case 'check':
        return check();
      case 'download':
        return download();
      case 'settings':
        return setSettings(request.settings ?? {});
      case 'install':
        // The chat asked the user to confirm, naming what runs, so this doesn't ask again.
        checkInstallable();
        return status;
    }
  }

  return {
    handlers: {
      'app.updates': () => status,
      'app.updatesCheck': () => check(),
      'app.updatesDownload': () => download(),
      'app.updatesInstall': async ({ force }) => {
        checkInstallable();
        if (!force) {
          const busy = await restartCheck();
          if (busy.runs + busy.imports > 0) return { busy };
        }
        // After the answer reaches the window.
        setTimeout(() => void install(), 50);
        return { busy: null };
      },
      'app.updatesSetSettings': (patch) => setSettings(patch),
    },
    async answer(request) {
      let error: string | null = null;
      let answer: UpdateStatus | null = null;
      try {
        answer = await act(request);
      } catch (cause) {
        error = (cause as Error).message;
      }
      // The chat hears back before the orchestrator stops for an install.
      await deps.request('system.updateDone', { requestId: request.requestId, error, status: answer }).catch(() => {});
      if (request.action === 'install' && !error) await install();
    },
    start() {
      if (!unsupported) get();
      schedule();
    },
  };
}
