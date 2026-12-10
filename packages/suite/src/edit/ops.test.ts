import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { EditOp } from '@halfdesk/types';
import { afterAll, describe, expect, it } from 'vitest';
import { loadSuite, type Suite } from '../load';
import { applyOps, pathsToRead, SOP_MARKERS, sopProse, withAgentFields, withProse, type EditSource, type TaskSource } from './ops';
import { setTopLevelBlock } from './yaml';

const MANIFEST = [
  '# Hand-written: comments and flow style must survive.',
  'name: Notes   # the title',
  'description: Short notes.',
  'inputs:',
  '  topic: { type: text, default: Green tea }',
  '# Named workflows below.',
  'workflows:',
  '  quick:',
  '    title: Quick note',
  '    instructions: Have the draft subagent write one note.',
  '    agents: [draft]',
  '  research:',
  '    instructions: Research the topic with the subagents.',
  '    agents: [ideas, draft]',
  'agents:',
  '  publish:',
  '    gate: { kind: publish, label: Publish the note }',
  '  spare:',
  '    gate: { kind: send, label: Send it }',
  'collections:',
  '  notes:',
  '    fields:',
  '      title: { type: text }',
  '',
].join('\n');

const AGENTS: Record<string, string> = {
  'AGENTS.md': '# Notes\n\nThe SOP: ideas, then draft, then publish.\n',
  'agents/ideas.md': '---\ndescription: Finds ideas.\ncolor: blue   # Claude keeps this\nmodel: haiku\n---\n\nList three ideas.\n',
  'agents/draft.md': '---\ndescription: Drafts.\n---\n\nWrite a draft.\n',
  'agents/publish.md': 'Publish the note.\n',
  'agents/spare.md': '---\ndescription: Not used by any workflow.\n---\n\nWait.\n',
};

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** Applies the ops to the sample, with the agent files as the texts the ops read. */
function apply(ops: EditOp[], tasks?: Map<string, TaskSource>, manifest = MANIFEST) {
  const files = new Map<string, string | null>(pathsToRead(ops).map((path) => [path, AGENTS[path] ?? null]));
  const source: EditSource = { manifestText: manifest, files, tasks };
  return applyOps(source, ops);
}

function applied(ops: EditOp[], tasks?: Map<string, TaskSource>) {
  const result = apply(ops, tasks);
  if (!result.ok) throw new Error(result.problems.map((problem) => problem.message).join(' '));
  return result;
}

/** Writes the sample with the result over it, and loads it. */
async function load(result: { manifestText: string | null; writes: Map<string, string | null> }): Promise<Suite> {
  const root = mkdtempSync(join(tmpdir(), 'dash-ops-'));
  roots.push(root);
  const files: Record<string, string | null> = { ...AGENTS, 'suite.yaml': result.manifestText, ...Object.fromEntries(result.writes) };
  for (const [path, text] of Object.entries(files)) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const loaded = await loadSuite(root);
  if (!loaded.ok) throw new Error(loaded.problems.map((problem) => `${problem.file}:${problem.line}: ${problem.message}`).join('\n'));
  return loaded.suite;
}

/** The text without one top-level block: equal for two texts when only that block differs. */
const without = (text: string | null, ...keys: string[]) => keys.reduce((rest, key) => setTopLevelBlock(rest, key, undefined), text ?? '');

