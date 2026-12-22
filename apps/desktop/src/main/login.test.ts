import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Electron and the filesystem are mocked: these tests never touch a real login item or autostart folder.
const electron = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    setLoginItemSettings: vi.fn(),
    getLoginItemSettings: vi.fn(() => ({ wasOpenedAtLogin: false })),
    getPath: vi.fn(() => '/home/me/.config'),
  },
}));
const fs = vi.hoisted(() => ({
  mkdir: vi.fn(async () => undefined),
  rm: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => undefined),
}));
vi.mock('electron', () => electron);
vi.mock('node:fs/promises', () => fs);

const { autostartEntry, desktopExecArg, followProgram, launchTarget, setStartAtLogin, startsHidden } = await import('./login');
const { suiteDesktopEntry } = await import('./shortcut-files');

const realPlatform = process.platform;
const setPlatform = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform });
const realExecPath = process.execPath;

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  setPlatform(realPlatform);
  process.execPath = realExecPath;
  electron.app.isPackaged = true;
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('start at login', () => {
  it('registers a Windows or macOS login item that starts hidden, and removes it', async () => {
    setPlatform('win32');
    await setStartAtLogin(true);
    await setStartAtLogin(false);
    // Named after the app id, which the uninstaller removes (build/installer.nsh).
    expect(electron.app.setLoginItemSettings.mock.calls).toEqual([
      [{ openAtLogin: true, args: ['--hidden'], name: 'app.halfdesk.desktop' }],
      [{ openAtLogin: false, args: ['--hidden'], name: 'app.halfdesk.desktop' }],
    ]);
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('writes the Linux autostart entry for the AppImage, and removes it', async () => {
    setPlatform('linux');
    vi.stubEnv('APPIMAGE', '/home/me/Apps/Dash agent.AppImage');
    const file = join('/home/me/.config', 'autostart', 'halfdesk.desktop');

    await setStartAtLogin(true);
    expect(fs.writeFile).toHaveBeenCalledWith(file, expect.stringContaining('\nExec="/home/me/Apps/Dash agent.AppImage" --hidden\n'));

    await setStartAtLogin(false);
    expect(fs.rm).toHaveBeenCalledWith(file, { force: true });
    expect(electron.app.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it('leaves the OS alone in a development run', async () => {
    electron.app.isPackaged = false;
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      setPlatform(platform);
      await setStartAtLogin(true);
    }
    expect(electron.app.setLoginItemSettings).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('never registers anything for a test instance (the update-test build and self-test are ones)', async () => {
    vi.stubEnv('HALFDESK_TEST_INSTANCE', '1');
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      setPlatform(platform);
      await setStartAtLogin(true);
    }
    expect(electron.app.setLoginItemSettings).not.toHaveBeenCalled();
    // Linux writes only into the test instance's own data folder, where a check can read it.
    expect(electron.app.getPath).not.toHaveBeenCalledWith('appData');
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    expect(fs.writeFile).toHaveBeenCalledWith(join('/home/me/.config', 'test-autostart', 'halfdesk.desktop'), expect.any(String));
  });

  it("starts the AppImage file, but not another AppImage whose terminal started this one", () => {
    setPlatform('linux');
    const mount = realpathSync(mkdtempSync(join(tmpdir(), 'halfdesk-mount-')));
    try {
      vi.stubEnv('APPIMAGE', '/home/me/Apps/Halfdesk-0.1.5-x86_64.AppImage');
      vi.stubEnv('APPDIR', mount);
      process.execPath = `${mount}/halfdesk`;
      expect(launchTarget()).toBe('/home/me/Apps/Halfdesk-0.1.5-x86_64.AppImage');

      vi.stubEnv('APPIMAGE', '/home/me/Apps/Editor.AppImage');
      process.execPath = '/opt/Halfdesk/halfdesk';
      expect(launchTarget()).toBe('/opt/Halfdesk/halfdesk');
    } finally {
      rmSync(mount, { recursive: true, force: true });
    }
  });

  it('quotes the Exec path as the desktop entry spec asks', () => {
    expect(desktopExecArg(String.raw`/opt/a "b"/$x\y%`)).toBe(String.raw`"/opt/a \\"b\\"/\\$x\\\\y%%"`);
  });

  it('starts hidden with --hidden wherever Chromium put it', () => {
    setPlatform('win32');
    expect(startsHidden(['--allow-file-access-from-files', '--hidden', 'C:\\app'])).toBe(true);
    expect(startsHidden(['C:\\app'])).toBe(false);
  });
});

describe('an AppImage at a new path', () => {
  const before = String.raw`/home/me/My "Apps"/$x\y%/Halfdesk-0.1.5-x86_64.AppImage`;
  const after = before.replace('0.1.5', '0.1.6');
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'halfdesk-entries-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is what start at login and a suite shortcut start, with everything else as it was', () => {
    // The user turned start at login off in their desktop's own settings: that stays.
    const login = (path: string) => autostartEntry(path).replace('enabled=true', 'enabled=false');
    const suite = (path: string) => suiteDesktopEntry({ suiteId: 'abcd1234', name: 'Blog', exec: desktopExecArg(path), icon: '/home/me/icon.png' });
    // Written by a version whose entries had no TryExec.
    const older = (path: string) => autostartEntry(path).replace(/^TryExec=.*\n/m, '');
    const files = [login, suite, older].map((text, index) => {
      const file = join(dir, `${index}.desktop`);
      writeFileSync(file, text(before));
      return { file, expected: text(after) };
    });

    followProgram(files.map(({ file }) => file), after);
    for (const { file, expected } of files) expect(readFileSync(file, 'utf8')).toBe(expected);
  });

  it('never brings back an entry that is gone: start at login turned off, a shortcut deleted', () => {
    const file = join(dir, 'gone.desktop');
    followProgram([file], after);
    expect(existsSync(file)).toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
  });
});
