import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { browserLaunch, browserState, sessionColor, SESSION_COLORS, tokenOf } from './launch';
import { findBrowser, listProfiles, type LocateDeps } from './locate';

describe('M10: the browser token, launch and state', () => {
  it("takes the token from the extension's whole line or the value alone, and refuses anything else", () => {
    const token = 'qJ3x_Vb-9kTn2LwP0aZ8yR5uE1oC7sD4fG6hK2mN3pQ';
    expect(tokenOf(`PLAYWRIGHT_MCP_EXTENSION_TOKEN=${token}`)).toBe(token);
    expect(tokenOf(`  "${token}"\n`)).toBe(token);
    expect(tokenOf('not a token at all')).toBeNull();
    expect(tokenOf('PLAYWRIGHT_MCP_EXTENSION_TOKEN=')).toBeNull();
  });

  it('starts Playwright MCP on the extension, with the token only in its environment', () => {
    const launch = browserLaunch({
      cli: 'cli.js',
      node: 'halfdesk.exe',
      browser: 'msedge',
      profile: 'Profile 2',
      token: 'secret-token-value',
      session: { name: 'Sales desk', color: 'green' },
      vision: true,
      background: true,
      outputDir: 'out',
      initScript: 'links.js',
    });
    expect(launch.command).toBe('halfdesk.exe');
    expect(launch.args).toEqual([
      'cli.js', '--extension', '--browser', 'msedge', '--profile-dir-name', 'Profile 2', '--session-name', 'Sales desk',
      '--session-color', 'green', '--resume-session', '--background', '--caps', 'vision', '--output-dir', 'out',
      '--init-script', 'links.js',
    ]);
    expect(launch.args.join(' ')).not.toContain('secret-token-value');
    expect(launch.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', PLAYWRIGHT_MCP_EXTENSION_TOKEN: 'secret-token-value' });
    // Automatic: the profile the person browses with is Playwright's pick, so no folder is named.
    const auto = browserLaunch({ cli: 'cli.js', node: 'n', browser: 'chrome', profile: null, token: 't', session: { name: 'S', color: 'red' }, vision: false, background: false, outputDir: 'o', initScript: 'i' });
    expect(auto.args).not.toContain('--profile-dir-name');
    expect(auto.args).not.toContain('--background');
    expect(SESSION_COLORS).toContain(sessionColor('suite-1'));
    expect(sessionColor('suite-1')).toBe(sessionColor('suite-1'));
  });

  it('walks the steps: browser, extension, token, test', () => {
    expect(browserState(false, true, true, null)).toBe('no-browser');
    expect(browserState(true, false, false, null)).toBe('install');
    expect(browserState(true, true, false, null)).toBe('connect');
    expect(browserState(true, false, true, null)).toBe('test');
    expect(browserState(true, true, true, { ok: true, at: 1, error: null })).toBe('ready');
    expect(browserState(true, true, true, { ok: false, at: 1, error: 'no' })).toBe('failed');
  });

  it("lists profiles by folder name, and finds the extension only by its folder; a test instance's browser wins", () => {
    const root = join('C:', 'Users', 'me', 'AppData', 'Local', 'Google', 'Chrome', 'User Data');
    const present = new Set([join(root, 'Profile 3', 'Extensions', 'mmlmfjhmonkocbjadbfplnigmagldckm'), join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe')]);
    const deps: LocateDeps = {
      platform: 'win32',
      env: { LOCALAPPDATA: join('C:', 'Users', 'me', 'AppData', 'Local'), PROGRAMFILES: join('C:', 'Program Files') },
      home: join('C:', 'Users', 'me'),
      exists: (path) => present.has(path),
      list: (path) => (path === root ? ['Profile 3', 'System Profile', 'Default', 'Crashpad', 'Profile 10'] : []),
    };
    expect(listProfiles('chrome', deps)).toEqual([
      { dir: 'Default', extension: false },
      { dir: 'Profile 3', extension: true },
      { dir: 'Profile 10', extension: false },
    ]);
    expect(findBrowser('chrome', deps)).toBe(join('C:', 'Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'));
    expect(findBrowser('msedge', deps)).toBeNull();
    const test = { ...deps, env: { ...deps.env, HALFDESK_TEST_INSTANCE: '1', HALFDESK_BROWSER_EXECUTABLE: 'test-chromium.exe', HALFDESK_BROWSER_USER_DATA: 'test-profile' } };
    expect(findBrowser('chrome', { ...test, exists: (path) => path === 'test-chromium.exe' })).toBe('test-chromium.exe');
    expect(listProfiles('chrome', { ...test, list: (path) => (path === 'test-profile' ? ['Default'] : []) })).toEqual([{ dir: 'Default', extension: false }]);
  });
});
