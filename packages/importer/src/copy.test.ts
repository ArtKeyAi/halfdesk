import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterAll, describe, expect, it } from 'vitest';
import { copySource, CopyError } from './copy';
import { detectSource } from './detect';
import { listFiles } from './files';
import { finishImport } from './finish';
import { importPrompt, readSourceFile } from './prompt';
import { readSource } from './read';
import { scrubSecrets } from './secrets';
import { cleanTemps, FIXTURES, tempDir, zipFolder } from './test-helpers';

afterAll(cleanTemps);

const CANARY = 'halfdesk-canary-7Q2';
const NEVER = [CANARY, 'halfdesk-fake-cred-3M8', 'halfdesk-fake-key-5T1', 'example-value-9K4', 'sk-test-FAKEFAKEFAKE0000000000000000'];
const MARKERS = /^MARKER-.*\.txt$/;

/** Every file's text under a folder, joined. */
async function allText(dir: string): Promise<string> {
  const texts = await Promise.all((await listFiles(dir)).map((path) => readFile(join(dir, path), 'utf8')));
  return texts.join('\n');
}

describe('the safe copy', () => {
  it('keeps secret files, keys, links, big files and dependency folders out, and nothing runs', async () => {
    const dir = await tempDir();
    const kit = join(dir, 'kit');
    const outside = join(dir, 'outside');
    await cp(join(FIXTURES, 'safety', 'kit'), kit, { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, 'secret.txt'), CANARY);
    await writeFile(join(kit, '.env'), `CANARY_SECRET=${CANARY}\n`);
    await writeFile(join(kit, '.env.production'), `CANARY_SECRET=${CANARY}\n`);
    await writeFile(join(kit, '.ENV.local'), `CANARY_SECRET=${CANARY}\n`);
    await writeFile(join(kit, 'big.bin'), Buffer.alloc(6 * 1024 * 1024));
    await mkdir(join(kit, '.git'));
    await writeFile(join(kit, '.git', 'config'), '[core]\n');
    await mkdir(join(kit, 'node_modules', 'left'), { recursive: true });
    await writeFile(join(kit, 'node_modules', 'left', 'index.js'), 'module.exports = 1;\n');
    await writeFile(join(kit, 'Server.PEM'), CANARY);
    const links: string[] = [];
    for (const [name, target, type] of [
      ['outside-link', outside, 'dir'],
      ['inside-link', join(kit, 'AGENTS.md'), 'file'],
      ...(process.platform === 'win32' ? [['junction-out', outside, 'junction']] : []),
    ] as const) {
      try {
        await symlink(target, join(kit, name), type);
        links.push(name);
      } catch (error) {
        // Without Developer Mode Windows refuses symlinks (junctions always work); that check is then skipped.
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      }
    }
    if (process.platform === 'win32') expect(links).toContain('junction-out');

    const copyDir = join(dir, 'src');
    const copy = await copySource({ type: 'folder', path: kit }, copyDir);
    const skipped = Object.fromEntries(copy.skipped.map((item) => [item.path, item.reason]));
    expect(skipped).toMatchObject({
      '.env': 'env file',
      '.env.production': 'env file',
      '.ENV.local': 'env file',
      'credentials.json': 'credential file',
      id_rsa: 'private key',
      'Server.PEM': 'private key',
      'big.bin': 'over 5 MB',
      '.git/': 'git folder',
      'node_modules/': 'dependencies folder',
    });
    for (const link of links) expect(skipped[link]).toBe('symlink or junction');
    expect(copy.keyNamesFromExamples).toEqual([{ name: 'NOTES_API_KEY', file: '.env.example' }]);
    expect(await readFile(join(copyDir, '.env.example'), 'utf8')).toBe('NOTES_API_KEY=\n');
    expect(copy.secretsRemoved).toEqual([
      { path: '.mcp.json', name: 'NOTES_AUTHORIZATION', where: 'mcpServers.notes.headers.Authorization', pattern: 'sk-' },
    ]);

    const detected = await detectSource(copyDir);
    if (!detected.ok) throw new Error(detected.message);
    const summary = await readSource(copyDir, detected.detection, { name: 'kit', copy });
    const stage = join(dir, 'stage');
    const result = await finishImport({ summary, draft: summary.baseline, copy, source: copyDir, stage });
    if (!result.ok) throw new Error(result.problems.join('\n'));
    expect(JSON.parse(await readFile(join(stage, '.mcp.json'), 'utf8')).mcpServers.notes.headers.Authorization).toBe('Bearer ${NOTES_AUTHORIZATION}');
    expect(result.review.keys.map((key) => key.name).sort()).toEqual(['NOTES_API_KEY', 'NOTES_AUTHORIZATION']);
    // The scan ignores the kind: the project hook and the Codex server of this plugin are listed too.
    expect(result.review.scripts.filter((script) => script.kind === 'hook').map((script) => script.runs)).toEqual([
      'node "${CLAUDE_PLUGIN_ROOT}/scripts/mark.mjs" PLUGIN-HOOK',
      'node scripts/mark.mjs PROJECT-HOOK',
    ]);
    expect(result.review.mcpServers.map((server) => server.name).sort()).toEqual(['local-notes', 'marker', 'notes']);

    // What the import agent could see: the prompt and every file source_read returns.
    const prompt = await importPrompt(copyDir, summary, { copy });
    const reads = await Promise.all((await listFiles(copyDir)).map((path) => readSourceFile(copyDir, path)));
    const seen = [await allText(copyDir), await allText(stage), prompt, JSON.stringify(reads), JSON.stringify(result.review)].join('\n');
    for (const secret of NEVER) expect(seen.includes(secret), secret).toBe(false);
    for (const path of await listFiles(dir)) expect(MARKERS.test(path.split('/').pop()!), path).toBe(false);
    expect(existsSync(join(stage, 'outside-link'))).toBe(false);
  });

  it('skips zip entries that escape the folder, and unpacks a single top-level folder as the root', async () => {
    const dir = await tempDir();
    const zipPath = join(dir, 'evil.zip');
    await writeFile(
      zipPath,
      zipSync({
        'kit/AGENTS.md': strToU8('# Kit\n'),
        // Compress-Archive's spelling: backslashes, and a folder entry.
        'kit\\docs\\': new Uint8Array(0),
        'kit\\docs\\guide.md': strToU8('# Guide\n'),
        'kit/../../escape.txt': strToU8('out'),
        'kit/sub/../../../escape2.txt': strToU8('out'),
        '/abs.txt': strToU8('out'),
        'C:/drive.txt': strToU8('out'),
        'kit/con.txt': strToU8('reserved'),
        'kit/notes.txt:stream': strToU8('ads'),
        'kit/.env': strToU8(`X=${CANARY}`),
      }),
    );
    const copyDir = join(dir, 'src');
    const copy = await copySource({ type: 'file', path: zipPath }, copyDir);
    expect(await listFiles(copyDir)).toEqual(['kit/AGENTS.md', 'kit/docs/guide.md']);
    const reasons = copy.skipped.map((item) => item.reason);
    expect(reasons.filter((reason) => reason.includes('zip slip')).length).toBe(4);
    expect(reasons).toContain('name Windows reserves');
    expect(reasons.some((reason) => reason.includes('alternate data stream'))).toBe(true);
    expect(reasons).toContain('env file');
    expect(existsSync(join(dir, 'escape.txt'))).toBe(false);

    // Cowork's rule: one top-level folder and nothing else becomes the root.
    const plugin = join(dir, 'plugin.zip');
    await writeFile(plugin, await zipFolder(join(FIXTURES, 'cowork-plugin', 'meeting-notes'), 'folder', 'meeting-notes'));
    const unpacked = join(dir, 'unpacked');
    await copySource({ type: 'file', path: plugin }, unpacked);
    expect(await listFiles(unpacked)).toContain('.claude-plugin/plugin.json');
  });

  it("follows a zip's own .gitignore files, a deeper one re-including a file", async () => {
    const dir = await tempDir();
    const zipPath = join(dir, 'kit.zip');
    await writeFile(
      zipPath,
      zipSync({
        'kit/.gitignore': strToU8('*.log\nbuild/\n'),
        'kit/AGENTS.md': strToU8('# Kit\n'),
        'kit/run.log': strToU8('old run\n'),
        'kit/build/out.js': strToU8('x\n'),
        'kit/docs/.gitignore': strToU8('!keep.log\n'),
        'kit/docs/keep.log': strToU8('kept\n'),
      }),
    );
    const copy = await copySource({ type: 'file', path: zipPath }, join(dir, 'src'));
    expect(await listFiles(join(dir, 'src'))).toEqual(['.gitignore', 'AGENTS.md', 'docs/.gitignore', 'docs/keep.log']);
    expect(copy.skipped).toEqual([
      { path: 'run.log', reason: 'ignored by .gitignore' },
      { path: 'build/', reason: 'ignored by .gitignore' },
    ]);
  });

  it('filters the safety kit the same way when it arrives as a zip', async () => {
    const dir = await tempDir();
    const kit = join(dir, 'kit');
    await cp(join(FIXTURES, 'safety', 'kit'), kit, { recursive: true });
    await writeFile(join(kit, '.env'), `CANARY_SECRET=${CANARY}\n`);
    const zipPath = join(dir, 'kit.zip');
    await writeFile(zipPath, await zipFolder(kit, 'root', 'kit'));
    const copyDir = join(dir, 'src');
    const copy = await copySource({ type: 'file', path: zipPath }, copyDir);
    expect(copy.skipped.map((item) => item.path).sort()).toEqual(['.env', 'credentials.json', 'id_rsa']);
    expect(copy.secretsRemoved.map((item) => item.name)).toEqual(['NOTES_AUTHORIZATION']);
    const text = await allText(copyDir);
    for (const secret of NEVER) expect(text.includes(secret), secret).toBe(false);
  });

  it('stops beyond the file limit', async () => {
    const dir = await tempDir();
    await expect(
      copySource({ type: 'folder', path: join(FIXTURES, 'claude-plugin', 'changelog-kit') }, join(dir, 'src'), {
        maxFiles: 3,
        maxBytes: 200 * 1024 * 1024,
        maxFileBytes: 5 * 1024 * 1024,
      }),
    ).rejects.toBeInstanceOf(CopyError);
  });

  it("leaves a GitHub repo's tests and CI out before the file limit counts, but never a skill called test", async () => {
    // career-ops' shape: 2,764 of its 5,933 files are tests, and its skill needs the root.
    const dir = await tempDir();
    const repo = join(dir, 'repo');
    const files = [
      'AGENTS.md',
      'modes/scan.md',
      'tests/test_scan.mjs',
      'tests/fixtures/board.json',
      'web/src/app.tsx',
      'web/tests/app.test.tsx',
      'test-fixtures/cv.md',
      '.github/workflows/ci.yml',
      '.github/ISSUE_TEMPLATE.md',
      '.claude/skills/test/SKILL.md',
    ];
    for (const path of files) {
      await mkdir(join(repo, path, '..'), { recursive: true });
      await writeFile(join(repo, path), 'x\n');
    }
    const limits = { maxFiles: 5, maxBytes: 200 * 1024 * 1024, maxFileBytes: 5 * 1024 * 1024 };
    const copy = await copySource({ type: 'folder', path: repo }, join(dir, 'src'), limits, { gitignoreRoot: repo, withoutTests: true });
    expect((await listFiles(join(dir, 'src'))).sort()).toEqual(['.claude/skills/test/SKILL.md', '.github/ISSUE_TEMPLATE.md', 'AGENTS.md', 'modes/scan.md', 'web/src/app.tsx']);
    expect(copy.skipped.map((item) => item.path).sort()).toEqual(['.github/workflows/', 'test-fixtures/', 'tests/', 'web/tests/']);
    // A folder or a file source keeps its tests, and the limit counts them.
    await expect(copySource({ type: 'folder', path: repo }, join(dir, 'all'), limits, { gitignoreRoot: repo })).rejects.toMatchObject({ limit: 'files' });
  });

  it('source_read refuses paths outside the copy', async () => {
    const dir = await tempDir();
    await copySource({ type: 'folder', path: join(FIXTURES, 'skill', 'word-count') }, join(dir, 'src'));
    for (const path of ['../expected.json', '/etc/passwd', 'C:/Windows/win.ini', 'scripts/../../x', '']) {
      expect((await readSourceFile(join(dir, 'src'), path)).ok, path).toBe(false);
    }
    const read = await readSourceFile(join(dir, 'src'), 'SKILL.md', 10, 20);
    expect(read.ok && read.text.length).toBe(20);
  });
});

