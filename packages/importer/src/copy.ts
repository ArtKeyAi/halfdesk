import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { unzipSync } from 'fflate';
import { keepsSuiteInside, SUITE_DIR } from './detect';
import { isRecord, looksLikeText, parseJson, readText, sha256, toPosix, treeHash, unsafePath } from './files';
import { chainRules, ignoredOnDisk, newRules, readGitignore, type IgnoreRules } from './gitignore';
import { scrubSecrets } from './secrets';
import { planFile } from './single-file';

/**
 * The safe copy (M4 "The safe copy filters on the way in"): a folder, a file, a `.zip`/`.plugin` or pasted text
 * goes into an empty folder through one filter. Secret files, keys, symlinks, oversized files and paths that escape
 * are skipped and listed; literal secrets in text files become `${NAME}` references. Nothing is ever run or followed.
 * Folders and zips also follow their `.gitignore` files (and, with `gitignoreRoot`, those above them up to the repo).
 * A project that keeps its suite in `suite/` gives that folder alone: the rest is neither copied nor counted.
 */

export const COPY_LIMITS = { maxFiles: 5000, maxBytes: 200 * 1024 * 1024, maxFileBytes: 5 * 1024 * 1024 };
export type CopyLimits = typeof COPY_LIMITS;

export interface CopyReport {
  files: number;
  bytes: number;
  /** Left out, with the reason. Folders end with `/`. */
  skipped: Array<{ path: string; reason: string }>;
  /** Literal secrets replaced by `${name}`. */
  secretsRemoved: Array<{ path: string; name: string; where: string; pattern: string }>;
  /** Variable names read from `.env.example` and its siblings (copied with their values blanked). */
  keyNamesFromExamples: Array<{ name: string; file: string }>;
  /** A hash of the copied tree: the same source gives the same hash. */
  hash: string;
  /** For a single-file source: that file inside the copy. */
  entry: string | null;
  /** Set when the source is a project that keeps its suite in this folder: the copy is that folder. */
  suiteDir?: string;
}

export type CopyInput =
  | { type: 'folder'; path: string }
  /** A single file. `.zip` and `.plugin` are unpacked; a SKILL.md, recipe or workflow brings what it references. */
  | { type: 'file'; path: string }
  /** Pasted MCP config (`.mcp.json` or a registry `server.json`). */
  | { type: 'text'; text: string }
  /** Files or folders anywhere on disk, each copied to `to` (the outside files a workflow uses: `findOutside`). */
  | { type: 'paths'; items: Array<{ path: string; to: string }> };

export interface CopyOptions {
  /**
   * The repo root (or the folder itself): the `.gitignore` files from here down apply. Without it, only the
   * `.gitignore` files inside the source do.
   */
  gitignoreRoot?: string;
  /**
   * M6d: an unpacked `.dsuite` (its hashes already checked). No `.gitignore` applies, so verified data stays, and
   * `.halfdesk/context/**` passes the filter: the one part of `.halfdesk/` that travels.
   */
  dsuite?: boolean;
  /**
   * A GitHub repo: its test folders and CI workflows are left out before the file cap counts, since a suite never
   * runs them. A popular repo is often half tests (career-ops: 2,764 of 5,933 files), and its skill may need the root.
   */
  withoutTests?: boolean;
}

const IGNORED = 'ignored by .gitignore';

/** The copy stops: too many files or bytes, or a source that can't be read. */
export class CopyError extends Error {
  /** Which limit stopped it, if one did. */
  readonly limit: 'files' | 'bytes' | null;
  constructor(message: string, limit: 'files' | 'bytes' | null = null) {
    super(message);
    this.limit = limit;
  }
}

/** Test folders, by name, and CI folders, by path from the root: what `withoutTests` leaves out. */
const TEST_DIRS = new Set(['tests', 'test', '__tests__', 'test-fixtures']);
const CI_DIRS = new Set(['.github/workflows', '.circleci', '.gitlab-ci']);
/** A folder whose name is an item's (`skills/test/`) is that item, whatever it's called. */
const ITEM_FOLDER = /(?:^|\/)(?:skills|agents|commands|prompts)\/[^/]+$/i;

function testFolder(path: string): string | null {
  const lower = path.toLowerCase();
  if (CI_DIRS.has(lower)) return 'CI workflows (a suite never runs them)';
  return TEST_DIRS.has(posix.basename(lower)) && !ITEM_FOLDER.test(path) ? 'tests (a suite never runs them)' : null;
}

const ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template']);
const SKIP_DIRS: Record<string, string> = {
  '.git': 'git folder',
  node_modules: 'dependencies folder',
  '.ssh': 'SSH folder',
  '.aws': 'AWS credentials folder',
  '.gnupg': 'GnuPG folder',
  // M6c: Halfdesk's own folder (a suite's context). A source never brings one: only you write it, in the app.
  '.halfdesk': "Halfdesk's own folder",
  // M8b: the developer kit's folder (dev logs, a scratch copy, keys for `halfdesk dev`). Never part of a suite.
  '.halfdesk-dev': "the developer kit's folder",
};
const CREDENTIAL_FILES = new Set(['.npmrc', '.netrc', '_netrc', '.pypirc', '.git-credentials', 'auth.json', '.credentials.json']);

/**
 * Why a file or folder is left out by name, or null. Matched the way Windows stores names (any case, no trailing dot).
 * `context` lets `.halfdesk/context/**` through (a `.dsuite`'s, and an export's).
 */
export function skipReason(path: string, isDir: boolean, context = false): string | null {
  const unsafe = unsafePath(path);
  if (unsafe) return unsafe === 'escapes the folder' || unsafe === 'absolute path' ? `${unsafe} (path traversal)` : unsafe;
  const parts = toPosix(path).split('/').map((part) => part.replace(/[. ]+$/, '').toLowerCase());
  for (const [index, part] of parts.entries()) {
    const dir = isDir || index < parts.length - 1;
    if (context && index === 0 && part === '.halfdesk' && (parts[1] === 'context' || (isDir && parts.length === 1))) continue;
    if (dir && SKIP_DIRS[part]) return SKIP_DIRS[part]!;
  }
  if (isDir) return null;
  const name = parts[parts.length - 1] ?? '';
  if (ENV_EXAMPLES.has(name)) return null;
  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return 'env file';
  if (/\.(pem|key|p12|pfx|keystore|jks|ppk)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)/.test(name)) return 'private key';
  if (CREDENTIAL_FILES.has(name) || /^credentials.*\.json$/.test(name) || /^service-account.*\.json$/.test(name)) return 'credential file';
  if (name.endsWith('.kdbx')) return 'password database';
  if (parts.slice(-2).join('/') === '.claude/settings.local.json') return 'personal settings (may hold secrets)';
  return null;
}

export async function copySource(input: CopyInput, dest: string, limits: CopyLimits = COPY_LIMITS, options: CopyOptions = {}): Promise<CopyReport> {
  const writer = await newWriter(dest, limits);
  if (input.type === 'text') {
    const name = isRegistryEntry(parseJson(input.text)) ? 'server.json' : '.mcp.json';
    await writer.add(name, new TextEncoder().encode(input.text), 0);
    return writer.report(name);
  }
  if (input.type === 'paths') {
    for (const item of input.items) await copyItem(item, writer, options);
    return writer.report(null);
  }
  const info = await lstat(input.path).catch(() => null);
  if (!info) throw new CopyError(`Can't read ${input.path}.`);
  if (info.isSymbolicLink()) throw new CopyError('The source is a symlink or junction. Import the folder it points to.');
  if (input.type === 'folder') {
    if (!info.isDirectory()) throw new CopyError(`${input.path} is not a folder.`);
    if (options.dsuite) {
      writer.context = true;
      await copyFolder(input.path, '', writer, { rules: null, prefix: '', base: '' });
      return writer.report(null);
    }
    const inside = await hasSuiteInside(input.path);
    const folder = inside ? join(input.path, SUITE_DIR) : input.path;
    await copyFolder(folder, '', writer, await walkFor(folder, inside ? { gitignoreRoot: input.path, ...options } : options, ''));
    return writer.report(null, inside);
  }
  if (!info.isFile()) throw new CopyError(`${input.path} is not a file.`);
  if (/\.(zip|plugin)$/i.test(input.path)) {
    if (info.size > limits.maxBytes) throw new CopyError('The archive is over 200 MB.');
    const inside = await unpackZip(new Uint8Array(await readFile(input.path)), writer, limits);
    return writer.report(null, inside);
  }
  const plan = await planFile(input.path);
  if (plan.files === 'all') await copyFolder(plan.root, '', writer, await walkFor(plan.root, {}, ''));
  else for (const path of plan.files) await copyOne(plan.root, path, writer);
  return writer.report(plan.entry);
}

