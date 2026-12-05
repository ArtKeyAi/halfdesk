import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSuite } from '@halfdesk/suite';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copySource } from './copy';
import { detectSource } from './detect';
import { DSUITE_MANIFEST, packDsuite, readDsuite } from './dsuite';
import { fileHashes } from './files';
import { finishImport } from './finish';
import { readSource } from './read';
import { cleanTemps, tempDir } from './test-helpers';

const BLOG = join(import.meta.dirname, '..', '..', 'suite', 'examples', 'blog');
const AT = Date.UTC(2026, 10, 29);

let folder: string;
let work: string;

/** The blog fixture with what a suite folder holds after use: context, a post, native copies, app files and secrets. */
beforeAll(async () => {
  work = await tempDir();
  folder = join(work, 'blog');
  cpSync(BLOG, folder, { recursive: true });
  const files: Record<string, string> = {
    '.halfdesk/context/notes.md': 'The blog is for founders.',
    'rules.md': '# Rules\n\n- Keep posts under 900 words.\n',
    'preferences.md': '---\nvoice: Warm\n---\nShort sentences.\n',
    '.halfdesk/cache/state.json': '{}',
    'posts/how-to-x/post.md': '# How to x\n',
    'posts/how-to-x/meta.json': '{"title":"How to x"}',
    '.claude/agents/write.md': '---\nname: write\n---\nnative copy\n',
    'CLAUDE.md': '@AGENTS.md\n',
    '.env': 'PUBLISH_TOKEN=live-secret\n',
    '.env.example': 'PUBLISH_TOKEN=example-value\n',
    '.git/config': '[core]\n',
    // A .gitignore that hides the data must not cost an import its verified data.
    '.gitignore': 'data/\nposts/\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(folder, path, '..'), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
});
afterAll(cleanTemps);

async function pack(includeData: boolean, personal = true): Promise<Uint8Array> {
  const loaded = await loadSuite(folder);
  if (!loaded.ok) throw new Error(loaded.problems.map((problem) => problem.message).join('\n'));
  return (await packDsuite(folder, loaded.suite, { includeData, personal, appVersion: '0.0.0-test', exportedAt: AT })).zip;
}

async function write(zip: Uint8Array, name: string): Promise<string> {
  const file = join(work, name);
  writeFileSync(file, zip);
  return file;
}

describe('.dsuite', () => {
  it('round-trips with every hash, and its safe copy keeps every file as exported (context included)', async () => {
    const file = await write(await pack(true), 'blog.dsuite');
    const unpacked = join(work, 'unpacked');
    const manifest = await readDsuite(file, unpacked);
    expect(manifest).toMatchObject({ format: 1, name: 'Blog studio', includeData: true, appVersion: '0.0.0-test' });

    const listed = Object.keys(manifest.files);
    expect(listed).toEqual(expect.arrayContaining(['suite.yaml', 'AGENTS.md', 'agents/write.md', 'helpers/blog-check.mjs', '.halfdesk/context/notes.md', 'data/topics.json', 'posts/how-to-x/post.md', 'tracking.md', '.env.example', '.gitignore']));
    // Never keys, .git, app state or the agents' native copies.
    for (const path of listed) expect(path).not.toMatch(/^(\.env$|\.git\/|\.claude\/|CLAUDE\.md$|\.halfdesk\/cache\/)/);
    expect(readFileSync(join(unpacked, '.env.example'), 'utf8')).toBe('PUBLISH_TOKEN=\n');

    const copy = join(work, 'copy');
    const report = await copySource({ type: 'folder', path: unpacked }, copy, undefined, { dsuite: true });
    expect(report.skipped).toEqual([]);
    expect(await fileHashes(copy)).toEqual(manifest.files);
  });

  it('leaves the data out unless asked', async () => {
    const manifest = await readDsuite(await write(await pack(false), 'no-data.dsuite'), join(work, 'no-data'));
    const listed = Object.keys(manifest.files);
    expect(manifest.includeData).toBe(false);
    expect(listed.filter((path) => /^(data|posts)\/|^tracking\.md$/.test(path))).toEqual([]);
    expect(listed).toEqual(expect.arrayContaining(['suite.yaml', '.halfdesk/context/notes.md', 'rules.md', 'preferences.md']));
  });

  it("leaves out the context and the user's rules.md and preferences.md in a package for other people", async () => {
    const listed = Object.keys(unzipSync(await pack(false, false)));
    expect(listed).toEqual(expect.arrayContaining(['suite.yaml', 'AGENTS.md', 'agents/write.md']));
    expect(listed.filter((path) => /^(\.halfdesk\/|rules\.md$|preferences\.md$|data\/|posts\/)/.test(path))).toEqual([]);
  });

  it('refuses a tampered, an extra or a missing file, and anything that is no export', async () => {
    const entries = unzipSync(await pack(false));
    const variant = async (name: string, change: (files: Record<string, Uint8Array>) => void) => {
      const files = { ...entries };
      change(files);
      return readDsuite(await write(zipSync(files), name), join(work, `out-${name}`));
    };
    await expect(variant('tampered.dsuite', (files) => (files['AGENTS.md'] = strToU8('# Changed\n')))).rejects.toThrow(/changed after export.*AGENTS\.md/);
    await expect(variant('extra.dsuite', (files) => (files['helpers/evil.mjs'] = strToU8('process.exit(1)')))).rejects.toThrow(/doesn't list: helpers\/evil\.mjs/);
    await expect(variant('missing.dsuite', (files) => delete files['agents/write.md'])).rejects.toThrow(/missing 1 file.*agents\/write\.md/);
    await expect(variant('slip.dsuite', (files) => (files['../outside.md'] = strToU8('x')))).rejects.toThrow(/unsafe path/);
    await expect(variant('bare.dsuite', (files) => delete files[DSUITE_MANIFEST])).rejects.toThrow(/no halfdesk-suite\.json/);
    await expect(readDsuite(await write(strToU8('not a zip'), 'text.dsuite'), join(work, 'out-text'))).rejects.toThrow(/^This \.dsuite file is damaged, so nothing was added\.$/);
  });

  it('refuses to export a file over 5 MB, naming it, since import would leave it out', async () => {
    const big = join(folder, 'posts', 'how-to-x', 'hero.png');
    writeFileSync(big, Buffer.alloc(5 * 1024 * 1024 + 1));
    try {
      await expect(pack(true)).rejects.toThrow(/up to 5 MB each, and 1 file is bigger: posts\/how-to-x\/hero\.png/);
      // Without the data, it isn't part of the export.
      await expect(pack(false)).resolves.toBeInstanceOf(Uint8Array);
    } finally {
      rmSync(big);
    }
  });

  it('imports as a Halfdesk suite with no agent: AGENTS.md as it was, the context back, native config regenerated', async () => {
    const unpacked = join(work, 'unpacked-import');
    await readDsuite(await write(await pack(true), 'import.dsuite'), unpacked);
    const copy = join(work, 'copy-import');
    const report = await copySource({ type: 'folder', path: unpacked }, copy, undefined, { dsuite: true });
    const detected = await detectSource(copy);
    if (!detected.ok) throw new Error(detected.message);
    expect(detected.detection.kind).toBe('suite');
    const summary = await readSource(copy, detected.detection, { copy: report });
    const stage = join(work, 'stage-import');
    const result = await finishImport({ summary, draft: summary.baseline, copy: report, source: copy, stage });
    if (!result.ok) throw new Error(result.problems.join('\n'));
    expect(readFileSync(join(stage, 'AGENTS.md'), 'utf8')).toBe(readFileSync(join(folder, 'AGENTS.md'), 'utf8'));
    expect(readFileSync(join(stage, '.halfdesk', 'context', 'notes.md'), 'utf8')).toBe('The blog is for founders.');
    const files = result.review.files.map((item) => item.path);
    expect(files).toEqual(expect.arrayContaining(['.halfdesk/context/notes.md', 'posts/how-to-x/post.md', 'CLAUDE.md']));
    expect(result.review.files.find((item) => item.path === 'CLAUDE.md')?.kind).toBe('generated');
    expect(result.review.actions.map((action) => action.name).sort()).toEqual(['check-post', 'publish', 'render-cover']);
  });
});
