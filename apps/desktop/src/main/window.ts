import { join } from 'node:path';
import { app, BrowserWindow, nativeTheme } from 'electron';
import { linuxWindowIcon, onTaskbarThemeChange, windowsMark } from './app-icon';

/** Height of the integrated top bar. Must match the renderer's top bar (DESIGN.md). */
const TOP_BAR_HEIGHT = 44;

/** `bg-subtle` and `fg` from DESIGN.md, for the parts the OS draws. */
function chromeColors() {
  return nativeTheme.shouldUseDarkColors
    ? { background: '#0B0B0B', symbol: '#EDEDED' }
    : { background: '#F7F7F7', symbol: '#171717' };
}

/** `hash` opens the window on a place in the app, for example `suite=<id>` from the tray or a notification. */
export function createMainWindow(hash?: string): BrowserWindow {
  const window = createAppWindow({ ...(hash ? { hash } : {}) });
  // Windows: the taskbar button's mark is dark on a light taskbar and light on a dark one. Suite windows keep their own.
  if (process.platform === 'win32') {
    const dress = () => {
      if (!window.isDestroyed()) window.setIcon(windowsMark());
    };
    dress();
    window.on('closed', onTaskbarThemeChange(dress));
  }
  // Linux: executables have no icon, so without this the taskbar shows a generic one wherever no desktop entry matches.
  if (process.platform === 'linux') window.setIcon(linuxWindowIcon());
  return window;
}

/**
 * M6e: a suite's own window, the same page with `?suite=<id>`: it shows only that suite. Its title is the suite's name
 * (set by main), so the page's own title never replaces it. It shows once its page is ready and `ready` settles. On
 * Linux, `linuxAppId` makes it its own app in the dock (`asLinuxApp`).
 */
export function createSuiteWindow(suiteId: string, ready: Promise<unknown>, linuxAppId: string | null = null): BrowserWindow {
  const make = () => createAppWindow({ query: { suite: suiteId }, ready });
  const window = linuxAppId ? asLinuxApp(linuxAppId, make) : make();
  window.on('page-title-updated', (event) => event.preventDefault());
  return window;
}

/**
 * Linux docks group windows by WM_CLASS (X11) or app id (Wayland). Electron takes both when it makes a window: the
 * class from the app's name, the app id from CHROME_DESKTOP. So for that moment only, they're the desktop entry's id.
 */
function asLinuxApp(id: string, make: () => BrowserWindow): BrowserWindow {
  const name = app.getName();
  const desktop = process.env['CHROME_DESKTOP'];
  app.setName(id);
  process.env['CHROME_DESKTOP'] = `${id}.desktop`;
  try {
    return make();
  } finally {
    app.setName(name);
    if (desktop === undefined) delete process.env['CHROME_DESKTOP'];
    else process.env['CHROME_DESKTOP'] = desktop;
  }
}

function createAppWindow(place: { hash?: string; query?: Record<string, string>; ready?: Promise<unknown> }): BrowserWindow {
  const { hash, query } = place;
  const isMac = process.platform === 'darwin';
  const colors = chromeColors();

  const window = new BrowserWindow({
    title: 'Halfdesk',
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: colors.background,
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 16 } }
      : {
          titleBarOverlay: {
            color: colors.background,
            symbolColor: colors.symbol,
            height: TOP_BAR_HEIGHT,
          },
        }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  const onThemeChange = () => {
    const next = chromeColors();
    window.setBackgroundColor(next.background);
    if (!isMac) {
      window.setTitleBarOverlay({ color: next.background, symbolColor: next.symbol, height: TOP_BAR_HEIGHT });
    }
  };
  nativeTheme.on('updated', onThemeChange);
  window.on('closed', () => nativeTheme.off('updated', onThemeChange));

  const painted = new Promise<void>((resolve) => window.once('ready-to-show', () => resolve()));
  void Promise.all([painted, place.ready]).then(() => {
    if (!window.isDestroyed()) window.show();
  });

  // The app is one page: never navigate it. Pop-ups (web links) are handled by guardDashboardWindow (main/dashboard.ts).
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devServerUrl) {
    const url = new URL(devServerUrl);
    if (hash) url.hash = hash;
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    void window.loadURL(url.toString());
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), { ...(hash ? { hash } : {}), ...(query ? { query } : {}) });
  }

  return window;
}