/** `keepsSuiteInside`, for a folder on disk. A linked `suite` is never followed. */
async function hasSuiteInside(folder: string): Promise<boolean> {
  const info = await lstat(join(folder, SUITE_DIR)).catch(() => null);
  return info?.isDirectory() === true && keepsSuiteInside((path) => readText(folder, path));
}

/** One outside file or folder, copied to its `to`. */
async function copyItem(item: { path: string; to: string }, writer: Writer, options: CopyOptions): Promise<void> {
  const to = toPosix(item.to);
  const info = await lstat(item.path).catch(() => null);
  if (!info) return writer.skip(to, 'not found');
  if (info.isSymbolicLink()) return writer.skip(to, 'symlink or junction');
  if (info.isDirectory()) return copyFolder(item.path, '', writer, await walkFor(item.path, options, to));
  if (!info.isFile()) return writer.skip(to, 'not a regular file');
  if (options.gitignoreRoot && (await ignoredOnDisk(options.gitignoreRoot, item.path, false))) return writer.skip(to, IGNORED);
  await copyOne(dirname(item.path), basename(item.path), writer, to);
}

// ---- the writer: one filter for every way in --------------------------------------------------------

interface Writer {
  /** `.halfdesk/context/**` passes (a `.dsuite`). */
  context: boolean;
  add(path: string, data: Uint8Array, mode: number): Promise<void>;
  skip(path: string, reason: string): void;
  report(entry: string | null, suiteInside?: boolean): CopyReport;
}

/**
 * A file's bytes as the safe copy keeps them: `.env.example` values blanked and literal secrets replaced by `${NAME}`
 * in text files. Applying it twice changes nothing, so an export made with it passes the copy unchanged.
 */
export function safeBytes(path: string, data: Uint8Array): { data: Uint8Array; secrets: CopyReport['secretsRemoved']; exampleKeys: CopyReport['keyNamesFromExamples'] } {
  const secrets: CopyReport['secretsRemoved'] = [];
  const exampleKeys: CopyReport['keyNamesFromExamples'] = [];
  if (!looksLikeText(data)) return { data, secrets, exampleKeys };
  const original = new TextDecoder().decode(data);
  let text = original;
  if (ENV_EXAMPLES.has(basename(path).toLowerCase())) {
    text = text.replace(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)[ \t]*=.*$/gm, (_, lead: string, name: string) => {
      exampleKeys.push({ name, file: path });
      return `${lead}${name}=`;
    });
  }
  const scrubbed = scrubSecrets(text, path);
  for (const hit of scrubbed.hits) secrets.push({ path, ...hit });
  return { data: scrubbed.text === original ? data : new TextEncoder().encode(scrubbed.text), secrets, exampleKeys };
}

