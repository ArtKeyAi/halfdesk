import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { BROWSER_EXTENSION_IDS, BROWSER_HOST_NAME, type BrowserKind } from '@halfdesk/types';
import { defaultDataDir } from '../agent-access/connect';
import hostSource from './halfdesk-browser-host.mjs?raw';

/**
 * M12: the native messaging host's registration. The host script is kept at a stable path in the data folder
 * (`browser/host/`), next to one small wrapper per browser that runs it with the app's own binary as Node and tells it
 * which browser ran it, and a manifest that points at the wrapper. The browsers find the manifest through the registry
 * (Windows) or a file in their own folder (macOS, Linux), for the current user only.
 */

export const HOST_DIR = join('browser', 'host');
export const HOST_SCRIPT = 'halfdesk-browser-host.mjs';

export interface HostManifest {
  name: string;
  description: string;
  path: string;
  type: 'stdio';
  allowed_origins: string[];
}

/** Chrome's manifest for the host: it runs `path` for these extensions only. */
export function hostManifest({ path, ids }: { path: string; ids: readonly string[] }): HostManifest {
  return {
    name: BROWSER_HOST_NAME,
    description: 'Halfdesk: pairs its browser extension with the app on this computer.',
    path,
    type: 'stdio',
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
}

/** Where one browser looks for the host: a registry key whose default value is the manifest's path, or the manifest file. */
export type HostTarget = { browser: BrowserKind; registry: string } | { browser: BrowserKind; file: string };

/**
 * Where to register. The installed app: Chrome and Edge, for this user. A test instance: its test browser only
 * (Playwright's Chromium reads Chromium's key on Windows, and its own user data folder elsewhere), never Chrome's or
 * Edge's real places; without a test browser, nowhere. A development run: nowhere.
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
  const file = `${BROWSER_HOST_NAME}.json`;
  if (env['HALFDESK_TEST_INSTANCE'] === '1') {
    if (!test) return [];
    if (platform === 'win32') return [{ browser: 'chrome', registry: `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${BROWSER_HOST_NAME}` }];
    return [{ browser: 'chrome', file: posix.join(test.userData, 'NativeMessagingHosts', file) }];
  }
  if (!packaged) return [];
  if (platform === 'win32') {
    return [
      { browser: 'chrome', registry: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${BROWSER_HOST_NAME}` },
      { browser: 'msedge', registry: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${BROWSER_HOST_NAME}` },
    ];
  }
  const folders =
    platform === 'darwin'
      ? { chrome: posix.join(home, 'Library', 'Application Support', 'Google', 'Chrome'), msedge: posix.join(home, 'Library', 'Application Support', 'Microsoft Edge') }
      : { chrome: posix.join(env['XDG_CONFIG_HOME'] || posix.join(home, '.config'), 'google-chrome'), msedge: posix.join(env['XDG_CONFIG_HOME'] || posix.join(home, '.config'), 'microsoft-edge') };
  return (['chrome', 'msedge'] as const).map((browser) => ({ browser, file: posix.join(folders[browser], 'NativeMessagingHosts', file) }));
}

/**
 * The wrapper a browser runs: the app's binary as Node on the host script, with which browser ran it, the allowed
 * extension ids, and the data folder when it isn't the default (a test instance). `.cmd` on Windows, `.sh` elsewhere.
 */
export function hostWrapper(options: { platform: NodeJS.Platform; browser: BrowserKind; exe: string; script: string; ids: readonly string[]; dataDir: string | null }): { file: string; text: string } {
  const { platform, browser, exe, script, ids, dataDir } = options;
  const vars: [string, string][] = [
    ['ELECTRON_RUN_AS_NODE', '1'],
    ['HALFDESK_BROWSER_KIND', browser],
    ['HALFDESK_BROWSER_IDS', ids.join(',')],
    ...(dataDir ? [['HALFDESK_USER_DATA', dataDir] as [string, string]] : []),
  ];
  if (platform === 'win32') {
    // `%` is the only character a quoted batch value can't hold as it is.
    const batch = (value: string) => value.replace(/%/g, '%%');
    const lines = ['@echo off', ...vars.map(([name, value]) => `set "${name}=${batch(value)}"`), `"${batch(exe)}" "${batch(script)}" %*`];
    return { file: `halfdesk-browser-${browser}.cmd`, text: `${lines.join('\r\n')}\r\n` };
  }
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const lines = ['#!/bin/sh', ...vars.map(([name, value]) => `export ${name}=${quote(value)}`), `exec ${quote(exe)} ${quote(script)} "$@"`];
  return { file: `halfdesk-browser-${browser}.sh`, text: `${lines.join('\n')}\n` };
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
  if (!appExe) throw new Error("this build doesn't know where the Halfdesk app is");
  const custom = samePath(dataDir, defaultDataDir(platform, env, options.home), platform) ? null : dataDir;
  const wrappers = new Map<BrowserKind, string>();
  for (const browser of new Set(targets.map((target) => target.browser))) {
    const wrapper = hostWrapper({ platform, browser, exe: appExe, script, ids: BROWSER_EXTENSION_IDS, dataDir: custom });
    const file = join(dir, wrapper.file);
    writeIfChanged(file, wrapper.text);
    if (platform !== 'win32') chmodSync(file, 0o755);
    wrappers.set(browser, file);
  }
  const placed: string[] = [];
  for (const target of targets) {
    const manifest = `${JSON.stringify(hostManifest({ path: wrappers.get(target.browser)!, ids: BROWSER_EXTENSION_IDS }), null, 2)}\n`;
    if ('registry' in target) {
      const file = join(dir, `${BROWSER_HOST_NAME}.${target.browser}.json`);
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
