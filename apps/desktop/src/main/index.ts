// First: it fixes the environment (the update-test build, the update self-test) before any other module reads it.
import { mayRegisterProtocol, updateSelfTest } from './launch-env';
import type { AppSettingsChange, AppSettingsRequest, SuiteDesktopRequest, SuiteId, SuiteShortcuts, SuiteSummary } from '@halfdesk/types';
import { app, nativeTheme } from 'electron';
import { createSettingsStore, registersDefaultLogin, startsAtLogin } from './app-settings';
import { createBackground, type Background } from './background';
import { dashboardHandlers, registerDashboardScheme, startDashboards } from './dashboard';
import { DEEP_LINK_SCHEME, deepLinkFromArgv, parseDeepLink, type DeepLink } from './deep-link';
import { takeDownloadedSuite } from './downloaded-as';
import { fileHandlers, suitesDir } from './files';
import { createTransfer } from './transfer';
import { createIconImages } from './icon-render';
import { appUserModelId, isTestInstance } from './identity';
import { forwardHandlers, registerApi } from './ipc';
import { installAppImageEntry } from './linux-desktop';
import { autostartFile, followProgram, HIDDEN_ARG, launchTarget, setStartAtLogin, startsHidden } from './login';
import { offerMoveToApplications } from './mac-move';
import { setAppMenu } from './menu';
import { openSignInUrl } from './open-url';
import { createOrchestrator } from './orchestrator';
import { createShortcuts, windowsCommandLine } from './shortcuts';
import { suiteFromArgv } from './suite-launch';
import { hasTray } from './tray-host';
import { runUpdateSelfTest } from './update-selftest';
import { createUpdater, type Updater } from './updater';
import { createWindows } from './windows';

let background: Background | null = null;
/** Set by the first quit request. Closing the window then quits instead of going to the tray. */
let quitting = false;

// Windows ties notifications to the installed Start-menu shortcut through this id (electron-builder's appId). A
// development run keeps Electron's own, and a done-check instance (HALFDESK_TEST_INSTANCE=1) takes an id no shortcut
// carries, so a toast clicked after either exits can't launch the installed app on the user's real data (M6b).
const modelId = appUserModelId({ platform: process.platform, packaged: app.isPackaged, test: isTestInstance() });
if (modelId) app.setAppUserModelId(modelId);

// Development only: HALFDESK_THEME=light|dark overrides the theme chosen in Settings at start, to check both themes.
const env = process.env['HALFDESK_THEME'];
const devTheme = !app.isPackaged && (env === 'light' || env === 'dark') ? env : null;

// For checks against a fresh profile: HALFDESK_USER_DATA points the app at an empty data folder.
const userData = process.env['HALFDESK_USER_DATA'];
if (userData) app.setPath('userData', userData);

// Suite dashboards load from the dashboard: scheme (M5). Schemes must be registered before the app is ready.
registerDashboardScheme();

// Linux: each session downloads a spellcheck dictionary from Google at start, although no window spellchecks
// (`spellcheck: false`) and even with the session's spellchecker turned off. With no languages there's none to download.
if (process.platform === 'linux') app.on('session-created', (created) => created.setSpellCheckerLanguages([]));

