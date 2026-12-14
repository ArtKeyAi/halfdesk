import { describe, expect, it } from 'vitest';
import type { AgentId, ModelInfo, Role, RouteInfo } from '@halfdesk/types';
import { autoEffort, pickModel, roleDefaults } from './pick';
import { route, type RouteRequest, type RouteResult } from './route';
import { HOUR, NOW, PAID_OFF, agent, agyUsage, models, request, window } from './test-fixtures';
import { limitedAgents } from './usage';

function routed(result: RouteResult): RouteInfo {
  if ('error' in result) throw new Error(result.error);
  return result;
}
const modelFor = (overrides: Partial<RouteRequest>) => routed(route(request(overrides))).model;
/** "model at level", or the model alone when it runs at its agent's default level. */
const thinking = (info: RouteInfo) => (info.effort ? `${info.model} at ${info.effort}` : info.model);
const DAY = NOW + 24 * HOUR;
const claudeAtWeekly = (usedPercent: number) => ({ claude: [window('fiveHour', 10), window('weekly', usedPercent)] });
const claudeUsedUp = () => {
  const usage = claudeAtWeekly(100);
  return { usage, limited: limitedAgents({ usage, now: NOW }) };
};

describe('route: the model on one agent', () => {
  it.each<[string, AgentId, ReturnType<typeof agent>['models'], Record<'code' | 'writing' | 'extraction', string>]>([
    ['Claude Code', 'claude', models.claude, { code: 'sonnet', writing: 'opus at high', extraction: 'haiku at low' }],
    ['Codex (full plan)', 'codex', models.codex, { code: 'gpt-6.1-sol at medium', writing: 'gpt-6-astra at high', extraction: 'gpt-6-luna at low' }],
    ['Codex (free plan)', 'codex', models.codexFree, { code: 'gpt-6-luna at medium', writing: 'gpt-6-luna at high', extraction: 'gpt-6-luna at low' }],
    ['Antigravity', 'antigravity', models.antigravity, { code: 'gemini-4-argon', writing: 'gemini-4-neon at high', extraction: 'gemini-3.8-flash at low' }],
    ['OpenCode', 'opencode', models.opencode, { code: 'opencode/seaglass-alpha-free', writing: 'opencode-go/deepseek-v4-pro at high', extraction: 'opencode-go/hy4-flash-free' }],
  ])('%s gives code, writing and extraction different models and thinking', (_, id, list, expected) => {
    const agents = [agent(id, list)];
    const picks = (['code', 'writing', 'extraction'] as const).map((role) => routed(route(request({ role, preferred: id, agents }))));
    expect(picks.map(thinking)).toEqual([expected.code, expected.writing, expected.extraction]);
    expect(picks[0]).toMatchObject({ agentId: id, reason: 'your default agent', movedFrom: null, pinned: false });
  });

  it('shows the model by its real name and the agent\'s own reason', () => {
    expect(route(request({ role: 'code', preferredBy: 'suite' }))).toEqual({
      agentId: 'claude',
      model: 'sonnet',
      modelLabel: 'Sonnet 5.5',
      effort: null,
      role: 'code',
      reason: "this suite's agent",
      movedFrom: null,
      pinned: false,
    });
    // An agent that listed no models runs its own default, as before M6b.
    expect(route(request({ agents: [agent('claude', [])] }))).toMatchObject({ model: null, modelLabel: "Claude subscription's default model" });
  });

  it('prefers the adapter\'s own tier pick among equally fitting models, else the cheapest', () => {
    const noTiers = (id: AgentId) => [{ ...agent(id), tiers: null }];
    // Without the mapping, the cheapest strength-2 Codex model (Terra) and the cheapest strength-1 agy model (GPT-OSS) win.
    expect(modelFor({ role: 'code', preferred: 'codex', agents: noTiers('codex') })).toBe('gpt-5.6-terra');
    expect(modelFor({ role: 'code', preferred: 'codex' })).toBe('gpt-6.1-sol');
    expect(modelFor({ role: 'general', preferred: 'codex' })).toBe('gpt-6.1-sol');
    expect(modelFor({ role: 'extraction', preferred: 'antigravity', agents: noTiers('antigravity') })).toBe('gpt-oss-120b-medium');
    expect(modelFor({ role: 'extraction', preferred: 'antigravity' })).toBe('gemini-3.8-flash');
    expect(modelFor({ role: 'code', preferred: 'antigravity' })).toBe('gemini-4-argon');
    // The user's own mapping (`agents.setTiers`) counts the same way, also one saved with levels before M6f.
    const mine = [{ ...agent('codex'), tiers: { strong: 'gpt-6-astra@high', standard: 'gpt-5.5@medium', fast: 'gpt-6-luna@low' } }];
    expect(modelFor({ role: 'code', preferred: 'codex', agents: mine })).toBe('gpt-5.5');
  });

  it('raises the strength to a `tier: strong` floor', () => {
    expect(modelFor({ role: 'code', floor: 3 })).toBe('opus');
    expect(modelFor({ role: 'extraction', floor: 2 })).toBe('sonnet');
  });

  it('holds the model under a cap, even when that means the weaker model', () => {
    expect(modelFor({ role: 'writing', cap: 2 })).toBe('sonnet');
    const onlyFastAndStrong = models.claude.filter((model) => model.id === 'haiku' || model.id === 'opus');
    expect(modelFor({ role: 'writing', cap: 2, agents: [agent('claude', onlyFastAndStrong)] })).toBe('haiku');
    expect(pickModel(onlyFastAndStrong, 2, 2)?.id).toBe('haiku');
  });

  it('uses a model hint the agent offers, else the nearest of its family and strength, never under the floor', () => {
    expect(modelFor({ role: 'code', preferred: 'antigravity', modelHint: 'github-copilot/claude-sonnet-5.5' })).toBe('claude-sonnet-5-5');
    expect(modelFor({ role: 'writing', modelHint: 'claude-sonnet-5-5' })).toBe('sonnet');
    // Codex doesn't offer GPT-6.2 Sol: the nearest Sol at its strength (2, from OpenCode's catalog).
    expect(modelFor({ role: 'writing', preferred: 'codex', modelHint: 'github-copilot/gpt-6.2-sol' })).toBe('gpt-6.1-sol');
    expect(modelFor({ role: 'code', floor: 2, modelHint: 'haiku' })).toBe('sonnet');
  });

  it('keeps Claude Code\'s auto mode to the models that support it', () => {
    expect(modelFor({ role: 'extraction', needs: { autoMode: true, autoModeModels: ['opus', 'sonnet'] } })).toBe('sonnet');
  });
});

