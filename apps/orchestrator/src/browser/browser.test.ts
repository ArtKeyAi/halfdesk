import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { browserExtensionIds, browserStoreUrl, defaultExtensionId, storeIdsFor, BROWSER_EXTENSION_DEV_ID } from '@halfdesk/types';
import { defaultFrom, readDefaultBrowser, regValue } from './default-browser';
import { automaticBrowser, pickOf } from './index';
import { browserLaunch, browserState, sessionColor, SESSION_COLORS, tokenOf } from './launch';
import { findBrowser, installedBrowsers, listProfiles, type LocateDeps } from './locate';

describe('M10, M12: the connection code, launch and state', () => {
  it("takes the code from the extension's whole line or the value alone, and refuses anything else", () => {
    const token = 'qJ3x_Vb-9kTn2LwP0aZ8yR5uE1oC7sD4fG6hK2mN3pQ';
    expect(tokenOf(`PLAYWRIGHT_MCP_EXTENSION_TOKEN=${token}`)).toBe(token);
    expect(tokenOf(`  "${token}"\n`)).toBe(token);
    expect(tokenOf('not a token at all')).toBeNull();
    expect(tokenOf('PLAYWRIGHT_MCP_EXTENSION_TOKEN=')).toBeNull();
  });

  it("starts Playwright MCP on Halfdesk's extension, with the secret, the id and the program only in its environment", () => {
    const base = { cli: 'cli.js', node: 'halfdesk.exe', token: 'secret-token-value', extensionId: 'doipelipniampojfeofahkabhklhbfjh', outputDir: 'out' };
    const launch = browserLaunch({ ...base, browser: 'msedge', profile: 'Profile 2', executable: 'msedge.exe', session: { name: 'Sales desk', color: 'green' }, vision: true, background: true });
    expect(launch.command).toBe('halfdesk.exe');
    expect(launch.args).toEqual([
      'cli.js', '--extension', '--browser', 'msedge', '--profile-dir-name', 'Profile 2', '--session-name', 'Sales desk',
      '--session-color', 'green', '--resume-session', '--background', '--caps', 'vision', '--output-dir', 'out',
    ]);
    expect(launch.args.join(' ')).not.toContain('secret-token-value');
    expect(launch.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      PLAYWRIGHT_MCP_EXTENSION_TOKEN: 'secret-token-value',
      PLAYWRIGHT_MCP_EXTENSION_ID: 'doipelipniampojfeofahkabhklhbfjh',
      PLAYWRIGHT_MCP_EXECUTABLE_PATH: 'msedge.exe',
    });
    // Automatic: no folder named, so the browser opens the connect page in its last used profile.
    const auto = browserLaunch({ ...base, browser: 'chrome', profile: null, executable: null, session: { name: 'S', color: 'red' }, vision: false, background: false, test: { executable: 't.exe', userData: 'profile' } });
    expect(auto.args).not.toContain('--profile-dir-name');
    expect(auto.args).not.toContain('--background');
    expect(auto.env['PLAYWRIGHT_MCP_EXTENSION_ANY_PROFILE']).toBe('1');
    expect(auto.env['PWTEST_EXTENSION_USER_DATA_DIR']).toBe('profile');
    expect(auto.env).not.toHaveProperty('PLAYWRIGHT_MCP_EXECUTABLE_PATH');
    expect(SESSION_COLORS).toContain(sessionColor('suite-1'));
    expect(sessionColor('suite-1')).toBe(sessionColor('suite-1'));
  });

  it('walks the steps: browser, install (paired or a code), test', () => {
    expect(browserState(false, true, true, null)).toBe('no-browser');
    expect(browserState(true, false, false, { ok: true, at: 1, error: null })).toBe('install');
    expect(browserState(true, true, false, null)).toBe('test');
    expect(browserState(true, false, true, null)).toBe('test');
    expect(browserState(true, true, false, { ok: true, at: 1, error: null })).toBe('ready');
    expect(browserState(true, false, true, { ok: false, at: 1, error: 'no' })).toBe('failed');
  });

  it("lists profiles by folder name, and finds the store extension only by its folder; a test instance's browser wins", () => {
    const store = 'abcdefghijklmnopabcdefghijklmnop';
    const root = join('C:', 'Users', 'me', 'AppData', 'Local', 'Google', 'Chrome', 'User Data');
    const brave = join('C:', 'Program Files', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe');
    const present = new Set([join(root, 'Profile 3', 'Extensions', store), join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), brave]);
    const deps: LocateDeps = {
      platform: 'win32',
      env: { LOCALAPPDATA: join('C:', 'Users', 'me', 'AppData', 'Local'), PROGRAMFILES: join('C:', 'Program Files') },
      home: join('C:', 'Users', 'me'),
      exists: (path) => present.has(path),
      list: (path) => (path === root ? ['Profile 3', 'System Profile', 'Default', 'Crashpad', 'Profile 10'] : []),
    };
    expect(listProfiles('chrome', deps, [store])).toEqual([
      { dir: 'Default', extension: false },
      { dir: 'Profile 3', extension: true },
      { dir: 'Profile 10', extension: false },
    ]);
    // Not published yet: an unpacked extension has no folder of its own, so nothing is found by folder.
    expect(listProfiles('chrome', deps, []).some((profile) => profile.extension)).toBe(false);
    expect(findBrowser('chrome', deps)).toBe(join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'));
    expect(findBrowser('msedge', deps)).toBeNull();
    expect(findBrowser('brave', deps)).toBe(brave);
    expect(installedBrowsers(deps)).toEqual(['chrome', 'brave']);
    const test = { ...deps, env: { ...deps.env, HALFDESK_TEST_INSTANCE: '1', HALFDESK_BROWSER_EXECUTABLE: 'test-chromium.exe', HALFDESK_BROWSER_USER_DATA: 'test-profile' } };
    expect(findBrowser('chrome', { ...test, exists: (path) => path === 'test-chromium.exe' })).toBe('test-chromium.exe');
    expect(listProfiles('chrome', { ...test, list: (path) => (path === 'test-profile' ? ['Default'] : []) })).toEqual([{ dir: 'Default', extension: false }]);
  });

  it('opens Brave as Chromium by its program', () => {
    const launch = browserLaunch({ cli: 'cli.js', node: 'n', token: 't', extensionId: 'x', outputDir: 'o', browser: 'brave', profile: null, executable: 'brave.exe', session: { name: 'S', color: 'red' }, vision: false, background: true });
    expect(launch.args.slice(1, 4)).toEqual(['--extension', '--browser', 'chrome']);
    expect(launch.env['PLAYWRIGHT_MCP_EXECUTABLE_PATH']).toBe('brave.exe');
  });
});

