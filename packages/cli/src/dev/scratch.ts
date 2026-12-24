import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { editsLogPath, listBundle, loadSuite, logLine, type Suite } from '@halfdesk/suite';
import type { RecordAuthor } from '@halfdesk/types';
import { DEV_DIR } from '../names';
import { CliError, EXIT } from '../output';
import { worstRows } from './worst';

/**
 * The scratch copy `dev` and `run` work on: `.halfdesk-dev/work/<data>/`, a copy of the suite folder, so nothing a
 * click or an action does changes the developer's files. `demo` keeps the suite's own data; `empty` removes the
 * collections' data and the bundles' items; `worst` then writes rows generated from the field types.
 */

export const DATA_CHOICES = ['demo', 'empty', 'worst'] as const;
export type DataChoice = (typeof DATA_CHOICES)[number];

export const isDataChoice = (value: unknown): value is DataChoice => typeof value === 'string' && (DATA_CHOICES as readonly string[]).includes(value);

/** Folders never copied or watched: big, generated, or the kit's own (which may sit inside a single-level suite). */
const SKIPPED = new Set(['.git', 'node_modules', DEV_DIR]);

/** True when a path relative to the suite folder (either slash) goes through a skipped folder. */
export const isSkipped = (path: string) => path.split(/[\\/]/).some((part) => SKIPPED.has(part));

const GENERATED_BY: RecordAuthor = { kind: 'user', runId: null, stepId: null };

export function workFolder(workRoot: string, data: DataChoice): string {
  return join(workRoot, data);
}

/** Removes a folder, retrying while Windows still holds a file in it (an antivirus scan, a script just ended). */
export function removeFolder(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw error;
    throw new CliError(
      EXIT.environment,
      `${path} is in use (${code}), so dev couldn't make a fresh copy of the suite there.`,
      `Close what has a folder under ${DEV_DIR}/work open: a shell whose current folder is inside it counts (cd out of it), and so does an editor or a running script. Then run the command again.`,
    );
  }
}

/** Copies the suite folder into a fresh scratch folder for the data choice, and returns its path. */
export async function makeScratch(suiteDir: string, workRoot: string, data: DataChoice): Promise<string> {
  const work = workFolder(workRoot, data);
  removeFolder(work);
  mkdirSync(work, { recursive: true });
  copyTree(suiteDir, work);
  if (data !== 'demo') {
    const loaded = await loadSuite(work);
    // A suite that doesn't load has nothing to empty or generate: the page shows why it doesn't load.
    if (loaded.ok) {
      await emptyData(work, loaded.suite);
      if (data === 'worst') writeWorst(work, loaded.suite);
    }
  }
  return work;
}

/**
 * Copies a folder's files and folders, skipping SKIPPED and links. Not cpSync: it refuses a copy into a folder inside
 * the source, which is where a single-level suite keeps .halfdesk-dev.
 */
function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    if (entry.isDirectory()) copyTree(join(from, entry.name), join(to, entry.name));
    else if (entry.isFile()) copyFileSync(join(from, entry.name), join(to, entry.name));
  }
}

async function emptyData(work: string, suite: Suite): Promise<void> {
  for (const collection of suite.collections) {
    rmSync(join(work, 'data', `${collection.name}.json`), { force: true });
    removeFolder(join(work, 'data', collection.name));
  }
  for (const bundle of suite.bundles) {
    for (const item of await listBundle(work, bundle).catch(() => [])) removeFolder(join(work, ...item.path.split('/')));
  }
}

function writeWorst(work: string, suite: Suite): void {
  const now = Date.now();
  for (const collection of suite.collections) {
    const rows = worstRows(collection);
    const path = editsLogPath(collection.name, now);
    // Spread over the last few days, so "updated" columns and sorting have something to show.
    const lines = rows.map((fields, index) => {
      const id = collection.key && fields[collection.key] !== undefined ? String(fields[collection.key]) : `row-${index + 1}`;
      return logLine('upsert', id, fields, GENERATED_BY, now - (rows.length - index) * 37 * 60_000);
    });
    mkdirSync(join(work, 'data', collection.name), { recursive: true });
    writeFileSync(join(work, ...path.split('/')), lines.join(''), 'utf8');
  }
}

/** The suite folder's files and folders, each file with its time and size: what a save changed is the difference. */
export type SuiteTree = ReadonlyMap<string, string>;
const FOLDER = 'folder';

export function treeOf(suiteDir: string): SuiteTree {
  const tree = new Map<string, string>();
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue;
      const path = `${prefix}${entry.name}`;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        tree.set(path, FOLDER);
        walk(full, `${path}/`);
      } else if (entry.isFile()) {
        const found = lstatSync(full, { throwIfNoEntry: false });
        if (found) tree.set(path, `${found.mtimeMs}:${found.size}`);
      }
    }
  };
  walk(suiteDir, '');
  return tree;
}

/** The files saved or removed between two trees, sorted, and the folders removed. */
export function savedBetween(before: SuiteTree, after: SuiteTree): { files: string[]; removedFolders: string[] } {
  const saved = [...after].filter(([path, mark]) => mark !== FOLDER && before.get(path) !== mark).map(([path]) => path);
  const gone = [...before].filter(([path]) => !after.has(path));
  return {
    files: [...saved, ...gone.filter(([, mark]) => mark !== FOLDER).map(([path]) => path)].sort(),
    removedFolders: gone.filter(([, mark]) => mark === FOLDER).map(([path]) => path),
  };
}

/** The longest the server stops for copies before it answers what came in. */
const SLICE_MS = 40;

/**
 * Mirrors saves into the scratch copy: a file is copied when it exists and removed when it's gone. `empty` and `worst`
 * keep their own data, so saves under `data/` aren't mirrored there. In slices, so a big change (a branch switched,
 * thousands of files) doesn't freeze the server.
 */
export async function mirrorSaves(suiteDir: string, work: string, data: DataChoice, { files, removedFolders }: ReturnType<typeof savedBetween>): Promise<void> {
  let since = Date.now();
  for (const path of [...files, ...removedFolders]) {
    const parts = path.split('/');
    if (data !== 'demo' && parts[0] === 'data') continue;
    const from = join(suiteDir, ...parts);
    const to = join(work, ...parts);
    if (lstatSync(from, { throwIfNoEntry: false })?.isFile()) {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    } else if (!existsSync(from)) {
      rmSync(to, { recursive: true, force: true });
    }
    if (Date.now() - since < SLICE_MS) continue;
    await new Promise((resolve) => setImmediate(resolve));
    since = Date.now();
  }
}
