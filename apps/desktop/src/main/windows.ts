import type { AppEvent, SuiteId } from '@halfdesk/types';
import { app, BrowserWindow, nativeImage, type Input, type WebContents } from 'electron';
import { guardDashboardWindow } from './dashboard';
import type { SuiteIconFiles } from './icon-render';
import { suiteAppUserModelId } from './identity';
import { sendEvent } from './ipc';
import { displayName } from './shortcut-files';
import { createMainWindow, createSuiteWindow } from './window';

/** A suite's name and icon for its window. Null when the suite is gone (its page then says so). */
export type SuiteLook = { name: string; icon: SuiteIconFiles } | null;

/**
 * The app's windows (M6e): the main window, and at most one window per suite. Every one of them is trusted with the
 * app API and gets every event; a dashboard frame inside them is neither.
 */
/** How long a suite's window waits for its name and icon before it shows anyway (with Halfdesk's). */
const DRESS_WAIT_MS = 3_000;

export function createWindows(deps: {
  /** The suite's current name and icon, from the orchestrator. */
  look: (suiteId: SuiteId) => Promise<SuiteLook>;
  /** What its shortcuts last recorded, read at once; null for a suite with none. */
  known: (suiteId: SuiteId) => SuiteLook;
  relaunchCommand: (suiteId: SuiteId) => string;
  /** Linux: the id that makes the suite's window its own app in the dock, or null. */
  linuxAppId: (suiteId: SuiteId) => string | null;
}) {
  let main: BrowserWindow | null = null;
  const suites = new Map<SuiteId, BrowserWindow>();
  /** The name each suite window was last dressed with, so a rename re-dresses only that one. */
  const dressed = new Map<SuiteId, string>();

  const alive = (window: BrowserWindow | null): window is BrowserWindow => !!window && !window.isDestroyed();
  const all = (): BrowserWindow[] => [main, ...suites.values()].filter(alive);

  function front(window: BrowserWindow): void {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  /** Ctrl+Q (Cmd+Q on macOS) quits from any window. Electron's default menu has no quit shortcut on Windows. */
  function watch(window: BrowserWindow): void {
    guardDashboardWindow(window);
    window.webContents.on('before-input-event', (event, input) => {
      if (!isQuitKey(input)) return;
      event.preventDefault();
      app.quit();
    });
  }

  /**
   * Opens the main window, or brings it to the front. With a suite, the window opens on it (`#suite=<id>`); with a page,
   * on that page (`#page=environment`, or M9's `#page=chat` for the app chat's notifications).
   */
  function showMain(suiteId?: SuiteId, page?: 'environment' | 'chat' | 'shortcuts' | 'settings'): void {
    const hash = suiteId ? `suite=${suiteId}` : page ? `page=${page}` : undefined;
    if (alive(main)) {
      front(main);
      // Only the fragment changes, so the page isn't reloaded. A page that hasn't loaded yet has no URL to change.
      const current = main.webContents.getURL();
      if (hash && current) {
        const url = new URL(current);
        url.hash = hash;
        void main.webContents.loadURL(url.toString()).catch(() => {});
      }
      return;
    }
    const window = createMainWindow(hash);
    main = window;
    watch(window);
    window.on('closed', () => {
      if (main === window) main = null;
    });
  }

  /** On Windows: the suite's own taskbar button, icon and relaunch command (what a pinned button starts). */
  function setDetails(suiteId: SuiteId, window: BrowserWindow, look: SuiteLook): void {
    if (process.platform !== 'win32') return;
    window.setAppDetails({
      appId: suiteAppUserModelId(suiteId),
      relaunchCommand: deps.relaunchCommand(suiteId),
      relaunchDisplayName: look ? displayName(look.name) : 'Halfdesk',
      ...(look ? { appIconPath: look.icon.ico, appIconIndex: 0 } : {}),
    });
  }

  const fetchLook = (suiteId: SuiteId): Promise<SuiteLook> =>
    deps.look(suiteId).catch((error: unknown) => {
      console.warn(`[main] Couldn't dress the window of suite ${suiteId}: ${(error as Error).message}`);
      return null;
    });

  /** The window's title and icon, and on Windows its taskbar identity. */
  function dress(suiteId: SuiteId, window: BrowserWindow, look: SuiteLook): void {
    if (window.isDestroyed()) return;
    if (look) {
      window.setTitle(displayName(look.name));
      window.setIcon(nativeImage.createFromPath(process.platform === 'win32' ? look.icon.ico : look.icon.png));
      dressed.set(suiteId, look.name);
    }
    setDetails(suiteId, window, look);
  }

  /**
   * Opens the suite's own window, or brings it to the front. Windows names a taskbar button from the first
   * `setAppDetails` before the window shows and never reads the name again (the M6e spike), so the window shows only
   * once it's dressed: at once from what its shortcuts last recorded (a shortcut's cold start needs no orchestrator),
   * else when the suite's look arrives, waiting at most `DRESS_WAIT_MS`. A later look still updates the title and icon.
   */
  function showSuite(suiteId: SuiteId): void {
    const open = suites.get(suiteId);
    if (alive(open ?? null)) {
      front(open!);
      return;
    }
    let release!: () => void;
    const ready = new Promise<void>((resolve) => (release = resolve));
    const window = createSuiteWindow(suiteId, ready, deps.linuxAppId(suiteId));
    suites.set(suiteId, window);
    watch(window);
    window.on('closed', () => {
      if (suites.get(suiteId) !== window) return;
      suites.delete(suiteId);
      dressed.delete(suiteId);
    });

    let shown = false;
    const show = (look: SuiteLook) => {
      if (shown) return;
      shown = true;
      clearTimeout(timer);
      dress(suiteId, window, look);
      release();
    };
    const known = deps.known(suiteId);
    const timer = known ? undefined : setTimeout(() => show(null), DRESS_WAIT_MS);
    if (known) show(known);
    void fetchLook(suiteId).then((look) => (shown ? look && dress(suiteId, window, look) : show(look)));
  }

  return {
    showMain,
    showSuite,
    all,
    /** The window a dialog belongs to: the focused one, else the main window. */
    focused: (): BrowserWindow | null => all().find((window) => window.isFocused()) ?? (alive(main) ? main : null),
    isTrusted: (sender: WebContents) => all().some((window) => window.webContents === sender),
    broadcast(event: AppEvent): void {
      for (const window of all()) sendEvent(window, event);
    },
    /** True while one of the app's windows is in front: notifications then stay quiet. */
    isActive: () => all().some((window) => window.isVisible() && !window.isMinimized() && window.isFocused()),
    /** Follows `suites.changed`: an open suite window takes a new name and icon. */
    onSuites(list: ReadonlyArray<{ id: SuiteId; name: string }>): void {
      for (const suite of list) {
        const window = suites.get(suite.id);
        // The title and icon follow a rename; the taskbar button keeps the name it opened with (Windows reads it once).
        if (alive(window ?? null) && dressed.get(suite.id) !== suite.name) void fetchLook(suite.id).then((look) => look && dress(suite.id, window!, look));
      }
    },
  };
}

function isQuitKey(input: Input): boolean {
  const modifier = process.platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta;
  return input.type === 'keyDown' && modifier && !input.alt && !input.shift && input.key.toLowerCase() === 'q';
}

export type Windows = ReturnType<typeof createWindows>;