async function newWriter(dest: string, limits: CopyLimits): Promise<Writer> {
  if (existsSync(dest) && (await readdir(dest)).length > 0) throw new CopyError(`${dest} is not empty.`);
  await mkdir(dest, { recursive: true });
  const hashes: Record<string, string> = {};
  const state: Omit<CopyReport, 'hash' | 'entry'> = { files: 0, bytes: 0, skipped: [], secretsRemoved: [], keyNamesFromExamples: [] };

  const skip = (path: string, reason: string) => {
    state.skipped.push({ path, reason });
  };
  const writer: Writer = {
    context: false,
    skip,
    async add(rawPath, data, mode) {
      const path = toPosix(rawPath);
      const reason = skipReason(rawPath, false, writer.context);
      if (reason) return skip(rawPath, reason);
      if (data.length > limits.maxFileBytes) return skip(path, 'over 5 MB');
      if (state.files + 1 > limits.maxFiles) throw new CopyError('The source has more than 5,000 files. Import a smaller folder.', 'files');
      if (state.bytes + data.length > limits.maxBytes) throw new CopyError('The source is over 200 MB. Import a smaller folder.', 'bytes');

      const safe = safeBytes(path, data);
      const out = safe.data;
      state.keyNamesFromExamples.push(...safe.exampleKeys);
      state.secretsRemoved.push(...safe.secrets);
      const target = join(dest, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      try {
        await writeFile(target, out, { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return skip(path, 'name clash (differs only in case)');
        throw error;
      }
      if (mode & 0o111) await chmod(target, 0o755).catch(() => undefined);
      hashes[path] = sha256(out);
      state.files++;
      state.bytes += out.length;
    },
    report(entry, suiteInside = false) {
      return { ...state, hash: treeHash(hashes), entry, ...(suiteInside ? { suiteDir: SUITE_DIR } : {}) };
    },
  };
  return writer;
}

/**
 * A folder walk's `.gitignore` state. `prefix` is the walked folder's path under the rules' root (the repo root, or
 * the folder itself); `base` is where the folder lands in the copy. No rules: no `.gitignore` applies (a `.dsuite`).
 */
interface Walk {
  rules: IgnoreRules | null;
  prefix: string;
  base: string;
  /** Leave out test folders and CI workflows (`CopyOptions.withoutTests`). */
  withoutTests?: boolean;
}

async function walkFor(folder: string, options: CopyOptions, base: string): Promise<Walk> {
  const withoutTests = options.withoutTests === true;
  if (!options.gitignoreRoot) return { rules: newRules(), prefix: '', base, withoutTests };
  return { ...(await chainRules(options.gitignoreRoot, folder)), base, withoutTests };
}

const joinPath = (a: string, b: string) => (a && b ? `${a}/${b}` : a || b);

async function copyFolder(root: string, relative: string, writer: Writer, walk: Walk): Promise<void> {
  const { rules } = walk;
  const gitignore = rules ? await readGitignore(join(root, relative)) : null;
  if (rules && gitignore !== null) rules.add(joinPath(walk.prefix, relative), gitignore);
  const names = (await readdir(join(root, relative))).sort();
  for (const name of names) {
    const path = relative ? `${relative}/${name}` : name;
    const target = joinPath(walk.base, path);
    const info = await lstat(join(root, path));
    if (info.isSymbolicLink()) {
      writer.skip(target, 'symlink or junction');
    } else if (info.isDirectory()) {
      // The safety filter's reason first; then the .gitignore, then tests.
      const reason =
        skipReason(path, true, writer.context) ??
        (rules?.ignored(joinPath(walk.prefix, path), true) ? IGNORED : null) ??
        (walk.withoutTests ? testFolder(path) : null);
      if (reason) writer.skip(`${target}/`, reason);
      else await copyFolder(root, path, writer, walk);
    } else if (info.isFile()) {
      if (!skipReason(path, false, writer.context) && rules?.ignored(joinPath(walk.prefix, path), false)) writer.skip(target, IGNORED);
      else await copyOne(root, path, writer, target);
    } else {
      writer.skip(target, 'not a regular file');
    }
  }
}

/** Copies one file found by a walk or a plan, checking it again with lstat. It lands at `target`. */
async function copyOne(root: string, path: string, writer: Writer, target = path): Promise<void> {
  const reason = skipReason(path, false, writer.context);
  if (reason) return writer.skip(target, reason);
  const full = join(root, ...path.split('/'));
  const info = await lstat(full);
  if (info.isSymbolicLink()) return writer.skip(target, 'symlink or junction');
  if (!info.isFile()) return writer.skip(target, 'not a regular file');
  if (info.size > COPY_LIMITS.maxFileBytes) return writer.skip(target, 'over 5 MB');
  await writer.add(target, new Uint8Array(await readFile(full)), info.mode);
}

/**
 * Unpacks a zip through the writer. Entries that escape (zip slip), absolute paths and drive letters are skipped.
 * When the archive holds one top-level folder and nothing else, its contents become the root (Cowork's rule); then, when
 * a project's suite is in its `suite/`, that folder's do (the answer).
 * Declared sizes are checked before anything inflates; fflate inflates into a buffer of the declared size.
 */
async function unpackZip(data: Uint8Array, writer: Writer, limits: CopyLimits): Promise<boolean> {
  const entries: Array<{ name: string; size: number }> = [];
  try {
    unzipSync(data, {
      filter(file) {
        entries.push({ name: file.name, size: file.originalSize });
        // A listing far past any project's: a project's own files may be many when only its suite/ is unpacked.
        if (entries.length > limits.maxFiles * 40) throw new CopyError('The archive has too many files.');
        return false;
      },
    });
  } catch (error) {
    if (error instanceof CopyError) throw error;
    throw new CopyError(`Can't read the archive: ${(error as Error).message}`);
  }

  // Windows PowerShell's Compress-Archive writes `\` separators, folders included (`kit\skills\`).
  const all = entries.filter((entry) => {
    const name = entry.name.replaceAll('\\', '/');
    return !name.endsWith('/') && !/(^|\/)__MACOSX\/|(^|\/)\.DS_Store$/.test(name);
  });
  const tops = new Set(all.map((entry) => entry.name.replaceAll('\\', '/').split('/')[0]));
  const single = all.every((entry) => entry.name.replaceAll('\\', '/').includes('/')) && tops.size === 1;
  const top = single ? `${[...tops][0]}/` : '';
  const inside = await keepsSuiteInside(async (path) => zipText(data, all, top + path));
  if (!inside && entries.length > limits.maxFiles * 2) throw new CopyError('The archive has more than 5,000 files.');
  const prefix = inside ? `${top}${SUITE_DIR}/` : top;
  const files = inside ? all.filter((entry) => entry.name.replaceAll('\\', '/').startsWith(prefix)) : all;

  // A project's own .gitignore counts inside its suite/ too, unless it ignores that whole folder (as on disk: `chainRules`).
  const outer = zipRules(data, all, top);
  const chained = inside && !outer.ignored(SUITE_DIR, true);
  const rules = inside && !chained ? zipRules(data, files, prefix) : outer;
  const lead = chained ? `${SUITE_DIR}/` : '';
  const ignoredDirs = new Set<string>();
  const wanted = new Map<string, string>();
  let declared = 0;
  for (const entry of files) {
    const raw = entry.name.replaceAll('\\', '/');
    const path = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    const reason = skipReason(path, false);
    const ignoredDir = reason ? null : ignoredFolder(rules, path, lead);
    if (reason) writer.skip(raw, reason.includes('traversal') ? `${reason.replace(' (path traversal)', '')} (zip slip)` : reason);
    else if (ignoredDir !== null) {
      if (!ignoredDirs.has(ignoredDir)) writer.skip(`${ignoredDir}/`, IGNORED);
      ignoredDirs.add(ignoredDir);
    } else if (rules.ignored(lead + path, false)) writer.skip(path, IGNORED);
    else if (entry.size > limits.maxFileBytes) writer.skip(path, 'over 5 MB');
    else {
      declared += entry.size;
      wanted.set(entry.name, path);
    }
  }
  if (wanted.size > limits.maxFiles) throw new CopyError('The archive has more than 5,000 files.');
  if (declared > limits.maxBytes) throw new CopyError('The archive unpacks to over 200 MB.');

  const unpacked = unzipSync(data, { filter: (file) => wanted.has(file.name) });
  for (const [name, path] of [...wanted.entries()].sort((a, b) => a[1].localeCompare(b[1]))) {
    const bytes = unpacked[name];
    if (bytes) await writer.add(path, bytes, 0);
  }
  return inside;
}

/** The text of one small file in the archive, by its path, or null. */
function zipText(data: Uint8Array, files: Array<{ name: string; size: number }>, path: string): string | null {
  const entry = files.find((file) => file.name.replaceAll('\\', '/') === path && file.size < 1024 * 1024);
  const bytes = entry && unzipSync(data, { filter: (file) => file.name === entry.name })[entry.name];
  return bytes ? new TextDecoder().decode(bytes) : null;
}

/** The archive's own `.gitignore` files, inflated before anything else (they're small). */
function zipRules(data: Uint8Array, files: Array<{ name: string; size: number }>, prefix: string): IgnoreRules {
  const rules = newRules();
  const names = new Map<string, string>();
  for (const entry of files) {
    const raw = entry.name.replaceAll('\\', '/');
    const path = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    if (posix.basename(path) === '.gitignore' && !skipReason(path, false) && entry.size < 1024 * 1024) names.set(entry.name, path);
  }
  if (names.size === 0) return rules;
  const unpacked = unzipSync(data, { filter: (file) => names.has(file.name) });
  for (const [name, path] of names) {
    const bytes = unpacked[name];
    if (bytes) rules.add(posix.dirname(path) === '.' ? '' : posix.dirname(path), new TextDecoder().decode(bytes));
  }
  return rules;
}

/** The shallowest ignored folder a zip entry sits in, or null. `lead` is where `path` starts under the rules' root. */
function ignoredFolder(rules: IgnoreRules, path: string, lead: string): string | null {
  const parts = path.split('/');
  for (let index = 1; index < parts.length; index++) {
    const dir = parts.slice(0, index).join('/');
    if (rules.ignored(lead + dir, true)) return dir;
  }
  return null;
}

function isRegistryEntry(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.$schema === 'string' && value.$schema.includes('modelcontextprotocol.io/schemas')) return true;
  return typeof value.name === 'string' && value.name.includes('/') && (Array.isArray(value.packages) || Array.isArray(value.remotes));
}
