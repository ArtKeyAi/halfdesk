import type { BundleItem, GateState, RunInfo, RunStep } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { buttonState, itemWord, outputItem, panelSummary, readableKey, runHeading, runStages, shownDone, type RunNames } from './run-stages';

function step(agent: string, status: RunStep['status'], id = agent, startedAt: number | null = null): RunStep {
  return { id, agent, title: agent, status, summary: null, error: null, usage: null, startedAt, endedAt: null, waitingFor: null };
}

function run(partial: Partial<RunInfo> = {}): RunInfo {
  return {
    id: 'run00001',
    suiteId: 'pipe0001',
    kind: 'suite',
    number: 1,
    status: 'running',
    agentId: 'claude',
    mode: 'manual',
    inputs: {},
    startedAt: 1_000,
    endedAt: null,
    steps: [],
    gates: [],
    requests: [],
    usage: { inputTokens: null, outputTokens: null, costUsd: null, durationMs: 0 },
    outputs: [],
    feedback: [],
    error: null,
    canResume: false,
    canUndo: false,
    ...partial,
  };
}

const gate = (stepId: string, label: string | null = null): GateState => ({
  stepId,
  spec: { kind: 'publish', label, cost: null },
  state: 'pending',
  comment: null,
  decidedAt: null,
  byDashboard: false,
  estimate: null,
});

const names: RunNames = {
  labels: { writer: 'Writing the draft' },
  agents: [
    { name: 'writer', description: 'Writes a post for a topic.' },
    { name: 'editor', description: 'Tightens the draft and checks its facts.' },
    { name: 'fact-check', description: null },
  ],
  actions: [{ name: 'publish', title: 'Publish the post' }],
  workflows: [{ id: 'write-post', title: 'Write post' }],
};

describe('stages', () => {
  it("names each stage by the builder's label, else the subagent's description, else its name as words", () => {
    const stages = runStages(
      run({ steps: [step('writer', 'done', 'writer', 1), step('fact-check', 'done', 'fact-check', 2), step('editor', 'running', 'editor', 3)] }),
      names,
    );
    expect(stages.done.map((stage) => stage.label)).toEqual(['Writing the draft', 'Fact check']);
    expect(stages.current.map((stage) => [stage.label, stage.mark.label])).toEqual([['Tightens the draft and checks its facts', 'Running']]);
  });

  it('shows a gate that waits as the current stage, in its words, with the gate to review', () => {
    const waiting = run({ status: 'waiting', steps: [step('writer', 'done', 'writer', 1)], gates: [gate('action:publish#1')] });
    const current = runStages(waiting, names).current;
    expect(current.map((stage) => [stage.label, stage.mark.label, stage.gate?.stepId])).toEqual([['Publish the post', 'Waiting for you', 'action:publish#1']]);
    // The manifest's label wins over the action's title.
    expect(runStages({ ...waiting, gates: [gate('action:publish#1', 'Publish to the blog')] }, names).current[0]?.label).toBe('Publish to the blog');
    // An action's own run: its one step waits at that gate, so only the gate shows, not a "Working" step beside it.
    const held = run({ kind: 'action', action: { name: 'publish' }, status: 'waiting', steps: [{ ...step('action', 'waiting'), waitingFor: 'approval: publish' }], gates: [gate('action:publish#1')] });
    expect(runStages(held, {}).current.map((stage) => [stage.label, stage.mark.label])).toEqual([['Publish', 'Waiting for you']]);
  });

  it("reads a run rejected at its gate as Declined, an action run's own stage included", () => {
    const rejected = { ...gate('action:delete-video#1'), state: 'rejected' as const, decidedAt: 5 };
    const action = run({ kind: 'action', action: { name: 'delete-video' }, status: 'stopped', steps: [step('action', 'stopped', 'action', 1)], gates: [rejected] });
    expect(runStages(action, {}).current.map((stage) => [stage.label, stage.mark.label])).toEqual([['Declined', 'Declined']]);
    // Even when the builder labelled the action's stage ("Deleting").
    expect(runStages(action, { labels: { 'delete-video': 'Deleting' } }).current.map((stage) => stage.label)).toEqual(['Declined']);
    const suite = run({ status: 'stopped', steps: [step('writer', 'stopped', 'writer', 1)], gates: [rejected] });
    expect(runStages(suite, names).current.map((stage) => [stage.label, stage.mark.label])).toEqual([['Writing the draft', 'Declined']]);
    // The folded panel says so too, with no check mark.
    expect(panelSummary([action])).toEqual({ mark: { tone: 'idle', label: 'Declined' }, text: '1 declined' });
  });

  it('folds three or more finished stages into one line', () => {
    const steps = ['a', 'b', 'c'].map((agent, index) => step(agent, 'done', agent, index));
    expect(shownDone(runStages(run({ steps }), names).done).map((stage) => stage.label)).toEqual(['3 done']);
    expect(shownDone(runStages(run({ steps: steps.slice(0, 2) }), names).done).map((stage) => stage.label)).toEqual(['A', 'B']);
  });

  it('titles a run with its workflow, then the row it came from', () => {
    const fromRow = run({ workflow: 'write-post', record: { collection: 'posts', id: 'best-running-shoes' } });
    expect(runHeading(fromRow, names)).toBe('Write post · Best running shoes');
    expect(runHeading(fromRow, names, { title: 'Best running shoes for 2027', key: 'best-running-shoes' })).toBe('Write post · Best running shoes for 2027');
    expect(runHeading(run({ kind: 'action', action: { name: 'publish' } }), names)).toBe('Publish the post');
  });
});

