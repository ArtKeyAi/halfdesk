import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, type IGitStringResult } from 'dugite';

/**
 * Checkpoints of a suite folder, in a git repository kept in app data
 * (`<dataDir>/git/<suiteId>`) with the folder as its work tree. The folder gets no `.git`,
 * so agents can't see or rewrite the history, and it never mixes with the user's own repos.
 * Git is dugite's embedded Git, cut off from the user's git config, hooks and identity.
 */

export type FileChange = 'added' | 'modified' | 'deleted';

export interface ChangedFile {
  /** Relative to the suite folder, with forward slashes. */
  path: string;
  change: FileChange;
}

export interface Checkpoints {
  /** Creates the repository on first use, with a first commit of the folder as it is. Returns HEAD. */
  ensureRepo(): Promise<string>;
  /** Commits everything that changed since the last commit. Null when nothing changed. */
  checkpoint(message: string): Promise<string | null>;
  /** What changed between two commits, for example a run's "before" checkpoint and its commit. */
  changedFiles(from: string, to: string): Promise<ChangedFile[]>;
  /** What changed in the folder since a commit, new files included (a run in progress). */
  pendingChanges(since: string): Promise<ChangedFile[]>;
  /**
   * Reverts one commit (a run's) with a new commit, so later edits survive. Uncommitted edits are
   * committed first. Throws `UndoConflictError`, with the folder unchanged, when later edits clash.
   * Null when reverting changes nothing. `keep`: paths the undo leaves as they are, whatever the commit did to them
   * (your own changes it took in). `rewrite`: files that get this text in the undo instead of the reverted one.
   */
  undo(commit: string, message: string, options?: { keep?: (path: string) => boolean; rewrite?: ReadonlyMap<string, string> }): Promise<string | null>;
  /**
   * Commits only these paths (files or folders, relative), as they are now. Other pending edits (a run's) stay
   * uncommitted for their own commit. Null when nothing under them changed. `force` (M6c) commits files the folder's own
   * `.gitignore` ignores: for the app's own files, which must be versioned whatever the folder ignores. Pass files then,
   * not folders, or ignored files inside them (`node_modules`) would go in too. `contents`: what these files held when
   * they were saved (null: deleted). One that holds something else by now (a run wrote it since) is committed as it was
   * saved, and what's there now stays uncommitted.
   */
  commitPaths(paths: string[], message: string, options?: { force?: boolean; contents?: ReadonlyMap<string, Buffer | null> }): Promise<string | null>;
  /**
   * Reverts one commit (an app edit) with a new commit of just the revert, leaving other pending edits uncommitted.
   * Throws `UndoConflictError`, with the folder unchanged, when a later edit (committed or not) clashes.
   */
  undoChange(commit: string, message: string): Promise<string | null>;
  head(): Promise<string | null>;
  /** A ref outside the branch (the import snapshot, `refs/halfdesk/upstream`), or null when it isn't set. */
  readRef(ref: string): Promise<string | null>;
  /** Points a ref at a commit; null deletes it. */
  setRef(ref: string, commit: string | null): Promise<void>;
  /**
   * Commits a folder's tree (another folder, such as a new import's build) without touching the suite folder, the
   * branch or the index. Returns the commit, whose parent is `parent`.
   */
  snapshot(dir: string, parent: string | null, message: string): Promise<string>;
  /** Every file of a commit: path → git blob id. */
  treeBlobs(commit: string): Promise<Record<string, string>>;
  /** A file's bytes at a commit. */
  blob(commit: string, path: string): Promise<Buffer>;
}

/** The ref that holds the last import's files, the base of an update from source's three-way merge. */
export const UPSTREAM_REF = 'refs/halfdesk/upstream';

export class UndoConflictError extends Error {
  constructor(readonly files: string[]) {
    super(`Can't undo: ${files.join(', ') || 'some files'} changed since, in ways that clash with the undo.`);
    this.name = 'UndoConflictError';
  }
}

/** Big or generated folders that checkpoints skip. */
const EXCLUDE = ['node_modules/', '.venv/', '__pycache__/'];

