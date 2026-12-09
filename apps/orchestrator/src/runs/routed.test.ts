import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentAdapter } from '@halfdesk/agents';
import type { EventOf, ModelPreviewItem, ModelsState, OrchestratorEvents, SuiteDetail, RouteInfo, RunInfo } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CallOrigin } from '../context';
import type { Keychain } from '../keychain';
import { fakeAgent, model, twoAgents, type FakeAgent, type FakeTurn } from '../routing/fake-agents';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';

/**
 * M6b: smart model choosing in runs, through the service with fake agents. M6d: each subagent's turn routes on its own
 * (the run's steps are its subagents' turns), under an orchestrator that messages them in order.
 */

const noKeys: Keychain = { get: async () => null, set: async () => {}, delete: async () => {} };
const SCHEDULE: CallOrigin = { by: 'schedule', scheduleId: 'sched001' };
const HOUR = 3_600_000;

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-routed-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const AGENTS = ['ui-builder', 'writer', 'tagger'];

/**
 * A workflow over three subagents with three kinds of work: UI code, writing, and tagging (extraction), none with a tier
 * (unless `more`, extra suite.yaml lines, says).
 */
function suiteFolder(agents = AGENTS, more: string[] = []): string {
  const folder = join(base, 'source');
  const files: Record<string, string> = {
    'suite.yaml': ['name: Routed suite', 'description: Three kinds of work.', 'workflows:', '  make:', '    instructions: Build, write and tag.', `    agents: [${agents.join(', ')}]`, ...more, ''].join('\n'),
    'AGENTS.md': '# Routed suite\n',
    'agents/ui-builder.md': '---\nname: ui-builder\ndescription: Builds the dashboard components.\n---\nBuild it.\n',
    'agents/writer.md': '---\nname: writer\ndescription: Drafts a short post.\n---\nWrite it.\n',
    'agents/tagger.md': '---\nname: tagger\ndescription: Tags each page with its topic.\n---\nTag them.\n',
    // A blog's setup step as the user's suite has it: bookkeeping that once ran on the strongest model as "writing".
    'agents/setup.md': '---\nname: setup\ndescription: Makes the slug and post folder and writes request.json.\ntier: fast\n---\nMake the folder and request.json, then add the posts row.\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

function open(agents: FakeAgent[]) {
  const events: EventOf<OrchestratorEvents>[] = [];
  const adapters: AgentAdapter[] = agents.map(fakeAgent);
  const service = createService({
    onShutdown: () => {},
    emit: (event) => events.push(event),
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings: memorySettings(),
    keychain: noKeys,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => adapters,
  });
  const call = <T>(method: string, params: unknown, origin?: CallOrigin) => service.call(method as never, params as never, origin) as Promise<T>;
  async function until(runId: string, check: (run: RunInfo) => boolean, tries = 500): Promise<RunInfo> {
    for (let i = 0; i < tries; i++) {
      const run = await call<RunInfo>('runs.get', { runId });
      if (check(run)) return run;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Run ${runId} never got there.`);
  }
  async function add(agents?: string[], more?: string[]): Promise<SuiteDetail> {
    await call('agents.list', {});
    return call<SuiteDetail>('suites.add', { path: suiteFolder(agents, more) });
  }
  /** Runs the workflow `make`. */
  const start = (suite: SuiteDetail, origin?: CallOrigin) => call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {}, workflow: 'make' }, origin);
  return { service, call, until, add, start, events };
}

const routeOf = (run: RunInfo) => Object.fromEntries(run.steps.map((step) => [step.id, step.route]));
/** The subagents' turns the fakes saw (not the orchestrator's own). */
const turnsOf = (seen: FakeTurn[]) => seen.filter((turn) => turn.stepId !== 'orchestrator');
/** Where it ran and why that agent (the reason's first part; the kind of work's why follows a ";"). */
const where = (route: RouteInfo | null | undefined) => route && { agentId: route.agentId, model: route.model, reason: route.reason.split('; ')[0] };
const weekly = (usedPercent: number, resetsAt = Date.now() + 48 * HOUR) => ({
  windows: [{ id: 'seven_day', label: 'Weekly limit', usedPercent, resetsAt, kind: 'weekly' as const }],
  checkedAt: Date.now(),
});

describe('routing in runs (M6b)', () => {
  it('runs a code, a writing and an extraction subagent on three different models, each with its reason, as previewed', async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    const { service, call, until, add, start } = open([claude, codex]);
    const suite = await add();
    const preview = await call<ModelPreviewItem[]>('models.preview', { suiteId: suite.id, workflow: 'make' });
    const started = await start(suite);
    const done = await until(started.id, (run) => run.status === 'completed');

    expect(routeOf(done)).toEqual({
      'ui-builder': { agentId: 'claude', model: 'sonnet', modelLabel: 'SONNET', effort: null, role: 'code', reason: 'your default agent; UI code, from its name "ui"', movedFrom: null, pinned: false },
      writer: { agentId: 'claude', model: 'opus', modelLabel: 'OPUS', effort: null, role: 'writing', reason: 'your default agent; writing, from its name "writer"', movedFrom: null, pinned: false },
      tagger: { agentId: 'claude', model: 'haiku', modelLabel: 'HAIKU', effort: null, role: 'extraction', reason: 'your default agent; extraction, from its name "tagger"', movedFrom: null, pinned: false },
    });
    expect(turnsOf(seen).map(({ stepId, model: used }) => `${stepId}:${used}`)).toEqual(['ui-builder:sonnet', 'writer:opus', 'tagger:haiku']);
    // The orchestrator comes first in the preview, then the subagents as the run routed them.
    expect(preview[0]?.target).toEqual({ kind: 'orchestrator' });
    expect(preview.slice(1).map((item) => item.route)).toEqual(done.steps.map((step) => step.route));
    await service.closeAll();
  }, 60_000);

  it("runs each turn at its thinking level (M6f): the pick's own, else Automatic's by the work; a level the model lacks is refused", async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    claude.models = claude.models.map((item) => ({ ...item, efforts: ['low', 'medium', 'high', 'max'] }));
    const { service, call, until, add, start } = open([claude, codex]);
    const suite = await add();
    await expect(call('models.set', { role: 'writing', pick: { agentId: 'claude', model: 'opus', effort: 'xhigh' } })).rejects.toThrow(
      'OPUS has no "xhigh" thinking. Choose low, medium, high, max or Automatic.',
    );
    const state = await call<ModelsState>('models.set', { role: 'writing', pick: { agentId: 'claude', model: 'opus', effort: 'max' } });
    expect(state.roles.find((item) => item.role === 'writing')?.pick).toEqual({ agentId: 'claude', model: 'opus', effort: 'max' });
    const done = await until((await start(suite)).id, (run) => run.status === 'completed');
    // Standard work on a model that doesn't say its default keeps the agent's own level (no flag); fast work runs low.
    expect(turnsOf(seen).map(({ stepId, effort }) => `${stepId}:${effort}`)).toEqual(['ui-builder:null', 'writer:max', 'tagger:low']);
    expect(routeOf(done)['writer']).toMatchObject({ model: 'opus', effort: 'max', pinned: true });
    await service.closeAll();
  }, 60_000);

  it("pins the orchestrator's model (M6d): the run starts on it, its subagents route on their own, and the preview shows it", async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    const { service, call, until, add, start } = open([claude, codex]);
    const suite = await add();
    const before = await call<ModelPreviewItem[]>('models.preview', { suiteId: suite.id, workflow: 'make' });
    // Nothing declared: the orchestrator stands on the standard floor, never the fast model.
    expect(before[0]).toMatchObject({ target: { kind: 'orchestrator' }, title: 'Orchestrator', pick: null, route: { agentId: 'claude' } });
    expect(before[0]?.route?.model).not.toBe('haiku');
    const pinned = await call<ModelPreviewItem[]>('suites.setModelPin', { suiteId: suite.id, target: { kind: 'orchestrator' }, pick: { agentId: 'codex', model: 'gpt-big' } });
    expect(pinned[0]).toMatchObject({ pick: { agentId: 'codex', model: 'gpt-big' }, route: { agentId: 'codex', model: 'gpt-big', pinned: true } });
    const started = await start(suite);
    const done = await until(started.id, (run) => run.status === 'completed');
    expect(seen.filter((turn) => turn.stepId === 'orchestrator').map(({ agentId, model: used }) => `${agentId}:${used}`)).toEqual(['codex:gpt-big']);
    expect(done.steps.map((step) => step.route?.pinned)).toEqual([false, false, false]);
    await service.closeAll();
  }, 60_000);

  it('runs a setup subagent (a folder, request.json, a row) on the quick model, and says why', async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    const { service, until, add, start } = open([claude, codex]);
    const suite = await add(['setup', 'writer']);
    const started = await start(suite);
    const done = await until(started.id, (run) => run.status === 'completed');
    expect(routeOf(done)['setup']).toMatchObject({ model: 'haiku', role: 'extraction', reason: 'your default agent; setup and bookkeeping, from its name "setup"' });
    expect(routeOf(done)['writer']).toMatchObject({ model: 'opus', role: 'writing' });
    await service.closeAll();
  }, 60_000);

  it("reads a subagent's role, tier and model hint from its policy", async () => {
    const { claude, codex } = twoAgents([]);
    const { service, call, add } = open([claude, codex]);
    const suite = await add(AGENTS, ['agents:', '  writer: { model: haiku }', '  tagger: { role: summary, tier: standard }']);
    const preview = await call<ModelPreviewItem[]>('models.preview', { suiteId: suite.id, workflow: 'make' });
    // The hint is used when the agent offers it; a summary aims at the fastest model, but `tier: standard` is its floor.
    expect(preview.slice(1).map((item) => [item.target, item.route?.model, item.route?.role])).toEqual([
      [{ kind: 'agent', agent: 'ui-builder' }, 'sonnet', 'code'],
      [{ kind: 'agent', agent: 'writer' }, 'haiku', 'writing'],
      [{ kind: 'agent', agent: 'tagger' }, 'sonnet', 'summary'],
    ]);
    await service.closeAll();
  }, 60_000);

  it("lets a subagent's pick win over the suite, the suite over the global one, and runs what the preview shows", async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    const { service, call, until, add, start } = open([claude, codex]);
    const suite = await add();
    await call('models.set', { role: 'writing', pick: { agentId: 'codex', model: 'gpt-mid' } });
    await call('models.set', { role: 'code', pick: { agentId: 'claude', model: 'opus' } });
    await call('suites.update', { suiteId: suite.id, models: { code: { agentId: 'codex', model: 'gpt-small' }, all: { agentId: 'claude', model: 'haiku' } } });
    const preview = await call<ModelPreviewItem[]>('suites.setModelPin', {
      suiteId: suite.id,
      target: { kind: 'agent', agent: 'tagger' },
      pick: { agentId: 'codex', model: 'gpt-big' },
    });
    const started = await start(suite);
    const done = await until(started.id, (run) => run.status === 'completed');

    expect(Object.values(routeOf(done)).map(where)).toEqual([
      { agentId: 'codex', model: 'gpt-small', reason: 'your pick for this suite' },
      // The suite's pick for all its work wins over the global pick for writing.
      { agentId: 'claude', model: 'haiku', reason: 'your pick for this suite' },
      { agentId: 'codex', model: 'gpt-big', reason: 'the model you pinned here' },
    ]);
    expect(done.steps.every((step) => step.route?.pinned)).toBe(true);
    // Without a workflow named, the preview lists every subagent (the editor's picker), the workflow's three among them.
    const previewOf = (agent: string) => preview.find((item) => item.target.kind === 'agent' && item.target.agent === agent);
    expect(AGENTS.map((agent) => where(previewOf(agent)?.route))).toEqual(Object.values(routeOf(done)).map(where));
    expect(previewOf('tagger')?.pick).toEqual({ agentId: 'codex', model: 'gpt-big' });

    // Without the suite's picks, the global one covers writing.
    await call('suites.update', { suiteId: suite.id, models: {} });
    const writer = (await call<ModelPreviewItem[]>('models.preview', { suiteId: suite.id, workflow: 'make' }))[2];
    expect(where(writer?.route)).toEqual({ agentId: 'codex', model: 'gpt-mid', reason: 'your pick for writing' });
    await service.closeAll();
  }, 60_000);

  it('shows the 80% suggestion once per window, quiet after Not now, and a Move sends movable work of a scheduled run while a pinned subagent stays', async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    const resetsAt = Date.now() + 48 * HOUR;
    claude.usage = weekly(85, resetsAt);
    const { service, call, until, add, start, events } = open([claude, codex]);
    const suite = await add();

    const nudges = (await call<ModelsState>('models.get', {})).nudges;
    expect(nudges).toEqual([expect.objectContaining({ id: `claude:weekly:${resetsAt}`, agentId: 'claude', usedPercent: 85, to: 'codex', windowLabel: 'weekly window' })]);
    // A newer reading of the same window is the same suggestion.
    claude.usage = weekly(88, resetsAt);
    await call('agents.usage', { agentId: 'claude' });
    expect((await call<ModelsState>('models.get', {})).nudges).toEqual([expect.objectContaining({ id: nudges[0]!.id, usedPercent: 88, since: nudges[0]!.since })]);
    expect(events.some((event) => event.name === 'models.changed')).toBe(true);

    // Not now: quiet for this window, back for the next one.
    expect((await call<ModelsState>('models.move', { agentId: 'claude', accept: false })).nudges).toEqual([]);
    claude.usage = weekly(90, resetsAt);
    await call('agents.usage', { agentId: 'claude' });
    expect((await call<ModelsState>('models.get', {})).nudges).toEqual([]);
    const next = resetsAt + 7 * 24 * HOUR;
    claude.usage = weekly(81, next);
    await call('agents.usage', { agentId: 'claude' });
    expect((await call<ModelsState>('models.get', {})).nudges.map((nudge) => nudge.id)).toEqual([`claude:weekly:${next}`]);

    // Move: movable steps start on Codex until the window resets; the step pinned to Claude Code stays there.
    const moved = await call<ModelsState>('models.move', { agentId: 'claude', accept: true });
    expect(moved.moves).toEqual([expect.objectContaining({ from: 'claude', to: 'codex', until: next })]);
    expect(moved.nudges).toEqual([]);
    await call('suites.setModelPin', { suiteId: suite.id, target: { kind: 'agent', agent: 'tagger' }, pick: { agentId: 'claude', model: 'haiku' } });
    const started = await start(suite, SCHEDULE);
    const done = await until(started.id, (run) => run.status === 'completed');
    expect(Object.values(routeOf(done)).map(where)).toEqual([
      { agentId: 'codex', model: 'gpt-mid', reason: 'moved from Claude subscription (weekly 81%)' },
      { agentId: 'codex', model: 'gpt-big', reason: 'moved from Claude subscription (weekly 81%)' },
      { agentId: 'claude', model: 'haiku', reason: 'the model you pinned here' },
    ]);
    expect(done.agentId).toBe('codex');

    // Stop (Settings → Models): a moved agent has no nudge, yet its Move ends, and the window stays quiet until it resets.
    const stopped = await call<ModelsState>('models.move', { agentId: 'claude', accept: false });
    expect(stopped.moves).toEqual([]);
    expect(stopped.nudges).toEqual([]);
    await service.closeAll();
  }, 60_000);

  it('falls movable work back at 100% (an injected test reading) and holds a scheduled run at a subagent pinned to the used-up agent', async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    const resetsAt = Date.now() + 5 * HOUR;
    const saved = { instance: process.env['HALFDESK_TEST_INSTANCE'], usage: process.env['HALFDESK_TEST_USAGE'] };
    process.env['HALFDESK_TEST_INSTANCE'] = '1';
    process.env['HALFDESK_TEST_USAGE'] = JSON.stringify({ claude: weekly(100, resetsAt).windows });
    try {
      const { service, call, until, add, start } = open([claude, codex]);
      const suite = await add();
      const state = await call<ModelsState>('models.get', {});
      expect(state.limited).toEqual([{ agentId: 'claude', until: resetsAt, reason: "Claude subscription's weekly window is used up" }]);
      expect(state.nudges).toEqual([]);

      await call('suites.setModelPin', { suiteId: suite.id, target: { kind: 'agent', agent: 'tagger' }, pick: { agentId: 'claude', model: 'haiku' } });
      const started = await start(suite, SCHEDULE);
      const held = await until(started.id, (run) => !!run.held);
      expect(held.status).toBe('running');
      expect(held.held).toMatchObject({ agentId: 'claude', until: resetsAt, reason: "Claude subscription's weekly limit is used up." });
      // The held subagent's turn never started: the run's steps are the turns that did.
      expect(held.steps.map((step) => [step.id, step.status, step.route?.agentId ?? null])).toEqual([
        ['ui-builder', 'done', 'codex'],
        ['writer', 'done', 'codex'],
      ]);
      expect(where(held.steps[0]?.route)?.reason).toBe('moved from Claude subscription (its weekly window is used up)');
      expect(seen.map((turn) => turn.agentId)).toEqual(['codex', 'codex', 'codex']);
      await service.closeAll();
    } finally {
      for (const [key, value] of [['HALFDESK_TEST_INSTANCE', saved.instance], ['HALFDESK_TEST_USAGE', saved.usage]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 60_000);

  it('continues a scheduled run held at a subagent on another agent than its first, once that agent resets', async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    const resetsAt = Date.now() + 8_000;
    claude.usage = weekly(100, resetsAt);
    const { service, call, until, add, start } = open([claude, codex]);
    const suite = await add();
    await call('suites.setModelPin', { suiteId: suite.id, target: { kind: 'agent', agent: 'tagger' }, pick: { agentId: 'claude', model: 'haiku' } });
    const started = await start(suite, SCHEDULE);
    const held = await until(started.id, (run) => !!run.held);
    expect(held).toMatchObject({ agentId: 'codex', status: 'running', held: { agentId: 'claude', until: resetsAt } });

    // The scheduler continues it at the reset: the orchestrator picks up where it was, and the pinned subagent runs on Claude Code.
    const done = await until(started.id, (run) => run.status === 'completed', 1_000);
    expect(Date.now()).toBeGreaterThanOrEqual(resetsAt);
    expect(done.held).toBeNull();
    expect(turnsOf(seen).map(({ agentId, stepId }) => `${stepId}:${agentId}`)).toEqual(['ui-builder:codex', 'writer:codex', 'tagger:claude']);
    await service.closeAll();
  }, 60_000);

  it("marks an agent limited when a subagent's turn fails on its usage limit, and runs that turn once more on the fallback", async () => {
    const seen: FakeTurn[] = [];
    const { claude, codex } = twoAgents(seen);
    claude.limitOn = new Set(['writer']);
    const { service, call, until, add, start } = open([claude, codex]);
    const suite = await add();
    const started = await start(suite);
    const done = await until(started.id, (run) => run.status === 'completed');

    expect(turnsOf(seen).map(({ agentId, stepId }) => `${stepId}:${agentId}`)).toEqual(['ui-builder:claude', 'writer:claude', 'writer:codex', 'tagger:codex']);
    expect(Object.values(routeOf(done)).map(where)).toEqual([
      { agentId: 'claude', model: 'sonnet', reason: 'your default agent' },
      { agentId: 'codex', model: 'gpt-big', reason: 'moved from Claude subscription (it hit its usage limit)' },
      { agentId: 'codex', model: 'gpt-small', reason: 'moved from Claude subscription (it hit its usage limit)' },
    ]);
    expect((await call<ModelsState>('models.get', {})).limited).toEqual([expect.objectContaining({ agentId: 'claude', reason: 'Claude subscription hit its usage limit' })]);
    await service.closeAll();
  }, 60_000);

  it('never moves work onto a pay-per-token model while paid fallback is off', async () => {
    const seen: FakeTurn[] = [];
    const { claude } = twoAgents(seen);
    claude.usage = weekly(100);
    const paid: FakeAgent = {
      id: 'opencode',
      name: 'OpenCode',
      models: [model('openrouter/pricey', 2, { billing: 'key', family: 'gpt-sol' }), model('openrouter/cheap', 1, { billing: 'key', family: 'gpt-luna' })],
      seen,
    };
    const { service, call, add } = open([claude, paid]);
    const suite = await add();
    const agentsOf = async () => (await call<ModelPreviewItem[]>('models.preview', { suiteId: suite.id, workflow: 'make' })).map((item) => item.route?.agentId);

    // Off: work stays on the used-up agent (a run you start fails there; a scheduled one waits) rather than spend. The
    // orchestrator comes first.
    expect(await agentsOf()).toEqual(['claude', 'claude', 'claude', 'claude']);
    // On, under its cap: the key may take it.
    await call('models.setPaidFallback', { on: true, capUsd: 5 });
    expect(await agentsOf()).toEqual(['opencode', 'opencode', 'opencode', 'opencode']);
    expect((await call<ModelsState>('models.get', {})).paidFallback).toMatchObject({ on: true, capUsd: 5, spentUsd: 0 });
    await service.closeAll();
  }, 60_000);
});