describe('applyOps on suite.yaml', () => {
  it('creates, changes and removes workflows; a new one needs instructions', async () => {
    const result = applied([
      { op: 'workflow.set', id: 'summary', workflow: { title: 'Summary', instructions: 'Sum it up.', agents: ['draft'], maxTurns: 5, tier: 'fast' } },
      { op: 'workflow.set', id: 'quick', workflow: { description: 'One draft.' } },
      { op: 'workflow.remove', id: 'research' },
    ]);
    expect(without(result.manifestText, 'workflows')).toBe(without(MANIFEST, 'workflows'));
    const suite = await load(result);
    expect(suite.workflows.map((workflow) => workflow.id)).toEqual(['default', 'quick', 'summary']);
    expect(suite.workflows.find((workflow) => workflow.id === 'summary')).toMatchObject({ instructions: 'Sum it up.', agents: ['draft'], maxTurns: 5, tier: 'fast' });
    expect(suite.workflows.find((workflow) => workflow.id === 'quick')).toMatchObject({ title: 'Quick note', description: 'One draft.' });
    expect(apply([{ op: 'workflow.set', id: 'other', workflow: { title: 'Other' } }])).toMatchObject({ ok: false, problems: [{ message: 'A new workflow needs instructions.' }] });
    expect(apply([{ op: 'workflow.set', id: 'default', workflow: { instructions: 'Do it.' } }])).toMatchObject({ ok: false, problems: [{ message: expect.stringContaining('its instructions are AGENTS.md') }] });
  });

  it("changes the default workflow's title and inputs only in their own blocks", async () => {
    const result = applied([
      { op: 'workflow.set', id: 'default', workflow: { title: 'Better notes', inputs: [{ id: 'topic', type: 'longText', title: 'Topic', description: null, required: true, default: null, options: [] }] } },
    ]);
    expect(without(result.manifestText, 'name', 'inputs')).toBe(without(MANIFEST, 'name', 'inputs'));
    expect(result.manifestText).toContain('description: Short notes.\n');
    const suite = await load(result);
    expect(suite.name).toBe('Better notes');
    expect(suite.inputs).toEqual([{ id: 'topic', type: 'longText', title: 'Topic', description: null, required: true, default: null, options: [] }]);
  });

  it('saves a task as a workflow, with its inputs as fields', async () => {
    const tasks = new Map<string, TaskSource>([['abcd1234', { title: 'Pitch a backlink', instruction: 'Pitch {{inputs.site}}.', agents: ['draft'], tier: 'fast', maxTurns: 8, inputs: { site: 'example.com', count: 3 } }]]);
    const result = applied([{ op: 'workflow.fromTask', runId: 'abcd1234', id: 'pitch' }], tasks);
    expect(without(result.manifestText, 'workflows')).toBe(without(MANIFEST, 'workflows'));
    const pitch = (await load(result)).workflows.find((workflow) => workflow.id === 'pitch');
    expect(pitch).toMatchObject({ title: 'Pitch a backlink', instructions: 'Pitch {{inputs.site}}.', agents: ['draft'], tier: 'fast', maxTurns: 8 });
    expect(pitch?.inputs.map((field) => [field.id, field.type, field.default])).toEqual([['site', 'text', 'example.com'], ['count', 'number', 3]]);
    expect(apply([{ op: 'workflow.fromTask', runId: 'abcd1234', id: 'quick' }], tasks)).toMatchObject({ ok: false, problems: [{ message: expect.stringContaining('already a workflow') }] });
  });

  it('keeps a workflow saved with no subagents solo, and so a solo task saved as one, while null means every subagent', async () => {
    const tasks = new Map<string, TaskSource>([['abcd1234', { title: 'Tidy', instruction: 'Tidy the notes.', agents: null, tier: null, maxTurns: null, inputs: {} }]]);
    const result = applied(
      [
        { op: 'workflow.set', id: 'quick', workflow: { agents: [] } },
        { op: 'workflow.set', id: 'research', workflow: { agents: null } },
        { op: 'workflow.fromTask', runId: 'abcd1234', id: 'tidy' },
      ],
      tasks,
    );
    const agentsOf = (suite: Suite, id: string) => suite.workflows.find((workflow) => workflow.id === id)?.agents;
    const suite = await load(result);
    expect(agentsOf(suite, 'quick')).toEqual([]);
    expect(agentsOf(suite, 'tidy')).toEqual([]);
    expect(agentsOf(suite, 'research')).toEqual(['draft', 'ideas', 'publish', 'spare']);
  });

  it('writes rules.md with one bullet per rule, keeping lines written by hand', () => {
    const existing = '# Rules\n\n- Old rule.\nA note written by hand.\n';
    const result = applyOps({ manifestText: MANIFEST, files: new Map([['rules.md', existing]]) }, [{ op: 'rules.set', rules: ['Keep notes short.', '  Cite  sources. '] }]);
    expect(result.ok && result.writes.get('rules.md')).toBe(
      '# Rules\n\nRules learned from your feedback land here, one per line. Every step follows them.\n\n- Keep notes short.\n- Cite sources.\n\nA note written by hand.\n',
    );
    expect(apply([{ op: 'rules.set', rules: ['x'.repeat(301)] }])).toMatchObject({ ok: false, problems: [{ file: 'rules.md' }] });
  });
});

