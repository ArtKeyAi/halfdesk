import { join } from 'node:path';
import type { UpdateChannel, UpdateSettings, UpdateStatus } from '@halfdesk/types';

/**
 * M8: the updater's rules, kept free of Electron so they can be tested: which server a run talks to, the feed's URL,
 * what the feed's answer means, and how the updater's events move the status the UI and the chat see.
 */

/** Automatic checks: 30 seconds after start, then every 4 hours (the user's decision, 2026-11-30). */
export const FIRST_CHECK_MS = 30_000;
export const CHECK_EVERY_MS = 4 * 60 * 60_000;

export const NO_SERVER = "Updates and the marketplace aren't set up in this build.";
export const DEV_RUN = "A development run doesn't update itself.";
export const LINUX_UNPACKED = "This copy of Halfdesk can't update itself. Get the new version from the website.";

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { autoCheck: true, channel: 'stable' };

const NOTES_MAX = 20_000;
const MESSAGE_MAX = 2_000;

/**
 * Whether this run may take another server (`HALFDESK_SERVER_URL`) and test signing keys
 * (`HALFDESK_MARKET_TEST_KEYS`) from the environment: a development run, the update-test build or the update
 * self-test. A release build never does, test instance or not.
 */
export function mayUseTestServer(options: { packaged: boolean; updateTest: boolean; selfTest: boolean }): boolean {
  return !options.packaged || options.updateTest || options.selfTest;
}

/**
 * Whether this run uses the server built into it, which in a release build is the real one: only the installed app
 * does, never a development run or a test instance (they use `HALFDESK_SERVER_URL` alone). The update-test build is the
 * exception: its built-in server is the local test one.
 */
export function usesBuiltServer(options: { packaged: boolean; testInstance: boolean; updateTest: boolean }): boolean {
  return options.updateTest || (options.packaged && !options.testInstance);
}

/**
 * The server this run talks to: the one built in (where `usesBuiltServer`), or `HALFDESK_SERVER_URL` where an
 * override is allowed (`mayUseTestServer`). Null when there's none, or it isn't an http(s) URL. No trailing slash.
 */
