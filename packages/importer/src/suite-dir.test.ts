import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterAll, describe, expect, it } from 'vitest';
import { copySource, COPY_LIMITS } from './copy';
import { detectSource, keepsSuiteInside } from './detect';
import { listFiles } from './files';
import { cleanTemps, tempDir } from './test-helpers';

afterAll(cleanTemps);

/** What `halfdesk new` writes, cut short: the coding agent's files on top, the suite in `suite/`. */
const PROJECT: Record<string, string> = {
  'AGENTS.md': '# The project\nFor the coding agent.\n',
  'CLAUDE.md': '@AGENTS.md\n',
  'package.json': '{ "private": true }\n',
  '.gitignore': 'node_modules/\n*.dsuite\n',
  '.claude/skills/halfdesk-suite/SKILL.md': '---\nname: halfdesk-suite\ndescription: Build a suite.\n---\n',
  'suite/suite.yaml': 'name: Notes\ndescription: Short notes.\n',
  'suite/AGENTS.md': '# Notes\nWrite short notes.\n',
  'suite/notes/one.md': 'One.\n',
  'suite/old.dsuite': 'an export\n',
};
const SUITE_FILES = ['AGENTS.md', 'notes/one.md', 'suite.yaml'];

async function folderOf(files: Record<string, string>): Promise<string> {
  const top = join(await tempDir(), 'proj');
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(top, path)), { recursive: true });
    await writeFile(join(top, path), text);
  }
  return top;
}

const zipOf = (files: Record<string, string>, top = '') => zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [top + path, strToU8(text)])));

describe("a project's suite/ folder", () => {
  it('is the suite when the root is none, and any other suite folder is the project\'s own', async () => {
    const inside = (files: Record<string, string>) => keepsSuiteInside(async (path) => files[path] ?? null);
    expect(await inside(PROJECT)).toBe(true);
    // No SOP, but a manifest that loads.
    expect(await inside({ 'suite/suite.yaml': 'name: Notes\nactions: { tidy: { title: Tidy, run: tidy.mjs } }\n' })).toBe(true);
    // Mistakes in it are the suite's to fix, never a reason to have an agent read the project.
    for (const broken of ['', 'name: [unclosed\n', 'name: Notes\ncolections: {}\nactions: {}\n', 'name: Notes\nactions: 4\n']) {
      expect(await inside({ ...PROJECT, 'suite/suite.yaml': broken }), broken).toBe(true);
    }
    // The root is a suite of its own.
    expect(await inside({ ...PROJECT, 'suite.yaml': 'name: Root\n' })).toBe(false);
    // Other projects' suite folders: test suites, code, no manifest.
    expect(await inside({ 'AGENTS.md': '# App\n', 'suite/index.ts': '' })).toBe(false);
    expect(await inside({ 'AGENTS.md': '# App\n', 'suite/suite.yaml': 'name: smoke\n' })).toBe(false);
    expect(await inside({ 'AGENTS.md': '# App\n', 'suite/suite.yaml': 'name: smoke\ntests: [login]\n' })).toBe(false);
    expect(await inside({ 'AGENTS.md': '# App\n', 'suite/suite.yaml': 'name: smoke\nsetup: seed\nsteps: [login]\n' })).toBe(false);
    expect(await inside({ 'suite/suite.yaml': 'name: smoke\ntests: [login]\n', 'suite/AGENTS.md': '# How we test\n' })).toBe(false);
  });

  it('is all that a folder or a zip of the project brings, and the project\'s size never counts', async () => {
    const big = { ...PROJECT, ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`tools/${index}.mjs`, 'x\n'])) };
    const limits = { ...COPY_LIMITS, maxFiles: 5 };
    const dir = await tempDir();
    const zips = { 'root.zip': zipOf(big), 'top.zip': zipOf(big, 'proj-main/') };
    for (const [name, data] of Object.entries(zips)) await writeFile(join(dir, name), data);
    const sources = [
      { type: 'folder' as const, path: await folderOf(big) },
      ...Object.keys(zips).map((name) => ({ type: 'file' as const, path: join(dir, name) })),
    ];
    for (const [index, source] of sources.entries()) {
      const dest = join(dir, `copy${index}`);
      const copy = await copySource(source, dest, limits);
      expect(copy.suiteDir, source.path).toBe('suite');
      expect(await listFiles(dest), source.path).toEqual(SUITE_FILES);
      expect(copy.skipped, source.path).toEqual([{ path: 'old.dsuite', reason: 'ignored by .gitignore' }]);
      const detected = await detectSource(dest, copy.entry, copy.suiteDir);
      expect(detected).toMatchObject({ ok: true, detection: { kind: 'suite', notes: [expect.stringContaining('suite/ folder')] } });
    }
    // A project with no suite inside is counted whole.
    const { 'suite/suite.yaml': _, ...plain } = big;
    await expect(copySource({ type: 'folder', path: await folderOf(plain) }, join(dir, 'plain'), limits)).rejects.toMatchObject({ limit: 'files' });
  });

  it("says what's wrong with a suite that doesn't load, by its path in the project", async () => {
    const dest = join(await tempDir(), 'src');
    const copy = await copySource({ type: 'folder', path: await folderOf({ ...PROJECT, 'suite/suite.yaml': 'name: Notes\nactions: 4\n' }) }, dest);
    const detected = await detectSource(dest, copy.entry, copy.suiteDir);
    expect(detected).toMatchObject({ ok: false, message: expect.stringContaining("doesn't load"), problems: [expect.objectContaining({ file: 'suite/suite.yaml' })] });
  });
});