describe('agents', () => {
  it('changes one front matter key and keeps the others byte for byte', () => {
    const text = AGENTS['agents/ideas.md']!;
    expect(withAgentFields(text, { description: 'Finds good ideas.' })).toBe(text.replace('Finds ideas.', 'Finds good ideas.'));
    expect(withAgentFields(text, { instructions: 'List five ideas.' })).toBe(text.replace('List three ideas.', 'List five ideas.'));
    expect(withAgentFields(text, { tier: 'strong' })).toBe(text.replace('model: haiku\n', 'model: haiku\ntier: strong\n'));
    expect(withAgentFields(AGENTS['agents/publish.md']!, { tier: 'fast' })).toBe('---\ntier: fast\n---\n\nPublish the note.\n');
    expect(withAgentFields('---\r\ndescription: A\r\n---\r\n\r\nDo it.\r\n', { description: null })).toBe('Do it.\r\n');
  });

  it('refuses to remove an agent a workflow uses, and removes an unused one with its policy', async () => {
    expect(apply([{ op: 'agent.remove', name: 'draft' }])).toMatchObject({
      ok: false,
      problems: [{ file: 'agents/draft.md', message: 'draft is used by quick, research. Take it out of those workflows first.' }],
    });
    const result = applied([{ op: 'agent.remove', name: 'spare' }]);
    expect(result.writes.get('agents/spare.md')).toBeNull();
    expect(without(result.manifestText, 'agents')).toBe(without(MANIFEST, 'agents'));
    expect((await load(result)).agents.map((agent) => agent.name)).not.toContain('spare');
  });
});

