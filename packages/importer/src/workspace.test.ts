import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ImportReview } from '@halfdesk/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SWITCHED_OFF } from './build';
import { copySource, type CopyReport } from './copy';
import { detectSource, type Detection } from './detect';
import { checkDraft, type Draft } from './draft';
import { listFiles } from './files';
import { finishImport } from './finish';
import { projectMcpEntries, projectMcpValues } from './mcp-entries';
import { importPrompt, listSource, readSourceFile } from './prompt';
import { readSource } from './read';
import { findOutside, findRepoRoot } from './read/outside';
import { draftFromSuite } from './read/suite';
import type { OutsideCandidate, SourceSummary } from './summary';
import { cleanTemps, FIXTURES, tempDir } from './test-helpers';

/**
 * The import-gaps fixture end to end, the way the import service runs it: the copy with the repo's .gitignore chain,
 * a first read, the outside references, their copy, a second read, the project's MCP entries, then the agent's draft.
 */

interface Workspace {
  repoRoot: string;
  testTime: { folders: string[]; files: Record<string, string> };
  canaries: string[];
  kept: string[];
  leftOut: Array<{ path: string; reason: string }>;
  outside: Array<{ from: string; to: string; kind: string; referencedIn: string[]; note: boolean }>;
  neverOffered: string[];
  needs: Array<{ name: string; metBy: string; declared: boolean; tools: string[]; slots?: string[]; addByHand?: string }>;
  sharedServers: Array<{ id: string; name: string }>;
  rewritten: Record<string, { has: string; not: string }>;
  /** `absent`: a setting a script reads (`DRAFT_MAX_WORDS`), never a key. */
  keys: Array<{ name: string; declared?: boolean; foundIn?: string; absent?: boolean }>;
  draft: Draft;
}

const expected = JSON.parse(await readFile(join(FIXTURES, 'workspace-repo', 'expected.json'), 'utf8')) as { cases: Array<{ workspace: Workspace }> };
const ws = expected.cases[0]!.workspace;

let dir: string;
let source: string;
let copyDir: string;
let copy: CopyReport;
let detection: Detection;
let candidates: OutsideCandidate[];
let summary: SourceSummary;
let projectMcp: string;