describe('route: picks, capabilities and limits', () => {
  it('lets a pin win over everything, even a limited agent and an active Move', () => {
    const { usage, limited } = claudeUsedUp();
    const moves = [{ from: 'claude' as const, to: 'codex' as const, until: DAY, acceptedAt: NOW }];
    const pin = { agentId: 'claude' as const, model: 'haiku', by: 'step' as const };
    expect(route(request({ role: 'writing', floor: 3, usage, limited, moves, pin, preferred: 'codex' }))).toEqual({
      agentId: 'claude',
      model: 'haiku',
      modelLabel: 'Haiku 5.5',
      effort: 'high',
      role: 'writing',
      reason: 'the model you pinned here',
      movedFrom: null,
      pinned: true,
    });
    expect(routed(route(request({ role: 'writing', pin: { ...pin, by: 'global' } }))).reason).toBe('your pick for writing');
    expect(route(request({ pin, agents: [agent('claude', models.claude, false)] }))).toEqual({
      error: "Claude subscription isn't signed in, and the model you pinned here runs there.",
    });
  });

  it('keeps work with hooks on Claude Code or Codex', () => {
    expect(route(request({ role: 'code', preferred: 'opencode', needs: { hooks: true } }))).toMatchObject({
      agentId: 'claude',
      reason: "Model providers don't run hooks",
      movedFrom: 'opencode',
    });
    const { usage, limited } = claudeUsedUp();
    expect(routed(route(request({ preferred: 'antigravity', needs: { hooks: true }, usage, limited }))).agentId).toBe('codex');
  });

  it('stays put at 80% until you accept the Move, then sends movable work to its agent', () => {
    const usage = claudeAtWeekly(85);
    expect(route(request({ role: 'code', usage }))).toMatchObject({ agentId: 'claude', model: 'sonnet', movedFrom: null });
    const moves = [{ from: 'claude' as const, to: 'antigravity' as const, until: DAY, acceptedAt: NOW }];
    expect(route(request({ role: 'code', usage, moves }))).toMatchObject({
      agentId: 'antigravity',
      model: 'gemini-4-argon',
      reason: 'moved from Claude subscription (weekly 85%)',
      movedFrom: 'claude',
    });
    expect(routed(route(request({ role: 'code', usage, moves, movable: false }))).agentId).toBe('claude');
    expect(routed(route(request({ role: 'code', usage, moves, now: DAY + 1 }))).agentId).toBe('claude');
  });

  it('falls back from a used-up agent: other plans first, then free models; unmovable work stays', () => {
    const { usage, limited } = claudeUsedUp();
    expect(route(request({ role: 'code', usage, limited }))).toMatchObject({
      agentId: 'codex',
      model: 'gpt-6.1-sol',
      reason: "Claude subscription's weekly window is used up",
      movedFrom: 'claude',
    });
    const freeAndKeys = models.opencode.filter((model) => model.billing !== 'plan');
    expect(route(request({ role: 'code', usage, limited, agents: [agent('claude'), agent('opencode', freeAndKeys)] }))).toMatchObject({
      agentId: 'opencode',
      model: 'opencode/seaglass-alpha-free',
      movedFrom: 'claude',
    });
    expect(route(request({ role: 'code', usage, limited, movable: false }))).toMatchObject({ agentId: 'claude', model: 'sonnet', movedFrom: null });
  });

  it('prefers a fallback agent with room over one near its own limit', () => {
    const { limited } = claudeUsedUp();
    const usage = { ...claudeAtWeekly(100), codex: [window('weekly', 95)] };
    expect(routed(route(request({ role: 'code', usage, limited }))).agentId).toBe('opencode');
  });

  it('lets Antigravity\'s Claude models run while its Gemini window is used up', () => {
    const usage = { antigravity: agyUsage().map((item) => (item.id === 'gemini-weekly' ? { ...item, usedPercent: 100, resetsAt: DAY } : item)) };
    const limited = limitedAgents({ usage, now: NOW });
    expect(route(request({ role: 'code', preferred: 'antigravity', usage, limited }))).toMatchObject({
      agentId: 'antigravity',
      model: 'claude-sonnet-5-5',
      effort: null,
      movedFrom: null,
    });
    expect(thinking(routed(route(request({ role: 'writing', preferred: 'antigravity', usage, limited }))))).toBe('claude-sonnet-5-5 at high');
  });
});