describe('M6d: the SOP, actions, bundles, outputs and tool overrides', () => {
  const V2 = [
    'name: Blog   # hand-written',
    'collections:',
    '  posts:',
    '    key: slug',
    '    fields:',
    '      slug: { type: text }',
    'actions:',
    '  check-post:',
    '    title: Check post',
    '    run: helpers/check.mjs',
    "    args: ['posts/{{inputs.slug}}']",
    '    inputs:',
    '      slug: { type: text, required: true }',
    '    quick: true',
    'mcp:',
    '  crm:',
    '    title: The CRM',
    '',
  ].join('\n');
  const FILES: Record<string, string> = {
    'AGENTS.md': '# Blog\n\nWrite posts.\n\n<!-- halfdesk:generated -->\nold section\n<!-- /halfdesk:generated -->\n\n## After\n\nMore prose.\n',
    'helpers/check.mjs': 'console.log("{}")\n',
    'helpers/publish.mjs': 'console.log("{}")\n',
    '.mcp.json': '{ "mcpServers": { "mail": { "command": "node", "args": ["mail.mjs"] } } }\n',
    'agents/write.md': '---\ndescription: Writes.\n---\n\nWrite.\n',
  };
  const run = (ops: EditOp[], manifest = V2) => {
    const files = new Map<string, string | null>(pathsToRead(ops).map((path) => [path, FILES[path] ?? null]));
    return applyOps({ manifestText: manifest, files }, ops);
  };
  const ok = (ops: EditOp[]) => {
    const result = run(ops);
    if (!result.ok) throw new Error(result.problems.map((problem) => problem.message).join(' '));
    return result;
  };
  async function loadV2(result: { manifestText: string | null; writes: Map<string, string | null> }): Promise<Suite> {
    const root = mkdtempSync(join(tmpdir(), 'dash-ops-v2-'));
    roots.push(root);
    for (const [path, text] of Object.entries({ ...FILES, 'suite.yaml': result.manifestText, ...Object.fromEntries(result.writes) })) {
      if (text === null) continue;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const loaded = await loadSuite(root);
    if (!loaded.ok) throw new Error(loaded.problems.map((problem) => `${problem.file}:${problem.line}: ${problem.message}`).join('\n'));
    return loaded.suite;
  }

  it('sets the SOP around its generated section, which stays where it was, and refuses the markers', () => {
    const agents = FILES['AGENTS.md']!;
    expect(sopProse(agents)).toBe('# Blog\n\nWrite posts.\n\n## After\n\nMore prose.\n');
    // The prose after the section unchanged: the section stays before it.
    const edited = ok([{ op: 'sop.set', text: '# Blog\n\nWrite good posts.\n\n## After\n\nMore prose.\n' }]).writes.get('AGENTS.md');
    expect(edited).toBe(agents.replace('Write posts.', 'Write good posts.'));
    // Unchanged prose writes the file back byte for byte.
    expect(ok([{ op: 'sop.set', text: sopProse(agents) }]).writes.get('AGENTS.md')).toBe(agents);
    // A section at the end stays at the end when you add to the prose.
    const atEnd = '# Notes\n\nShort.\n\n<!-- halfdesk:generated -->\nx\n<!-- /halfdesk:generated -->\n';
    expect(withProse(atEnd, '# Notes\n\nShort.\nAnd clear.\n')).toBe('# Notes\n\nShort.\nAnd clear.\n\n<!-- halfdesk:generated -->\nx\n<!-- /halfdesk:generated -->\n');
    expect(run([{ op: 'sop.set', text: 'Hi <!-- halfdesk:generated -->' }])).toMatchObject({ ok: false, problems: [{ file: 'AGENTS.md', message: SOP_MARKERS }] });
  });

  it('adds, changes and removes actions; a new one needs run or mcp', async () => {
    const result = ok([
      {
        op: 'action.set',
        name: 'publish',
        action: { title: 'Publish post', run: 'helpers/publish.mjs', args: ['{{inputs.slug}}'], inputs: [{ id: 'slug', type: 'text', title: 'slug', description: null, required: true, default: null, options: [] }], gate: { kind: 'publish', label: 'Publish the post' } },
      },
      { op: 'action.set', name: 'check-post', action: { description: 'Runs the sanity check.', timeout: 60 } },
      { op: 'action.set', name: 'lookup', action: { title: 'Look up a contact', mcp: { server: 'crm', tool: 'search', args: { q: '{{inputs.q}}' } }, inputs: [{ id: 'q', type: 'text', title: 'q', description: null, required: true, default: null, options: [] }], quick: true } },
    ]);
    expect(without(result.manifestText, 'actions')).toBe(without(V2, 'actions'));
    const suite = await loadV2(result);
    expect(suite.actions.map((action) => [action.name, action.kind, action.quick, action.gate?.kind ?? null])).toEqual([
      ['check-post', 'script', true, null],
      ['publish', 'script', false, 'publish'],
      ['lookup', 'mcp', true, null],
    ]);
    expect(suite.actions[0]).toMatchObject({ description: 'Runs the sanity check.', timeoutSeconds: 60, args: ['posts/{{inputs.slug}}'] });
    expect(suite.actions[2]?.mcp).toEqual({ server: 'crm', tool: 'search', args: { q: '{{inputs.q}}' } });
    // Switching a script action to an MCP tool drops its file and args.
    const switched = ok([{ op: 'action.set', name: 'check-post', action: { mcp: { server: 'crm', tool: 'check' }, inputs: [] } }]);
    expect((await loadV2(switched)).actions[0]).toMatchObject({ kind: 'mcp', run: null, args: [] });
    expect(run([{ op: 'action.set', name: 'other', action: { title: 'Other' } }])).toMatchObject({ ok: false, problems: [{ message: expect.stringContaining('needs a file to run') }] });
    expect((await loadV2(ok([{ op: 'action.remove', name: 'check-post' }]))).actions).toEqual([]);
    expect(run([{ op: 'action.remove', name: 'nothing' }])).toMatchObject({ ok: false, problems: [{ message: 'There is no action "nothing".' }] });
  });

  it('adds, changes and removes bundles, and sets the outputs', async () => {
    const result = ok([
      {
        op: 'bundle.set',
        name: 'posts',
        bundle: { title: 'Posts', path: 'posts/{slug}', primary: 'post.md', collection: 'posts', parts: [{ file: 'request.json' }, { file: 'images/*', title: 'Images', optional: true, by: 'write' }] },
      },
      { op: 'outputs.set', outputs: ['reports/**', ' tracking.md '] },
    ]);
    expect(without(result.manifestText, 'bundles', 'outputs')).toBe(without(V2, 'bundles', 'outputs'));
    expect(result.manifestText).toContain("    parts:\n      - request.json\n      - file: images/*\n        title: Images\n        optional: true\n        by: write\n");
    let suite = await loadV2(result);
    expect(suite.bundles).toEqual([
      {
        name: 'posts',
        title: 'Posts',
        description: null,
        path: 'posts/{slug}',
        key: 'slug',
        primary: 'post.md',
        meta: null,
        collection: 'posts',
        parts: [
          { file: 'request.json', title: 'request.json', optional: false, by: null },
          { file: 'images/*', title: 'Images', optional: true, by: 'write' },
        ],
      },
    ]);
    expect(suite.outputs).toEqual(['reports/**', 'tracking.md']);
    const manifest = result.manifestText!;
    const changed = applyOps({ manifestText: manifest, files: new Map() }, [
      { op: 'bundle.set', name: 'posts', bundle: { primary: null, parts: [] } },
      { op: 'outputs.set', outputs: [] },
    ]);
    if (!changed.ok) throw new Error('refused');
    suite = await loadV2(changed);
    expect(suite.bundles[0]).toMatchObject({ primary: null, parts: [] });
    expect(suite.outputs).toEqual([]);
    expect(run([{ op: 'bundle.set', name: 'drafts', bundle: { title: 'Drafts' } }])).toMatchObject({ ok: false, problems: [{ message: expect.stringContaining('folder pattern') }] });
    const removed = applyOps({ manifestText: manifest, files: new Map() }, [{ op: 'bundle.remove', name: 'posts' }]);
    expect(removed.ok && removed.manifestText).not.toContain('bundles:');
  });

  it("overrides an MCP tool's class, goes back to the hints, and refuses a server the suite doesn't use", async () => {
    const result = ok([
      { op: 'tool.set', server: 'crm', tool: 'search', override: 'read' },
      { op: 'tool.set', server: 'crm', tool: 'send_email', override: { gate: { kind: 'send', label: 'Send the email' } } },
      { op: 'tool.set', server: 'mail', tool: 'purge', override: { gate: { kind: 'delete' } } },
    ]);
    expect(without(result.manifestText, 'mcp')).toBe(without(V2, 'mcp'));
    const suite = await loadV2(result);
    expect(suite.mcp.find((need) => need.name === 'crm')).toMatchObject({ title: 'The CRM', tools: { search: 'read', send_email: { gate: { kind: 'send', label: 'Send the email', cost: null } } } });
    expect(suite.mcp.find((need) => need.name === 'mail')?.tools).toEqual({ purge: { gate: { kind: 'delete', label: null, cost: null } } });
    const back = applyOps({ manifestText: result.manifestText, files: new Map() }, [{ op: 'tool.set', server: 'crm', tool: 'search', override: null }]);
    expect((await loadV2(back as Extract<typeof back, { ok: true }>)).mcp.find((need) => need.name === 'crm')?.tools).not.toHaveProperty('search');
    expect(run([{ op: 'tool.set', server: 'crm', tool: 'search', override: null }])).toMatchObject({ ok: false, problems: [{ message: expect.stringContaining('no override') }] });
    expect(run([{ op: 'tool.set', server: 'billing', tool: 'charge', override: 'read' }])).toMatchObject({ ok: false, problems: [{ message: expect.stringContaining("isn't an MCP server of this suite") }] });
  });
});

describe('files', () => {
  it('refuses generated paths, .git, .., absolute paths and record logs', () => {
    for (const path of ['CLAUDE.md', '.claude/settings.json', '.git/config', '../outside.txt', 'C:/x.txt', '/etc/x', 'data/notes/run-1-abcd1234.jsonl', 'data/notes/edits-2026-11-26.jsonl', 'data/notes/other.jsonl', 'data/outcomes/x.jsonl']) {
      const result = apply([{ op: 'file.write', path, text: 'x' }]);
      expect(result.ok, path).toBe(false);
    }
    expect(apply([{ op: 'file.write', path: 'data/topics.json', text: '[]' }]).ok).toBe(true);
  });

  it('writes, renames and deletes, and a raw suite.yaml write replaces the manifest', () => {
    const result = applied([
      { op: 'file.write', path: 'scripts/check.mjs', text: 'console.log(1)\n' },
      { op: 'file.rename', from: 'scripts/check.mjs', to: 'scripts/verify.mjs' },
      { op: 'file.delete', path: 'agents/spare.md' },
      { op: 'file.write', path: 'suite.yaml', text: 'name: Raw\n' },
    ]);
    expect(Object.fromEntries(result.writes)).toEqual({ 'scripts/check.mjs': null, 'scripts/verify.mjs': 'console.log(1)\n', 'agents/spare.md': null });
    expect(result.manifestText).toBe('name: Raw\n');
    expect(apply([{ op: 'file.delete', path: 'nothing.txt' }])).toMatchObject({ ok: false, problems: [{ file: 'nothing.txt', message: 'There is no nothing.txt.' }] });
  });
});
