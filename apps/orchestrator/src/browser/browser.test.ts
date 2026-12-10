import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { browserLaunch, browserState, sessionColor, SESSION_COLORS, tokenOf } from './launch';
import { findBrowser, listProfiles, type LocateDeps } from './locate';

describe('M10, M12: the connection code, launch and state', () => {
  it("takes the code from the extension's whole line or the value alone, and refuses anything else", () => {
    const token = 'qJ3x_Vb-9kTn2LwP0aZ8yR5uE1oC7sD4fG6hK2mN3pQ';
    expect(tokenOf(`PLAYWRIGHT_MCP_EXTENSION_TOKEN=${token}`)).toBe(token);
    expect(tokenOf(`  "${token}"\n`)).toBe(token);
    expect(tokenOf('not a token at all')).toBeNull();
    expect(tokenOf('PLAYWRIGHT_MCP_EXTENSION_TOKEN=')).toBeNull();
  });

  it("starts Playwright MCP on Halfdesk's extension, with the secret, the id and the program only in its environment", () => {
    const base = { cli: 'cli.js', node: 'halfdesk.exe', token: 'secret-token-value', extensionId: 'doipelipniampojfeofahkabhklhbfjh', outputDir: 'out', initScript: 'links.js' };
    const launch = browserLaunch({ ...base, browser: 'msedge', profile: 'Profile 2', executable: 'msedge.exe', session: { name: 'Sales desk', color: 'green' }, vision: true, background: true });
    expect(launch.command).toBe('halfdesk.exe');
    expect(launch.args).toEqual([
      'cli.js', '--extension', '--browser', 'msedge', '--profile-dir-name', 'Profile 2', '--session-name', 'Sales desk',
      '--session-color', 'green', '--resume-session', '--background', '--caps', 'vision', '--output-dir', 'out',
      '--init-script', 'links.js',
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
    const present = new Set([join(root, 'Profile 3', 'Extensions', store), join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe')]);
    const deps: LocateDeps = {
      platform: 'win32',
      env: { LOCALAPPDATA: join('C:', 'Users', 'me', 'AppData', 'Local'), PROGRAMFILES: join('C:', 'Program Files') },
      home: join('C:', 'Users', 'me'),
      exists: (path) => present.has(path),
      list: (path) => (path === root ? ['Profile 3', 'System Profile', 'Default', 'Crashpad', 'Profile 10'] : []),
    };
    expect(listProfiles('chrome', deps, store)).toEqual([
      { dir: 'Default', extension: false },
      { dir: 'Profile 3', extension: true },
      { dir: 'Profile 10', extension: false },
    ]);
    // Not published yet: an unpacked extension has no folder of its own, so nothing is found by folder.
    expect(listProfiles('chrome', deps, null).some((profile) => profile.extension)).toBe(false);
    expect(findBrowser('chrome', deps)).toBe(join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'));
    expect(findBrowser('msedge', deps)).toBeNull();
    const test = { ...deps, env: { ...deps.env, HALFDESK_TEST_INSTANCE: '1', HALFDESK_BROWSER_EXECUTABLE: 'test-chromium.exe', HALFDESK_BROWSER_USER_DATA: 'test-profile' } };
    expect(findBrowser('chrome', { ...test, exists: (path) => path === 'test-chromium.exe' })).toBe('test-chromium.exe');
    expect(listProfiles('chrome', { ...test, list: (path) => (path === 'test-profile' ? ['Default'] : []) })).toEqual([{ dir: 'Default', extension: false }]);
  });
});
