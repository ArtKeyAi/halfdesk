import { BROWSER_HOST_NAME, type BrowserKind } from '@halfdesk/types';
import { PLACES } from './locate';

/**
 * M12: the native messaging host's files: the manifest a browser reads, and the small wrapper it runs. browser-ready:
 * the Windows installer's copies are made from the same functions at build time (`vite.config.ts` writes them to
 * `dist/browser-host`), so a new store id or browser needs no hand-edited file.
 */

/**
 * browser-ready: the places to register, so every supported browser finds the host (checked in Chromium's and
 * brave-core's code, and live): on Windows a non-Chrome Chromium build (Brave) reads `Software\\Chromium` then
 * `Software\\Google\\Chrome`, and Edge falls back to Chrome's key when its own is missing; on macOS Brave reads
 * Chrome's folder; on Linux Brave reads its own folder.
 */
export const HOST_PLACES: Record<'win32' | 'darwin' | 'linux', readonly BrowserKind[]> = {
  win32: ['chrome', 'msedge'],
  darwin: ['chrome', 'msedge'],
  linux: ['chrome', 'msedge', 'brave'],
};

export interface HostManifest {
  name: string;
  description: string;
  path: string;
  type: 'stdio';
  allowed_origins: string[];
}

/** A browser's manifest for the host: it runs `path` for these extensions only. */
export function hostManifest({ path, ids, name = BROWSER_HOST_NAME }: { path: string; ids: readonly string[]; name?: string }): HostManifest {
  return {
    name,
    description: 'Halfdesk: pairs its browser extension with the app on this computer.',
    path,
    type: 'stdio',
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
}

/** The key a browser reads the host's manifest path from, on Windows (this user only). */
export const windowsHostKey = (browser: BrowserKind, name = BROWSER_HOST_NAME) => `HKCU\\Software\\${PLACES[browser].winKey}\\NativeMessagingHosts\\${name}`;

/**
 * The wrapper a browser runs: the app's binary as Node on the host script, with which browser ran it, the allowed
 * extension ids, and the data folder when it isn't the default (a test instance). `.cmd` on Windows, `.sh` elsewhere.
 * `env` is what the app's binary needs to start at all (`unpackedEnv`). `exe` and `script` may start with `%~dp0` (the wrapper's own folder) in the installer's copies.
 */
export function hostWrapper(options: { platform: NodeJS.Platform; browser: BrowserKind; exe: string; script: string; ids: readonly string[]; dataDir: string | null; env?: Record<string, string> }): { file: string; text: string } {
  const { platform, browser, exe, script, ids, dataDir, env = {} } = options;
  const vars: [string, string][] = [
    ['ELECTRON_RUN_AS_NODE', '1'],
    ...Object.entries(env),
    ['HALFDESK_BROWSER_KIND', browser],
    ['HALFDESK_BROWSER_IDS', ids.join(',')],
    ...(dataDir ? [['HALFDESK_USER_DATA', dataDir] as [string, string]] : []),
  ];
  if (platform === 'win32') {
    // `%` is the only character a quoted batch value can't hold as it is (`%~dp0` is meant as it is).
    const batch = (value: string) => (value.startsWith('%~dp0') ? `%~dp0${value.slice(5).replace(/%/g, '%%')}` : value.replace(/%/g, '%%'));
    const lines = ['@echo off', ...vars.map(([name, value]) => `set "${name}=${batch(value)}"`), `"${batch(exe)}" "${batch(script)}" %*`];
    return { file: `halfdesk-browser-${browser}.cmd`, text: `${lines.join('\r\n')}\r\n` };
  }
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const lines = ['#!/bin/sh', ...vars.map(([name, value]) => `export ${name}=${quote(value)}`), `exec ${quote(exe)} ${quote(script)} "$@"`];
  return { file: `halfdesk-browser-${browser}.sh`, text: `${lines.join('\n')}\n` };
}

/**
 * The Windows installer's host files, in `resources\orchestrator\browser-host` (build/installer.nsh registers them):
 * per place (`HOST_PLACES.win32`) a manifest and its wrapper, which runs `Halfdesk.exe` three folders up on the host
 * script one folder up. A manifest's path may be relative to it on Windows.
 */
export function installerHostFiles(ids: readonly string[], browsers: readonly BrowserKind[]): Array<{ file: string; text: string }> {
  return browsers.flatMap((browser) => {
    const wrapper = hostWrapper({ platform: 'win32', browser, exe: '%~dp0..\\..\\..\\Halfdesk.exe', script: '%~dp0..\\halfdesk-browser-host.mjs', ids, dataDir: null });
    const manifest = { file: `${BROWSER_HOST_NAME}.${browser}.json`, text: `${JSON.stringify(hostManifest({ path: wrapper.file, ids }), null, 2)}\n` };
    return [manifest, wrapper];
  });
}
