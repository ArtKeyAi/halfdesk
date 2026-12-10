import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BROWSER_EXTENSION_IDS } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { hostManifest, hostWrapper, registrationTargets } from './host';

/** The Windows installer's own manifests and wrappers (apps/desktop/build/browser-host). */
const shipped = (file: string) => readFileSync(fileURLToPath(new URL(`../../../desktop/build/browser-host/${file}`, import.meta.url)), 'utf8');

describe("M12: the native messaging host's manifest and registration", () => {
  it("lets only Halfdesk's extension ids run the host, in the app's manifests and the installer's", () => {
    expect(hostManifest({ path: 'C:\\data\\browser\\host\\halfdesk-browser-chrome.cmd', ids: ['a'.repeat(32), 'b'.repeat(32)] })).toEqual({
      name: 'io.halfdesk.browser',
      description: 'Halfdesk: pairs its browser extension with the app on this computer.',
      path: 'C:\\data\\browser\\host\\halfdesk-browser-chrome.cmd',
      type: 'stdio',
      allowed_origins: [`chrome-extension://${'a'.repeat(32)}/`, `chrome-extension://${'b'.repeat(32)}/`],
    });
    for (const kind of ['chrome', 'msedge'] as const) {
      expect(JSON.parse(shipped(`io.halfdesk.browser.${kind}.json`))).toEqual(hostManifest({ path: `halfdesk-browser-${kind}.cmd`, ids: BROWSER_EXTENSION_IDS }));
      const wrapper = shipped(`halfdesk-browser-${kind}.cmd`);
      expect(wrapper).toContain(`set "HALFDESK_BROWSER_IDS=${BROWSER_EXTENSION_IDS.join(',')}"`);
      expect(wrapper).toContain(`set "HALFDESK_BROWSER_KIND=${kind}"`);
    }
    const sh = hostWrapper({ platform: 'linux', browser: 'msedge', exe: "/opt/Half'desk/halfdesk", script: '/d/host.mjs', ids: ['x'], dataDir: '/tmp/test data' });
    expect(sh.file).toBe('halfdesk-browser-msedge.sh');
    expect(sh.text).toContain(`export HALFDESK_USER_DATA='/tmp/test data'`);
    expect(sh.text).toContain(`exec '/opt/Half'\\''desk/halfdesk' '/d/host.mjs' "$@"`);
  });

  it("registers the installed app for Chrome and Edge, a test instance for its test browser only, and a dev run nowhere", () => {
    const home = '/home/me';
    const test = { userData: '/tmp/test-profile' };
    const testEnv = { HALFDESK_TEST_INSTANCE: '1' };
    expect(registrationTargets({ platform: 'win32', env: {}, home: 'C:\\Users\\me', packaged: true, test: null })).toEqual([
      { browser: 'chrome', registry: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\io.halfdesk.browser' },
      { browser: 'msedge', registry: 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\io.halfdesk.browser' },
    ]);
    expect(registrationTargets({ platform: 'darwin', env: {}, home: '/Users/me', packaged: true, test: null })).toEqual([
      { browser: 'chrome', file: '/Users/me/Library/Application Support/Google/Chrome/NativeMessagingHosts/io.halfdesk.browser.json' },
      { browser: 'msedge', file: '/Users/me/Library/Application Support/Microsoft Edge/NativeMessagingHosts/io.halfdesk.browser.json' },
    ]);
    expect(registrationTargets({ platform: 'linux', env: {}, home, packaged: true, test: null })).toEqual([
      { browser: 'chrome', file: '/home/me/.config/google-chrome/NativeMessagingHosts/io.halfdesk.browser.json' },
      { browser: 'msedge', file: '/home/me/.config/microsoft-edge/NativeMessagingHosts/io.halfdesk.browser.json' },
    ]);
    // A test instance, packaged or not: its test browser only, never Chrome's or Edge's places.
    for (const packaged of [true, false]) {
      expect(registrationTargets({ platform: 'win32', env: testEnv, home, packaged, test })).toEqual([
        { browser: 'chrome', registry: 'HKCU\\Software\\Chromium\\NativeMessagingHosts\\io.halfdesk.browser' },
      ]);
      for (const platform of ['darwin', 'linux'] as const) {
        expect(registrationTargets({ platform, env: testEnv, home, packaged, test })).toEqual([{ browser: 'chrome', file: '/tmp/test-profile/NativeMessagingHosts/io.halfdesk.browser.json' }]);
      }
      for (const platform of ['win32', 'darwin', 'linux'] as const) expect(registrationTargets({ platform, env: testEnv, home, packaged, test: null })).toEqual([]);
    }
    // A development run, without a test browser: nowhere.
    for (const platform of ['win32', 'darwin', 'linux'] as const) expect(registrationTargets({ platform, env: {}, home, packaged: false, test: null })).toEqual([]);
  });
});