/** Past this many entries the link walk refuses, so no link goes unseen; suite folders are far smaller. */
export const LINK_WALK_LIMIT = 50_000;

export class TooManyFilesError extends Error {
  constructor(limit: number) {
    super(
      `The suite folder holds more than ${limit.toLocaleString('en')} files outside node_modules, .venv and __pycache__, so checkpoints can't check it for links. Move large data out of the folder.`,
    );
    this.name = 'TooManyFilesError';
  }
}

/**
 * The symbolic links and junctions in a suite folder (Node reports a junction as a symbolic link), relative with
 * forward slashes. Git for Windows follows a junction as if it were a folder, so without this a checkpoint would take
 * in the files it points to, outside the folder, and an undo could write back through it. (A gap since M3's
 * checkpoints; M5's hostile dashboard probe found it.) Links are never walked into. Folders in EXCLUDE are skipped:
 * git never enters them either. Throws `TooManyFilesError` past the limit rather than miss a link.
 */
export function linksIn(folder: string, limit = LINK_WALK_LIMIT): string[] {
  const links: string[] = [];
  const skip = new Set(['.git', ...EXCLUDE.map((entry) => entry.replace(/\/$/, ''))]);
  const queue = [''];
  let seen = 0;
  while (queue.length > 0) {
    const dir = queue.shift()!;
    let names: string[];
    try {
      names = readdirSync(join(folder, dir));
    } catch {
      continue;
    }
    for (const name of names) {
      seen += 1;
      if (seen > limit) throw new TooManyFilesError(limit);
      const path = dir ? `${dir}/${name}` : name;
      let stats;
      try {
        stats = lstatSync(join(folder, path));
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) links.push(path);
      else if (stats.isDirectory() && !skip.has(name)) queue.push(path);
    }
  }
  return links;
}

/** Whether a path (relative, forward slashes) is a link or goes through one. */
const throughLink = (path: string, links: string[]) => links.some((link) => path === link || path.startsWith(`${link}/`));

/** Pathspecs that keep git out of every link. */
const excludeLinks = (links: string[]) => links.map((link) => `:(exclude,literal)${link}`);

/** Files are stored byte for byte, whatever the folder's own `.gitattributes` say, so undo restores exact bytes. */
const ATTRIBUTES = '* -text -filter -ident -working-tree-encoding';

const IDENTITY = { name: 'Halfdesk', email: 'checkpoints@halfdesk.invalid' };

/**
 * dugite finds Git from its own `__dirname`, which the bundled orchestrator doesn't have, so we
 * always say where it is: next to the bundle in the installed app (`resources/git`), else in
 * dugite's package (development and tests).
 */
export function gitInstallDir(): string {
  const shipped = join(dirname(fileURLToPath(import.meta.url)), '..', 'git');
  if (existsSync(shipped)) return shipped;
  return join(dirname(createRequire(import.meta.url).resolve('dugite/package.json')), 'git');
}

/** Files the isolated environment points at: an empty file and an empty hooks folder. */
function envDir(dataDir: string): string {
  // Suite ids are [a-z0-9]{8}, so `_env` can't clash with a repository.
  return join(dataDir, 'git', '_env');
}

/**
 * The environment for every command. Nothing from the user's git setup applies: no system or
 * global config, no hooks, no ignore or attributes files, no signing, and a fixed identity.
 * Settings go in as `GIT_CONFIG_*` variables, which work like `git -c`.
 */