export function resolveServerUrl(options: { built: string | undefined; override: string | undefined; overridable: boolean }): string | null {
  const override = options.overridable ? options.override?.trim() : '';
  const value = override || options.built?.trim() || '';
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** One folder per channel, each in electron-builder's own layout (`latest.yml`, `latest-mac.yml`, `latest-linux.yml`). */
export function feedUrl(server: string, channel: UpdateChannel): string {
  return `${server}/updates/${channel}/`;
}

/** The feed file electron-updater reads for this system (its `getChannelFilePrefix`): `latest-mac.yml` and so on. */
export function feedFile(platform: NodeJS.Platform, arch: string): string {
  if (platform === 'darwin') return 'latest-mac.yml';
  if (platform === 'linux') return arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${arch}.yml`;
  return 'latest.yml';
}

/** The `version:` line of a feed file, or null when there's none. */
export function feedVersion(text: string): string | null {
  const match = /^version:[ \t]*['"]?([0-9A-Za-z.+-]+)['"]?[ \t]*$/m.exec(text);
  return match?.[1] ?? null;
}

/**
 * Semantic version order (build metadata ignored): negative when `a` is older than `b`, 0 when equal, positive when
 * newer. Null when either isn't a version.
 */
export function compareVersions(a: string, b: string): number | null {
  const parse = (value: string) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let index = 1; index <= 3; index++) {
    const difference = Number(x[index]) - Number(y[index]);
    if (difference !== 0) return Math.sign(difference);
  }
  // A pre-release is older than its release; pre-releases compare part by part, numbers below words.
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0;
  const left = x[4].split('.');
  const right = y[4].split('.');
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    if (left[index] === undefined) return -1;
    if (right[index] === undefined) return 1;
    const [l, r] = [left[index]!, right[index]!];
    const numeric = /^\d+$/.test(l) && /^\d+$/.test(r);
    const order = numeric ? Math.sign(Number(l) - Number(r)) : /^\d+$/.test(l) ? -1 : /^\d+$/.test(r) ? 1 : l < r ? -1 : l > r ? 1 : 0;
    if (order !== 0) return order;
  }
  return 0;
}

/**
 * The quick check: whether the feed offers nothing newer than this version, read straight from the feed file. True
 * means "up to date" with no more work; false or null hand over to electron-updater's full check (which also applies
 * the staged rollout and reports errors).
 */
export function feedOffersNothing(text: string, current: string): boolean | null {
  const latest = feedVersion(text);
  const order = latest ? compareVersions(latest, current) : null;
  return order === null ? null : order <= 0;
}

/** Why this run can't update itself, or null when it can. */
export function unsupportedReason(options: {
  server: string | null;
  packaged: boolean;
  /** A development run with `HALFDESK_SERVER_URL` set: it checks and downloads, but never installs. */
  devOverride: boolean;
  platform: NodeJS.Platform;
  /** Linux: running as an AppImage or from the deb package. */
  linuxUpdatable: boolean;
}): string | null {
  if (!options.server) return NO_SERVER;
  if (!options.packaged && !options.devOverride) return DEV_RUN;
  if (options.platform === 'linux' && options.packaged && !options.linuxUpdatable) return LINUX_UNPACKED;
  return null;
}

/** Squirrel.Mac refuses an app without a Developer ID signature: until it has one, Download opens the `.dmg` instead. */
export function needsManualDownload(platform: NodeJS.Platform, macSigned: boolean): boolean {
  return platform === 'darwin' && !macSigned;
}

/** The parts of electron-updater's `UpdateInfo` the status uses. */
export interface FeedAnswer {
  version: string;
  releaseNotes?: string | ReadonlyArray<{ version: string; note: string | null }> | null;
  files?: ReadonlyArray<{ url: string; size?: number }>;
}

/** What a newer version brings, as the status shows it. */
export interface FoundUpdate {
  version: string;
  notes: string | null;
  bytes: number | null;
  manualUrl: string | null;
}

/** Which file this system downloads: the extension it ends with. */
export function downloadKind(platform: NodeJS.Platform, manual: boolean, linuxPackage: 'appimage' | 'deb' | null): string {
  if (platform === 'win32') return '.exe';
  if (platform === 'darwin') return manual ? '.dmg' : '.zip';
  return linuxPackage === 'deb' ? '.deb' : '.AppImage';
}

/**
 * Reads the feed's answer. `manualUrl` is the `.dmg` for this Mac's architecture (else any), resolved against the
 * feed, and only over https or from the feed's own server, so a feed can't send the browser anywhere else.
 */
export function readFeed(answer: FeedAnswer, options: { feed: string; kind: string; manual: boolean; arch: string }): FoundUpdate {
  const files = answer.files ?? [];
  const matching = files.filter((file) => file.url.toLowerCase().endsWith(options.kind.toLowerCase()));
  const file = matching.find((item) => item.url.includes(options.arch)) ?? matching[0] ?? (options.manual ? undefined : files[0]);
  let manualUrl: string | null = null;
  if (options.manual && file) {
    try {
      const url = new URL(file.url, options.feed);
      if (url.protocol === 'https:' || url.origin === new URL(options.feed).origin) manualUrl = url.toString();
    } catch {
      manualUrl = null;
    }
  }
  return {
    version: answer.version,
    notes: notesText(answer.releaseNotes),
    bytes: typeof file?.size === 'number' && Number.isInteger(file.size) && file.size >= 0 ? file.size : null,
    manualUrl,
  };
}

function notesText(notes: FeedAnswer['releaseNotes']): string | null {
  if (notes == null) return null;
  const text =
    typeof notes === 'string'
      ? notes
      : notes
          .filter((item) => item.note)
          .map((item) => `## ${item.version}\n\n${item.note}`)
          .join('\n\n');
  const trimmed = text.trim();
  return trimmed ? clip(trimmed, NOTES_MAX) : null;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** A failure in words: what happened, and what to do about it. */
export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' || /\b404\b/.test(raw)) {
    return 'The update server has no release for this system on this channel yet.';
  }
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_NETWORK|ERR_TIMED_OUT|ERR_ADDRESS_UNREACHABLE/.test(raw)) {
    return "Couldn't reach the update server. Check your connection and try again.";
  }
  if (/sha512 checksum mismatch|checksum mismatch/i.test(raw)) {
    return "The download didn't match its checksum, so it wasn't kept. Try again.";
  }
  if (/not signed|signature|code sign/i.test(raw) && /verif/i.test(raw)) {
    return "The download's signature didn't check out, so it wasn't kept.";
  }
  const line = raw.split(/\r?\n/)[0]?.trim() || 'The update failed.';
  return clip(line, MESSAGE_MAX);
}

/**
 * Linux: why "Restart to update" didn't install, in words. The .deb installs as root through pkexec (or sudo), which
 * fails when the password isn't given; an AppImage can't replace itself in a folder the user can't write to.
 */