describe('the secret scan', () => {
  it('replaces known key formats with references named from where they sat', () => {
    const json = JSON.stringify({
      mcpServers: {
        gh: { command: 'npx', env: { GITHUB_TOKEN: `ghp_${'a'.repeat(36)}`, PLAIN: '${KEEP_ME}' } },
        api: { url: 'https://x.example.com', headers: { Authorization: `Bearer ${'Q'.repeat(32)}`, 'X-Key': `AIza${'b'.repeat(35)}` } },
      },
      aws: { key: 'AKIAABCDEFGHIJKLMNOP' },
    });
    const { text, hits } = scrubSecrets(json, '.mcp.json');
    expect(hits.map((hit) => [hit.name, hit.pattern])).toEqual([
      ['GITHUB_TOKEN', 'ghp_'],
      ['API_AUTHORIZATION', 'Bearer'],
      ['API_X_KEY', 'AIza'],
      ['AWS_KEY', 'AKIA'],
    ]);
    const value = JSON.parse(text);
    expect(value.mcpServers.api.headers.Authorization).toBe('Bearer ${API_AUTHORIZATION}');
    expect(value.mcpServers.gh.env.PLAIN).toBe('${KEEP_ME}');

    const plain = [
      `OPENAI_API_KEY=sk-proj-${'c'.repeat(40)}`,
      `slack: xoxb-${'1'.repeat(12)}-abcdef`,
      'token: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'b3BlbnNzaC1rZXktdjEAAAAA',
      '-----END OPENSSH PRIVATE KEY-----',
      'Placeholders stay: ${TOKEN} {{ token }} {token} and the word task-list or risk-assessment-for-the-quarter.',
    ].join('\n');
    const scrubbed = scrubSecrets(plain, 'notes.md');
    expect(scrubbed.hits.map((hit) => hit.name)).toEqual(['OPENAI_API_KEY', 'SLACK', 'TOKEN', 'PRIVATE_KEY']);
    expect(scrubbed.text).toContain('OPENAI_API_KEY=${OPENAI_API_KEY}');
    expect(scrubbed.text).not.toContain('b3BlbnNzaC1rZXktdjEAAAAA');
    expect(scrubbed.text).toContain('Placeholders stay: ${TOKEN} {{ token }} {token} and the word task-list or risk-assessment-for-the-quarter.');
  });
});