export function gitEnvironment(dataDir: string): Record<string, string | undefined> {
  const empty = join(envDir(dataDir), 'empty');
  const config: Record<string, string> = {
    'core.autocrlf': 'false',
    'core.longpaths': 'true',
    'core.hooksPath': join(envDir(dataDir), 'hooks'),
    'core.excludesFile': empty,
    'core.attributesFile': empty,
    'commit.gpgSign': 'false',
    // Housekeeping runs inline, so no git process outlives the call.
    'gc.autoDetach': 'false',
    'maintenance.autoDetach': 'false',
  };

  const env: Record<string, string | undefined> = {};
  // Drop the caller's own GIT_* variables (GIT_DIR, GIT_INDEX_FILE, GIT_CONFIG_PARAMETERS...).
  for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith('GIT_')) env[key] = undefined;
  Object.entries(config).forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });

  return {
    ...env,
    LOCAL_GIT_DIRECTORY: gitInstallDir(),
    GIT_CONFIG_COUNT: String(Object.keys(config).length),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: empty,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_AUTHOR_NAME: IDENTITY.name,
    GIT_AUTHOR_EMAIL: IDENTITY.email,
    GIT_COMMITTER_NAME: IDENTITY.name,
    GIT_COMMITTER_EMAIL: IDENTITY.email,
  };
}

/** One command at a time per repository, so two callers never race for its index. */
const queues = new Map<string, Promise<unknown>>();
function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(task);
  queues.set(key, run.catch(() => undefined));
  return run;
}

function splitZ(output: string): string[] {
  return output.split('\0').filter(Boolean);
}

/** Parses `--name-status -z` output: a status letter, then a path, repeated. */
function parseNameStatus(output: string): ChangedFile[] {
  const parts = splitZ(output);
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i] ?? '';
    const change: FileChange = status.startsWith('A') ? 'added' : status.startsWith('D') ? 'deleted' : 'modified';
    files.push({ path: parts[i + 1] ?? '', change });
  }
  return files;
}

/** The checkpoint repository of a suite. */
export function checkpointsGitDir(dataDir: string, suiteId: string): string {
  return join(dataDir, 'git', suiteId);
}

