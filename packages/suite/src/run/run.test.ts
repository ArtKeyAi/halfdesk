import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CompanyBasics, ProfilePart, Usage } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { defaultTurns, loadSuite } from '../load';
import { averageRuns, lastRuns, runSample, stepVersion } from './estimate';
import { parseResultLine } from './progress';
import { runItem } from './item';
import { orchestratorPrompt, otherRunsNote, SOP_INSTRUCTION, subagentPrompt, taskPrompt, type OtherRun } from './prompt';
import type { RunRecord, StepResult } from './records';
import { runOutputs } from './view';

const usage = (costUsd: number | null, durationMs: number, tokens: number | null = null): Usage => ({
  inputTokens: tokens,
  outputTokens: tokens === null ? null : 0,
  costUsd,
  durationMs,
});

it("lists a run's changed files as outputs, but not its records logs", () => {
  const outputs = runOutputs([], [{ path: 'notes/a.md', change: 'added' }, { path: 'data/rankings/run-3-abcd1234.jsonl', change: 'added' }], () => true);
  expect(outputs.map((file) => file.path)).toEqual(['notes/a.md']);
});

describe('parseResultLine', () => {
  it('reads the last RESULT line, with the usual markdown around it', () => {
    expect(parseResultLine('Done.\nRESULT: ok - wrote notes/ideas.md')).toEqual({ ok: true, summary: 'wrote notes/ideas.md' });
    expect(parseResultLine('RESULT: ok - first\n**RESULT:** failed — no topic given')).toEqual({ ok: false, summary: 'no topic given' });
    expect(parseResultLine('All done!')).toBeNull();
    expect(parseResultLine('I will draft it in `notes/draft.md`.RESULT: ok - drafted')).toEqual({ ok: true, summary: 'drafted' });
  });
});

describe('estimates (M6d: the last five completed runs of a workflow or an action)', () => {
  const result = (cost: number | null, tokens: number | null): StepResult => ({
    version: 1,
    stepId: 's',
    agent: 's',
    ok: true,
    summary: null,
    error: null,
    outputs: [],
    usage: usage(cost, 0, tokens),
    agentId: 'claude',
    model: null,
    stepVersion: 'v',
    startedAt: 0,
    endedAt: 0,
  });
  const record = (n: number, more: Partial<RunRecord> = {}): RunRecord =>
    ({ id: `r${n}`, kind: 'suite', workflow: 'default', status: 'completed', startedAt: n * 1000, endedAt: n * 1000 + n * 60_000, ...more }) as RunRecord;

  it('averages tokens, cost and minutes over the newest five completed runs of the same target', () => {
    const runs = [1, 2, 3, 4, 5, 6].map((n) => record(n));
    const others = [record(7, { status: 'failed' }), record(8, { workflow: 'refresh' }), record(9, { kind: 'task' }), record(10, { kind: 'action', action: { name: 'publish' } })];
    const picked = lastRuns([...others, ...runs], { workflow: 'default' });
    expect(picked.map((run) => run.id)).toEqual(['r6', 'r5', 'r4', 'r3', 'r2']);
    // Two steps a run, 150 tokens in all; only the newest run reported a cost.
    const estimate = averageRuns(picked.map((run, i) => runSample(run, [result(i === 0 ? 1 : null, 100), result(null, 50)])));
    expect(estimate).toEqual({ basis: 'sameVersion', runs: 5, costUsd: 1, tokens: 150, durationMs: 4 * 60_000 });
    expect(lastRuns(others, { action: 'publish' }).map((run) => run.id)).toEqual(['r10']);
    expect(averageRuns([])).toEqual({ basis: 'none', runs: 0, costUsd: null, tokens: null, durationMs: null });
  });

  it('times a run by the minutes it was going: its pauses (stopped, the app closed) leave the estimate', () => {
    // Started at 0, stopped after 30 s, resumed 6 minutes later, done 30 s after that.
    const resumed = record(1, { startedAt: 0, endedAt: 420_000, pausedMs: 360_000 });
    expect(runSample(resumed, []).durationMs).toBe(60_000);
    expect(lastRuns([resumed, record(2, { status: 'stopped' })], { workflow: 'default' }).map((run) => run.id)).toEqual(['r1']);
  });

  it('changes a turn version when the agent file, AGENTS.md, the agent or the model changes', () => {
    const base = { suite: { rules: 'r' }, agent: { hash: 'a' }, agentId: 'claude' as const, model: 'haiku' };
    expect(stepVersion(base)).toBe(stepVersion({ ...base }));
    expect(stepVersion(base)).not.toBe(stepVersion({ ...base, agent: { hash: 'b' } }));
    expect(stepVersion(base)).not.toBe(stepVersion({ ...base, model: 'sonnet' }));
    expect(stepVersion(base)).not.toBe(stepVersion({ ...base, suite: { rules: 'new rules' } }));
  });
});

