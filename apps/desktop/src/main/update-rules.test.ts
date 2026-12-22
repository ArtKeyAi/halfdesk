import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkWouldInterrupt,
  compareVersions,
  DEFAULT_UPDATE_SETTINGS,
  feedFile,
  feedOffersNothing,
  feedUrl,
  initialStatus,
  installErrorText,
  launchEnv,
  mayUseTestServer,
  NO_SERVER,
  nextStatus,
  readFeed,
  resolveServerUrl,
  unsupportedReason,
  UPDATE_TEST_FOLDER,
  usesBuiltServer,
  type UpdaterEvent,
} from './update-rules';

describe('server and feed', () => {
  it('uses the built-in server, and an override only where one is allowed', () => {
    expect(resolveServerUrl({ built: 'https://dash.example/', override: 'http://127.0.0.1:9000', overridable: false })).toBe('https://dash.example');
    expect(resolveServerUrl({ built: 'https://dash.example', override: 'http://127.0.0.1:9000/', overridable: true })).toBe('http://127.0.0.1:9000');
    expect(resolveServerUrl({ built: '', override: '  ', overridable: true })).toBeNull();
    expect(resolveServerUrl({ built: 'file:///etc', override: undefined, overridable: false })).toBeNull();
  });

  it('takes another server and test keys only in a development run, the update-test build or the self-test', () => {
    const release = { packaged: true, updateTest: false, selfTest: false };
    expect(mayUseTestServer(release)).toBe(false);
    expect(mayUseTestServer({ ...release, packaged: false })).toBe(true);
    expect(mayUseTestServer({ ...release, updateTest: true })).toBe(true);
    expect(mayUseTestServer({ ...release, selfTest: true })).toBe(true);
  });

  it('uses the built-in server only in the installed app and the update-test build', () => {
    const installed = { packaged: true, testInstance: false, updateTest: false };
    expect(usesBuiltServer(installed)).toBe(true);
    expect(usesBuiltServer({ ...installed, packaged: false })).toBe(false);
    expect(usesBuiltServer({ ...installed, testInstance: true })).toBe(false);
    expect(usesBuiltServer({ ...installed, testInstance: true, updateTest: true })).toBe(true);
  });

  it('has one folder per channel', () => {
    const release = resolveServerUrl({ built: 'https://api.halfdesk.io', override: undefined, overridable: false });
    expect(feedUrl(release!, 'stable')).toBe('https://api.halfdesk.io/updates/stable/');
    expect(feedUrl('https://dash.example', 'stable')).toBe('https://dash.example/updates/stable/');
    expect(feedUrl('http://127.0.0.1:8787/api', 'beta')).toBe('http://127.0.0.1:8787/api/updates/beta/');
  });

  it('says why a build cannot update', () => {
    const base = { server: 'https://dash.example', packaged: true, devOverride: false, platform: 'win32' as const, linuxUpdatable: false };
    expect(unsupportedReason(base)).toBeNull();
    expect(unsupportedReason({ ...base, server: null })).toBe(NO_SERVER);
    expect(unsupportedReason({ ...base, packaged: false })).toMatch(/development run/);
    expect(unsupportedReason({ ...base, packaged: false, devOverride: true })).toBeNull();
    expect(unsupportedReason({ ...base, platform: 'linux' })).toMatch(/can't update itself/);
  });
});

describe('the feed answer', () => {
  const answer = {
    version: '0.9.1',
    releaseNotes: [
      { version: '0.9.1', note: 'Faster runs.' },
      { version: '0.9.0', note: null },
    ],
    files: [
      { url: 'Halfdesk-0.9.1-arm64-mac.zip', size: 100 },
      { url: 'Halfdesk-0.9.1-arm64.dmg', size: 120 },
    ],
  };

  it('offers the .dmg on a Mac without a Developer ID, from the feed itself', () => {
    const found = readFeed(answer, { feed: 'http://127.0.0.1:8787/updates/stable/', kind: '.dmg', manual: true, arch: 'arm64' });
    expect(found).toEqual({ version: '0.9.1', notes: '## 0.9.1\n\nFaster runs.', bytes: 120, manualUrl: 'http://127.0.0.1:8787/updates/stable/Halfdesk-0.9.1-arm64.dmg' });
  });

  it('never sends the browser to plain http elsewhere', () => {
    const files = [{ url: 'http://elsewhere.example/x.dmg', size: 1 }];
    expect(readFeed({ version: '1.0.0', files }, { feed: 'https://dash.example/updates/stable/', kind: '.dmg', manual: true, arch: 'arm64' }).manualUrl).toBeNull();
  });
});

describe('status from updater events', () => {
  const run = (events: UpdaterEvent[]) =>
    events.reduce((status, event, index) => nextStatus(status, event, 1000 + index), initialStatus('0.9.0', DEFAULT_UPDATE_SETTINGS, null));
  const update = { version: '0.9.1', notes: 'Notes', bytes: 5, manualUrl: null };

  it('goes from a check to ready', () => {
    const status = run([{ type: 'checking' }, { type: 'available', update }, { type: 'progress', percent: 41.7 }]);
    expect(status).toMatchObject({ phase: 'downloading', version: '0.9.1', percent: 41, lastChecked: 1001 });
    expect(nextStatus(status, { type: 'downloaded' }, 2000)).toMatchObject({ phase: 'ready', percent: 100 });
  });

  it('keeps what it found through a failed download, and clears it when nothing is newer', () => {
    const failed = run([{ type: 'checking' }, { type: 'available', update }, { type: 'progress', percent: 10 }, { type: 'error', message: 'Broke' }]);
    expect(failed).toMatchObject({ phase: 'error', version: '0.9.1', message: 'Broke', percent: null, lastChecked: 1001 });
    expect(run([{ type: 'checking' }, { type: 'none' }])).toMatchObject({ phase: 'idle', version: null, lastChecked: 1001 });
  });

  it('stays ready when the install fails, so Restart tries again, and says why in words', () => {
    const ready = run([{ type: 'checking' }, { type: 'available', update }, { type: 'downloaded' }]);
    const message = installErrorText(new Error('Command pkexec exited with code 126'));
    expect(message).toMatch(/needs your password/);
    const refused = nextStatus(ready, { type: 'installFailed', message }, 3000);
    expect(refused).toMatchObject({ phase: 'ready', version: '0.9.1', percent: 100, message });
    expect(checkWouldInterrupt(refused)).toBe(true);
  });

  it('tells a password that was not given from an installer or a folder that refused', () => {
    expect(installErrorText(new Error('Command pkexec exited with code 100'))).toMatch(/package installer/);
    expect(installErrorText(new Error("EACCES: permission denied, unlink '/opt/Halfdesk.AppImage'"))).toMatch(/can't replace its own file/);
    expect(installErrorText(new Error('Something else'))).toBe('Something else');
  });

  it('stays unsupported', () => {
    const status = initialStatus('0.9.0', DEFAULT_UPDATE_SETTINGS, NO_SERVER);
    expect(nextStatus(status, { type: 'checking' }, 1)).toBe(status);
  });
});

describe('launch environment', () => {
  const folders = { home: 'H', appData: 'A', temp: () => 'T' };

  it('isolates the update-test build with no variables of its own, and lets the environment win', () => {
    expect(launchEnv({ flavour: 'updatetest', selfTest: false, env: {}, folders })).toEqual({
      HALFDESK_TEST_INSTANCE: '1',
      HALFDESK_USER_DATA: join('A', UPDATE_TEST_FOLDER),
      HALFDESK_SUITES_DIR: join('H', UPDATE_TEST_FOLDER),
      HALFDESK_KEYCHAIN_SERVICE: UPDATE_TEST_FOLDER,
    });
    expect(
      launchEnv({ flavour: 'updatetest', selfTest: false, env: { HALFDESK_USER_DATA: 'X', HALFDESK_SUITES_DIR: 'Y', HALFDESK_KEYCHAIN_SERVICE: 'Z' }, folders }),
    ).toEqual({ HALFDESK_TEST_INSTANCE: '1' });
  });

  it('gives the self-test a fresh data folder, and leaves a normal build alone', () => {
    expect(launchEnv({ flavour: 'updatetest', selfTest: true, env: {}, folders })).toMatchObject({ HALFDESK_TEST_INSTANCE: '1', HALFDESK_USER_DATA: 'T' });
    expect(launchEnv({ flavour: undefined, selfTest: false, env: {}, folders })).toEqual({});
  });
});

describe('the quick check', () => {
  it('reads the right feed file for each system', () => {
    expect(feedFile('darwin', 'arm64')).toBe('latest-mac.yml');
    expect(feedFile('win32', 'x64')).toBe('latest.yml');
    expect(feedFile('linux', 'x64')).toBe('latest-linux.yml');
    expect(feedFile('linux', 'arm64')).toBe('latest-linux-arm64.yml');
  });

  it('orders versions, pre-releases before their release', () => {
    expect(compareVersions('0.1.4', '0.1.3')).toBe(1);
    expect(compareVersions('0.1.3', '0.1.3')).toBe(0);
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1);
    expect(compareVersions('0.2.0-beta.2', '0.2.0')).toBe(-1);
    expect(compareVersions('0.2.0-beta.10', '0.2.0-beta.2')).toBe(1);
    expect(compareVersions('0.2.0-beta', '0.2.0-beta.1')).toBe(-1);
    expect(compareVersions('nonsense', '0.1.3')).toBeNull();
  });

  it('says up to date only when the feed has nothing newer, and hands anything unclear to the full check', () => {
    const feed = (version: string) => `version: ${version}\nfiles:\n  - url: Halfdesk-${version}-arm64-mac.zip\n    sha512: abc\nreleaseDate: '2026-12-13T10:00:00.000Z'\n`;
    expect(feedOffersNothing(feed('0.1.3'), '0.1.3')).toBe(true);
    expect(feedOffersNothing(feed('0.1.2'), '0.1.3')).toBe(true);
    expect(feedOffersNothing(feed('0.1.4'), '0.1.3')).toBe(false);
    expect(feedOffersNothing("version: '0.1.4'\n", '0.1.3')).toBe(false);
    expect(feedOffersNothing('<html>Not found</html>', '0.1.3')).toBeNull();
  });
});
