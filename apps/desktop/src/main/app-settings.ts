import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppTheme, UpdateSettings } from '@halfdesk/types';

/** Main's own settings, kept in `app-settings.json` in the app's data folder. */
export interface StoredSettings {
  /**
   * The user's own choice, from Settings or the chat. Undefined until they make one, which means on: Halfdesk starts
   * with the computer by default (the user's answer, 2026-12-04).
   */
  startAtLogin: boolean | undefined;
  /** The default was registered with the OS once. Later starts leave it alone, so a login item removed in the OS stays removed. */
  startAtLoginDefaulted: boolean;
  /** The one-time "Halfdesk keeps running in the tray" notice was shown. */
  trayNoticeShown: boolean;
  /** macOS: the one-time "Move to Applications?" question was asked (answered either way). */
  moveAsked: boolean;
  /** Light, dark, or the system's (the default). */
  theme: AppTheme;
  /** M8: automatic update checks (on by default) and the channel (stable by default). */
  updates: UpdateSettings;
}

const FILE = 'app-settings.json';

/**
 * Reads the settings file. A missing or unreadable file gives the defaults: start at login not chosen (so on), the
 * system's theme, and update checks on the stable channel.
 */
export function readAppSettings(dir: string): StoredSettings {
  let raw: unknown = null;
  try {
    raw = JSON.parse(readFileSync(join(dir, FILE), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[main] ${FILE} is unreadable; using defaults.`);
  }
  const value = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const theme = value['theme'] === 'light' || value['theme'] === 'dark' ? value['theme'] : 'system';
  const updates = typeof value['updates'] === 'object' && value['updates'] !== null ? (value['updates'] as Record<string, unknown>) : {};
  // Before 2026-12-04 every save wrote `startAtLogin: false`, so a false is the user's choice only with
  // `startAtLoginChosen`. A true always was: only the user could turn it on.
  const login = value['startAtLogin'];
  return {
    startAtLogin: login === true || (login === false && value['startAtLoginChosen'] === true) ? login : undefined,
    startAtLoginDefaulted: value['startAtLoginDefaulted'] === true,
    trayNoticeShown: value['trayNoticeShown'] === true,
    moveAsked: value['moveAsked'] === true,
    theme,
    updates: { autoCheck: updates['autoCheck'] !== false, channel: updates['channel'] === 'beta' ? 'beta' : 'stable' },
  };
}

/** Writes through a temporary file, so a crash mid-write never leaves half a file. */
export function writeAppSettings(dir: string, settings: StoredSettings): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, FILE);
  const { startAtLogin, ...rest } = settings;
  const stored = startAtLogin === undefined ? rest : { startAtLogin, startAtLoginChosen: true, ...rest };
  writeFileSync(`${path}.tmp`, `${JSON.stringify(stored, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

/** Start at login as it is: the user's choice, or on when they never made one. */
export function startsAtLogin(settings: StoredSettings): boolean {
  return settings.startAtLogin ?? true;
}

/** True on the one start that registers the default: the user never chose, and it isn't registered yet. */
export function registersDefaultLogin(settings: StoredSettings): boolean {
  return settings.startAtLogin === undefined && !settings.startAtLoginDefaulted;
}

export function createSettingsStore(dir: string) {
  const firstStart = !existsSync(join(dir, FILE));
  let current = readAppSettings(dir);
  return {
    /** Nothing was ever saved here: Halfdesk's very first start with this data folder. */
    firstStart,
    get: (): StoredSettings => current,
    update(patch: Partial<StoredSettings>): StoredSettings {
      const next = { ...current, ...patch };
      writeAppSettings(dir, next);
      current = next;
      return current;
    },
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