describe('the note on other active runs', () => {
  const run = (number: number, more: Partial<OtherRun> = {}): OtherRun => ({ number, what: 'the task "Ship"', working: [], waiting: false, files: [], collections: [], ...more });

  it('names what each runs, who works now, and the files and collections it touched; nothing when none is active', () => {
    expect(otherRunsNote([])).toBeNull();
    const note = otherRunsNote([
      run(4, { what: 'the workflow "Check\nrankings"', waiting: true }),
      run(3, { working: ['writer', 'editor'], files: ['posts/tea.md'], collections: ['posts'] }),
    ])!;
    expect(note.split('\n').slice(0, 2)).toEqual(['## Other runs working now', '']);
    expect(note).toContain('Avoid editing files another run is working on');
    expect(note).toContain('best-effort');
    // Oldest first, one line each, even when a title holds a line break.
    expect(note.split('\n').slice(-2)).toEqual([
      '- Run 3, the task "Ship": writer, editor working now. Files so far: posts/tea.md. Records in: posts.',
      '- Run 4, the workflow "Check rankings": waiting for approval. No file changes reported yet.',
    ]);
  });

  it('stays near 15 lines however many runs and files there are', () => {
    const files = Array.from({ length: 40 }, (_, i) => `posts/post-${i}.md`);
    const note = otherRunsNote(Array.from({ length: 30 }, (_, i) => run(i + 1, { files, working: ['writer'] })))!;
    const lines = note.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    expect(lines.at(-1)).toBe('- And 20 more runs.');
    expect(lines[4]).toContain('posts/post-4.md and 35 more.');
  });
});

