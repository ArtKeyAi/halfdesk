import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BROWSER_EXTENSION_STORE_ID, type BrowserKind, type BrowserProfile } from '@halfdesk/types';

/**
 * M10: where the person's Chrome or Edge is, and its profile folders. Chrome's own files are never read: a profile is a
 * folder name (`Default`, `Profile 1`…), and the extension counts as installed when its folder is in the profile.
 * Playwright looks in the same places (its registry's channel paths). M12: only a store install has a folder named
 * after its id (an unpacked one doesn't), so the folder check is the store id's, once the extension is published.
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
  if (platform === 'win32') {
    const tail = kind === 'chrome' ? join('Google', 'Chrome', 'Application', 'chrome.exe') : join('Microsoft', 'Edge', 'Application', 'msedge.exe');
    return [env['LOCALAPPDATA'], env['PROGRAMFILES'], env['PROGRAMFILES(X86)'] ?? env['ProgramFiles(x86)']].filter((dir): dir is string => !!dir).map((dir) => join(dir, tail));
  }
  if (platform === 'darwin') {
    const app = kind === 'chrome' ? join('Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome') : join('Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge');
    return [join('/Applications', app), join(home, 'Applications', app)];
  }
  return kind === 'chrome' ? ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'] : ['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'];
}

export function findBrowser(kind: BrowserKind, deps: LocateDeps): string | null {
  const test = testBrowser(deps.env);
  if (test) return deps.exists(test.executable) ? test.executable : null;
  return executableCandidates(kind, deps).find((path) => deps.exists(path)) ?? null;
}

/** The browser's user data folder, where its profiles are. */
export function userDataDir(kind: BrowserKind, deps: Pick<LocateDeps, 'platform' | 'env' | 'home'>): string {
  const test = testBrowser(deps.env);
  if (test) return test.userData;
  const { platform, env, home } = deps;
  if (platform === 'win32') {
    const local = env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local');
    return kind === 'chrome' ? join(local, 'Google', 'Chrome', 'User Data') : join(local, 'Microsoft', 'Edge', 'User Data');
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', kind === 'chrome' ? join('Google', 'Chrome') : 'Microsoft Edge');
  }
  return join(env['XDG_CONFIG_HOME'] || join(home, '.config'), kind === 'chrome' ? 'google-chrome' : 'microsoft-edge');
}

const isProfile = (name: string) => name === 'Default' || /^Profile \d+$/.test(name);
const rank = (name: string) => (name === 'Default' ? -1 : Number(name.slice('Profile '.length)));

/** The profile folders, `Default` first, each with whether the store extension's folder is in it. */
export function listProfiles(kind: BrowserKind, deps: LocateDeps, storeId: string | null = BROWSER_EXTENSION_STORE_ID): BrowserProfile[] {
  const root = userDataDir(kind, deps);
  return deps
    .list(root)
    .filter(isProfile)
    .sort((a, b) => rank(a) - rank(b))
    .map((dir) => ({ dir, extension: storeId !== null && deps.exists(join(root, dir, 'Extensions', storeId)) }));
}
