import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { BrowserKind, DefaultBrowser } from '@halfdesk/types';

/**
 * browser-ready: the system's default browser, so Automatic uses the person's main browser. Only the system's own
 * setting is read (Windows' https UserChoice, macOS's handler for https through NSWorkspace, Linux's xdg-settings),
 * never a browser's files.
 */

/** Known browsers by the names each system gives them; `kind` only for the ones Halfdesk supports. */
const KNOWN: Array<{ kind: BrowserKind | null; name: string; win: RegExp; mac: string[]; linux: RegExp }> = [
  { kind: 'chrome', name: 'Google Chrome', win: /^ChromeHTML(\.|$)/i, mac: ['com.google.chrome'], linux: /^google-chrome(-stable)?\.desktop$/i },
  { kind: 'msedge', name: 'Microsoft Edge', win: /^MSEdgeHTM(\.|$)/i, mac: ['com.microsoft.edgemac'], linux: /^microsoft-edge(-stable)?\.desktop$/i },
  { kind: 'brave', name: 'Brave', win: /^BraveHTML(\.|$)/i, mac: ['com.brave.browser'], linux: /^(brave-browser(-stable)?|com\.brave\.Browser)\.desktop$/i },
  { kind: null, name: 'Firefox', win: /^FirefoxURL/i, mac: ['org.mozilla.firefox'], linux: /firefox/i },
  { kind: null, name: 'Safari', win: /^$/, mac: ['com.apple.safari'], linux: /^$/ },
  { kind: null, name: 'Vivaldi', win: /^VivaldiHTM/i, mac: ['com.vivaldi.vivaldi'], linux: /vivaldi/i },
  { kind: null, name: 'Opera', win: /^Opera/i, mac: ['com.operasoftware.opera', 'com.operasoftware.operagx'], linux: /opera/i },
  { kind: null, name: 'Arc', win: /^Arc/i, mac: ['company.thebrowser.browser'], linux: /^$/ },
  { kind: null, name: 'Chromium', win: /^ChromiumHTM/i, mac: ['org.chromium.chromium'], linux: /chromium/i },
  { kind: null, name: 'DuckDuckGo', win: /DuckDuckGo/i, mac: ['com.duckduckgo.macos.browser'], linux: /^$/ },
];

/** What a system's identifier for the default browser means. Null when nothing names it. */
export function defaultFrom(platform: NodeJS.Platform, id: string | null): DefaultBrowser | null {
  const value = id?.trim();
  if (!value) return null;
  const found = KNOWN.find((item) => (platform === 'win32' ? item.win.test(value) : platform === 'darwin' ? item.mac.includes(value.toLowerCase()) : item.linux.test(value)));
  return found ? { kind: found.kind, name: found.name } : { kind: null, name: null };
}

/** The value `reg query` printed for `ProgId`. */
export function regValue(output: string, name: string): string | null {
  const line = output.split(/\r?\n/).find((item) => new RegExp(`^\\s*${name}\\s+REG_SZ\\s+`, 'i').test(item));
  return line ? line.replace(new RegExp(`^\\s*${name}\\s+REG_SZ\\s+`, 'i'), '').trim() : null;
}

type Run = (file: string, args: string[]) => Promise<string>;

const runFile: Run = (file, args) =>
  new Promise((done, fail) => {
    execFile(file, args, { windowsHide: true, timeout: 10_000 }, (error, stdout) => (error ? fail(error) : done(String(stdout))));
  });

const ASSOCIATIONS = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https';
/** macOS: the bundle id of the app that opens https links, through AppKit's public NSWorkspace. */
const MAC_SCRIPT = `ObjC.import('AppKit'); const url = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('https://example.com')); url.isNil() ? '' : $.NSBundle.bundleWithURL(url).bundleIdentifier.js`;

/**
 * The system's default browser. Windows 11 keeps the choice in `UserChoiceLatest` (newer builds) and `UserChoice`;
 * the newer one wins. Null when it can't be read. A test instance can name one (`HALFDESK_TEST_DEFAULT_BROWSER`: a
 * supported kind, or another browser's name).
 */
export async function readDefaultBrowser(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, run: Run = runFile): Promise<DefaultBrowser | null> {
  if (env['HALFDESK_TEST_INSTANCE'] === '1') {
    const named = env['HALFDESK_TEST_DEFAULT_BROWSER'];
    if (!named) return null;
    return ['chrome', 'msedge', 'brave'].includes(named) ? { kind: named as BrowserKind, name: null } : { kind: null, name: named };
  }
  try {
    if (platform === 'win32') {
      const reg = join(env['SystemRoot'] || env['windir'] || 'C:\\Windows', 'System32', 'reg.exe');
      for (const key of [`${ASSOCIATIONS}\\UserChoiceLatest\\ProgId`, `${ASSOCIATIONS}\\UserChoice`]) {
        const progId = regValue(await run(reg, ['query', key, '/v', 'ProgId']).catch(() => ''), 'ProgId');
        if (progId) return defaultFrom(platform, progId);
      }
      return null;
    }
    if (platform === 'darwin') return defaultFrom(platform, await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT]));
    return defaultFrom(platform, await run('xdg-settings', ['get', 'default-web-browser']));
  } catch {
    return null;
  }
}