export function openCheckpoints(options: { dataDir: string; suiteId: string; folder: string }): Checkpoints {
  const { dataDir, folder } = options;
  const gitDir = checkpointsGitDir(dataDir, options.suiteId);

  async function git(args: string[], okCodes: number[] = [0], env: Record<string, string> = {}, stdin?: Buffer): Promise<IGitStringResult> {
    if (!existsSync(folder)) throw new Error(`The suite folder is missing: ${folder}`);
    const result = await exec([`--git-dir=${gitDir}`, `--work-tree=${folder}`, ...args], folder, {
      env: { ...gitEnvironment(dataDir), ...env },
      ...(stdin ? { stdin } : {}),
    });
    if (!okCodes.includes(result.exitCode)) {
      throw new Error(`git ${args[0]} failed (${result.exitCode}): ${result.stderr.trim() || result.stdout.trim()}`);
    }
    return result;
  }

  async function head(): Promise<string | null> {
    const result = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], [0, 1]);
    return result.exitCode === 0 ? result.stdout.trim() : null;
  }

  /**
   * The folder's links, after making sure none of them is tracked. A repository from before this check may track files
   * reached through one; they leave the index in a commit of their own (the files themselves stay), so no run's or
   * edit's commit carries them and an undo can't bring them back through the link.
   */
  async function guardLinks(): Promise<string[]> {
    const links = linksIn(folder);
    if (links.length === 0) return links;
    const tracked = splitZ((await git(['ls-files', '-z', '--', ...links.map((link) => `:(literal)${link}`)])).stdout);
    if (tracked.length === 0) return links;
    // Only these leave the index (the files stay), and only they go in this commit: the index matches HEAD otherwise.
    await git(['rm', '-q', '--cached', '--', ...tracked.map((path) => `:(literal)${path}`)]);
    await git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', 'Stop tracking files reached through links']);
    return links;
  }

  async function commitAll(message: string, allowEmpty = false): Promise<string | null> {
    const links = await guardLinks();
    await git(['add', '--all', '--', '.', ...excludeLinks(links)]);
    const staged = await git(['diff', '--cached', '--quiet'], [0, 1]);
    if (staged.exitCode === 0 && !allowEmpty) return null;
    await git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', ...(allowEmpty ? ['--allow-empty'] : []), '-m', message]);
    return head();
  }

  async function ensureRepo(): Promise<string> {
    const shared = envDir(dataDir);
    mkdirSync(join(shared, 'hooks'), { recursive: true });
    if (!existsSync(join(shared, 'empty'))) writeFileSync(join(shared, 'empty'), '');
    if (!existsSync(join(gitDir, 'HEAD'))) {
      mkdirSync(gitDir, { recursive: true });
      // Bare, so the repository doesn't record the folder's path; every command passes --work-tree.
      const init = await exec(['init', '--quiet', '--bare', '--initial-branch=main', gitDir], gitDir, {
        env: gitEnvironment(dataDir),
      });
      if (init.exitCode !== 0) throw new Error(`git init failed (${init.exitCode}): ${init.stderr.trim()}`);
      mkdirSync(join(gitDir, 'info'), { recursive: true });
      writeFileSync(join(gitDir, 'info', 'exclude'), `${EXCLUDE.join('\n')}\n`);
      writeFileSync(join(gitDir, 'info', 'attributes'), `${ATTRIBUTES}\n`);
    }
    return (await head()) ?? ((await commitAll('Start', true)) as string);
  }

  /** Refuses to revert a commit whose files go through a link: git would write outside the folder. */
  async function refuseThroughLinks(commit: string): Promise<void> {
    const links = await guardLinks();
    if (links.length === 0) return;
    const paths = splitZ((await git(['diff-tree', '-r', '--name-only', '-z', '--no-commit-id', '--root', commit])).stdout);
    const through = paths.filter((path) => throughLink(path, links));
    if (through.length > 0) throw new Error(`Can't undo: ${through.join(', ')} ${through.length === 1 ? 'is' : 'are'} reached through a link that leads outside the suite folder.`);
  }

  /** The commit as if it had never touched the paths `keep` names: the same parent, with only its other changes. */
  async function without(commit: string, keep: (path: string) => boolean): Promise<string> {
    const paths = splitZ((await git(['diff-tree', '-r', '--name-only', '-z', '--no-renames', `${commit}~1`, commit])).stdout).filter(keep);
    if (paths.length === 0) return commit;
    const index = join(gitDir, `undo-${process.pid}.index`);
    try {
      await git(['read-tree', commit], [0], { GIT_INDEX_FILE: index });
      await git(['restore', '--staged', `--source=${commit}~1`, '--', ...paths.map((path) => `:(literal)${path}`)], [0], { GIT_INDEX_FILE: index });
      const tree = (await git(['write-tree'], [0], { GIT_INDEX_FILE: index })).stdout.trim();
      return (await git(['commit-tree', tree, '-p', `${commit}~1`, '-m', 'The run without your changes'])).stdout.trim();
    } finally {
      rmSync(index, { force: true });
    }
  }

  async function undo(commit: string, message: string, keep: (path: string) => boolean, rewrite: ReadonlyMap<string, string>): Promise<string | null> {
    await refuseThroughLinks(commit);
    await commitAll('Changes before undo');
    const reverted = await without(commit, (path) => keep(path) || rewrite.has(path));
    const revert = await git(['revert', '--no-commit', reverted], [0, 1]);
    if (revert.exitCode !== 0) {
      const conflicted = await git(['diff', '--name-only', '--diff-filter=U', '-z']);
      await git(['revert', '--abort']);
      throw new UndoConflictError(splitZ(conflicted.stdout));
    }
    for (const [path, text] of rewrite) writeFileSync(join(folder, ...path.split('/')), text, 'utf8');
    const undone = await commitAll(message);
    // Reverting changed nothing (already undone): clear the revert state git left behind.
    if (!undone) await git(['revert', '--abort']);
    return undone;
  }

  /** Whether the file holds exactly this now (null: it isn't there). */
  function holds(path: string, data: Buffer | null): boolean {
    try {
      return data !== null && readFileSync(join(folder, ...path.split('/'))).equals(data);
    } catch {
      return data === null;
    }
  }

  /** Stages these bytes for a file, whatever the folder holds; null stages its deletion. */
  async function stage(path: string, data: Buffer | null): Promise<void> {
    if (data === null) return void (await git(['update-index', '--force-remove', '--', path]));
    const mode = /^\d+/.exec((await git(['ls-files', '--stage', '--', `:(literal)${path}`])).stdout)?.[0] ?? '100644';
    const blob = (await git(['hash-object', '-w', '--stdin'], [0], {}, data)).stdout.trim();
    await git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`]);
  }

  // Every commit stages with `add --all`, so the index always matches HEAD between commits: staging a few paths and
  // committing the index commits just those paths.
  async function commitPaths(paths: string[], message: string, force = false, contents: ReadonlyMap<string, Buffer | null> = new Map()): Promise<string | null> {
    const links = await guardLinks();
    // A path that is a link, or goes through one, is dropped; links inside a given folder are left out.
    const unlinked = paths.filter((path) => !throughLink(path.replaceAll('\\', '/').replace(/\/+$/, ''), links));
    // A removed file that was never committed has nothing to commit, and git refuses a path that matches nothing.
    const gone = unlinked.filter((path) => !existsSync(join(folder, path)));
    const tracked = gone.length > 0 ? new Set(splitZ((await git(['ls-files', '-z', '--', ...gone.map((path) => `:(literal)${path}`)])).stdout)) : new Set<string>();
    const kept = unlinked.filter((path) => !gone.includes(path) || tracked.has(path.replaceAll('\\', '/')));
    const saved = [...contents].filter(([path, data]) => !throughLink(path, links) && !holds(path, data));
    if (kept.length === 0 && saved.length === 0) return null;
    // Exit 1: a path the folder's own .gitignore ignores was left out; the others are staged.
    if (kept.length > 0) await git(['add', '--all', ...(force ? ['--force'] : []), '--', ...kept, ...excludeLinks(links)], [0, 1]);
    for (const [path, data] of saved) await stage(path, data);
    const staged = await git(['diff', '--cached', '--quiet'], [0, 1]);
    if (staged.exitCode === 0) return null;
    await git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', message]);
    return head();
  }

  async function undoChange(commit: string, message: string): Promise<string | null> {
    await refuseThroughLinks(commit);
    // With --no-commit the index may differ from HEAD; git refuses (exit 128) when a pending edit touches the same file.
    const revert = await git(['revert', '--no-commit', commit], [0, 1, 128]);
    if (revert.exitCode !== 0) {
      const conflicted = await git(['diff', '--name-only', '--diff-filter=U', '-z']);
      await git(['revert', '--abort'], [0, 128]);
      const clashing = splitZ(conflicted.stdout);
      throw new UndoConflictError(clashing.length > 0 ? clashing : (await git(['diff-tree', '-r', '--name-only', '-z', '--no-commit-id', commit])).stdout.split('\0').filter(Boolean));
    }
    const staged = await git(['diff', '--cached', '--quiet'], [0, 1]);
    if (staged.exitCode === 0) {
      await git(['revert', '--abort'], [0, 128]);
      return null;
    }
    await git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', message]);
    return head();
  }

  /** A tree of another folder, through a throwaway index, so the suite's own index and branch stay as they are. */
  async function snapshot(dir: string, parent: string | null, message: string): Promise<string> {
    const index = join(gitDir, `snapshot-${process.pid}.index`);
    const env = { ...gitEnvironment(dataDir), GIT_INDEX_FILE: index };
    const run = async (args: string[]) => {
      const result = await exec([`--git-dir=${gitDir}`, `--work-tree=${dir}`, ...args], dir, { env });
      if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed (${result.exitCode}): ${result.stderr.trim()}`);
      return result.stdout.trim();
    };
    try {
      await run(['add', '--all']);
      const tree = await run(['write-tree']);
      return await run(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]);
    } finally {
      rmSync(index, { force: true });
    }
  }

  return {
    ensureRepo: () => serialized(gitDir, ensureRepo),
    checkpoint: (message) => serialized(gitDir, () => commitAll(message)),
    changedFiles: (from, to) =>
      serialized(gitDir, async () =>
        parseNameStatus((await git(['diff-tree', '-r', '--name-status', '-z', '--no-renames', from, to])).stdout),
      ),
    pendingChanges: (since) =>
      serialized(gitDir, async () => {
        const changes = new Map<string, FileChange>();
        for (const file of parseNameStatus((await git(['diff', '--name-status', '-z', '--no-renames', since])).stdout)) {
          changes.set(file.path, file.change);
        }
        // New files git doesn't track yet. One that `since` had and a later commit deleted shows up both ways.
        const links = linksIn(folder);
        for (const path of splitZ((await git(['ls-files', '-z', '--others', '--exclude-standard', '--', '.', ...excludeLinks(links)])).stdout)) {
          changes.set(path, changes.get(path) === 'deleted' ? 'modified' : 'added');
        }
        return [...changes]
          .map(([path, change]) => ({ path, change }))
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      }),
    undo: (commit, message, options) => serialized(gitDir, () => undo(commit, message, options?.keep ?? (() => false), options?.rewrite ?? new Map())),
    commitPaths: (paths, message, options) => serialized(gitDir, () => commitPaths(paths, message, options?.force, options?.contents)),
    undoChange: (commit, message) => serialized(gitDir, () => undoChange(commit, message)),
    head: () => serialized(gitDir, head),
    readRef: (ref) =>
      serialized(gitDir, async () => {
        const result = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], [0, 1]);
        return result.exitCode === 0 ? result.stdout.trim() : null;
      }),
    setRef: (ref, commit) =>
      serialized(gitDir, async () => {
        await git(commit ? ['update-ref', ref, commit] : ['update-ref', '-d', ref]);
      }),
    snapshot: (dir, parent, message) => serialized(gitDir, () => snapshot(dir, parent, message)),
    treeBlobs: (commit) =>
      serialized(gitDir, async () => {
        const blobs: Record<string, string> = {};
        for (const line of splitZ((await git(['ls-tree', '-r', '-z', '--full-tree', commit])).stdout)) {
          const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(line);
          if (match) blobs[match[2]!] = match[1]!;
        }
        return blobs;
      }),
    blob: (commit, path) =>
      serialized(gitDir, async () => {
        const result = await exec([`--git-dir=${gitDir}`, 'cat-file', 'blob', `${commit}:${path}`], folder, {
          env: gitEnvironment(dataDir),
          encoding: 'buffer',
        });
        if (result.exitCode !== 0) throw new Error(`git cat-file failed (${result.exitCode}): ${result.stderr.toString().trim()}`);
        return result.stdout;
      }),
  };

}