beforeAll(async () => {
  dir = await tempDir();
  await cp(join(FIXTURES, 'workspace-repo', 'studio'), join(dir, 'studio'), { recursive: true });
  for (const folder of ws.testTime.folders) await mkdir(join(dir, folder), { recursive: true });
  for (const [path, text] of Object.entries(ws.testTime.files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  source = join(dir, 'studio', 'newsletter');
  // The temp folder stands in for the home folder: never searched, never above.
  const repoRoot = findRepoRoot(source, dir);
  expect(repoRoot).toBe(join(dir, ws.repoRoot));
  copyDir = join(dir, 'src');
  copy = await copySource({ type: 'folder', path: source }, copyDir, undefined, { gitignoreRoot: repoRoot! });
  const detected = await detectSource(copyDir);
  if (!detected.ok) throw new Error(detected.message);
  detection = detected.detection;
  const first = await readSource(copyDir, detection, { name: 'newsletter', copy });
  candidates = await findOutside({ summary: first, sourceDir: source, repoRoot, homeDir: dir });
  const outsideDir = join(dir, 'outside');
  await copySource({ type: 'paths', items: candidates.map((item) => ({ path: item.abs, to: item.to })) }, outsideDir, undefined, { gitignoreRoot: repoRoot! });
  summary = await readSource(copyDir, detection, { name: 'newsletter', copy, outside: { dir: outsideDir, files: candidates } });
  projectMcp = await readFile(join(dir, 'studio', '.mcp.json'), 'utf8');
});
afterAll(cleanTemps);

async function finish(stage: string, include?: string[]) {
  const names = [...summary.mcpUses.map((use) => use.name), ...(ws.draft.requirements?.mcp ?? []).map((need) => need.name)];
  const sourceMcp = projectMcpEntries(projectMcp, '../.mcp.json', names);
  const result = await finishImport({ summary, draft: ws.draft, copy, source: copyDir, stage: join(dir, stage), sharedServers: ws.sharedServers, sourceMcp, include });
  if (!result.ok) throw new Error(`${result.stage}: ${result.problems.join('\n')}`);
  return { result, sourceMcp };
}

describe('the workspace-repo fixture', () => {
  it('keeps the whole folder minus .gitignore and agent config, and offers only the outside files the texts use', async () => {
    const { result } = await finish('stage');
    const review = ImportReview.parse(result.review);
    const stageFiles = await listFiles(join(dir, 'stage'));

    for (const path of ws.kept) expect(stageFiles, path).toContain(path);
    for (const item of ws.leftOut) expect(review.skipped, item.path).toContainEqual(item);
    expect(stageFiles.some((path) => path.startsWith('drafts/') || path.endsWith('.tmp'))).toBe(false);

    expect(candidates.map(({ from, to, kind, referencedIn, note }) => ({ from, to, kind, referencedIn, note: note !== null }))).toEqual(
      [...ws.outside].sort((a, b) => a.to.localeCompare(b.to)),
    );
    expect(review.outside?.map((item) => item.to).sort()).toEqual(ws.outside.map((item) => item.to).sort());
    for (const path of ws.neverOffered) expect(candidates.some((item) => item.to === path || item.from === `../${path}`), path).toBe(false);
    for (const path of ['helpers/draft-check.mjs', 'helpers/lib/words.mjs', 'helpers/package.json', 'skills/chart-maker/SKILL.md', 'skills/chart-maker/assets/logo.svg']) {
      expect(stageFiles, path).toContain(path);
    }
    expect(review.scripts.find((script) => script.path === 'helpers/draft-check.mjs')?.kept).toBe(true);

    for (const [path, { has, not }] of Object.entries(ws.rewritten)) {
      const text = await readFile(join(dir, 'stage', path), 'utf8');
      expect(text).toContain(has);
      expect(text).not.toContain(not);
    }
  });

  it('lists five MCP needs and how each is met, with the project entries read without a value', async () => {
    const { result, sourceMcp } = await finish('stage-needs');
    const needs = [...(result.review.mcpNeeds ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    expect(needs.map(({ name, metBy, declared, tools }) => ({ name, metBy, declared, tools }))).toEqual(
      ws.needs.map(({ name, metBy, declared, tools }) => ({ name, metBy, declared, tools })),
    );
    expect(needs.find((need) => need.name === 'fetcher')?.sharedServerId).toBe('srv-fetcher');
    for (const need of ws.needs) {
      const found = needs.find((item) => item.name === need.name)!;
      if (need.slots) expect(found.sourceEntry?.slots).toEqual(need.slots);
      if (need.addByHand) expect(result.review.notes.join('\n')).toContain(need.addByHand);
    }

    expect(sourceMcp.map((entry) => entry.name).sort()).toEqual(['files', 'notes', 'search']);
    const notes = sourceMcp.find((entry) => entry.name === 'notes')!;
    expect(notes.transport).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'notes-mcp-example@2.1.0'],
      env: { NOTES_LOGIN: { key: 'NOTES_LOGIN' }, NOTES_TOKEN: { key: 'NOTES_TOKEN' } },
    });
    // A key in the URL or after --token becomes a placeholder slot: the entry can be added, its value read on the click.
    expect(sourceMcp.find((entry) => entry.name === 'search')).toMatchObject({
      transport: { type: 'http', url: 'https://search.example.com/mcp?key={{key:SEARCH_KEY}}', headers: {} },
      target: 'https://search.example.com/mcp',
      reason: null,
    });
    expect(sourceMcp.find((entry) => entry.name === 'files')).toMatchObject({
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'files-mcp-example@0.3.0', '--token', '{{key:FILES_TOKEN}}'], env: {} },
      target: 'npx -y files-mcp-example@0.3.0 --token <hidden>',
      reason: null,
    });
    expect(result.review.notes.join('\n')).not.toContain('Add by hand');
    expect(projectMcpValues(projectMcp, 'search')).toEqual({ SEARCH_KEY: 'canary-url-4Q8' });
    expect(projectMcpValues(projectMcp, 'files')).toEqual({ FILES_TOKEN: 'canary-arg-7K2' });
    const output = JSON.stringify(projectMcpEntries(projectMcp, '../.mcp.json', ['search', 'notes', 'files', 'chat']));
    for (const canary of ws.canaries) expect(output.includes(canary), canary).toBe(false);
  });

  it('declares the keys the draft and the scripts name, and no canary reaches the stage, the review or the prompt', async () => {
    const { result } = await finish('stage-keys');
    for (const key of ws.keys) {
      const found = result.review.keys.find((item) => item.name === key.name);
      if (key.absent) {
        expect(found, key.name).toBeUndefined();
        continue;
      }
      expect(found?.declared, key.name).toBe(key.declared);
      if (key.foundIn) expect(found?.foundIn).toContain(key.foundIn);
    }
    const prompt = await importPrompt(copyDir, summary, { copy });
    expect(prompt).toContain('## From outside the folder');
    expect(prompt).toContain('../.agents/skills/chart-maker → skills/chart-maker');
    expect(prompt).toContain('Left out, ignored by .gitignore');
    expect(prompt.length).toBeLessThan(62_000);

    const stage = join(dir, 'stage-keys');
    const texts = await Promise.all((await listFiles(stage)).map((path) => readFile(join(stage, path), 'utf8')));
    const seen = [texts.join('\n'), JSON.stringify(result.review), prompt, (await Promise.all((await listFiles(copyDir)).map((path) => readFile(join(copyDir, path), 'utf8')))).join('\n')].join('\n');
    for (const canary of ws.canaries) expect(seen.includes(canary), canary).toBe(false);
  });

  it("refuses a draft that still uses an old path, and only warns about outside wording the build can't rewrite", () => {
    const old = structuredClone(ws.draft);
    old.agents[1]!.instructions = 'Draw the chart with ../.agents/skills/chart-maker/SKILL.md, then run node ../helpers/draft-check.mjs.';
    const refused = checkDraft(old, summary);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.problems.join('\n')).toContain('../helpers/draft-check.mjs moves to helpers/draft-check.mjs');
      expect(refused.problems.join('\n')).toContain('moves to skills/chart-maker/SKILL.md');
    }
    // M6d: the build rewrites "the repo root" to the suite folder; a ../ path it can't place still warns.
    const worded = checkDraft({ ...ws.draft, rules: 'Run helpers from the repo root, then read ../notes/plan.md.' }, summary);
    if (!worded.ok) throw new Error(worded.problems.join('\n'));
    expect(worded.warnings.join('\n')).not.toContain('repo root');
    expect(worded.warnings.join('\n')).toContain('../notes/plan.md');
    // The baseline always passes: its rules came through the path map.
    expect(checkDraft(summary.baseline, summary).ok).toBe(true);
  });

  it('leaves out a switched-off outside file and keeps it in requirements.files', async () => {
    const include = candidates.filter((item) => item.kind !== 'skill').map((item) => item.to);
    const { result } = await finish('stage-off', include);
    expect(existsSync(join(dir, 'stage-off', 'skills', 'chart-maker'))).toBe(false);
    expect(result.review.requirements.files).toContain('skills/chart-maker/SKILL.md');
    expect(result.review.skipped).toContainEqual({ path: '../.agents/skills/chart-maker', reason: SWITCHED_OFF });
  });

  it('never offers config a script imports, and points a hook at the outside file it brought in', async () => {
    const root = await tempDir();
    const files: Record<string, string> = {
      'repo/.mcp.json': JSON.stringify({ mcpServers: { x: { command: 'npx', env: { TOKEN: 'canary-import-6J4' } } } }),
      'repo/tools/settings.json': '{ "level": 2 }\n',
      'repo/tools/notify.mjs': "import servers from '../.mcp.json' with { type: 'json' };\nimport settings from './settings.json' with { type: 'json' };\nconsole.log(servers, settings);\n",
      'repo/docs/guide.md': '# Guide\n',
      'repo/proj/AGENTS.md': '# Proj\n\nRead @../docs/guide.md first.\n',
      'repo/proj/.claude/settings.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node ../tools/notify.mjs' }] }] } }),
    };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await mkdir(join(root, 'repo', '.git'));
    const proj = join(root, 'repo', 'proj');
    const repoRoot = findRepoRoot(proj, root);
    const report = await copySource({ type: 'folder', path: proj }, join(root, 'src'), undefined, { gitignoreRoot: repoRoot! });
    const found = await detectSource(join(root, 'src'));
    if (!found.ok) throw new Error(found.message);
    const first = await readSource(join(root, 'src'), found.detection, { copy: report });
    const offered = await findOutside({ summary: first, sourceDir: proj, repoRoot, homeDir: root });
    expect(offered.map((item) => item.to).sort()).toEqual(['docs/guide.md', 'tools/notify.mjs']);

    await copySource({ type: 'paths', items: offered.map((item) => ({ path: item.abs, to: item.to })) }, join(root, 'out'));
    const read = await readSource(join(root, 'src'), found.detection, { copy: report, outside: { dir: join(root, 'out'), files: offered } });
    const result = await finishImport({ summary: read, draft: read.baseline, copy: report, source: join(root, 'src'), stage: join(root, 'stage') });
    if (!result.ok) throw new Error(result.problems.join('\n'));
    const hooks = await readFile(join(root, 'stage', 'hooks', 'hooks.json'), 'utf8');
    expect(hooks).toContain('node ${CLAUDE_PLUGIN_ROOT}/tools/notify.mjs');
    expect(result.review.scripts.find((script) => script.kind === 'hook')?.kept).toBe(true);
    const stage = await listFiles(join(root, 'stage'));
    expect(stage).not.toContain('tools/settings.json');
    const texts = await Promise.all(stage.map((path) => readFile(join(root, 'stage', path), 'utf8')));
    expect(texts.join('\n').includes('canary-import-6J4')).toBe(false);
  });

  it("lets the import agent list and read the outside files, and rebuilds an update's baseline from the folder", async () => {
    const outside = summary.outside!;
    const listing = await listSource(copyDir, outside);
    expect(listing.find((item) => item.path === 'helpers/draft-check.mjs')?.outside).toBe(true);
    const read = await readSourceFile(copyDir, 'skills/chart-maker/SKILL.md', 0, 20_000, outside);
    expect(read.ok && read.outside && read.text.includes('chart-maker')).toBe(true);
    expect((await readSourceFile(copyDir, 'helpers/unrelated.py', 0, 20_000, outside)).ok).toBe(false);

    await finish('stage-update');
    const previous = await draftFromSuite(join(dir, 'stage-update'));
    expect(previous.agents.map((agent) => agent.name)).toEqual(['draft', 'gather']);
    expect(previous.agents.every((agent) => agent.instructions && !agent.from)).toBe(true);
    expect(previous.requirements?.mcp?.map((need) => need.name).sort()).toEqual(ws.needs.map((need) => need.name));
    const prompt = await importPrompt(copyDir, summary, { copy, previous });
    expect(prompt).toContain('## Previous draft');
  });
});
