import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROVIDER_PRESETS } from '@halfdesk/agents';
import { BUNDLED_PROVIDER_DEFAULTS, ProviderDefaults, type AgentId, type AgentInfo, type ModelInfo, type SuiteSettings } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import type { ServiceContext } from '../context';
import { readPins, savePin } from '../routing/pins';
import { defaultSettings, type Settings, type SettingsStore } from '../settings';
import { openDefaultsFeed } from './defaults-feed';
import { createProviders } from './index';
import { effectiveSlots, engineSlots, ownChoices, refMatches, slotDefaults } from './slots';

const model = (provider: string, id: string, strength?: 1 | 2 | 3): ModelInfo => ({
  id: `${provider}/${id}`,
  label: id,
  description: null,
  provider,
  ...(strength ? { strength } : {}),
});

const table = (providers: ProviderDefaults['providers'], updated = '2026-12-14T10:00:00Z'): ProviderDefaults => ({ version: 1, updated, providers });

describe("the providers' default models", () => {
  it('takes the first model of the list a provider serves, else routing’s pick for the strength, else its first model', () => {
    const openrouter = [model('openrouter', 'z-ai/glm-5', 3), model('openrouter', 'qwen/qwen3-coder', 2), model('openrouter', 'google/gemini-4-flash', 1)];
    const defaults = table({ openrouter: { strong: ['z-ai/glm-6', 'z-ai/glm-5'], standard: ['qwen/qwen3-coder'], chat: ['qwen/qwen3-coder'] } });
    expect(slotDefaults('openrouter', openrouter, defaults)).toEqual({
      // glm-6 isn't served yet, so the next one in the list.
      strong: 'openrouter/z-ai/glm-5',
      standard: 'openrouter/qwen/qwen3-coder',
      chat: 'openrouter/qwen/qwen3-coder',
      // Nothing listed for fast: routing's pick for strength 1.
      fast: 'openrouter/google/gemini-4-flash',
    });
    // A custom endpoint has no list: its first model fills every slot when nothing has a strength.
    const custom = [model('custom-acme', 'acme-1'), model('custom-acme', 'acme-2')];
    expect(Object.values(slotDefaults('custom-acme', custom, defaults))).toEqual(Array(4).fill('custom-acme/acme-1'));
    expect(slotDefaults('custom-acme', [], defaults)).toEqual({});
  });

  it("picks the best model a local server has downloaded, by tag or without the publisher", () => {
    expect(refMatches('qwen3', 'qwen3:8b')).toBe(true);
    expect(refMatches('qwen3:14b', 'qwen3:8b')).toBe(false);
    expect(refMatches('qwen3', 'qwen3-coder:30b')).toBe(false);
    expect(refMatches('qwen/qwen3-8b', 'qwen3-8b')).toBe(true);
    expect(refMatches('GPT-OSS:20B', 'gpt-oss:20b')).toBe(true);
    const ollama = [model('ollama', 'llama3.2:3b'), model('ollama', 'qwen3:8b'), model('ollama', 'gpt-oss:20b')];
    const defaults = table({ ollama: { strong: ['qwen3:32b', 'gpt-oss:20b'], fast: ['qwen3:4b', 'llama3.2'], chat: ['qwen3'], standard: ['qwen3:14b'] } });
    expect(slotDefaults('ollama', ollama, defaults)).toMatchObject({
      strong: 'ollama/gpt-oss:20b',
      fast: 'ollama/llama3.2:3b',
      chat: 'ollama/qwen3:8b',
    });
    // None of standard's list is downloaded: routing's pick, a model of unknown strength counting as standard.
    expect(slotDefaults('ollama', ollama, defaults).standard).toMatch(/^ollama\//);
  });

  it("lets the person's own choices win, the same model in two slots, and keeps only what differs from the default", () => {
    const models = [model('ollama', 'qwen3:8b'), model('ollama', 'gpt-oss:20b')];
    const defaults = { chat: 'ollama/qwen3:8b', strong: 'ollama/gpt-oss:20b', standard: 'ollama/qwen3:8b', fast: 'ollama/qwen3:8b' };
    const chosen = { chat: 'ollama/gpt-oss:20b', strong: 'ollama/gpt-oss:20b', standard: 'ollama/qwen3:8b', fast: 'ollama/qwen3:8b' };
    const own = ownChoices(chosen, defaults);
    expect(own).toEqual({ chat: 'ollama/gpt-oss:20b' });
    expect(effectiveSlots(defaults, own, models)).toEqual(chosen);
    // A newer default reaches the slots left on their default; a choice the provider no longer lists gives way.
    const newer = { ...defaults, fast: 'ollama/gpt-oss:20b' };
    expect(effectiveSlots(newer, own, models)).toEqual({ ...chosen, fast: 'ollama/gpt-oss:20b' });
    expect(effectiveSlots(defaults, { chat: 'ollama/gone:1b' }, models).chat).toBe('ollama/qwen3:8b');
  });

  it("gives routing the Used provider's slots, and none when it lists no models", () => {
    const engine = [model('ollama', 'qwen3:8b'), model('openrouter', 'z-ai/glm-5')];
    const settings: Settings = { ...defaultSettings(), providerUse: { providerId: 'openrouter', models: {} } };
    expect(engineSlots(settings, engine, table({}))).toEqual({
      chat: 'openrouter/z-ai/glm-5',
      strong: 'openrouter/z-ai/glm-5',
      standard: 'openrouter/z-ai/glm-5',
      fast: 'openrouter/z-ai/glm-5',
    });
    expect(engineSlots(settings, engine.slice(0, 1), table({}))).toBeNull();
    expect(engineSlots(defaultSettings(), engine, table({}))).toBeNull();
  });

  it('ships defaults that parse, for every provider, with every slot', () => {
    const parsed = ProviderDefaults.parse(BUNDLED_PROVIDER_DEFAULTS);
    for (const preset of PROVIDER_PRESETS) {
      expect(Object.keys(parsed.providers[preset.id] ?? {}).sort(), preset.id).toEqual(['chat', 'fast', 'standard', 'strong']);
    }
  });
});

describe("the providers' defaults feed", () => {
  it("keeps the server's copy when it's newer, across a restart, and ignores an older or damaged one", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'hd-defaults-'));
    const newer = table({ ollama: { chat: ['qwen3:4b'] } }, '2099-01-01T00:00:00Z');
    let answer: ProviderDefaults = newer;
    let asked = 0;
    const open = () =>
      openDefaultsFeed({
        dataDir,
        serverUrl: 'https://api.example.test',
        firstRefreshMs: null,
        ask: async () => {
          asked++;
          return answer;
        },
      });
    const feed = open();
    expect(feed.current()).toBe(BUNDLED_PROVIDER_DEFAULTS);
    // Two questions at once are one.
    expect(await Promise.all([feed.refresh(), feed.refresh()])).toEqual([true, true]);
    expect(asked).toBe(1);
    expect(feed.current()).toEqual(newer);
    expect(open().current()).toEqual(newer);
    answer = table({}, '2026-01-01T00:00:00Z');
    expect(await feed.refresh()).toBe(false);
    expect(feed.current()).toEqual(newer);

    writeFileSync(join(dataDir, 'provider-defaults.json'), '{"version":1');
    expect(open().current()).toBe(BUNDLED_PROVIDER_DEFAULTS);
    const offline = openDefaultsFeed({ dataDir, serverUrl: null, firstRefreshMs: null, ask: async () => newer });
    expect(await offline.refresh()).toBe(false);
  });
});