// M6e: a suite's shortcuts and icons, and the app's windows (the main one, and one per suite opened on its own).
const shortcuts = createShortcuts({ dataDir: app.getPath('userData') });
const suiteLook = async (suiteId: SuiteId) => {
  const suites = await orchestrator.request('suites.list', {});
  const suite = suites.find((item) => item.id === suiteId);
  return suite ? { name: suite.name, icon: await shortcuts.icon(suite) } : null;
};
const windows = createWindows({ look: suiteLook, known: shortcuts.known, relaunchCommand: windowsCommandLine, linuxAppId: shortcuts.linuxAppId });
/** Only a successful list that lacks the suite counts: a failed request never deletes its shortcuts. */
const suiteGone = async (suiteId: SuiteId) => !(await orchestrator.request('suites.list', {})).some((suite) => suite.id === suiteId);
const createSuiteShortcuts = async (suiteId: SuiteId) => shortcuts.create(await orchestrator.request('suites.get', { suiteId }));
/** Linux: start at login and the suites' shortcuts keep starting this copy after its path changed (an AppImage's does). */
const followPath = (program: string) => {
  if (process.platform === 'linux' && app.isPackaged) followProgram([autostartFile(), ...shortcuts.files()], program);
};
/** The chat's way in (M6e): the orchestrator asks with `suites.desktop`, and gets the outcome back to tell the user. */
const answerDesktop = async ({ requestId, suiteId, action }: SuiteDesktopRequest) => {
  let answer: { error: string | null; shortcuts: SuiteShortcuts | null };
  try {
    if (action === 'window') windows.showSuite(suiteId);
    answer = { error: null, shortcuts: action === 'shortcut' ? await createSuiteShortcuts(suiteId) : null };
  } catch (error) {
    answer = { error: (error as Error).message, shortcuts: null };
  }
  await orchestrator.request('system.desktopDone', { requestId, ...answer }).catch(() => {});
};
/** The AI Suites list's icons, from the suites as main last heard them (before any window does). */
const iconImages = createIconImages();
let latestSuites: readonly SuiteSummary[] | null = null;
const suiteIcons = async () => iconImages(latestSuites ?? (await orchestrator.request('suites.list', {})));
/** On every `suites.changed`, and once each time the orchestrator starts (a `suite.yaml` renamed by hand meanwhile). */
const followSuites = (suites: readonly SuiteSummary[]) => {
  latestSuites = suites;
  windows.onSuites(suites);
  shortcuts.sync(suites, suiteGone).catch((error: unknown) => console.warn(`[main] Keeping shortcuts in sync failed: ${(error as Error).message}`));
};

// Main's own listeners (the tray, notifications) hear every event; the windows get them only while they exist.
const orchestrator = createOrchestrator(
  (status) => {
    background?.onStatus(status);
    windows.broadcast({ name: 'orchestrator.status', payload: status });
    if (status.state === 'running') orchestrator.request('suites.list', {}).then(followSuites, () => {});
  },
  (event) => {
    background?.onEvent(event);
    if (event.name === 'mcp.openUrl') openSignInUrl(event.payload.url);
    if (event.name === 'suites.changed') followSuites(event.payload);
    if (event.name === 'suites.desktop') void answerDesktop(event.payload);
    if (event.name === 'files.ask') void transfer.answer(event.payload);
    if (event.name === 'app.updateRequest') void updater?.answer(event.payload);
    if (event.name === 'app.settingsRequest') void answerSettings?.(event.payload);
    windows.broadcast(event);
  },
);
// Files from outside a suite: the Open and Save dialogs, for a dashboard (through the host) and the chat (`files.ask`).
const transfer = createTransfer(windows.focused, (method, params) => orchestrator.request(method, params as never));
// M8: Halfdesk's own updates (made once the settings are read). The UI calls main; the chat asks through the
// orchestrator (`app.updateRequest`).
let updater: Updater | null = null;
/** The chat's way to the app's own settings (`app.settingsRequest`), set once the settings are read. */
let answerSettings: ((request: AppSettingsRequest) => Promise<void>) | null = null;

// M8: a `halfdesk://suite/<slug>` link (from the website) shows the main window on that suite's marketplace page. M8b:
// a `halfdesk://dev?folder=` link (from `halfdesk open`) asks the user whether to open that folder in developer
// mode. A window that is still loading gets it once its page is up. Nothing installs, imports or watches from a link.
let pendingLink: DeepLink | null = null;
const whenLoaded = (send: () => void) => {
  const main = windows.all()[0];
  if (main?.webContents.isLoading()) main.webContents.once('did-finish-load', () => setTimeout(send, 1_000));
  else send();
};
const openLink = (link: DeepLink) => {
  windows.showMain();
  whenLoaded(() =>
    windows.broadcast(link.kind === 'market' ? { name: 'market.open', payload: { slug: link.slug } } : { name: 'dev.open', payload: { folder: link.folder } }),
  );
};
// macOS sends links as `open-url`, from the first launch on, so it listens before the app is ready.
app.on('open-url', (event, url) => {
  event.preventDefault();
  const link = parseDeepLink(url);
  if (link && app.isReady()) openLink(link);
  else if (link) pendingLink = link;
});

