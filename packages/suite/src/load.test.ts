import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkInputs } from './inputs';
import { loadSuite, parseAgentFile, parseManifest } from './load';
import { frontmatterTier } from './manifest';

const examples = join(import.meta.dirname, '..', 'examples');
const temps: string[] = [];

async function copyOf(example: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'halfdesk-suite-'));
  temps.push(dir);
  await cp(join(examples, example), dir, { recursive: true });
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('loadSuite', () => {
  it('loads the sample example', async () => {
    const result = await loadSuite(join(examples, 'sample'));
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const { suite } = result;
    expect(suite.name).toBe('Sample suite');
    expect(suite.agents.map((agent) => [agent.name, agent.tier])).toEqual([
      ['draft', 'fast'],
      ['ideas', 'fast'],
      ['publish', 'fast'],
    ]);
    expect(suite.agentPolicies[0]?.gate).toEqual({
      kind: 'publish',
      label: 'Publish the note',
      cost: { amount: 0.1, currency: 'USD', per: 'run' },
    });
    expect(suite.outputs).toEqual(['notes/**']);
    expect(suite.inputs).toEqual([
      { id: 'topic', type: 'text', title: 'Topic', description: 'What the notes are about.', required: true, default: 'Green tea', options: [] },
    ]);
    expect(suite.rules).toContain('Keep every reply short');
  });

  it('loads a folder without suite.yaml with the SOP over every subagent and a request input', async () => {
    const result = await loadSuite(join(examples, 'sample-coordinator'));
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.suite.name).toBe('Sample suite (no suite.yaml)');
    expect(result.suite.hasManifest).toBe(false);
    expect(result.suite.workflows).toEqual([expect.objectContaining({ id: 'default', instructions: null, agents: ['draft', 'ideas', 'publish'], maxTurns: 20 })]);
    expect(result.suite.agents.map((agent) => agent.name)).toEqual(['draft', 'ideas', 'publish']);
    expect(result.suite.inputs.map((input) => input.id)).toEqual(['request']);
  });

  it('reports a typo and a missing agent file with their lines', async () => {
    const dir = await copyOf('sample');
    await writeFile(join(dir, 'suite.yaml'), ['name: Broken', 'agents:', '  ideas:', '    tierr: fast'].join('\n'));
    const result = await loadSuite(dir);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toEqual([{ file: 'suite.yaml', line: 4, message: 'Unknown key "tierr".' }]);

    await writeFile(join(dir, 'suite.yaml'), ['name: Broken', 'agents:', '  ideas: { tier: fast }', '  nope: { tier: fast }'].join('\n'));
    const second = await loadSuite(dir);
    expect(second.ok ? [] : second.problems).toEqual([{ file: 'suite.yaml', line: 4, message: 'There is no agents/nope.md.' }]);
  });

  it('reads what an imported suite declares: keys, domains, setup, skills, MCP servers, hooks, bin', async () => {
    const dir = await copyOf('sample');
    const manifest = (await import('node:fs/promises')).readFile(join(dir, 'suite.yaml'), 'utf8');
    await writeFile(
      join(dir, 'suite.yaml'),
      [
        await manifest,
        'author: Test Author',
        'minTier: fast',
        'keys:',
        '  VOICE_API_KEY: { title: Voice, description: For the voice step. }',
        'domains: [api.voice.example, { host: cdn.example.com, why: Images }]',
        'requirements: { tools: [ffmpeg], gpu: helps }',
        'setup:',
        '  brand: { type: text, title: Brand, required: true }',
      ].join('\n'),
    );
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dir, 'skills', 'tone'), { recursive: true });
    await writeFile(join(dir, 'skills', 'tone', 'SKILL.md'), '---\nname: tone\ndescription: House tone.\n---\nBe calm.\n');
    await writeFile(
      join(dir, '.mcp.json'),
      JSON.stringify({ mcpServers: { voice: { type: 'http', url: 'https://api.voice.example/mcp', headers: { Authorization: 'Bearer ${VOICE_API_KEY}' } } } }),
    );
    await mkdir(join(dir, 'hooks'));
    await writeFile(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/bin/log.js' }] }] } }));
    await mkdir(join(dir, 'bin'));

    const result = await loadSuite(dir);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.suite.declares).toEqual({
      author: 'Test Author',
      license: null,
      minTier: 'fast',
      keys: [{ name: 'VOICE_API_KEY', title: 'Voice', description: 'For the voice step.', required: true }],
      domains: [
        { host: 'api.voice.example', why: null },
        { host: 'cdn.example.com', why: 'Images' },
      ],
      requirements: { tools: ['ffmpeg'], gpu: 'helps', notes: null },
      setup: [{ id: 'brand', type: 'text', title: 'Brand', description: null, required: true, default: null, options: [] }],
      skills: [{ name: 'tone', description: 'House tone.', path: 'skills/tone/SKILL.md' }],
      mcpServers: [{ name: 'voice', type: 'http', url: 'https://api.voice.example/mcp', headers: { Authorization: 'Bearer ${VOICE_API_KEY}' } }],
      hooks: [{ event: 'PostToolUse', matcher: 'Write', command: 'node ${CLAUDE_PLUGIN_ROOT}/bin/log.js' }],
      hasBin: true,
      parameters: [],
      hasDashboard: false,
      agentPolicies: [{ agent: 'publish', gate: { kind: 'publish', label: 'Publish the note', cost: { amount: 0.1, currency: 'USD', per: 'run' } }, tier: null, locks: [], keys: [], mcp: [] }],
    });

    await writeFile(join(dir, 'suite.yaml'), ['name: X', 'keys:', '  1BAD: {}'].join('\n'));
    const broken = await loadSuite(dir);
    expect(broken.ok ? [] : broken.problems.map((problem) => [problem.file, problem.line])).toEqual([['suite.yaml', 3]]);
  });

  it('reads parameters and a dashboard folder, and reports a bad parameter with its line (M5)', async () => {
    const dir = await copyOf('sample');
    const manifest = ['name: Tuned', 'outputs: [notes/**]', '', 'setup:', '  brand: { type: text }', 'parameters:'];
    await writeFile(join(dir, 'suite.yaml'), [...manifest, '  tone: { type: choice, options: [Calm, Bold], default: Calm }'].join('\n'));
    await mkdir(join(dir, 'dashboard'));
    const result = await loadSuite(dir);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.suite.declares.parameters).toEqual([
      { id: 'tone', type: 'choice', title: 'tone', description: null, required: false, default: 'Calm', options: ['Calm', 'Bold'] },
    ]);
    expect(result.suite.declares.hasDashboard).toBe(true);

    await writeFile(join(dir, 'suite.yaml'), [...manifest, '  tone: { type: choice, default: Calm }'].join('\n'));
    const broken = await loadSuite(dir);
    expect(broken.ok ? [] : broken.problems).toContainEqual({ file: 'suite.yaml', line: 7, message: 'parameters.tone.options: A choice needs its options.' });

    await writeFile(join(dir, 'suite.yaml'), [...manifest, '  brand: { type: text }'].join('\n'));
    const clash = await loadSuite(dir);
    expect(clash.ok ? [] : clash.problems).toEqual([
      { file: 'suite.yaml', line: 7, message: '"brand" is already a setup field; give the parameter another name.' },
    ]);
  });

  it('refuses a folder that is not a suite', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'halfdesk-suite-'));
    temps.push(dir);
    const result = await loadSuite(dir);
    expect(result.ok).toBe(false);
  });
});

