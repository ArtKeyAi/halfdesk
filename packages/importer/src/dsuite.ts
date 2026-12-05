import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { dataPaths, LEARNED_RULES_FILE, PREFERENCES_FILE, type Suite } from '@halfdesk/suite';
import { SuiteExportManifest } from '@halfdesk/types';
import { unzipSync, zipSync } from 'fflate';
import { COPY_LIMITS, safeBytes, skipReason } from './copy';
import { listFiles, parseJson, sha256, unsafePath } from './files';
import { NATIVE_CONFIG } from './read/suite';

/**
 * A `.dsuite` file (M6d export and import): one zip holding a suite's definition, `.halfdesk/context/**` and, when
 * asked, its data, plus `halfdesk-suite.json` with every file's sha256. Export picks files the way the import's safe
 * copy filters them, so a clean export passes that filter unchanged. Import checks every hash on the raw bytes and
 * refuses an extra or missing file before anything else reads it.
 */

export const DSUITE_MANIFEST = 'halfdesk-suite.json';
export const DSUITE_FORMAT = 1;
const MANIFEST_BYTES = 4 * 1024 * 1024;
/** The user's own taste and learned rules (M5, M6): the app writes them from the user's words, at the suite's top. */
const PERSONAL_FILES = new Set([LEARNED_RULES_FILE, PREFERENCES_FILE]);

/** Export can't be made, or a `.dsuite` is refused. The message says why, in words. */
export class DsuiteError extends Error {
  /** The file won't unzip: the message is a whole sentence to show as it is, and the zip reader's own words are its cause. */
  damaged = false;
}

function damagedError(cause: unknown): DsuiteError {
  const error = new DsuiteError('This .dsuite file is damaged, so nothing was added.', { cause });
  error.damaged = true;
  return error;
}

/**
 * The files a `.dsuite` holds, relative to the folder: everything but what the safe copy skips (`.git`, keys, `.env`,
 * credentials, `.halfdesk` except its context), the agents' native copies (import regenerates them) and the data
 * (`dataPaths`) unless `includeData`. `personal: false` makes a package for other people (Send for review, `halfdesk
 * pack` and `publish`): it also leaves out the suite's context and the user's `rules.md` and `preferences.md`. A file
 * over 5 MB refuses the export, naming it.
 */
export async function dsuiteFiles(folder: string, suite: Pick<Suite, 'bundles' | 'outputs' | 'collections'>, includeData: boolean, personal = true): Promise<string[]> {
  const { files, big } = await dsuiteCandidates(folder, suite, includeData, personal);
  // Import would leave such a file out, so export refuses rather than drop it unseen.
  if (big.length > 0) throw new DsuiteError(`A .dsuite holds files up to 5 MB each, and ${count(big.length, 'file')} ${big.length === 1 ? 'is' : 'are'} bigger: ${shown(big.map((file) => file.path))}.`);
  return files;
}

/** The files `dsuiteFiles` picks, and the ones it refuses for being over 5 MB with their size (M8b: `halfdesk validate`). */
export async function dsuiteCandidates(
  folder: string,
  suite: Pick<Suite, 'bundles' | 'outputs' | 'collections'>,
  includeData: boolean,
  personal = true,
): Promise<{ files: string[]; big: Array<{ path: string; bytes: number }> }> {
  const data = dataPaths(suite).map(globRegExp);
  const files: string[] = [];
  const big: Array<{ path: string; bytes: number }> = [];
  for (const path of await listFiles(folder)) {
    if (path === DSUITE_MANIFEST || skipReason(path, false, personal) || NATIVE_CONFIG.test(path)) continue;
    if (!personal && PERSONAL_FILES.has(path.toLowerCase())) continue;
    if (!includeData && data.some((glob) => glob.test(path))) continue;
    const bytes = (await stat(join(folder, ...path.split('/')))).size;
    if (bytes > COPY_LIMITS.maxFileBytes) big.push({ path, bytes });
    else files.push(path);
  }
  return { files, big };
}

/** Packs a suite folder into a `.dsuite`'s bytes. Text files go in as the safe copy keeps them (no literal secrets). */
export async function packDsuite(
  folder: string,
  suite: Pick<Suite, 'name' | 'bundles' | 'outputs' | 'collections'>,
  /** `personal: false` leaves out the context, `rules.md` and `preferences.md` too (a package for other people). */
  options: { includeData: boolean; personal?: boolean; appVersion: string; exportedAt: number },
): Promise<{ zip: Uint8Array; files: number }> {
  const paths = await dsuiteFiles(folder, suite, options.includeData, options.personal);
  if (paths.length > COPY_LIMITS.maxFiles) throw new DsuiteError(`The suite has ${paths.length.toLocaleString('en-US')} files; a .dsuite holds up to 5,000.${options.includeData ? ' Export it without its data.' : ''}`);
  const entries: Record<string, Uint8Array> = {};
  const hashes: Record<string, string> = {};
  let bytes = 0;
  for (const path of paths) {
    const data = safeBytes(path, new Uint8Array(await readFile(join(folder, ...path.split('/'))))).data;
    bytes += data.length;
    if (bytes > COPY_LIMITS.maxBytes) throw new DsuiteError(`The suite is over 200 MB.${options.includeData ? ' Export it without its data.' : ''}`);
    entries[path] = data;
    hashes[path] = sha256(data);
  }
  const manifest: SuiteExportManifest = {
    format: DSUITE_FORMAT,
    name: suite.name,
    exportedAt: options.exportedAt,
    appVersion: options.appVersion,
    includeData: options.includeData,
    files: hashes,
  };
  entries[DSUITE_MANIFEST] = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
  return { zip: zipSync(entries, { level: 6, mtime: options.exportedAt }), files: paths.length };
}