describe("route: the model providers' slots", () => {
  // A custom provider's two models with no strength and no price: automatic picks never use them on their own.
  const fake: ModelInfo[] = [
    { id: 'custom-fake/big', label: 'Big', description: null, provider: 'custom-fake' },
    { id: 'custom-fake/small', label: 'Small', description: null, provider: 'custom-fake' },
  ];
  const listed = [...models.opencode, ...fake];
  const slots = { chat: 'custom-fake/small', strong: 'custom-fake/big', standard: 'custom-fake/big', fast: 'custom-fake/small' };
  const onEngine = (overrides: Partial<RouteRequest>, given: typeof slots | null = slots) =>
    modelFor({ preferred: 'opencode', agents: [{ ...agent('opencode', listed), slots: given }], ...overrides });

  it("runs each slot's model, one model in several slots, chats in their own, whatever its price", () => {
    expect(onEngine({ role: 'writing' })).toBe('custom-fake/big');
    expect(onEngine({ role: 'code' })).toBe('custom-fake/big');
    expect(onEngine({ role: 'extraction' })).toBe('custom-fake/small');
    // A tier floor raises the slot, and a chat takes its own.
    expect(onEngine({ role: 'extraction', floor: 3 })).toBe('custom-fake/big');
    expect(onEngine({ role: 'general', slot: 'chat' })).toBe('custom-fake/small');
    expect(onEngine({ role: 'general', slot: 'chat' }, { ...slots, chat: undefined } as unknown as typeof slots)).toBe('custom-fake/big');
    // With no slots, nothing picks them.
    expect(onEngine({ role: 'writing' }, null)).not.toMatch(/custom-fake/);
  });

  it("leaves the person's pin and the suite's model hint first", () => {
    expect(onEngine({ role: 'writing', pin: { agentId: 'opencode', model: 'opencode-go/deepseek-v4-pro', by: 'global' } })).toBe('opencode-go/deepseek-v4-pro');
    expect(onEngine({ role: 'writing', modelHint: 'deepseek-v4-pro' })).toBe('opencode-go/deepseek-v4-pro');
  });
});

