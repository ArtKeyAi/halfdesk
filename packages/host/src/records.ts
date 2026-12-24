import { appendFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { isLogPath, snapshotLines, type ChangeBatch, type CollectionSpec, type LogFile } from '@halfdesk/suite';
import type { RecordProblem } from '@halfdesk/types';
import { isInside } from './files';

/**
 * A collection's files in the suite folder (M5b D7): the logs under `data/<collection>/` and M5's
 * `data/<collection>.json`, the first snapshot. Links are never followed: checkpoints exclude links and junctions
 * (M5), so a log reached through one would escape undo, and it could point anywhere. Every folder and file is
 * `lstat`ed, and the folders are realpath-contained in the suite folder.
 */

const SNAPSHOT_AUTHOR = { kind: 'user' as const, runId: null, stepId: null };

const stat = (path: string): Stats | null => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

/**
 * The collection's folder (`data/<collection>`), checked: no part is a link, and it stays inside the suite folder.
 * Null when it doesn't exist and `create` is false.
 */
export function collectionDir(folder: string, collection: string, create: boolean): string | null {
  return checkedDir(folder, ['data', collection], create);
}

function checkedDir(folder: string, parts: string[], create: boolean): string | null {
  const root = realpathSync.native(folder);
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    let found = stat(dir);
    if (!found) {
      if (!create) return null;
      mkdirSync(dir);
      found = stat(dir);
    }
    const shown = part === 'data' ? 'data' : `data/${part}`;
    if (!found || found.isSymbolicLink()) throw new Error(`${shown} is a link. The app doesn't follow links for records.`);
    if (!found.isDirectory()) throw new Error(`${shown} isn't a folder.`);
    if (!isInside(root, realpathSync.native(dir))) throw new Error(`${shown} leads outside the suite folder.`);
  }
  return dir;
}

/** Text by absolute path, kept while the file's size and modification time stay the same. */
const texts = new Map<string, { mtimeMs: number; size: number; text: string }>();

function cachedText(path: string, found: Stats): string {
  const cached = texts.get(path);
  if (cached && cached.mtimeMs === found.mtimeMs && cached.size === found.size) return cached.text;
  const text = readFileSync(path, 'utf8');
  texts.set(path, { mtimeMs: found.mtimeMs, size: found.size, text });
  return text;
}

export interface CollectionFiles {
  files: LogFile[];
  problems: RecordProblem[];
  /** Changes whenever a file is added, removed or changed: the fold's cache key. */
  signature: string;
}

/** Every log of the collection, plus the M5 snapshot as upsert lines. A link is reported and skipped, never read. */
export function readCollectionFiles(folder: string, spec: CollectionSpec): CollectionFiles {
  const problems: RecordProblem[] = [];
  const files: LogFile[] = [];
  const parts: string[] = [];

  const snapshotPath = `data/${spec.name}.json`;
  // Checks `data` itself first: a linked `data` folder is refused before anything in it is read.
  const data = checkedDir(folder, ['data'], false);
  const snapshot = data ? stat(join(data, `${spec.name}.json`)) : null;
  if (snapshot?.isSymbolicLink()) {
    problems.push({ file: snapshotPath, line: null, message: "It's a link, so it was skipped." });
  } else if (data && snapshot?.isFile()) {
    const lines = snapshotLines(spec, cachedText(join(data, `${spec.name}.json`), snapshot), SNAPSHOT_AUTHOR);
    files.push({ path: snapshotPath, text: lines.lines });
    problems.push(...lines.problems);
    parts.push(`${snapshotPath}:${snapshot.mtimeMs}:${snapshot.size}`);
  }

  const dir = collectionDir(folder, spec.name, false);
  if (dir) {
    for (const name of readdirSync(dir).sort()) {
      const path = `data/${spec.name}/${name}`;
      if (!isLogPath(path)) continue;
      const found = stat(join(dir, name));
      if (!found) continue;
      if (found.isSymbolicLink() || !found.isFile()) {
        problems.push({ file: path, line: null, message: "It's a link or not a file, so it was skipped." });
        continue;
      }
      files.push({ path, text: cachedText(join(dir, name), found) });
      parts.push(`${path}:${found.mtimeMs}:${found.size}`);
    }
  }
  return { files, problems, signature: parts.join('|') };
}

/**
 * One run's own logs, in every collection folder under `data/` (declared or not), relative with `/`. Links are
 * skipped, never followed.
 */
export function runLogFiles(folder: string, runNumber: number, runId: string): string[] {
  const data = checkedDir(folder, ['data'], false);
  if (!data) return [];
  const name = `run-${runNumber}-${runId}.jsonl`;
  const found: string[] = [];
  for (const collection of readdirSync(data).sort()) {
    const dir = stat(join(data, collection));
    if (!dir?.isDirectory() || dir.isSymbolicLink()) continue;
    const log = stat(join(data, collection, name));
    if (log?.isFile() && !log.isSymbolicLink() && isLogPath(`data/${collection}/${name}`)) found.push(`data/${collection}/${name}`);
  }
  return found;
}

/** Appends lines to a log, creating the folder; refuses a log that is a link. */
export function appendLog(folder: string, collection: string, path: string, text: string): void {
  const dir = collectionDir(folder, collection, true) as string;
  const file = join(dir, path.split('/').at(-1) as string);
  const found = stat(file);
  if (found && (found.isSymbolicLink() || !found.isFile())) throw new Error(`${path} is a link or not a file. The app doesn't follow links for records.`);
  appendFileSync(file, text, 'utf8');
}

/** Writes a batch of changes, each log once. What went in, and why the rest didn't. */
export function appendBatch(folder: string, batch: ChangeBatch): Pick<ChangeBatch, 'applied' | 'skipped'> {
  const skipped = [...batch.skipped];
  const unwritten = new Set<string>();
  for (const [path, { collection, text }] of batch.logs) {
    try {
      appendLog(folder, collection, path, text);
    } catch (error) {
      unwritten.add(collection);
      skipped.push(`${collection}: ${(error as Error).message}`);
    }
  }
  return { applied: batch.applied.filter((change) => !unwritten.has(change.collection)), skipped };
}
