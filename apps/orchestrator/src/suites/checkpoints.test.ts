import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { exec } from 'dugite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkpointsGitDir, gitEnvironment, linksIn, openCheckpoints, TooManyFilesError, UndoConflictError } from './checkpoints';

const SUITE = 'abcd1234';
let base: string;
let folder: string;
let dataDir: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-ckpt-'));
  folder = join(base, 'folder');
  dataDir = join(base, 'data');
  mkdirSync(folder);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), content);
}

/** Every file in the folder, by relative path with forward slashes, to its SHA-256. */
function hashes(dir = folder, into: Record<string, string> = {}): Record<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) hashes(path, into);
    else into[relative(folder, path).replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return into;
}

/** Files git leaves while a revert is in progress. */
function revertInProgress(): boolean {
  return ['REVERT_HEAD', 'MERGE_MSG', 'AUTO_MERGE'].some((file) => existsSync(join(checkpointsGitDir(dataDir, SUITE), file)));
}

function git(args: string[]) {
  return exec([`--git-dir=${checkpointsGitDir(dataDir, SUITE)}`, `--work-tree=${folder}`, ...args], folder, {
    env: gitEnvironment(dataDir),
  });
}

describe('checkpoints', () => {
  it('commits a run, lists its files, and undoes it while a later edit survives', async () => {
    write('notes.md', 'notes\r\n');
    write('keep.txt', 'one\n');
    write('drop.txt', 'drop\n');
    write('node_modules/pkg/index.js', 'skipped\n');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });

    const start = await checkpoints.ensureRepo();
    expect(existsSync(join(folder, '.git'))).toBe(false);
    expect(await checkpoints.checkpoint('Changes before run 1')).toBeNull();
    const beforeRun = hashes();

    // The run: add (nested, and a path past Windows' 260 characters), modify, delete.
    const long = `out/${'a'.repeat(80)}/${'b'.repeat(80)}/${'c'.repeat(80)}.txt`;
    write('out/deep/nested/result.md', 'result\n');
    write(long, 'long\n');
    write('keep.txt', 'two\n');
    unlinkSync(join(folder, 'drop.txt'));

    const expected = [
      { path: 'drop.txt', change: 'deleted' },
      { path: 'keep.txt', change: 'modified' },
      { path: long, change: 'added' },
      { path: 'out/deep/nested/result.md', change: 'added' },
    ];
    expect(await checkpoints.pendingChanges(start)).toEqual(expected);
    const run = await checkpoints.checkpoint('Run 1');
    expect(run).toMatch(/^[0-9a-f]{40}$/);
    expect(await checkpoints.changedFiles(start, run as string)).toEqual(expected);
    expect(await checkpoints.pendingChanges(run as string)).toEqual([]);

    write('notes.md', 'edited after the run\r\n');
    const undo = await checkpoints.undo(run as string, 'Undo run 1');

    expect(undo).toBe(await checkpoints.head());
    expect(hashes()).toEqual({ ...beforeRun, 'notes.md': hashes()['notes.md'] });
    expect(readFileSync(join(folder, 'notes.md'), 'utf8')).toBe('edited after the run\r\n');
    expect(existsSync(join(folder, 'out'))).toBe(false);
    const log = await git(['log', '--format=%s|%an|%ae']);
    expect(log.stdout.trim().split('\n')).toEqual([
      'Undo run 1|Halfdesk|checkpoints@halfdesk.invalid',
      'Changes before undo|Halfdesk|checkpoints@halfdesk.invalid',
      'Run 1|Halfdesk|checkpoints@halfdesk.invalid',
      'Start|Halfdesk|checkpoints@halfdesk.invalid',
    ]);
    // Undoing it again changes nothing.
    expect(await checkpoints.undo(run as string, 'Undo run 1')).toBeNull();
    expect(revertInProgress()).toBe(false);
  });

  it('refuses an undo that clashes with a later edit, and leaves the folder as it was', async () => {
    write('keep.txt', 'one\n');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    await checkpoints.ensureRepo();
    write('keep.txt', 'two\n');
    const run = (await checkpoints.checkpoint('Run 1')) as string;
    write('keep.txt', 'three\n');
    const beforeUndo = hashes();

    const error = await checkpoints.undo(run, 'Undo run 1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UndoConflictError);
    expect((error as UndoConflictError).files).toEqual(['keep.txt']);
    expect(hashes()).toEqual(beforeUndo);
    expect(revertInProgress()).toBe(false);
    expect(await checkpoints.pendingChanges((await checkpoints.head()) as string)).toEqual([]);
  });

  it("commits and undoes an app edit's own files while a run's pending edits stay uncommitted", async () => {
    write('notes/draft.md', 'draft\n');
    write('dashboard/App.tsx', 'one\n');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    await checkpoints.ensureRepo();
    write('notes/draft.md', 'a run is writing this\n');
    write('dashboard/App.tsx', 'two\n');
    write('dashboard/pages/new.tsx', 'page\n');

    const change = (await checkpoints.commitPaths(['dashboard'], 'Dashboard: add a page')) as string;
    expect(await checkpoints.changedFiles(`${change}~1`, change)).toEqual([
      { path: 'dashboard/App.tsx', change: 'modified' },
      { path: 'dashboard/pages/new.tsx', change: 'added' },
    ]);
    expect(await checkpoints.pendingChanges(change)).toEqual([{ path: 'notes/draft.md', change: 'modified' }]);
    expect(await checkpoints.commitPaths(['dashboard'], 'Nothing new')).toBeNull();

    await checkpoints.undoChange(change, 'Undo: add a page');
    expect(readFileSync(join(folder, 'dashboard/App.tsx'), 'utf8')).toBe('one\n');
    expect(existsSync(join(folder, 'dashboard/pages/new.tsx'))).toBe(false);
    expect(readFileSync(join(folder, 'notes/draft.md'), 'utf8')).toBe('a run is writing this\n');
    expect(await checkpoints.pendingChanges((await checkpoints.head()) as string)).toEqual([{ path: 'notes/draft.md', change: 'modified' }]);
    expect(revertInProgress()).toBe(false);
  });

  it('commits files as they were saved while a run has changed them since, and an undo of the run brings those back', async () => {
    write('notes.md', 'at first');
    write('drop.md', 'at first');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    await checkpoints.ensureRepo();
    // Saved, saved new and deleted by the user; the run wrote all three again before the commit.
    for (const path of ['notes.md', 'new file.md', 'drop.md']) write(path, 'the run');
    const contents = new Map([['notes.md', Buffer.from('yours')], ['new file.md', Buffer.from('yours too')], ['drop.md', null]]);
    const saved = (await checkpoints.commitPaths([...contents.keys()], 'Dashboard edits', { contents })) as string;
    expect((await checkpoints.blob(saved, 'notes.md')).toString()).toBe('yours');
    expect(readFileSync(join(folder, 'notes.md'), 'utf8')).toBe('the run');

    write('mine.log', 'yours');
    const run = (await checkpoints.checkpoint('Run 1')) as string;
    expect(await checkpoints.undo(run, 'Undo run 1', { keep: (path) => path === 'mine.log' })).not.toBeNull();
    expect(['notes.md', 'new file.md', 'mine.log'].map((path) => readFileSync(join(folder, path), 'utf8'))).toEqual(['yours', 'yours too', 'yours']);
    expect(existsSync(join(folder, 'drop.md'))).toBe(false);
    expect(revertInProgress()).toBe(false);
  });

  it('refuses to undo an app edit when a pending edit touches the same file', async () => {
    write('preferences.md', 'calm\n');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    await checkpoints.ensureRepo();
    write('preferences.md', 'bold\n');
    const change = (await checkpoints.commitPaths(['preferences.md'], 'Parameters')) as string;
    write('preferences.md', 'edited by hand\n');
    const before = hashes();

    const error = await checkpoints.undoChange(change, 'Undo parameters').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UndoConflictError);
    expect(hashes()).toEqual(before);
    expect(revertInProgress()).toBe(false);
  });

  it("ignores the user's git config, hooks and GIT_* variables", async () => {
    const intruder = join(base, 'intruder');
    mkdirSync(join(intruder, 'hooks'), { recursive: true });
    writeFileSync(join(intruder, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n');
    writeFileSync(
      join(intruder, 'gitconfig'),
      `[user]\n\tname = Intruder\n[core]\n\thooksPath = ${intruder.replaceAll('\\', '/')}/hooks\n[commit]\n\tgpgSign = true\n`,
    );
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(intruder, 'gitconfig'));
    vi.stubEnv('GIT_DIR', intruder);
    vi.stubEnv('GIT_CONFIG_PARAMETERS', "'user.email'='intruder@example.com'");
    write('a.txt', 'a\n');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    await checkpoints.ensureRepo();
    write('a.txt', 'b\n');
    expect(await checkpoints.checkpoint('Run 1')).not.toBeNull();

    const config = await git(['config', '--list', '--show-scope']);
    const scopes = new Set(config.stdout.trim().split('\n').map((line) => line.split('\t')[0]));
    expect([...scopes].sort()).toEqual(['command', 'local']);
    expect(config.stdout).not.toContain('Intruder');
    expect((await git(['log', '-1', '--format=%an <%ae>'])).stdout.trim()).toBe('Halfdesk <checkpoints@halfdesk.invalid>');
  });

  it('never follows a junction or symbolic link out of the folder: not on commit, commitPaths or undo', { timeout: 30_000 }, async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.txt'), 'outside\n');
    write('a.txt', 'a\n');
    // A junction on Windows (no admin needed), a directory symlink elsewhere.
    symlinkSync(outside, join(folder, 'link'), 'junction');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    const linked = (blobs: Record<string, string>) => Object.keys(blobs).filter((path) => path.startsWith('link'));

    const start = await checkpoints.ensureRepo();
    expect(linked(await checkpoints.treeBlobs(start))).toEqual([]);
    expect(await checkpoints.commitPaths(['link'], 'Through the link')).toBeNull();
    expect(await checkpoints.commitPaths(['link/secret.txt'], 'Through the link')).toBeNull();
    expect(await checkpoints.pendingChanges(start)).toEqual([]);

    write('b.txt', 'b\n');
    const run = (await checkpoints.checkpoint('Run 1'))!;
    expect(linked(await checkpoints.treeBlobs(run))).toEqual([]);
    expect(await checkpoints.undo(run, 'Undo run 1')).not.toBeNull();
    expect(existsSync(join(folder, 'b.txt'))).toBe(false);
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('outside\n');

    // A repository from before this check that tracks a file through the link: it leaves the index in its own commit,
    // and undoing the commit that took it in is refused, with the outside file untouched. Only Git for Windows follows
    // a junction like this; elsewhere git refuses a path beyond a symbolic link, so the old state can't arise.
    if (process.platform !== 'win32') return;
    expect((await git(['add', '--', 'link/secret.txt'])).exitCode).toBe(0);
    expect((await git(['commit', '--quiet', '-m', 'Old checkpoint'])).exitCode).toBe(0);
    const old = (await checkpoints.head())!;
    write('c.txt', 'c\n');
    const next = (await checkpoints.checkpoint('Run 2'))!;
    expect(linked(await checkpoints.treeBlobs(next))).toEqual([]);
    expect((await git(['log', '--format=%s', '-3'])).stdout.trim().split('\n')).toEqual(['Run 2', 'Stop tracking files reached through links', 'Old checkpoint']);
    await expect(checkpoints.undo(old, 'Undo old')).rejects.toThrow(/reached through a link/);
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('outside\n');
  });

  it('keeps git out of a link inside a skipped folder, and refuses a folder too big to check for links', async () => {
    const outside = join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.txt'), 'outside\n');
    write('a.txt', 'a\n');
    write('node_modules/pkg/index.js', 'x\n');
    symlinkSync(outside, join(folder, 'node_modules', 'link'), 'junction');
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    const start = await checkpoints.ensureRepo();
    expect(Object.keys(await checkpoints.treeBlobs(start)).filter((path) => path.startsWith('node_modules'))).toEqual([]);

    for (let i = 0; i < 12; i += 1) write(`many/${i}.txt`, 'x\n');
    expect(() => linksIn(folder, 10)).toThrow(TooManyFilesError);
    expect(linksIn(folder)).toEqual([]);
  });
});