describe('route: paid fallback', () => {
  const keysOnly = models.opencode.filter((model) => model.billing === 'key');
  const { usage, limited } = claudeUsedUp();
  const onlyKeysLeft = (paid: RouteRequest['paid']) => route(request({ role: 'code', usage, limited, paid, agents: [agent('claude'), agent('opencode', keysOnly)] }));

  it('never uses a mixed agent\'s pay-per-token models with paid fallback off, even when one fits better', () => {
    // The user's OpenCode: free (opencode), plans (opencode-go, github-copilot) and pay-per-token (openrouter).
    for (const role of ['code', 'writing', 'extraction', 'summary', 'general'] as Role[]) {
      for (const floor of [1, 2, 3] as const) {
        const pick = routed(route(request({ role, floor, preferred: 'opencode' })));
        expect(models.opencode.find((model) => model.id === pick.model)?.billing).not.toBe('key');
        expect(pick.model?.startsWith('openrouter/')).toBe(false);
      }
    }
    // Free Seaglass (strength 2) and OpenRouter's Opus (3): writing stays on Seaglass until paid fallback is on.
    const mixed = [agent('opencode', models.opencode.filter((model) => model.id === 'opencode/seaglass-alpha-free' || model.id === 'openrouter/anthropic/claude-opus-5.5'))];
    expect(modelFor({ role: 'writing', preferred: 'opencode', agents: mixed })).toBe('opencode/seaglass-alpha-free');
    expect(modelFor({ role: 'writing', preferred: 'opencode', agents: mixed, paid: { ...PAID_OFF, on: true } })).toBe('openrouter/anthropic/claude-opus-5.5');
    expect(modelFor({ role: 'writing', preferred: 'opencode', agents: mixed, paid: { ...PAID_OFF, on: true, spentUsd: 20 } })).toBe('opencode/seaglass-alpha-free');
    // With paid fallback on, free and plan models still win when they fit as well.
    expect(modelFor({ role: 'code', preferred: 'opencode', paid: { ...PAID_OFF, on: true } })).toBe('opencode/seaglass-alpha-free');
  });

  it('falls back to a pay-per-token model only when paid fallback is on and under its cap; else the work stays and waits', () => {
    expect(onlyKeysLeft({ ...PAID_OFF, on: true, spentUsd: 5 })).toMatchObject({ agentId: 'opencode', model: 'openrouter/anthropic/claude-sonnet-5.5', movedFrom: 'claude' });
    expect(onlyKeysLeft({ ...PAID_OFF, on: true, spentUsd: 20 })).toMatchObject({ agentId: 'claude', movedFrom: null });
    expect(onlyKeysLeft(PAID_OFF)).toMatchObject({ agentId: 'claude', movedFrom: null });
    // OpenRouter's routers have no price, so spend can't be held under the cap: never picked automatically.
    const routers = keysOnly.filter((model) => model.price === null);
    const paidOn = { ...PAID_OFF, on: true };
    expect(route(request({ role: 'code', usage, limited, paid: paidOn, agents: [agent('claude'), agent('opencode', routers)] }))).toMatchObject({ agentId: 'claude' });
  });

  it('routes to a pay-per-token agent or model you chose yourself, whatever paid fallback says', () => {
    const codexOnKey = models.codex.map((model) => ({ ...model, billing: 'key' as const }));
    const agents = [agent('claude'), agent('codex', codexOnKey)];
    // A chat or an import on Codex with an API key (unmovable), and a step of a suite that runs on it (movable).
    for (const movable of [false, true]) {
      expect(route(request({ role: 'general', preferred: 'codex', agents, movable }))).toMatchObject({
        agentId: 'codex',
        model: 'gpt-6.1-sol',
        reason: 'your default agent',
        movedFrom: null,
      });
    }
    // OpenCode whose only models are OpenRouter's.
    expect(route(request({ role: 'code', preferred: 'opencode', agents: [agent('opencode', keysOnly)] }))).toMatchObject({
      agentId: 'opencode',
      model: 'openrouter/anthropic/claude-sonnet-5.5',
    });
    expect(thinking(routed(route(request({ pin: { agentId: 'codex', model: 'gpt-6-astra', by: 'global' }, agents }))))).toBe('gpt-6-astra at medium');
  });

  it('never moves work onto a pay-per-token agent with paid fallback off', () => {
    const codexOnKey = models.codex.map((model) => ({ ...model, billing: 'key' as const }));
    const agents = [agent('claude'), agent('codex', codexOnKey)];
    expect(route(request({ role: 'code', usage, limited, agents }))).toMatchObject({ agentId: 'claude', movedFrom: null });
    const moves = [{ from: 'claude' as const, to: 'codex' as const, until: DAY, acceptedAt: NOW }];
    expect(route(request({ role: 'code', usage: claudeAtWeekly(85), moves, agents }))).toMatchObject({ agentId: 'claude', movedFrom: null });
    expect(route(request({ role: 'code', usage, limited, agents, paid: { ...PAID_OFF, on: true } }))).toMatchObject({ agentId: 'codex', movedFrom: 'claude' });
  });
});