describe('prompts', () => {
  const examples = join(import.meta.dirname, '..', '..', 'examples');

  it('caps a run at two subagent turns a subagent, at least 20 and at most 100, for the SOP and a named workflow alike', async () => {
    expect([0, 10, 12, 60].map(defaultTurns)).toEqual([20, 20, 24, 100]);
    const loaded = await loadSuite(join(examples, 'blog'));
    if (!loaded.ok) throw new Error('example failed to load');
    expect(loaded.suite.workflows.map((workflow) => [workflow.id, workflow.agents.length, workflow.maxTurns])).toEqual([
      ['default', 6, 20],
      ['refresh-post', 2, 20],
    ]);
  });

  it('runs the SOP: AGENTS.md as the suite rules, the SOP instruction, the subagents, small steps done itself and message_agent', async () => {
    const loaded = await loadSuite(join(examples, 'sample'));
    if (!loaded.ok) throw new Error('example failed to load');
    const { suite } = loaded;
    const prompt = orchestratorPrompt({
      suite,
      title: 'Run the SOP',
      instruction: SOP_INSTRUCTION,
      agents: suite.agents.map((agent) => ({ name: agent.name, description: agent.description, gate: agent.name === 'publish' ? 'publish' : null })),
      inputs: { topic: 'Green tea' },
      fields: suite.inputs,
      turns: { used: 0, limit: 20 },
    });
    expect(prompt).toContain('## Suite rules (AGENTS.md)\n\n# Sample suite');
    expect(prompt).toContain('Run the SOP: AGENTS.md (the suite rules above) is the procedure.');
    expect(prompt).toContain('- ideas: Lists three ideas about the topic.');
    expect(prompt).toContain('- publish: Pretends to publish the note. (the user approves it before it runs: publish)');
    expect(prompt).toContain('`message_agent`');
    expect(prompt).toContain('Do a step yourself, with your own tools, when it is small or no subagent fits it.');
    expect(prompt).toContain('You have 20 subagent turns in all, and 0 are used.');
    expect(prompt).toContain('- Topic: Green tea');
    expect(prompt).not.toContain('run_script');
  });

  it('say where files go, list the actions, keep files apart from records, and give the first missing part', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'dash-blog-'));
    try {
      cpSync(join(examples, 'blog'), folder, { recursive: true });
      mkdirSync(join(folder, 'posts', 'green-tea'), { recursive: true });
      for (const file of ['request.json', '01-serp.json', '02-brief.json']) writeFileSync(join(folder, 'posts', 'green-tea', file), '{}');
      const loaded = await loadSuite(folder);
      if (!loaded.ok) throw new Error('example failed to load');
      const { suite } = loaded;
      // The keyword, slugified, names a folder that exists; a guess with no folder is no item.
      const item = await runItem(suite, { inputs: { keyword: 'Green Tea', article_type: 'how-to' } });
      expect(item?.path).toBe('posts/green-tea');
      expect(await runItem(suite, { inputs: { keyword: 'Black tea' } })).toBeNull();
      expect((await runItem(suite, { inputs: {}, row: { collection: 'posts', id: 'green-tea', fields: null } }))?.key).toBe('green-tea');

      const agents = suite.agents.map((agent) => ({ name: agent.name, description: agent.description, gate: null }));
      const prompt = orchestratorPrompt({ suite, title: 'Run the SOP', instruction: SOP_INSTRUCTION, agents, inputs: { keyword: 'Green Tea' }, fields: suite.inputs, turns: { used: 0, limit: 20 }, actions: true, item });
      expect(prompt).toContain('## Where files go\n\n- posts/green-tea/: request.json, 01-serp.json (research), 02-brief.json (brief), 03-draft.md (write)');
      expect(prompt).toContain('- Other outputs: tracking.md');
      // Each action with its tool and the script it runs, and the rule: a script that is an action never runs directly.
      expect(prompt).toContain('- check-post: `action_check_post`, runs helpers/blog-check.mjs (quick): Runs the sanity check on one post');
      expect(prompt).toContain('- publish: `action_publish`, runs helpers/publish.mjs (tracked, the user approves it first: publish): Publishes a finished post');
      expect(prompt).toContain("A script that is an action runs only through its tool, never directly: run directly, it gets none of the suite's keys and skips its gate.");
      expect(prompt).toContain('Collections, read and changed with the `records_…` tools: topics (key slug), posts (key slug).');
      expect(prompt).toContain('## Progress\n\nposts/green-tea/: Done: request.json, 01-serp.json, 02-brief.json; first missing: 03-draft.md.');

      const brief = suite.agents.find((agent) => agent.name === 'brief')!;
      const turn = subagentPrompt({ suite, agent: brief, inputs: {}, fields: [], thread: [], message: 'Write the brief.', tools: { records: true, actions: true }, item });
      expect(turn).toContain('## Your files\n\n- posts/green-tea/: 02-brief.json\n');
      expect(turn).toContain('- check-post: `action_check_post`, runs helpers/blog-check.mjs');
      expect(turn).toContain('Write files directly in the suite folder with your own file tools: the `records_…` tools change collection rows only, never files.');
      expect(turn).not.toContain('## Progress');

      // A session without action tools hears of none; with no item, the folder stays a pattern.
      const solo = taskPrompt({ suite, task: { title: 'Run the SOP', prompt: SOP_INSTRUCTION }, tools: { records: true, actions: false } });
      expect(solo).not.toContain('action_');
      expect(solo).not.toContain('## Progress');
      expect(solo).toContain('- posts/{slug}/: request.json');
      expect(solo).toContain("don't call `ask_approval` for them");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("gives a subagent's turn its instructions, the rules and the orchestrator's message", async () => {
    const loaded = await loadSuite(join(examples, 'sample'));
    if (!loaded.ok) throw new Error('example failed to load');
    const { suite } = loaded;
    const prompt = subagentPrompt({ suite, agent: suite.agents.find((agent) => agent.name === 'draft')!, inputs: { topic: 'Green tea' }, fields: suite.inputs, thread: [], message: 'Draft the note.' });
    expect(prompt).toContain('You are the subagent "draft"');
    expect(prompt).toContain('Keep every reply short');
    expect(prompt).toContain('Read `notes/ideas.md`');
    expect(prompt).toContain('## The new message from the orchestrator\n\nDraft the note.');
    expect(prompt).toContain('RESULT: ok - ');
  });

  it('gives every session the parts of About you the suite names, as the user\'s own information, and nothing when they are empty', async () => {
    const loaded = await loadSuite(join(examples, 'sample'));
    if (!loaded.ok) throw new Error('example failed to load');
    const plain = loaded.suite;
    const naming = (profile: ProfilePart[]) => ({ ...plain, declares: { ...plain.declares, onboarding: { profile, features: [], services: [], questions: [], firstWin: null } } });
    const profile: CompanyBasics = { name: 'Acme Tea', website: 'https://acme.test', description: 'Loose-leaf tea.\nSold online.', country: '', currency: 'EUR', language: '', voice: 'Warm and plain.', colors: ['#0e7c66'] };
    const prompts = (suite: typeof plain, about: CompanyBasics) => [
      taskPrompt({ suite, task: { title: 'Notes', prompt: 'Write notes.' }, profile: about }),
      orchestratorPrompt({ suite, title: 'Notes', instruction: 'Write notes.', agents: [], inputs: {}, fields: [], turns: { used: 0, limit: 20 }, profile: about }),
      subagentPrompt({ suite, agent: suite.agents[0]!, inputs: {}, fields: [], thread: [], message: 'Go.', profile: about }),
    ];
    for (const prompt of prompts(naming(['voice', 'business']), profile)) {
      expect(prompt).toContain("## About you\n\nThe user's own information");
      expect(prompt).toContain('- Name: Acme Tea\n- Website: https://acme.test\n- What they do:\n  Loose-leaf tea.\n  Sold online.\n- Currency: EUR\n- Voice (how they sound, words to use and avoid): Warm and plain.');
      // Not a part this suite names.
      expect(prompt).not.toContain('#0e7c66');
    }
    const empty: CompanyBasics = { name: ' ', website: '', description: '', country: '', currency: '', language: '' };
    for (const prompt of [...prompts(naming(['business', 'voice', 'audience', 'brand']), empty), ...prompts(plain, profile)]) expect(prompt).not.toContain('About you');
  });

  it('lists the skills and the setup answers, and leaves both out when there are none', async () => {
    const loaded = await loadSuite(join(examples, 'sample'));
    if (!loaded.ok) throw new Error('example failed to load');
    const plain = loaded.suite;
    const suite = {
      ...plain,
      declares: {
        ...plain.declares,
        skills: [{ name: 'tone', description: 'How notes should sound.', path: 'skills/tone/SKILL.md' }],
        setup: [
          { id: 'brand', type: 'text' as const, title: 'Brand name', description: null, required: true, default: null, options: [] },
          { id: 'tone', type: 'choice' as const, title: 'Tone', description: null, required: false, default: 'Friendly', options: ['Formal', 'Friendly'] },
          { id: 'extra', type: 'text' as const, title: 'Extra', description: null, required: false, default: null, options: [] },
        ],
      },
    };
    const task = { title: 'Notes', prompt: 'Write notes.' };
    const prompt = subagentPrompt({ suite, agent: plain.agents[0]!, inputs: {}, fields: [], thread: [], message: 'Go.', setup: { brand: 'Acme' } });
    expect(prompt).toContain("## Skills\n\nRead a skill's SKILL.md when the work needs it.\n\n- tone: How notes should sound. (skills/tone/SKILL.md)");
    expect(prompt).toContain('## Setup\n\n- Brand name: Acme\n- Tone: Friendly\n\n## Inputs');
    expect(taskPrompt({ suite, task, setup: { brand: 'Acme' } })).toContain('- Brand name: Acme');

    const bare = taskPrompt({ suite: plain, task });
    expect(bare).not.toContain('## Skills');
    expect(bare).not.toContain('## Setup');
  });
});