/**
 * Unpacks a `.dsuite` into `dest` (an empty folder) after checking it: a zip with `halfdesk-suite.json` of format 1,
 * every entry a safe path listed there exactly once, nothing listed missing, and every file matching its sha256.
 * Throws a `DsuiteError` with the reason otherwise. Sizes are checked before anything inflates.
 */
export async function readDsuite(file: string, dest: string): Promise<SuiteExportManifest> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new DsuiteError(`There is no file at ${file}.`);
  if (info.size > COPY_LIMITS.maxBytes) throw new DsuiteError('The .dsuite file is over 200 MB.');
  const zip = new Uint8Array(await readFile(file));

  const entries: Array<{ name: string; size: number }> = [];
  try {
    unzipSync(zip, {
      filter(entry) {
        entries.push({ name: entry.name, size: entry.originalSize });
        if (entries.length > COPY_LIMITS.maxFiles + 1) throw new DsuiteError('The .dsuite file holds more than 5,000 files.');
        return false;
      },
    });
  } catch (error) {
    if (error instanceof DsuiteError) throw error;
    throw damagedError(error);
  }

  const files = entries.filter((entry) => !(entry.name.endsWith('/') && entry.size === 0));
  const seen = new Set<string>();
  let total = 0;
  for (const { name, size } of files) {
    const unsafe = name.includes('\\') ? 'backslash in the path' : unsafePath(name);
    if (unsafe) throw new DsuiteError(`It holds an unsafe path (${unsafe}): ${name}.`);
    if (seen.has(name.toLowerCase())) throw new DsuiteError(`It holds ${name} twice.`);
    seen.add(name.toLowerCase());
    if (size > (name === DSUITE_MANIFEST ? MANIFEST_BYTES : COPY_LIMITS.maxFileBytes)) throw new DsuiteError(`${name} is too big for a .dsuite file.`);
    total += size;
  }
  if (total > COPY_LIMITS.maxBytes) throw new DsuiteError('The .dsuite file unpacks to over 200 MB.');
  if (!seen.has(DSUITE_MANIFEST)) throw new DsuiteError(`It has no ${DSUITE_MANIFEST}, so it wasn't made by Halfdesk's Export.`);

  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(zip, { filter: (entry) => !(entry.name.endsWith('/') && entry.originalSize === 0) });
  } catch (error) {
    throw damagedError(error);
  }
  const raw = parseJson(new TextDecoder().decode(unpacked[DSUITE_MANIFEST]));
  const format = typeof raw === 'object' && raw !== null ? (raw as { format?: unknown }).format : undefined;
  if (typeof format === 'number' && format > DSUITE_FORMAT) throw new DsuiteError(`It was made by a newer Halfdesk (format ${format}). Update Halfdesk and import it again.`);
  const parsed = SuiteExportManifest.safeParse(raw);
  if (!parsed.success) throw new DsuiteError(`Its ${DSUITE_MANIFEST} is invalid.`);
  const manifest = parsed.data;

  const listed = Object.keys(manifest.files);
  for (const path of listed) {
    const unsafe = unsafePath(path);
    if (unsafe || path === DSUITE_MANIFEST) throw new DsuiteError(`Its manifest lists an unsafe path: ${path}.`);
  }
  const extra = Object.keys(unpacked).filter((name) => name !== DSUITE_MANIFEST && !(name in manifest.files));
  if (extra.length > 0) throw new DsuiteError(`It holds ${count(extra.length, 'file')} its manifest doesn't list: ${shown(extra)}.`);
  const missing = listed.filter((path) => !(path in unpacked));
  if (missing.length > 0) throw new DsuiteError(`It's missing ${count(missing.length, 'file')} its manifest lists: ${shown(missing)}.`);
  const changed = listed.filter((path) => sha256(unpacked[path]!) !== manifest.files[path]);
  if (changed.length > 0) throw new DsuiteError(`${count(changed.length, 'file')} changed after export (the hash doesn't match): ${shown(changed)}.`);

  if (existsSync(dest) && (await readdir(dest)).length > 0) throw new DsuiteError(`${dest} is not empty.`);
  for (const path of listed) {
    const target = join(dest, ...path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, unpacked[path]!, { flag: 'wx' });
  }
  return manifest;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const shown = (paths: string[]) => `${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ', …' : ''}`;

/**
 * A data glob as a RegExp, by the same rules as `@halfdesk/suite`'s bundle parts (`*` within a folder, `**` across
 * folders, any case). Its own `globRegExp` isn't exported.
 */
function globRegExp(glob: string): RegExp {
  const source = glob
    .split(/(\*\*\/?|\*|\?)/)
    .map((part) => (part === '**/' ? '(?:[^/]*/)*' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part === '?' ? '[^/]' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`, 'i');
}