describe('route: thinking (M6f)', () => {
  const opus = models.claude.find((model) => model.id === 'opus')!;

  it('thinks low on fast work, never below the model\'s default otherwise, and never at a level it lacks', () => {
    // Opus doesn't say its default: standard work keeps the agent's own (no flag), strong work asks for high.
    expect([1, 2, 3].map((target) => autoEffort(opus, target as 1 | 2 | 3))).toEqual(['low', null, 'high']);
    expect(autoEffort({ ...opus, defaultEffort: 'low' }, 2)).toBe('medium');
    expect(autoEffort({ ...opus, defaultEffort: 'xhigh' }, 3)).toBe('xhigh');
    expect(autoEffort({ ...opus, efforts: ['minimal', 'high'], defaultEffort: 'minimal' }, 2)).toBe('minimal');
    expect(autoEffort({ ...opus, efforts: ['thinking'] }, 1)).toBeNull();
    expect(autoEffort({ ...opus, efforts: undefined }, 3)).toBeNull();
  });

  it("runs a pick at its own level, and reads a pick saved with its level before M6f", () => {
    const pin = (model: string, effort?: string | null) => thinking(routed(route(request({ role: 'code', pin: { agentId: 'codex', model, effort, by: 'global' } }))));
    expect(pin('gpt-6-astra', 'xhigh')).toBe('gpt-6-astra at xhigh');
    expect(pin('gpt-6-luna@low')).toBe('gpt-6-luna at low');
    expect(pin('gpt-6-luna@low', 'max')).toBe('gpt-6-luna at max');
    // A level the model no longer offers is Automatic's.
    expect(pin('gpt-6-luna', 'ultra')).toBe('gpt-6-luna at medium');
    expect(thinking(routed(route(request({ pin: { agentId: 'antigravity', model: 'gemini-4-neon-high', by: 'suite' } }))))).toBe('gemini-4-neon at high');
  });

  it("picks a local or custom provider's model automatically only when the user gave it a strength", () => {
    const local = (id: string, more: Partial<ModelInfo> = {}): ModelInfo => ({
      id: `ollama/${id}`,
      label: id,
      description: null,
      family: id,
      strength: 2,
      price: null,
      free: true,
      billing: 'free',
      provider: 'ollama',
      ...more,
    });
    const agents = (list: ModelInfo[]) => [agent('opencode', list)];
    expect(route(request({ role: 'code', preferred: 'opencode', agents: agents([local('qwen')]) }))).toMatchObject({ error: expect.any(String) });
    expect(modelFor({ role: 'code', preferred: 'opencode', agents: agents([local('qwen'), local('llama', { auto: true })]) })).toBe('ollama/llama');
    // A key-billed one with a strength runs even with paid fallback off: giving it a strength was the user's call.
    const custom = [local('glm', { auto: true, billing: 'key', free: false, provider: 'custom-lab' }), local('qwen', { auto: true, strength: 1 })];
    expect(modelFor({ role: 'code', preferred: 'opencode', agents: agents(custom) })).toBe('ollama/glm');
    expect(route(request({ role: 'code', preferred: 'opencode', agents: agents([local('glm', { auto: false, billing: 'key', free: false })]) }))).toMatchObject({ error: expect.any(String) });
  });
});

describe('roleDefaults', () => {
  it('fills each OpenCode provider\'s automatic model per role from its live catalog', () => {
    expect(roleDefaults(models.opencode, 'github-copilot')).toEqual({
      code: 'github-copilot/claude-sonnet-5.5',
      writing: 'github-copilot/claude-opus-5.5',
      extraction: 'github-copilot/claude-haiku-5.5',
      summary: 'github-copilot/claude-haiku-5.5',
      general: 'github-copilot/claude-sonnet-5.5',
    });
    expect(roleDefaults(models.opencode, 'opencode-go')).toMatchObject({ code: 'opencode-go/hy3', writing: 'opencode-go/deepseek-v4-pro' });
    // OpenRouter has free models, so its keys count only with paid fallback on; a purely key-billed list always counts.
    expect(roleDefaults(models.opencode, 'openrouter')).toMatchObject({ writing: 'openrouter/google/gemma-4-31b-it:free' });
    expect(roleDefaults(models.opencode, 'openrouter', null, true)).toMatchObject({ writing: 'openrouter/anthropic/claude-opus-5.5' });
    expect(roleDefaults(models.opencode.filter((model) => model.billing === 'key'))).toMatchObject({ writing: 'openrouter/anthropic/claude-opus-5.5' });
    expect(Object.values(roleDefaults(models.opencode)).some((id) => id.startsWith('openrouter/'))).toBe(false);
  });
});