// Quit and the update's restart both wait for the orchestrator to stop, so it never outlives the app.
let orchestratorStopped = false;

// One instance only: a second launch opens the first one's window instead of starting a second orchestrator. A second
// launch with --hidden (start at login while it already runs) changes nothing; one with --suite=<id> (a suite's
// shortcut) opens that suite's own window.
if (updateSelfTest) {
  // CI's update self-test: check and download from a local feed, print the result and exit. Nothing else starts.
  void app.whenReady().then(runUpdateSelfTest);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const settings = createSettingsStore(app.getPath('userData'));
  updater = createUpdater({
    request: (method, params) => orchestrator.request(method, params as never),
    broadcast: (event) => windows.broadcast(event),
    settings,
    // "Restart to update": the orchestrator stops first, then the quit goes through.
    prepareQuit: async () => {
      quitting = true;
      await orchestrator.stop();
      orchestratorStopped = true;
    },
    cancelQuit: () => {
      quitting = false;
      orchestratorStopped = false;
      void orchestrator.start();
    },
    appImageMoved: followPath,
  });
  const updates = updater;
  // Before any window exists: a window reads its colours as it's made, and follows `nativeTheme` after that. The theme
  // is app-wide, so every window and dashboard (through prefers-color-scheme) follows it.
  nativeTheme.themeSource = devTheme ?? settings.get().theme;

  app.on('second-instance', (_event, argv) => {
    const link = deepLinkFromArgv(argv);
    const suiteId = suiteFromArgv(argv);
    if (link) openLink(link);
    else if (suiteId) windows.showSuite(suiteId);
    else if (!argv.includes(HIDDEN_ARG)) windows.showMain();
  });

  const appSettings = async () => ({ startAtLogin: startsAtLogin(settings.get()), theme: settings.get().theme, tray: await hasTray() });
  // The only path that changes start at login: the user's own switch, or a chat turn they typed and confirmed. Either
  // one is their choice, saved as such, so the default never turns it back on.
  const changeSettings = async ({ startAtLogin, theme }: AppSettingsChange) => {
    if (startAtLogin !== undefined) {
      await setStartAtLogin(startAtLogin);
      settings.update({ startAtLogin });
    }
    // Saved first, so a failed write leaves the theme as it was.
    if (theme !== undefined) {
      settings.update({ theme });
      nativeTheme.themeSource = theme;
    }
    return appSettings();
  };
  answerSettings = async ({ requestId, change }) => {
    let answer: { error: string | null; settings: Awaited<ReturnType<typeof appSettings>> | null };
    try {
      answer = { error: null, settings: change ? await changeSettings(change) : await appSettings() };
    } catch (error) {
      answer = { error: (error as Error).message, settings: null };
    }
    await orchestrator.request('system.settingsDone', { requestId, ...answer }).catch(() => {});
  };

  void app.whenReady().then(async () => {
    // Once ready: Electron sets its default menu then, unless one is set already (null counts as none).
    setAppMenu({ showShortcuts: () => windows.showMain(undefined, 'shortcuts'), showSettings: () => windows.showMain(undefined, 'settings') });
    // macOS, first start from the disk image: offer to move to Applications before anything starts. Moving quits and
    // opens Halfdesk again from there.
    if (await offerMoveToApplications(settings, startsHidden(process.argv))) return;
    // An AppImage writes its desktop entry before its first window, so a dock that reads new entries matches the window
    // to it from the start (a fresh account has no applications folder yet). Never longer than a moment.
    const appImageEntry = mayRegisterProtocol() && process.platform === 'linux' ? installAppImageEntry() : Promise.resolve();
    await Promise.race([appImageEntry.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1_500))]);
    background = createBackground({
      request: orchestrator.request,
      isWindowActive: windows.isActive,
      showWindow: windows.showMain,
      quit: () => app.quit(),
    });
    startDashboards((method, params) => orchestrator.request(method, params as never));
    registerApi(
      {
        'orchestrator.status': () => orchestrator.getStatus(),
        'orchestrator.restart': () => orchestrator.restart(),
        'app.settings': () => appSettings(),
        'app.setSettings': (change) => changeSettings(change),
        'app.about': () => ({
          version: app.getVersion(),
          commit: __HALFDESK_COMMIT__ || null,
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          node: process.versions.node,
          platform: process.platform,
          arch: process.arch,
          osVersion: process.getSystemVersion(),
          suitesFolder: suitesDir(),
        }),
        'app.quit': () => {
          app.quit();
          return {};
        },
        'app.suiteIcons': () => suiteIcons(),
        'app.createShortcut': ({ suiteId }) => createSuiteShortcuts(suiteId),
        'app.openSuiteWindow': ({ suiteId }) => {
          windows.showSuite(suiteId);
          return {};
        },
        'app.openMainWindow': ({ suiteId, page }) => {
          windows.showMain(suiteId, page);
          return {};
        },
        ...updates.handlers,
        ...fileHandlers(windows.focused),
        ...transfer.handlers,
        ...dashboardHandlers(),
        ...forwardHandlers((method, params) => orchestrator.request(method, params as never)),
      },
      windows.isTrusted,
    );
    // A suite's shortcut starts Halfdesk with only that suite's window; the main window stays in the tray. A desktop
    // with no tray (plain GNOME) would leave a start at login with nothing on screen, so it opens the window.
    const launchSuite = suiteFromArgv(process.argv);
    if (launchSuite) windows.showSuite(launchSuite);
    else if (!startsHidden(process.argv)) windows.showMain();
    else void hasTray().then((shown) => !shown && windows.all().length === 0 && windows.showMain());
    void orchestrator.start();
    updates.start();
    // An AppImage updated by an older version, or moved by hand, since the last start.
    followPath(launchTarget());

    // Halfdesk starts with the computer unless the user turned that off (the user's answer, 2026-12-04): the first
    // start registers it once, on a new install or over an older one where they never chose. `setStartAtLogin` leaves
    // the OS alone in a development run or a test instance (the update-test build and self-test included).
    if (registersDefaultLogin(settings.get())) {
      void setStartAtLogin(true)
        .then(() => settings.update({ startAtLoginDefaulted: true }))
        .catch((error: unknown) => console.warn(`[main] Registering start at login failed: ${(error as Error).message}`));
    }

    // Windows and Linux register `halfdesk://` at run time (macOS through Info.plist); a test instance and the
    // update-test build never do. `--` ends the switches, so a link can't pass any to Chromium.
    // An AppImage first writes its own desktop entry, which the link registration and the dock's icon both need.
    if (mayRegisterProtocol() && process.platform === 'win32') app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, ['--']);
    else if (mayRegisterProtocol() && process.platform === 'linux') {
      void appImageEntry
        .catch((error: unknown) => console.warn(`[main] Writing the AppImage's desktop entry failed: ${(error as Error).message}`))
        .finally(() => app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME));
    }
    const link = pendingLink ?? deepLinkFromArgv(process.argv);
    pendingLink = null;
    if (link) openLink(link);
    else if (!launchSuite && !startsHidden(process.argv)) {
      // The first start of a new download that was made for a suite (halfdesk.io/add/<slug>).
      const slug = takeDownloadedSuite({ platform: process.platform, program: launchTarget(), firstStart: settings.firstStart });
      if (slug) whenLoaded(() => windows.broadcast({ name: 'market.open', payload: { slug, fromDownload: true } }));
    }

    app.on('activate', () => {
      if (windows.all().length === 0) windows.showMain();
    });
  });

  // Closing the window keeps Halfdesk running (M6), with the orchestrator, on every desktop: in the tray, or in the
  // background where there's none (plain GNOME), reached again from the app menu. The listener must stay: with none,
  // Electron quits. The first close says so once, and where to find it.
  app.on('window-all-closed', () => {
    if (quitting || settings.get().trayNoticeShown) return;
    void hasTray().then((tray) => {
      background?.showTrayNotice(tray);
      try {
        settings.update({ trayNoticeShown: true });
      } catch (error) {
        console.warn(`[main] Saving app settings failed: ${(error as Error).message}`);
      }
    });
  });

  // Quit comes from the tray menu, Ctrl+Q or the UI.
  app.on('before-quit', (event) => {
    if (orchestratorStopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    background?.dispose();
    void orchestrator.stop().finally(() => {
      orchestratorStopped = true;
      app.quit();
    });
  });
}