/** Git's own id for a file's bytes, so files on disk compare with a commit's blobs without running git. */
export function gitBlobId(data: Buffer): string {
  return createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
}

/**
 * A three-way line merge of one file's text with `git merge-file`, in a scratch folder. Conflicts keep `ours`
 * (the caller decides what a clash means). Needs no repository.
 */
export async function mergeFileText(
  dataDir: string,
  scratch: string,
  texts: { ours: Buffer; base: Buffer; theirs: Buffer },
): Promise<{ merged: Buffer; conflicts: number }> {
  mkdirSync(scratch, { recursive: true });
  const files = { ours: join(scratch, 'ours'), base: join(scratch, 'base'), theirs: join(scratch, 'theirs') };
  writeFileSync(files.ours, texts.ours);
  writeFileSync(files.base, texts.base);
  writeFileSync(files.theirs, texts.theirs);
  try {
    const result = await exec(['merge-file', '-p', '--quiet', files.ours, files.base, files.theirs], scratch, {
      env: gitEnvironment(dataDir),
      encoding: 'buffer',
    });
    // The exit code is the number of conflicts; a negative one (shown as 255 and up) is an error.
    if (result.exitCode < 0 || result.exitCode > 127) throw new Error(`git merge-file failed (${result.exitCode}): ${result.stderr.toString().trim()}`);
    return { merged: result.stdout, conflicts: result.exitCode };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Makes sure the shared isolated-environment files exist (an empty file and an empty hooks folder) before git runs. */
export function ensureGitEnvironment(dataDir: string): void {
  const shared = envDir(dataDir);
  mkdirSync(join(shared, 'hooks'), { recursive: true });
  if (!existsSync(join(shared, 'empty'))) writeFileSync(join(shared, 'empty'), '');
}