describe("browser-ready: the person's main browser", () => {
  it("reads the system's default browser from Windows, macOS and Linux names", async () => {
    expect(defaultFrom('win32', 'BraveHTML')).toEqual({ kind: 'brave', name: 'Brave' });
    expect(defaultFrom('win32', 'ChromeHTML.ABCDEFGHIJKLMNOPQRSTUVWXYZA')).toEqual({ kind: 'chrome', name: 'Google Chrome' });
    expect(defaultFrom('win32', 'FirefoxURL-308046B0AF4A39CB')).toEqual({ kind: null, name: 'Firefox' });
    expect(defaultFrom('darwin', 'com.brave.Browser')).toEqual({ kind: 'brave', name: 'Brave' });
    expect(defaultFrom('darwin', 'com.apple.Safari')).toEqual({ kind: null, name: 'Safari' });
    expect(defaultFrom('linux', 'microsoft-edge.desktop')).toEqual({ kind: 'msedge', name: 'Microsoft Edge' });
    expect(defaultFrom('linux', 'something-else.desktop')).toEqual({ kind: null, name: null });
    expect(defaultFrom('linux', '')).toBeNull();
    // Windows 11 keeps it in UserChoiceLatest when it has one, else in UserChoice.
    const out = (progId: string) => `\r\nHKEY_CURRENT_USER\\...\\https\\UserChoice\r\n    ProgId    REG_SZ    ${progId}\r\n`;
    expect(regValue(out('MSEdgeHTM'), 'ProgId')).toBe('MSEdgeHTM');
    const asked: string[] = [];
    const run = async (_file: string, args: string[]) => {
      asked.push(args[1]!);
      if (args[1]!.endsWith('UserChoiceLatest\\ProgId')) throw new Error('not there');
      return out('BraveHTML');
    };
    expect(await readDefaultBrowser('win32', {}, run)).toEqual({ kind: 'brave', name: 'Brave' });
    expect(asked.map((key) => key.split('\\').at(-1))).toEqual(['ProgId', 'UserChoice']);
  });

  it('uses the default browser automatically, unless the extension is only in another one; a pick wins', () => {
    const hello = (at: number) => ({ extensionId: BROWSER_EXTENSION_DEV_ID, version: '1', browser: 'chrome' as const, at });
    const brave = { kind: 'brave' as const, name: 'Brave' };
    expect(automaticBrowser(brave, ['chrome', 'msedge', 'brave'], {})).toBe('brave');
    expect(automaticBrowser(brave, ['chrome', 'msedge', 'brave'], { brave: hello(1), chrome: hello(2) })).toBe('brave');
    // Added only to Chrome: that's where it works now.
    expect(automaticBrowser(brave, ['chrome', 'msedge', 'brave'], { chrome: hello(1) })).toBe('chrome');
    // Firefox can't be used: the first installed one, or where the extension last said hello.
    const firefox = { kind: null, name: 'Firefox' };
    expect(automaticBrowser(firefox, ['msedge', 'brave'], {})).toBe('msedge');
    expect(automaticBrowser(firefox, ['msedge', 'brave'], { msedge: hello(1), brave: hello(5) })).toBe('brave');
    expect(automaticBrowser(null, [], {})).toBe('chrome');
    // M12 saved Chrome for everyone: only Edge or a named profile was the person's choice.
    expect(pickOf(undefined)).toBeNull();
    expect(pickOf({ browser: 'chrome' })).toBeNull();
    expect(pickOf({ browser: 'chrome', profile: 'Profile 1' })).toBe('chrome');
    expect(pickOf({ browser: 'msedge' })).toBe('msedge');
    expect(pickOf({ browser: 'chrome', pick: 'brave' })).toBe('brave');
  });

  it("follows the store ids: allowed origins, Add to … pages and the id a connection opens", () => {
    // Not published (today): the dev id only, no store page.
    const none = { chrome: null, edge: null };
    expect(browserExtensionIds(none)).toEqual([BROWSER_EXTENSION_DEV_ID]);
    expect(browserStoreUrl('chrome', none)).toBeNull();
    expect(defaultExtensionId('brave', none)).toBe(BROWSER_EXTENSION_DEV_ID);
    // A fake Chrome Web Store id: Chrome, Brave and Edge add it from there.
    const store = 'abcdefghijklmnopabcdefghijklmnop';
    const chromeOnly = { chrome: store, edge: null };
    expect(browserExtensionIds(chromeOnly)).toEqual([BROWSER_EXTENSION_DEV_ID, store]);
    for (const kind of ['chrome', 'brave', 'msedge'] as const) expect(browserStoreUrl(kind, chromeOnly)).toBe(`https://chromewebstore.google.com/detail/${store}`);
    expect(defaultExtensionId('chrome', chromeOnly)).toBe(store);
    // And Edge's own listing: Edge opens it, and a store install's folder is found under either id.
    const edge = 'ponmlkjihgfedcbaponmlkjihgfedcba';
    const both = { chrome: store, edge };
    expect(browserExtensionIds(both)).toEqual([BROWSER_EXTENSION_DEV_ID, store, edge]);
    expect(browserStoreUrl('msedge', both)).toBe(`https://microsoftedge.microsoft.com/addons/detail/${edge}`);
    expect(browserStoreUrl('brave', both)).toBe(`https://chromewebstore.google.com/detail/${store}`);
    expect(storeIdsFor('msedge', both)).toEqual([edge, store]);
    expect(storeIdsFor('chrome', both)).toEqual([store]);
  });
});
