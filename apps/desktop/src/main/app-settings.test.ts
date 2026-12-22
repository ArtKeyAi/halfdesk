import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs', () => ({
  existsSync: (path: string) => files.has(path),
  mkdirSync: () => undefined,
  readFileSync: (path: string) => {
    const text = files.get(path);
    if (text === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return text;
  },
  writeFileSync: (path: string, text: string) => files.set(path, text),
  renameSync: (from: string, to: string) => {
    files.set(to, files.get(from)!);
    files.delete(from);
  },
}));

const { createSettingsStore, readAppSettings, registersDefaultLogin, startsAtLogin } = await import('./app-settings');

const dir = join('/data');
const file = join(dir, 'app-settings.json');

beforeEach(() => files.clear());

describe('app settings', () => {
  it('start with the defaults when the file is missing or broken, and keep what was saved', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const updates = { autoCheck: true, channel: 'stable' };
    const defaults = { startAtLogin: undefined, startAtLoginDefaulted: false, trayNoticeShown: false, moveAsked: false, theme: 'system', updates };
    expect(readAppSettings(dir)).toEqual(defaults);

    files.set(file, '{"startAtLogin": "yes"');
    expect(readAppSettings(dir)).toEqual(defaults);
    files.set(file, '{"startAtLogin": "yes"}');
    expect(readAppSettings(dir)).toEqual(defaults);

    files.set(file, '{"theme": "sepia"}');
    expect(readAppSettings(dir)).toEqual(defaults);

    createSettingsStore(dir).update({ trayNoticeShown: true, theme: 'dark', updates: { autoCheck: false, channel: 'beta' } });
    expect(readAppSettings(dir)).toEqual({ ...defaults, trayNoticeShown: true, theme: 'dark', updates: { autoCheck: false, channel: 'beta' } });
  });

  it('start at login: never chosen means on and registers once; the user’s off stays off', () => {
    // A new install, and an older one whose every save wrote `startAtLogin: false`: never chosen, so on.
    for (const text of [null, '{"startAtLogin": false, "theme": "dark"}']) {
      files.clear();
      if (text) files.set(file, text);
      const store = createSettingsStore(dir);
      expect(startsAtLogin(store.get())).toBe(true);
      expect(registersDefaultLogin(store.get())).toBe(true);
      store.update({ startAtLoginDefaulted: true });
      expect(registersDefaultLogin(readAppSettings(dir))).toBe(false);
      expect(startsAtLogin(readAppSettings(dir))).toBe(true);
    }

    // The user turns it off: their choice is kept, and the default never turns it back on.
    createSettingsStore(dir).update({ startAtLogin: false });
    const off = readAppSettings(dir);
    expect(off.startAtLogin).toBe(false);
    expect(startsAtLogin(off)).toBe(false);
    expect(registersDefaultLogin({ ...off, startAtLoginDefaulted: false })).toBe(false);

    // An older install where the user turned it on keeps it on, as their choice.
    files.set(file, '{"startAtLogin": true}');
    expect(readAppSettings(dir).startAtLogin).toBe(true);
    expect(registersDefaultLogin(readAppSettings(dir))).toBe(false);
  });
});
