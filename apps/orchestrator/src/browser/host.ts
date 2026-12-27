import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { BROWSER_EXTENSION_IDS, BROWSER_HOST_NAME, BrowserKind } from '@halfdesk/types';
import { defaultDataDir, unpackedEnv } from '../agent-access/connect';
import hostSource from './halfdesk-browser-host.mjs?raw';
import { HOST_PLACES, hostManifest, hostWrapper, windowsHostKey } from './host-files';
import { PLACES } from './locate';

/**
 * M12: the native messaging host's registration. The host script is kept at a stable path in the data folder
 * (`browser/host/`), next to one small wrapper per place that runs it with the app's own binary as Node and tells it
 * which browser reads that place, and a manifest that points at the wrapper. The browsers find the manifest through the
 * registry (Windows) or a file in their folder (macOS, Linux), for the current user only. The extension's hello names
 * its browser itself, so a place several browsers read is fine.
 */


export const HOST_DIR = join('browser', 'host');
export const HOST_SCRIPT = 'halfdesk-browser-host.mjs';

/** Where one browser looks for the host: a registry key whose default value is the manifest's path, or the manifest file. */
export type HostTarget = { browser: BrowserKind; registry: string } | { browser: BrowserKind; file: string };

/**
 * A test instance's host name and which browser its test browser stands in for (`HALFDESK_TEST_HOST_NAME`,
 * `HALFDESK_TEST_BROWSERS`' first), so a check with a real browser's program and a throwaway profile never writes the
 * app's own registration.
 */
const testInstance = (env: NodeJS.ProcessEnv) => env['HALFDESK_TEST_INSTANCE'] === '1';
export const hostName = (env: NodeJS.ProcessEnv) => (testInstance(env) && env['HALFDESK_TEST_HOST_NAME']) || BROWSER_HOST_NAME;
const testKind = (env: NodeJS.ProcessEnv): BrowserKind => BrowserKind.catch('chrome').parse((env['HALFDESK_TEST_BROWSERS'] ?? 'chrome').split(',')[0]?.trim());

/**
 * Where to register. The installed app: `HOST_PLACES`, for this user. A test instance: its test browser only
 * (Playwright's Chromium reads Chromium's key on Windows, or the key `HALFDESK_TEST_HOST_KEY` names, and its own user
 * data folder elsewhere), never a real browser's place under the app's host name; without a test browser, nowhere. A
 * development run: nowhere.
 */
export function registrationTargets({
  platform,
  env,
  home,
  packaged,
  test,
}: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  packaged: boolean;
  test: { userData: string } | null;
}): HostTarget[] {
  const name = hostName(env);
  const file = `${name}.json`;
  if (testInstance(env)) {
    if (!test) return [];
    const browser = testKind(env);
    if (platform === 'win32') return [{ browser, registry: `HKCU\\Software\\${env['HALFDESK_TEST_HOST_KEY'] || 'Chromium'}\\NativeMessagingHosts\\${name}` }];
    return [{ browser, file: posix.join(test.userData, 'NativeMessagingHosts', file) }];
  }
  if (!packaged) return [];
  if (platform === 'win32') return HOST_PLACES.win32.map((browser) => ({ browser, registry: windowsHostKey(browser) }));
  const root = platform === 'darwin' ? posix.join(home, 'Library', 'Application Support') : env['XDG_CONFIG_HOME'] || posix.join(home, '.config');
  return HOST_PLACES[platform === 'darwin' ? 'darwin' : 'linux'].map((browser) => ({
    browser,
    file: posix.join(root, platform === 'darwin' ? PLACES[browser].macData : PLACES[browser].linuxData, 'NativeMessagingHosts', file),
  }));
}

function writeIfChanged(file: string, text: string): void {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const samePath = (a: string, b: string, platform: NodeJS.Platform) =>
  platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

function runFile(file: string, args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    execFile(file, args, { windowsHide: true, timeout: 15_000 }, (error, _stdout, stderr) =>
      error ? fail(new Error(`${file} said: ${String(stderr).trim() || error.message}`)) : done(),
    );
  });
}

export interface RegisterOptions {
  dataDir: string;
  /** The app's binary, which runs the host as Node (main's `app.getPath('exe')`, or the AppImage). */
  appExe: string | null;
  packaged: boolean;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  /** A test instance's browser (`testBrowser`). */
  test: { userData: string } | null;
  /** Runs reg.exe (tests replace it). */
  run?: (file: string, args: string[]) => Promise<void>;
}

/**
 * Keeps the host script in the data folder, then registers it where the browsers look (idempotent: at every start).
 * Returns the places it registered.
 */
export async function registerHost(options: RegisterOptions): Promise<string[]> {
  const { dataDir, appExe, platform, env, run = runFile } = options;
  const dir = join(dataDir, HOST_DIR);
  const script = join(dir, HOST_SCRIPT);
  writeIfChanged(script, hostSource);
  const targets = registrationTargets(options);
  if (targets.length === 0) return [];
  const name = hostName(env);
  if (!appExe) throw new Error("this build doesn't know where the Halfdesk app is");
  const custom = samePath(dataDir, defaultDataDir(platform, env, options.home), platform) ? null : dataDir;
  const wrappers = new Map<BrowserKind, string>();
  for (const browser of new Set(targets.map((target) => target.browser))) {
    const wrapper = hostWrapper({ platform, browser, exe: appExe, script, ids: BROWSER_EXTENSION_IDS, dataDir: custom, env: unpackedEnv(env) });
    const file = join(dir, wrapper.file);
    writeIfChanged(file, wrapper.text);
    if (platform !== 'win32') chmodSync(file, 0o755);
    wrappers.set(browser, file);
  }
  const placed: string[] = [];
  for (const target of targets) {
    const manifest = `${JSON.stringify(hostManifest({ path: wrappers.get(target.browser)!, ids: BROWSER_EXTENSION_IDS, name }), null, 2)}\n`;
    if ('registry' in target) {
      const file = join(dir, `${name}.${target.browser}.json`);
      writeIfChanged(file, manifest);
      const reg = join(env['SystemRoot'] || env['windir'] || 'C:\\Windows', 'System32', 'reg.exe');
      await run(reg, ['add', target.registry, '/ve', '/t', 'REG_SZ', '/d', file, '/f']);
      placed.push(target.registry);
    } else {
      writeIfChanged(target.file, manifest);
      placed.push(target.file);
    }
  }
  return placed;
}