describe('the output link', () => {
  const item = (key: string): BundleItem => ({
    bundle: 'posts',
    key,
    path: `posts/${key}`,
    title: null,
    fields: {},
    parts: [],
    done: 0,
    total: 0,
    next: null,
    modifiedAt: 0,
    row: null,
  });
  const bundles = [{ noun: 'post', items: [item('trail-shoes'), item('best-running-shoes')] }];

  it("picks the item the run's row is, else the one it wrote files into, else the one an input names", () => {
    expect(outputItem(run({ record: { collection: 'posts', id: 'best-running-shoes' } }), bundles)?.item.key).toBe('best-running-shoes');
    const wrote = run({ outputs: [{ path: 'posts/trail-shoes/post.md', change: 'added', declared: false, exists: true }] });
    expect(outputItem(wrote, bundles)).toEqual({ item: item('trail-shoes'), noun: 'post' });
    expect(outputItem(run({ inputs: { slug: 'trail-shoes' } }), bundles)?.item.key).toBe('trail-shoes');
    expect(outputItem(run({ inputs: { slug: 'marathon' } }), bundles)).toBeNull();
  });

  it("names an item by its bundle's title in the singular, else by the bundle's name", () => {
    expect(['Posts', 'Case studies', 'Boxes', 'FAQs', ''].map((title) => itemWord(title, 'blog-posts'))).toEqual(['post', 'case study', 'box', 'FAQ', 'blog post']);
  });
});

describe('a row key as words', () => {
  it('reads a slug of words as words, and leaves a code or a name as it is', () => {
    expect(readableKey('best-running-shoes')).toBe('Best running shoes');
    expect(readableKey('T-1004')).toBe('T-1004');
    expect(readableKey('inv-2024-001')).toBe('inv-2024-001');
    expect(readableKey('Acme Corp')).toBe('Acme Corp');
    expect(readableKey('https://example.com/')).toBe('example.com');
  });
});

it("gives a run button a word that always fits, and the rest for where there's room", () => {
  expect(buttonState(run({ workflow: 'find' }), {}, 'Find keywords')).toMatchObject({ word: 'Running', rest: 'Find keywords…', text: 'Running Find keywords…' });
  expect(buttonState(run({ status: 'waiting', gates: [gate('action:publish#1')] }), {}, 'Publish')).toMatchObject({ word: 'Waiting', rest: 'for you', text: 'Waiting for you' });
});
