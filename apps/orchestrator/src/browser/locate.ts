import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BrowserKind, storeIdsFor, type BrowserProfile } from '@halfdesk/types';

/**
 * M10: where the person's browser is, and its profile folders. The browser's own files are never read: a profile is a
 * folder name (`Default`, `Profile 1`…), and the extension counts as installed when its folder is in the profile. M12:
 * only a store install has a folder named after its id (an unpacked one doesn't), so the folder check is the store
 * ids', once the extension is published. browser-ready: Brave, in the places its installer uses (checked against
 * brave-core and Brave's own installers).
 */

export interface LocateDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  exists(path: string): boolean;
  /** Folder names in a folder; empty when it can't be read. */
  list(path: string): string[];
}

export const realLocate = (): LocateDeps => ({
  platform: process.platform,
  env: process.env,
  home: homedir(),
  exists: existsSync,
  list(path) {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  },
});

/**
 * Each browser's places, `/`-separated: its program and user data folder per platform, and its key under HKCU\Software
 * on Windows. On macOS and Linux it looks for native messaging hosts in `<user data>/NativeMessagingHosts`.
 */
interface Places {
  /** The program, under %LOCALAPPDATA%, %ProgramFiles% and %ProgramFiles(x86)%. */
  win: string;
  /** The user data folder under %LOCALAPPDATA%. */
  winData: string;
  /** Its key under HKCU\Software, where it looks for native messaging hosts (`<key>\NativeMessagingHosts`). */
  winKey: string;
  /** The app bundle's program, in /Applications or ~/Applications. */
  mac: string;
  /** The user data folder under ~/Library/Application Support. */
  macData: string;
  linux: string[];
  /** The user data folder under ~/.config (or $XDG_CONFIG_HOME). */
  linuxData: string;
}

export const PLACES: Record<BrowserKind, Places> = {
  chrome: {
    win: 'Google/Chrome/Application/chrome.exe',
    winData: 'Google/Chrome/User Data',
    winKey: 'Google\\Chrome',
    mac: 'Google Chrome.app/Contents/MacOS/Google Chrome',
    macData: 'Google/Chrome',
    linux: ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
    linuxData: 'google-chrome',
  },
  msedge: {
    win: 'Microsoft/Edge/Application/msedge.exe',
    winData: 'Microsoft/Edge/User Data',
    winKey: 'Microsoft\\Edge',
    mac: 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    macData: 'Microsoft Edge',
    linux: ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
    linuxData: 'microsoft-edge',
  },
  brave: {
    win: 'BraveSoftware/Brave-Browser/Application/brave.exe',
    winData: 'BraveSoftware/Brave-Browser/User Data',
    winKey: 'BraveSoftware\\Brave-Browser',
    mac: 'Brave Browser.app/Contents/MacOS/Brave Browser',
    macData: 'BraveSoftware/Brave-Browser',
    linux: ['/opt/brave.com/brave/brave', '/usr/bin/brave-browser', '/usr/bin/brave-browser-stable'],
    linuxData: 'BraveSoftware/Brave-Browser',
  },
};

/** The order automatic tries the installed browsers in when the default one can't be used. */
export const BROWSER_ORDER: readonly BrowserKind[] = BrowserKind.options;

/**
 * A test instance (`HALFDESK_TEST_INSTANCE=1`) may point at a test browser and a throwaway profile folder, so a
 * done-check never touches the person's own browser: `HALFDESK_BROWSER_EXECUTABLE` and `HALFDESK_BROWSER_USER_DATA`.
 */
export function testBrowser(env: NodeJS.ProcessEnv): { executable: string; userData: string } | null {
  if (env['HALFDESK_TEST_INSTANCE'] !== '1') return null;
  const executable = env['HALFDESK_BROWSER_EXECUTABLE'];
  const userData = env['HALFDESK_BROWSER_USER_DATA'];
  return executable && userData ? { executable, userData } : null;
}

/** Where the browser's program may be, in the order Playwright looks. */
export function executableCandidates(kind: BrowserKind, deps: Pick<LocateDeps, 'platform' | 'env' | 'home'>): string[] {
  const { platform, env, home } = deps;
  const places = PLACES[kind];
  if (platform === 'win32') {
    return [env['LOCALAPPDATA'], env['PROGRAMFILES'], env['PROGRAMFILES(X86)'] ?? env['ProgramFiles(x86)']].filter((dir): dir is string => !!dir).map((dir) => join(dir, places.win));
  }
  if (platform === 'darwin') return [join('/Applications', places.mac), join(home, 'Applications', places.mac)];
  return places.linux;
}

/** A test instance's browser stands in for every kind, so each one's setup can be checked with it. */
export function findBrowser(kind: BrowserKind, deps: LocateDeps): string | null {
  const test = testBrowser(deps.env);
  if (test) return deps.exists(test.executable) ? test.executable : null;
  return executableCandidates(kind, deps).find((path) => deps.exists(path)) ?? null;
}

/** The supported browsers on this computer, in `BROWSER_ORDER`. A test instance lists the kinds it was told it has. */
export function installedBrowsers(deps: LocateDeps): BrowserKind[] {
  const test = testBrowser(deps.env);
  if (test) {
    const named = (deps.env['HALFDESK_TEST_BROWSERS'] ?? 'chrome').split(',').map((kind) => kind.trim());
    return deps.exists(test.executable) ? BROWSER_ORDER.filter((kind) => named.includes(kind)) : [];
  }
  return BROWSER_ORDER.filter((kind) => findBrowser(kind, deps) !== null);
}

/** The browser's user data folder, where its profiles are. */
export function userDataDir(kind: BrowserKind, deps: Pick<LocateDeps, 'platform' | 'env' | 'home'>): string {
  const test = testBrowser(deps.env);
  if (test) return test.userData;
  const { platform, env, home } = deps;
  if (platform === 'win32') return join(env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), PLACES[kind].winData);
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', PLACES[kind].macData);
  return join(env['XDG_CONFIG_HOME'] || join(home, '.config'), PLACES[kind].linuxData);
}

const isProfile = (name: string) => name === 'Default' || /^Profile \d+$/.test(name);
const rank = (name: string) => (name === 'Default' ? -1 : Number(name.slice('Profile '.length)));

/** The profile folders, `Default` first, each with whether a store install's folder is in it. */
export function listProfiles(kind: BrowserKind, deps: LocateDeps, storeIds: readonly string[] = storeIdsFor(kind)): BrowserProfile[] {
  const root = userDataDir(kind, deps);
  return deps
    .list(root)
    .filter(isProfile)
    .sort((a, b) => rank(a) - rank(b))
    .map((dir) => ({ dir, extension: storeIds.some((id) => deps.exists(join(root, dir, 'Extensions', id))) }));
}
