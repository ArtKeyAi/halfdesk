import { usageLimitError, type AgentSession } from '@halfdesk/agents';
import type { AgentEvent, EventOf, OrchestratorEvents, RouteInfo } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { createRegistry } from '../agents/registry';
import { watchSession } from '../agents/watch';
import { defaultSettings, type Settings, type SettingsStore } from '../settings';
import { fakeAgent, model, twoAgents, type FakeAgent, type FakeTurn } from './fake-agents';
import { createRouting, type Work } from '.';

function memorySettings(): SettingsStore {
  let current: Settings = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

function routingWith(agents: FakeAgent[]) {
  const settings = memorySettings();
  const events: EventOf<OrchestratorEvents>[] = [];
  const registry = createRegistry(agents.map(fakeAgent), settings, () => {});
  const routing = createRouting({ registry, settings, dataDir: '', emit: (event) => events.push(event) });
  return { routing, registry, settings, events };
}

const STEP: Work = { kind: 'step', tier: 'standard' };

describe('routing (M6b): the facade over the router', () => {
  it('picks a model by the kind of work on the default agent, or the agent asked for, and says why', async () => {
    const { claude, codex } = twoAgents([]);
    const { routing } = routingWith([claude, codex]);
    expect(await routing.pick({ kind: 'dashboard', tier: 'standard' })).toEqual({
      agentId: 'claude',
      model: 'sonnet',
      modelLabel: 'SONNET',
      effort: null,
      role: 'code',
      reason: 'your default agent',
      movedFrom: null,
      pinned: false,
    });
    expect(await routing.pick({ kind: 'consolidate', tier: 'strong' })).toMatchObject({ model: 'opus', role: 'writing' });
    // A parameters save's agent only rewords a few lines: the fast tier it asks for, not the strongest model.
    expect(await routing.pick({ kind: 'parameters', tier: 'fast' })).toMatchObject({ model: 'haiku', role: 'extraction' });
    expect(await routing.pick({ kind: 'rule', tier: 'fast', wanted: 'codex', wantedBy: 'suite' })).toMatchObject({
      agentId: 'codex',
      model: 'gpt-small',
      role: 'extraction',
      reason: "this suite's agent",
    });
    // A task's instruction tells its role; a tier is a floor, never lower.
    expect(await routing.pick({ kind: 'task', tier: null, about: { name: 'Tag the pages', instruction: 'Classify each page.' } })).toMatchObject({ model: 'haiku', role: 'extraction' });
    expect(await routing.pick({ kind: 'task', tier: 'strong', about: { instruction: 'Classify each page.' } })).toMatchObject({ model: 'opus' });
  });

  it("refuses an agent that isn't signed in, and says when none is ready", async () => {
    const seen: FakeTurn[] = [];
    const { routing } = routingWith([{ ...twoAgents(seen).claude, signedIn: false }]);
    await expect(routing.pick({ ...STEP, wanted: 'claude' })).rejects.toThrow("Claude subscription isn't signed in");
    await expect(routing.pick({ kind: 'chat', tier: 'standard', wanted: 'claude' })).rejects.toThrow("Claude subscription isn't signed in.");
    await expect(routing.pick(STEP)).rejects.toThrow('No agent is ready. Sign in to one or connect a model provider on the Agents page.');
    await expect(routing.pick({ kind: 'import', tier: 'strong' })).rejects.toThrow('No agent is ready to import. Sign in to one or connect a model provider on the Agents page.');
  });

  it('uses a model you picked for the job as is, pinned', async () => {
    const { codex } = twoAgents([]);
    const { routing } = routingWith([codex]);
    expect(await routing.pick({ ...STEP, wanted: 'codex', model: 'gpt-big' })).toMatchObject({ model: 'gpt-big', modelLabel: 'GPT-BIG', pinned: true, reason: 'the model you chose' });
    expect(routing.on('codex', { ...STEP, model: 'my-own-model' })).toMatchObject({ model: 'my-own-model', modelLabel: 'my-own-model', pinned: true });
  });

  it("runs an agent that lists no models on its tier model, and never throws on a fixed agent", async () => {
    const { routing } = routingWith([{ id: 'claude', name: 'Claude subscription', models: [], tiers: { strong: 'big', standard: 'mid', fast: 'small' }, seen: [] }]);
    // Nothing checked yet: no tiers, so the agent's own default runs.
    expect(routing.on('claude', STEP)).toMatchObject({ agentId: 'claude', model: null, modelLabel: "Claude subscription's default model" });
    expect(routing.on('antigravity', STEP)).toMatchObject({ model: null, modelLabel: "Google AI subscription's default model" });
    expect(await routing.pick({ kind: 'rule', tier: 'fast' })).toMatchObject({ model: 'small', role: 'extraction' });
    expect(routing.on('claude', { kind: 'chat', tier: 'standard' })).toMatchObject({ model: 'mid', role: 'general' });
  });

  it('runs a session once more on the fallback when it fails on the usage limit, unless the work is pinned', async () => {
    const { claude, codex } = twoAgents([]);
    const { routing, registry, events } = routingWith([claude, codex]);
    const limit = usageLimitError("You've hit your limit.", Date.now() + 60_000);
    const used: RouteInfo[] = [];
    // A failed result on the limit: the registry's watcher has noted it when the turn ended.
    const run = async (route: RouteInfo) => {
      used.push(route);
      if (route.agentId === 'claude') registry.limits.noteError('claude', limit);
      return route.agentId === 'claude' ? limit : null;
    };
    const route = await routing.pick(STEP);
    expect(await routing.session(STEP, route, run, (error) => error)).toBeNull();
    expect(used.map((item) => item.agentId)).toEqual(['claude', 'codex']);
    expect(used[1]).toMatchObject({ model: 'gpt-mid', movedFrom: 'claude', reason: 'moved from Claude subscription (it hit its usage limit)' });
    expect(events.some((event) => event.name === 'models.changed')).toBe(true);
    // Claude is limited now: movable work starts elsewhere; a pin stays and isn't retried.
    expect(await routing.pick(STEP)).toMatchObject({ agentId: 'codex', movedFrom: 'claude' });
    used.length = 0;
    const pinned = await routing.pick({ ...STEP, wanted: 'claude', model: 'opus' });
    expect(await routing.session(STEP, pinned, run, (error) => error)).toBe(limit);
    expect(used.map((item) => item.agentId)).toEqual(['claude']);
  });
});

describe("the registry's session watch (M6b)", () => {
  /** A session that queues its first events until someone listens, as OpenCode's and ACP's do. */
  function queuedSession(events: AgentEvent[]): AgentSession & { emit(event: AgentEvent): void } {
    const listeners = new Set<(event: AgentEvent) => void>();
    let queue: AgentEvent[] | null = [...events];
    return {
      agentId: 'opencode',
      sessionId: 'abc',
      onEvent(listener) {
        listeners.add(listener);
        if (queue) {
          const waiting = queue;
          queue = null;
          for (const event of waiting) listeners.forEach((each) => each(event));
        }
        return () => listeners.delete(listener);
      },
      emit: (event) => listeners.forEach((listener) => listener(event)),
      prompt: async () => {},
      answer: async () => {},
      setMode: async () => {},
      interrupt: async () => {},
      close: async () => {},
    };
  }

  it('notes readings and usage limits, sums pay-per-token spend, and leaves queued events to the caller', async () => {
    const paid: FakeAgent = { id: 'opencode', name: 'OpenCode', models: [model('openrouter/pricey', 2, { billing: 'key', price: { inputPerM: 10, outputPerM: 10 } })], seen: [] };
    const { registry } = routingWith([paid]);
    await registry.scan();
    const reading = { windows: [{ id: 'seven_day', label: 'Weekly limit', usedPercent: 50, resetsAt: null, kind: 'weekly' as const }], checkedAt: Date.now() };
    const inner = queuedSession([{ type: 'started', sessionId: 'abc', model: null }, { type: 'limits', usage: reading }]);
    const session = watchSession(inner, 'openrouter/pricey', {
      limits: (agentId, usage) => registry.limits.note(agentId, usage),
      failed: (agentId, error) => registry.limits.noteError(agentId, error),
      turn: () => {},
    });
    const heard: string[] = [];
    session.onEvent((event) => heard.push(event.type));
    expect(heard).toEqual(['started', 'limits']);
    expect(session.sessionId).toBe('abc');
    expect(registry.limits.get('opencode')?.windows[0]?.usedPercent).toBe(50);
    inner.emit({ type: 'turnEnd', status: 'failed', error: usageLimitError('Out of credit.', null) });
    expect(registry.limits.errors()).toHaveLength(1);

    // Through the registry's own adapter: a turn on a pay-per-token model adds its cost (estimated when none is given).
    const started = await registry.adapter('opencode').start(registry.detection('opencode')!, { cwd: '.', mode: 'manual', model: 'openrouter/pricey' });
    started.onEvent(() => {});
    await started.prompt('Do "the step "x"".');
    expect(registry.spend.spent()).toBeCloseTo((100 * 10 + 10 * 10) / 1_000_000);
  });
});