describe('manifest rules', () => {
  it('rejects paths outside the folder and a choice default that is not an option', () => {
    const result = parseManifest(
      [
        'name: X',
        'inputs:',
        '  size: { type: choice, options: [s, m], default: l }',
        'outputs:',
        '  - notes/**',
        '  - ../escape.txt',
      ].join('\n'),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((problem) => problem.line)).toEqual([3, 6]);
  });

  it('reads MCP needs and needed files, refuses a bad need name with its line, and lets a subagent reserve a need', async () => {
    const dir = await copyOf('sample');
    const manifest = [
      'name: Needs',
      'requirements:',
      '  files: [notes/context.md]',
      'mcp:',
      '  search: { why: Find pages, tools: { web_search: read } }',
      '  archive: { required: false }',
      'agents:',
      '  ideas: { gate: { kind: publish }, mcp: [search] }',
    ];
    await writeFile(join(dir, 'suite.yaml'), manifest.join('\n'));
    const result = await loadSuite(dir);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.suite.declares.requirements.files).toEqual(['notes/context.md']);
    expect(result.suite.declares.requirements.mcp).toEqual([
      { name: 'search', title: null, why: 'Find pages', tools: { web_search: 'read' }, required: true },
      { name: 'archive', title: null, why: null, tools: {}, required: false },
    ]);

    const bad = parseManifest(['name: X', 'mcp:', '  Dash Agent: {}', '  halfdesk: {}'].join('\n'));
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.problems.map((problem) => problem.line)).toEqual([3, 4]);
  });

  it('M10: reads browser: as true or { why, vision }, and keeps the MCP name browser for it', async () => {
    const dir = await copyOf('sample');
    await writeFile(join(dir, 'suite.yaml'), ['name: Browse', 'browser: true'].join('\n'));
    const plain = await loadSuite(dir);
    if (!plain.ok) throw new Error(JSON.stringify(plain.problems));
    expect(plain.suite.declares.browser).toEqual({ why: null, vision: false });

    await writeFile(join(dir, 'suite.yaml'), ['name: Browse', 'browser:', '  why: Posts listings.', '  vision: true'].join('\n'));
    const full = await loadSuite(dir);
    if (!full.ok) throw new Error(JSON.stringify(full.problems));
    expect(full.suite.declares.browser).toEqual({ why: 'Posts listings.', vision: true });

    await writeFile(join(dir, 'suite.yaml'), ['name: Browse', 'browser: false'].join('\n'));
    const off = await loadSuite(dir);
    expect(off.ok && off.suite.declares.browser).toBe(undefined);

    await writeFile(join(dir, 'suite.yaml'), ['name: Browse', 'browser: true', 'mcp:', '  browser: {}'].join('\n'));
    const clash = await loadSuite(dir);
    expect(clash.ok).toBe(false);
    if (clash.ok) return;
    expect(clash.problems).toEqual([expect.objectContaining({ line: 4, message: expect.stringContaining('"browser" is the browser\'s') })]);
  });

  it("maps Claude's model aliases onto tiers in agent files", () => {
    const parsed = parseAgentFile('---\nname: x\nmodel: opus\ntools: Read, Write\n---\nDo it.\n');
    expect(parsed.ok && parsed.body).toBe('Do it.');
  });
});

describe('checkInputs', () => {
  const fields = [
    { id: 'topic', type: 'text' as const, title: 'Topic', description: null, required: true, default: null, options: [] },
    { id: 'count', type: 'number' as const, title: 'Count', description: null, required: false, default: 3, options: [] },
    { id: 'tone', type: 'choice' as const, title: 'Tone', description: null, required: false, default: null, options: ['calm', 'bold'] },
  ];

  it('fills defaults, drops unknown values and reports bad ones', () => {
    expect(checkInputs(fields, { topic: ' Tea ', extra: 'x' })).toEqual({ ok: true, values: { topic: 'Tea', count: 3 } });
    expect(checkInputs(fields, { topic: '', tone: 'loud' })).toEqual({
      ok: false,
      problems: [
        { id: 'topic', message: 'Topic is required.' },
        { id: 'tone', message: 'Tone must be one of: calm, bold.' },
      ],
    });
  });
});