describe('providers.use', () => {
  function setup(initial: Partial<Settings> = {}, { agent = null, suites = [], down = [] }: { agent?: AgentId | null; suites?: Array<{ id: string; settings: Partial<SuiteSettings> }>; down?: string[] } = {}) {
    let settings: Settings = {
      ...defaultSettings(),
      modelProviders: [
        { id: 'custom-fake', name: 'Fake', baseUrl: 'http://127.0.0.1:9/v1', keyName: null, models: [{ id: 'big', strength: null }, { id: 'small', strength: null }] },
        { id: 'custom-other', name: 'Other', baseUrl: 'http://127.0.0.1:10/v1', keyName: null, models: [{ id: 'one', strength: null }, { id: 'two', strength: null }] },
      ],
      ...initial,
    };
    const store: SettingsStore = { get: () => settings, update: async (change) => (settings = change(settings)) };
    const models = [model('custom-fake', 'big'), model('custom-fake', 'small'), model('custom-other', 'one'), model('custom-other', 'two')];
    const engine = () => ({ id: 'opencode', installed: true, error: null, models, isDefault: settings.defaultAgent === 'opencode' }) as unknown as AgentInfo;
    const events: string[] = [];
    const context = {
      dataDir: mkdtempSync(join(tmpdir(), 'hd-use-')),
      settings: store,
      keychain: { get: async () => null },
      emit: (event: { name: string }) => void events.push(event.name),
      on: () => () => {},
      registry: { current: () => [engine()], changed: () => events.push('agents.changed'), rescan: async () => engine(), defaultWithout: () => agent },
      call: async (method: string, params: { suiteId: string }) => {
        if (method === 'suites.list') return suites;
        if (method === 'suites.update') Object.assign(suites.find((suite) => suite.id === params.suiteId)!.settings, { ...params, suiteId: undefined });
        return {};
      },
    } as unknown as ServiceContext;
    const answer = async (url: string) => {
      if (down.some((address) => url.startsWith(address))) throw new TypeError('fetch failed');
      return new Response('{"data":[]}');
    };
    const providers = createProviders(context, { fetch: answer as unknown as typeof fetch });
    return { providers, settings: () => settings, events, models, suites, dataDir: context.dataDir };
  }
  const slotsOf = (state: { providers: Array<{ id: string; slots: object }> }, id: string) => state.providers.find((item) => item.id === id)?.slots;

  it('makes the providers the default, one model in two slots, and keeps only what differs from the default', async () => {
    const { providers, settings, events } = setup();
    const state = await providers['providers.use']({ providerId: 'custom-fake', models: { strong: 'custom-fake/small', chat: 'small' } });
    expect(settings().defaultAgent).toBe('opencode');
    // The defaults are its first model; "small" (by the provider's own id too) differs in two slots.
    expect(settings().providerUse).toEqual({ providerId: 'custom-fake' });
    expect(settings().providerChoices).toEqual({ 'custom-fake': { chat: 'custom-fake/small', strong: 'custom-fake/small' } });
    expect(state.inUse).toBe('custom-fake');
    expect(state.providers.find((item) => item.id === 'custom-fake')?.slots).toEqual({
      chat: 'custom-fake/small',
      strong: 'custom-fake/small',
      standard: 'custom-fake/big',
      fast: 'custom-fake/big',
    });
    expect(events).toEqual(expect.arrayContaining(['agents.changed', 'models.changed', 'providers.changed']));
    // A slot left out keeps its model.
    await providers['providers.use']({ providerId: 'custom-fake', models: { fast: 'custom-fake/small' } });
    expect(settings().providerChoices?.['custom-fake']).toEqual({ chat: 'custom-fake/small', strong: 'custom-fake/small', fast: 'custom-fake/small' });

    await expect(providers['providers.use']({ providerId: 'custom-fake', models: { fast: 'other/model' } })).rejects.toThrow(/doesn't list the model "other\/model"/);
    await expect(providers['providers.use']({ providerId: 'openrouter', models: {} })).rejects.toThrow(/isn't connected/);
  });

  it('hands over to the next connected provider when the one in use is removed, and moves the work set to it', async () => {
    const pick = (id: string) => ({ agentId: 'opencode' as const, model: id });
    const suite = { id: 'suite001', settings: { agentId: 'opencode' as const, models: { all: pick('custom-fake/big'), writing: pick('custom-other/one') } } };
    const { providers, settings, events, suites, dataDir } = setup({ routing: { picks: { writing: pick('custom-fake/big'), code: pick('custom-other/two') } } as Settings['routing'] }, { agent: 'codex', suites: [suite] });
    savePin(dataDir, suite.id, { kind: 'agent', agent: 'writer' }, pick('custom-fake/small'));
    const used = await providers['providers.use']({ providerId: 'custom-fake', models: {} });
    expect(used.instead).toEqual({ kind: 'provider', id: 'custom-other', name: 'Other' });

    events.length = 0;
    const after = await providers['providers.remove']({ providerId: 'custom-fake' });
    expect(after).toMatchObject({ inUse: 'custom-other', instead: { kind: 'agent', id: 'codex' } });
    expect(settings()).toMatchObject({ defaultAgent: 'opencode', providerUse: { providerId: 'custom-other' }, routing: { picks: { code: pick('custom-other/two') } } });
    expect(settings().routing?.picks).not.toHaveProperty('writing');
    expect(settings().providerChoices).toEqual({});
    expect(suites[0]!.settings).toMatchObject({ agentId: 'opencode', models: { writing: pick('custom-other/one') } });
    expect(suites[0]!.settings.models).not.toHaveProperty('all');
    expect(readPins(dataDir, suite.id)).toEqual([]);
    expect(events).toEqual(expect.arrayContaining(['agents.changed', 'models.changed', 'providers.changed']));
  });

  it.each([
    ['a signed-in agent', 'codex' as const],
    ['nothing', null],
  ])('leaves %s as the default when no other provider works, never the engine alone', async (_what, agent) => {
    const { providers, settings, suites } = setup({}, { agent, suites: [{ id: 'suite001', settings: { agentId: 'opencode' } }], down: ['http://127.0.0.1:10/'] });
    // The other provider doesn't answer, which the list only learns as it asks.
    await providers['providers.use']({ providerId: 'custom-fake', models: {} });
    expect((await providers['providers.list']({})).instead).toEqual(agent && { kind: 'agent', id: agent, name: 'OpenAI subscription' });
    await providers['providers.remove']({ providerId: 'custom-fake' });
    expect(settings()).toMatchObject({ defaultAgent: agent });
    expect(settings().providerUse).toBeUndefined();
    expect(suites[0]!.settings.agentId).toBeNull();
  });

  it('changes nothing else when the provider removed is not the one in use', async () => {
    const { providers, settings } = setup({}, { agent: 'codex' });
    await providers['providers.use']({ providerId: 'custom-fake', models: {} });
    const after = await providers['providers.remove']({ providerId: 'custom-other' });
    expect(after).toMatchObject({ inUse: 'custom-fake', instead: { kind: 'agent', id: 'codex' } });
    expect(settings()).toMatchObject({ defaultAgent: 'opencode', providerUse: { providerId: 'custom-fake' } });
  });

  it("keeps each provider's own choices, so Using another and coming back restores them; only the one in use routes", async () => {
    const { providers, settings, models } = setup();
    await providers['providers.use']({ providerId: 'custom-fake', models: { chat: 'custom-fake/small', fast: 'custom-fake/small' } });
    const other = await providers['providers.use']({ providerId: 'custom-other', models: { strong: 'custom-other/two' } });
    expect(other.inUse).toBe('custom-other');
    // The provider no longer in use still shows its own choices, for its dialog.
    expect(slotsOf(other, 'custom-fake')).toEqual({ chat: 'custom-fake/small', standard: 'custom-fake/big', strong: 'custom-fake/big', fast: 'custom-fake/small' });
    expect(engineSlots(settings(), models, table({}))).toEqual({ chat: 'custom-other/one', standard: 'custom-other/one', strong: 'custom-other/two', fast: 'custom-other/one' });

    // Back: the dialog sends what it shows, and the earlier choices route again.
    const back = await providers['providers.use']({ providerId: 'custom-fake', models: slotsOf(other, 'custom-fake') as Record<string, string> });
    expect(back.inUse).toBe('custom-fake');
    expect(engineSlots(settings(), models, table({}))).toEqual({ chat: 'custom-fake/small', standard: 'custom-fake/big', strong: 'custom-fake/big', fast: 'custom-fake/small' });
    expect(settings().providerChoices).toEqual({
      'custom-fake': { chat: 'custom-fake/small', fast: 'custom-fake/small' },
      'custom-other': { strong: 'custom-other/two' },
    });
    expect(slotsOf(back, 'custom-other')).toMatchObject({ strong: 'custom-other/two' });
  });

  it('reads choices saved before they were kept per provider, and keeps them when another is Used', async () => {
    const { providers, settings } = setup({ defaultAgent: 'opencode', providerUse: { providerId: 'custom-fake', models: { chat: 'custom-fake/small' } } });
    const before = await providers['providers.list']({});
    expect(slotsOf(before, 'custom-fake')).toMatchObject({ chat: 'custom-fake/small' });
    await providers['providers.use']({ providerId: 'custom-other', models: {} });
    expect(settings().providerUse).toEqual({ providerId: 'custom-other' });
    expect(settings().providerChoices).toEqual({ 'custom-fake': { chat: 'custom-fake/small' }, 'custom-other': {} });
  });
});
