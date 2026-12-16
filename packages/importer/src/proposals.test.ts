import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { copySource } from './copy';
import { detectSource } from './detect';
import { checkDraft } from './draft';
import { finishImport } from './finish';
import { readSource } from './read';
import { cleanTemps, importCase, tempDir } from './test-helpers';

/**
 * M6d: the importer on agent projects shaped like the old blog and the sales kit, with no import agent (the baseline
 * is the draft): bundles and outputs from the folders the texts write, helper scripts as actions, no MCP need from
 * prose, outside wording rewritten, and a SKILL.md with an unquoted colon. A single skill's paths point into its folder.
 */

afterAll(cleanTemps);

async function importProject(files: Record<string, string>, name: string) {
  const dir = await tempDir();
  const source = join(dir, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(source, path, '..'), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  const copyDir = join(dir, 'src');
  const copy = await copySource({ type: 'folder', path: source }, copyDir);
  const detected = await detectSource(copyDir);
  if (!detected.ok) throw new Error(detected.message);
  const summary = await readSource(copyDir, detected.detection, { name, copy, sourceDir: source });
  const stage = join(dir, 'stage');
  const result = await finishImport({ summary, draft: summary.baseline, copy, source: copyDir, stage });
  if (!result.ok) throw new Error(result.problems.join('\n'));
  const manifest = parse(readFileSync(join(stage, 'suite.yaml'), 'utf8')) as Record<string, any>;
  return { summary, result, stage, manifest, source };
}

const agent = (name: string, body: string) => `---\nname: ${name}\ndescription: The ${name} stage.\n---\n${body}\n`;

describe('the importer on a blog-shaped project', async () => {
  const blog = await importProject(
    {
      'AGENTS.md': [
        '# Blog',
        '',
        'Each post lives in `posts/<slug>/`. Resume from the first missing file: `<post>/request.json`, `<post>/01-serp.json`,',
        '`<post>/03-draft.md`, then `<post>/post.md` and `<post>/meta.json`.',
        '',
        'Run `node helpers/blog-check.mjs <slug>` after polish.',
        'Publish with `node helpers/blog-publish.mjs push <slug> --dry-run`, then `node helpers/blog-publish.mjs push <slug> --status published`,',
        'and check it with `node helpers/blog-publish.mjs verify <slug>`.',
      ].join('\n'),
      '.claude/agents/research.md': agent(
        'research',
        [
          'Skim `<blog>/context.md` first.',
          '- **`node helpers/ai-fanout.mjs "<post>"`** for the fan-out. Run it from the repo root (the folder above `<blog>`).',
          '- **TinyFish** (`search`, `fetch_content`) to resolve and check URLs.',
          '- **Exa** (`web_search_exa`, `web_fetch_exa`) only when TinyFish fails or returns nothing useful.',
          'Write `<post>/01-serp.json`.',
        ].join('\n'),
      ),
      '.claude/agents/write.md': agent('write', 'Write `<post>/03-draft.md` from the research. Check facts with TinyFish `search`.'),
      '.claude/agents/polish.md': agent('polish', 'Edit the draft, then save `<post>/post.md` and `<post>/meta.json`.'),
      'helpers/blog-check.mjs': 'console.log("ok");\n',
      'helpers/blog-publish.mjs': 'console.log("published");\n',
      'helpers/ai-fanout.mjs': 'console.log("fanned out");\n',
      'context.md': 'What the product is.\n',
      'posts/hello/post.md': 'Run it from the repo root.\n',
    },
    'blog',
  );

  it('proposes the posts bundle, its parts in order, and who writes each', () => {
    expect(blog.manifest.bundles).toEqual({
      posts: {
        title: 'Posts',
        path: 'posts/{slug}',
        primary: 'post.md',
        meta: 'meta.json',
        parts: ['request.json', { file: '01-serp.json', by: 'research' }, { file: '03-draft.md', by: 'write' }, { file: 'post.md', by: 'polish' }],
      },
    });
  });

  it('turns the helper scripts the texts run into actions: a check is quick, a push is gated', () => {
    const { actions } = blog.manifest;
    expect(actions['blog-check']).toMatchObject({ run: 'helpers/blog-check.mjs', args: ['{{inputs.slug}}'], quick: true, inputs: { slug: { type: 'text', required: true } } });
    expect(actions['blog-publish-push']).toMatchObject({ run: 'helpers/blog-publish.mjs', args: ['push', '{{inputs.slug}}'], gate: { kind: 'publish' } });
    expect(actions['blog-publish-push'].quick).toBeUndefined();
    expect(actions['blog-publish-verify']).toMatchObject({ args: ['verify', '{{inputs.slug}}'], quick: true });
    // `<post>` is the bundle's item folder, so the fan-out takes the post's slug.
    expect(actions['ai-fanout']).toMatchObject({ run: 'helpers/ai-fanout.mjs', args: ['posts/{{inputs.slug}}'] });
    expect(actions['ai-fanout'].quick).toBeUndefined();
    expect(actions['ai-fanout'].gate).toBeUndefined();
    expect(blog.result.review.actions.map((action) => action.name).sort()).toEqual(['ai-fanout', 'blog-check', 'blog-publish-push', 'blog-publish-verify']);
  });

  it('never makes an MCP need from prose: a service named in words is the import agent\'s call', () => {
    // "TinyFish (`search`, `fetch_content`)" names a service; only `mcp__<server>__<tool>` names are code's to count.
    expect(blog.summary.mcpUses).toEqual([]);
    expect(blog.manifest.mcp).toBeUndefined();
    expect(blog.result.review.mcpNeeds ?? []).toEqual([]);
  });

  it("fits code's bundles to a draft that renamed an agent, and leaves a kept post's words alone", () => {
    const draft = { ...blog.summary.baseline, agents: blog.summary.baseline.agents.map((item) => (item.name === 'write' ? { ...item, name: 'writer' } : item)) };
    delete draft.bundles;
    const check = checkDraft(draft, blog.summary);
    if (!check.ok) throw new Error(check.problems.join('\n'));
    expect(check.draft.bundles?.posts?.parts).toContain('03-draft.md');
    // A draft's own bundle with an unknown agent is the agent's to fix.
    const own = checkDraft({ ...draft, bundles: { posts: { path: 'posts/{slug}', parts: [{ file: 'x.md', by: 'nobody' }] } } }, blog.summary);
    expect(own.ok ? [] : own.problems).toEqual(['bundles.posts: the part x.md is by "nobody", which isn\'t one of the agents.']);
    expect(readFileSync(join(blog.stage, 'posts', 'hello', 'post.md'), 'utf8')).toBe('Run it from the repo root.\n');
  });

  it('rewrites instructions that point outside the suite to its own folder, and the review lists each', () => {
    const research = readFileSync(join(blog.stage, 'agents', 'research.md'), 'utf8');
    expect(research).toContain('Run it from the suite folder.');
    expect(research).toContain('Skim `context.md` first.');
    expect(research).not.toMatch(/repo root|folder above|<blog>/);
    const notes = blog.result.review.notes.join('\n');
    expect(notes).toContain('agents/research.md: "the repo root (the folder above `<blog>`)" became "the suite folder"');
    expect(notes).toContain('agents/research.md: "<blog>/" was dropped');
    expect(notes).toContain('Bundle posts: one folder per item at posts/{slug}, shown as post.md, with 4 parts.');
    // The SOP stays in AGENTS.md: no saved tasks.
    expect(blog.manifest.workflows).toBeUndefined();
  });

  it("rewrites the instructions' direct runs of a helper that became an action to the action, and the review lists each", () => {
    const research = readFileSync(join(blog.stage, 'agents', 'research.md'), 'utf8');
    expect(research).toContain('- **the `ai-fanout` action** for the fan-out.');
    expect(research).not.toContain('node helpers/ai-fanout.mjs');
    // A script split into actions by its subcommand: each run goes to its own.
    const rules = readFileSync(join(blog.stage, 'AGENTS.md'), 'utf8');
    expect(rules).toContain('Run the `blog-check` action after polish.');
    expect(rules).toContain('Publish with the `blog-publish-push` action, then the `blog-publish-push` action,');
    expect(rules).toContain('check it with the `blog-publish-verify` action.');
    expect(rules).not.toMatch(/node helpers\//);
    const notes = blog.result.review.notes.join('\n');
    expect(notes).toContain('agents/research.md: "`node helpers/ai-fanout.mjs "<post>"`" became "the `ai-fanout` action", so it runs with the suite\'s keys and its gate.');
    expect(notes).toContain('AGENTS.md: "`node helpers/blog-publish.mjs verify <slug>`" became "the `blog-publish-verify` action"');
    // The helper itself is kept as it is.
    expect(readFileSync(join(blog.stage, 'helpers', 'ai-fanout.mjs'), 'utf8')).toBe('console.log("fanned out");\n');
  });
});

describe('the importer on a project whose scripts run through uv, python -m, npm run, cd or by path', async () => {
  const project = await importProject(
    {
      'AGENTS.md': [
        '# Research',
        '',
        'Fetch the sources with `uv run scripts/fetch.py <topic>`, then summarize them: `python -m tools.summarize <topic>`.',
        'Build the report with `npm run report -- <topic>`.',
        '',
        '```bash',
        'cd helpers && node publish.mjs <topic>',
        '```',
        '',
        'Run `scripts/clean.sh` when done. The notes in `scripts/notes.py` are for people.',
      ].join('\n'),
      '.claude/agents/writer.md': agent('writer', 'Write the report from the summary.'),
      'package.json': JSON.stringify({ name: 'research', scripts: { report: 'node scripts/report.mjs' } }),
      'scripts/fetch.py': 'print("fetched")\n',
      'tools/summarize.py': 'print("summarized")\n',
      'scripts/report.mjs': 'console.log("report");\n',
      'helpers/publish.mjs': 'console.log("published");\n',
      'scripts/clean.sh': 'echo cleaned\n',
      'scripts/notes.py': 'print("notes")\n',
      'scripts/backfill.py': 'print("backfilled")\n',
      'scripts/__init__.py': '',
    },
    'research',
  );

  it('makes each run into an action, whatever runs the script', () => {
    const { actions } = project.manifest;
    expect(actions['fetch']).toMatchObject({ run: 'scripts/fetch.py', args: ['{{inputs.topic}}'] });
    expect(actions['summarize']).toMatchObject({ run: 'tools/summarize.py', args: ['{{inputs.topic}}'] });
    expect(actions['report']).toMatchObject({ run: 'scripts/report.mjs', args: ['{{inputs.topic}}'] });
    expect(actions['publish']).toMatchObject({ run: 'helpers/publish.mjs', args: ['{{inputs.topic}}'], gate: { kind: 'publish' } });
    expect(actions['clean']).toMatchObject({ run: 'scripts/clean.sh', gate: { kind: 'delete' } });
    // Only named in passing, so no action from the texts.
    expect(Object.keys(actions).sort()).toEqual(['clean', 'fetch', 'publish', 'report', 'summarize']);
  });

  it('offers each kept script no action runs as one in the review, and says which action runs the others', () => {
    const scripts = new Map(project.result.review.scripts.map((script) => [script.path, script]));
    expect(scripts.get('scripts/fetch.py')).toMatchObject({ action: 'fetch', declared: true });
    // Shell scripts run with bash (Git Bash on Windows), so that's what the suite needs, never sh.
    expect(scripts.get('scripts/clean.sh')?.runs).toBe('bash scripts/clean.sh');
    expect(project.manifest.requirements?.tools ?? []).not.toContain('sh');
    expect(scripts.get('scripts/backfill.py')?.newAction).toEqual({ name: 'backfill', title: 'Backfill', quick: false, gate: null });
    expect(scripts.get('scripts/notes.py')?.newAction).toMatchObject({ name: 'notes' });
    expect(scripts.get('scripts/__init__.py')?.newAction ?? null).toBeNull();
  });

  it("keeps code's actions when the draft gives an empty map", () => {
    const check = checkDraft({ ...structuredClone(project.summary.baseline), actions: {} }, project.summary);
    if (!check.ok) throw new Error(check.problems.join('\n'));
    expect(Object.keys(check.draft.actions ?? {})).toContain('fetch');
    expect(check.warnings.join('\n')).toContain('The draft gave no actions');
  });
});

describe('the importer on a sales-shaped project (skills only)', async () => {
  const sales = await importProject(
    {
      '.claude/skills/account-research/SKILL.md': [
        '---',
        'name: account-research',
        'description: A one-page brief on an account: who they are, open deals and recent threads.',
        '---',
        'Look the account up with HubSpot (`search_contacts`, `get_company`).',
        'Save the brief to `reports/<date>-<account>-brief.md` with frontmatter. Compare it with Exa results if you like.',
        'Frontmatter (`seo_title`, `meta_description`) comes first.',
        'Fill `seo_title` from the account name.',
      ].join('\n'),
      '.claude/skills/draft-outreach/SKILL.md': [
        '---',
        'name: draft-outreach',
        'description: "Drafts an email to a contact and sends it after approval."',
        '---',
        'Draft the email, then send it with Gmail `send_email` once the user approves.',
      ].join('\n'),
      'reports/2026-11-20-acme-brief.md': '---\naccount: Acme\n---\n# Acme\n',
    },
    'sales',
  );

  it('reads a SKILL.md with an unquoted colon and writes its frontmatter quoted, so the suite loads', () => {
    expect(sales.summary.skills.find((skill) => skill.name === 'account-research')?.description).toBe('A one-page brief on an account: who they are, open deals and recent threads.');
    expect(sales.result.build.suite.declares.skills.find((skill) => skill.name === 'account-research')?.description).toContain('who they are');
    expect(sales.result.review.notes.join('\n')).toContain('skills/account-research/SKILL.md: its frontmatter had an unquoted colon');
  });

  it('proposes reports/*.md as outputs, and no MCP need from prose', () => {
    expect(sales.manifest.outputs).toEqual(['reports/*.md']);
    expect(sales.manifest.bundles).toBeUndefined();
    expect(sales.manifest.mcp).toBeUndefined();
    expect(sales.manifest.actions).toBeUndefined();
  });
});

describe('the importer on a single skill', () => {
  it("points the actions and required files at the skill's folder in the suite, from code or from a draft that gives source paths", async () => {
    const imported = await importCase('skill', { source: 'word-count', feed: 'folder' });
    if (!imported.result.ok) throw new Error(imported.result.problems.join('\n'));
    expect(imported.result.draft.actions?.count?.run).toBe('skills/word-count/scripts/count.py');

    // An import agent reads the skill's own paths (`scripts/count.py`), which the suite keeps under skills/word-count/.
    const draft = {
      ...structuredClone(imported.summary.baseline),
      actions: { count: { title: 'Count', run: 'scripts/count.py', args: ['{{inputs.file}}'], inputs: { file: { type: 'text', required: true } } } },
      requirements: { tools: ['python'], files: ['scripts/count.py', 'references/limits.md'] },
    };
    const stage = join(imported.dir, 'agent-stage');
    const result = await finishImport({ summary: imported.summary, draft, copy: imported.copy, source: imported.root, stage });
    if (!result.ok) throw new Error(result.problems.join('\n'));
    const manifest = parse(readFileSync(join(stage, 'suite.yaml'), 'utf8')) as Record<string, any>;
    expect(manifest.actions.count.run).toBe('skills/word-count/scripts/count.py');
    expect(manifest.requirements.files).toEqual(['skills/word-count/scripts/count.py', 'skills/word-count/references/limits.md']);
    for (const file of manifest.requirements.files as string[]) expect(existsSync(join(stage, ...file.split('/'))), file).toBe(true);
    expect(result.review.notes.join('\n')).toContain('scripts/count.py → skills/word-count/scripts/count.py');
  });
});

describe('the importer on a plugin', async () => {
  const plugin = await importProject(
    {
      '.claude-plugin/plugin.json': '{ "name": "test-runner", "description": "Runs your tests." }',
      'skills/run-tests/SKILL.md': '---\nname: run-tests\ndescription: Runs the tests.\n---\nRun the tests from the repo root of your project.\n',
    },
    'test-runner',
  );

  it("keeps a plugin's own wording: its repo root is the user's project, not the suite", () => {
    expect(readFileSync(join(plugin.stage, 'skills', 'run-tests', 'SKILL.md'), 'utf8')).toContain('from the repo root of your project');
    expect(plugin.result.review.notes.join('\n')).not.toContain('became');
  });
});