export function installErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const code = /\b(?:pkexec|sudo|gksudo|kdesudo|beesu) exited with code (\d+)/.exec(raw)?.[1];
  // electron-updater ends with apt-get, whose own failures are 100. Any other code comes from the password prompt.
  if (code === '100') return "The system's package installer couldn't install the update. Restart to try again, or install the new version from the website.";
  if (code) return "Installing the update needs your password, and it wasn't given, so nothing changed. Restart to try again, or install the new version from the website.";
  if (/\b(EACCES|EPERM|EROFS)\b/.test(raw)) {
    return "Halfdesk can't replace its own file in this folder, so nothing changed. Move it to a folder you own, or install the new version from the website.";
  }
  return errorText(error);
}

/** What the updater reports, in the order it happens. */
export type UpdaterEvent =
  | { type: 'checking' }
  | { type: 'available'; update: FoundUpdate }
  | { type: 'none' }
  | { type: 'progress'; percent: number }
  | { type: 'downloaded' }
  | { type: 'error'; message: string }
  /** "Restart to update" didn't install. The download is still there, so the update stays ready. */
  | { type: 'installFailed'; message: string };

/** The status before anything happened. */
export function initialStatus(currentVersion: string, settings: UpdateSettings, unsupported: string | null): UpdateStatus {
  return {
    phase: unsupported ? 'unsupported' : 'idle',
    currentVersion,
    version: null,
    notes: null,
    bytes: null,
    percent: null,
    manualUrl: null,
    message: unsupported,
    lastChecked: null,
    settings,
  };
}

/**
 * How an updater event moves the status. A build that can't update stays `unsupported`. A failure keeps the version
 * it found, so the notes stay readable; Try again checks once more.
 */
export function nextStatus(status: UpdateStatus, event: UpdaterEvent, now: number): UpdateStatus {
  if (status.phase === 'unsupported') return status;
  switch (event.type) {
    case 'checking':
      return { ...status, phase: 'checking', message: null };
    case 'available':
      return { ...status, phase: 'available', ...event.update, percent: null, message: null, lastChecked: now };
    case 'none':
      return { ...status, phase: 'idle', version: null, notes: null, bytes: null, manualUrl: null, percent: null, message: null, lastChecked: now };
    case 'progress':
      return { ...status, phase: 'downloading', percent: Math.min(100, Math.max(0, Math.floor(event.percent))), message: null };
    case 'downloaded':
      return { ...status, phase: 'ready', percent: 100, message: null };
    case 'installFailed':
      return { ...status, phase: 'ready', percent: 100, message: clip(event.message, MESSAGE_MAX) };
    case 'error':
      return {
        ...status,
        phase: 'error',
        percent: null,
        message: clip(event.message, MESSAGE_MAX),
        lastChecked: status.phase === 'checking' ? now : status.lastChecked,
      };
  }
}

/** A check now would undo what's under way: a download, or one waiting for the restart. */
export function checkWouldInterrupt(status: UpdateStatus): boolean {
  return status.phase === 'checking' || status.phase === 'downloading' || status.phase === 'ready';
}

/** The update-test build's own folders, and its built-in test-instance mode. The environment still wins. */
export const UPDATE_TEST_FOLDER = 'Halfdesk Update Test';

/**
 * Environment fixed at start, before anything reads it, so the update-test build needs no variables of its own (the
 * installer's relaunch after an update may drop them) and the update self-test never touches real data.
 */
export function launchEnv(options: {
  flavour: string | undefined;
  selfTest: boolean;
  env: Readonly<Record<string, string | undefined>>;
  folders: { home: string; appData: string; temp: () => string };
}): Record<string, string> {
  const set: Record<string, string> = {};
  const { env, folders } = options;
  if (options.flavour !== 'updatetest' && !options.selfTest) return set;
  set['HALFDESK_TEST_INSTANCE'] = '1';
  // The self-test writes only to a fresh folder, even in the update-test build (whose data may be installed here).
  if (!env['HALFDESK_USER_DATA']) set['HALFDESK_USER_DATA'] = options.selfTest ? folders.temp() : join(folders.appData, UPDATE_TEST_FOLDER);
  if (!env['HALFDESK_SUITES_DIR'] && options.flavour === 'updatetest') set['HALFDESK_SUITES_DIR'] = join(folders.home, UPDATE_TEST_FOLDER);
  // Its own keychain service too, so it never reads or writes the user's keys (the orchestrator's default is "Halfdesk").
  if (!env['HALFDESK_KEYCHAIN_SERVICE']) set['HALFDESK_KEYCHAIN_SERVICE'] = options.selfTest ? 'Halfdesk Self-test' : UPDATE_TEST_FOLDER;
  return set;
}
