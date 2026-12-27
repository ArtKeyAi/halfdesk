import { SuiteId } from '@halfdesk/types';
import { suiteArg } from './suite-launch';

/**
 * M6e: the text of a suite's shortcuts and the record that keeps them in sync. A suite's name comes from its files, so
 * it's untrusted: control characters are dropped everywhere (a newline would add a line to a desktop entry), and
 * Windows' reserved characters and device names never reach a file name.
 */

const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const RESERVED = /[<>:"/\\|?*]/g;
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const MAX_FILE_NAME = 64;
const MAX_NAME = 100;

/** The name shown for a suite outside the app (a window title, a desktop entry): one line, never empty. */
export function displayName(name: string): string {
  const clean = name.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, MAX_NAME).join('').trim() || 'Suite';
}

/** A suite's name as a shortcut's file name, without the extension. Safe on every system. */
export function shortcutBaseName(name: string, suiteId: SuiteId): string {
  const clean = name.replace(CONTROL, '').replace(RESERVED, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  let cut = chars.slice(0, MAX_FILE_NAME).join('');
  // A long name ends at a word, unless that would leave too little of it.
  if (chars.length > MAX_FILE_NAME && chars[MAX_FILE_NAME] !== ' ') {
    const space = cut.lastIndexOf(' ');
    if (space >= MAX_FILE_NAME / 2) cut = cut.slice(0, space);
  }
  const base = cut.replace(/^[.\s]+|[.\s]+$/g, '');
  if (!base) return `Suite ${suiteId}`;
  return DEVICE.test(base) ? `${base} suite` : base;
}

/**
 * The first name not taken: `Blog`, then `Blog (2)`, `Blog (3)`… `taken` is true for a file Halfdesk didn't make
 * for this suite, which is never overwritten.
 */
export function freeName(base: string, suiteId: SuiteId, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; n <= 99; n++) {
    const name = `${base} (${n})`;
    if (!taken(name)) return name;
  }
  return `${base} (${suiteId})`;
}

/** A desktop entry's string value: one line, with backslashes escaped (freedesktop Desktop Entry spec). */
const entryValue = (text: string) => text.replace(CONTROL, ' ').replace(/\\/g, '\\\\');

/**
 * Linux: a suite's desktop entry id, named by its id so a rename rewrites the entry in place. Its window takes the same
 * id as its WM_CLASS and Wayland app id, which docks match to the entry.
 */
export function suiteDesktopId(suiteId: SuiteId): string {
  return `halfdesk-suite-${suiteId}`;
}

/** Linux: the desktop entry. `exec` is the app's start command (`desktopCommand`); the suite argument is added here. */
export function suiteDesktopEntry(options: { suiteId: SuiteId; name: string; exec: string; icon: string }): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${entryValue(displayName(options.name))}`,
    'Comment=An AI Suite in Halfdesk',
    `Exec=${options.exec.replace(CONTROL, '')} ${suiteArg(options.suiteId)}`,
    `Icon=${entryValue(options.icon)}`,
    'Terminal=false',
    'Categories=Office;',
    `StartupWMClass=${suiteDesktopId(options.suiteId)}`,
    `X-Halfdesk-Suite=${options.suiteId}`,
    '',
  ].join('\n');
}

const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * macOS: the launcher app's script. `open -n` starts a second Halfdesk, which hands the suite to the running one
 * (`second-instance`) and quits; with none running, it's the one that starts.
 */
export function macLauncherScript(appBundle: string, suiteId: SuiteId): string {
  return `#!/bin/sh\nexec /usr/bin/open -n -a ${shellQuote(appBundle)} --args ${suiteArg(suiteId)}\n`;
}

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** macOS: the launcher app's Info.plist. It stays out of the Dock (`LSUIElement`): Halfdesk's window is the app. */
export function macInfoPlist(options: { name: string; bundleId: string }): string {
  const entries: Array<[string, string]> = [
    ['CFBundleName', displayName(options.name)],
    ['CFBundleDisplayName', displayName(options.name)],
    ['CFBundleIdentifier', options.bundleId],
    ['CFBundleExecutable', 'launcher'],
    ['CFBundleIconFile', 'icon'],
    ['CFBundlePackageType', 'APPL'],
    ['CFBundleVersion', '1'],
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    ...entries.map(([key, value]) => `  <key>${key}</key>\n  <string>${escapeXml(value)}</string>`),
    '  <key>LSUIElement</key>\n  <true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** What Halfdesk made for one suite: the files it wrote and what its icon was drawn from. */
export interface ShortcutRecord {
  /** The suite's name when the shortcuts were written. */
  name: string;
  /** Absolute paths of the shortcuts Halfdesk wrote. Only these are ever changed or removed. */
  files: string[];
  /** What the icon was drawn from (`iconSource`), so a change redraws it. */
  icon: string;
}

export type ShortcutRegistry = Record<SuiteId, ShortcutRecord>;

/** Reads `shortcuts.json`'s content. Anything malformed is dropped, so a bad file can't point at a stranger's files. */
export function parseRegistry(raw: unknown): ShortcutRegistry {
  const registry: ShortcutRegistry = {};
  if (typeof raw !== 'object' || raw === null) return registry;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!SuiteId.safeParse(id).success || typeof value !== 'object' || value === null) continue;
    const { name, files, icon } = value as Record<string, unknown>;
    if (typeof name !== 'string' || typeof icon !== 'string' || !Array.isArray(files)) continue;
    registry[id] = { name, icon, files: files.filter((file): file is string => typeof file === 'string') };
  }
  return registry;
}

/** What `suites.changed` asks of the shortcuts: suites that seem gone, and suites whose name or icon changed. */
export interface SyncPlan {
  gone: SuiteId[];
  refresh: SuiteId[];
}

export function planSync<S extends { id: SuiteId; name: string }>(registry: ShortcutRegistry, suites: readonly S[], iconSource: (suite: S) => string): SyncPlan {
  const byId = new Map(suites.map((suite) => [suite.id, suite]));
  const plan: SyncPlan = { gone: [], refresh: [] };
  for (const [id, record] of Object.entries(registry)) {
    const suite = byId.get(id);
    if (!suite) plan.gone.push(id);
    else if (suite.name !== record.name || iconSource(suite) !== record.icon) plan.refresh.push(id);
  }
  return plan;
}
