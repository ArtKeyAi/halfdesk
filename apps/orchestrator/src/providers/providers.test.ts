import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUNDLED_PROVIDER_DEFAULTS, type AgentInfo, type EventOf, type OrchestratorEvents } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import type { ServiceContext } from '../context';
import { defaultSettings, type Settings, type SettingsStore } from '../settings';
import { discoverModels } from './discover';
import { createProviders } from './index';
import { endpointsOf, migrateProviders } from './saved';
import { providersState } from './state';

function memorySettings(initial: Partial<Settings> = {}): SettingsStore {
  let current: Settings = { ...defaultSettings(), ...initial };
  return { get: () => current, update: async (change) => (current = change(current)) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const stored = (name: string) => ({ name, label: null, updatedAt: 0 });

describe('model providers', () => {
  it("finds an OpenAI-compatible server's models, once each, sending the key as a Bearer token", async () => {
    let authorization: string | null = null;
    const models = await discoverModels({
      baseUrl: 'http://127.0.0.1:1234/v1/',
      key: 'lm-key',
      name: 'LM Studio',
      fetch: (async (url: string, init: RequestInit) => {
        expect(url).toBe('http://127.0.0.1:1234/v1/models');
        authorization = new Headers(init.headers).get('authorization');
        return json({ object: 'list', data: [{ id: 'qwen3-coder-30b', object: 'model' }, { id: 'gpt-oss-20b', name: 'GPT OSS 20B' }, { id: 'qwen3-coder-30b' }] });
      }) as typeof fetch,
    });
    expect(authorization).toBe('Bearer lm-key');
    expect(models).toEqual([
      { id: 'qwen3-coder-30b', name: null },
      { id: 'gpt-oss-20b', name: 'GPT OSS 20B' },
    ]);
  });

  it('says in plain words why a server could not list its models', async () => {
    const answer = (response: () => Response) => (async () => response()) as unknown as typeof fetch;
    const refused = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const ollama = { baseUrl: 'http://127.0.0.1:11434/v1', key: null, name: 'Ollama' };
    await expect(discoverModels({ ...ollama, fetch: refused })).rejects.toThrow("Couldn't reach Ollama at http://127.0.0.1:11434. Is it running?");
    await expect(discoverModels({ ...ollama, name: null, fetch: refused })).rejects.toThrow("Couldn't reach http://127.0.0.1:11434. Check the address");
    await expect(discoverModels({ ...ollama, key: 'k', fetch: answer(() => json({}, 401)) })).rejects.toThrow('Ollama refused the key (401)');
    await expect(discoverModels({ ...ollama, fetch: answer(() => json({}, 404)) })).rejects.toThrow('it usually ends in /v1');
    await expect(discoverModels({ ...ollama, fetch: answer(() => new Response('<html>')) })).rejects.toThrow("Ollama didn't answer with a model list");
  });

  it("moves the engine's old provider links into the model providers, and leaves Codex's key alone", () => {
    const before: Settings = {
      ...defaultSettings(),
      providers: [
        { agentId: 'opencode', provider: 'openrouter', keyName: 'OPENROUTER_API_KEY' },
        { agentId: 'opencode', provider: 'zai', keyName: 'ZHIPU_API_KEY' },
        { agentId: 'opencode', provider: 'mystery', keyName: 'MYSTERY_KEY' },
        { agentId: 'codex', provider: 'openai', keyName: 'OPENAI_API_KEY' },
      ],
    };
    const after = migrateProviders(before);
    expect(after?.providers).toEqual([{ agentId: 'codex', provider: 'openai', keyName: 'OPENAI_API_KEY' }]);
    expect(after?.modelProviders).toEqual([
      { id: 'openrouter', keyName: 'OPENROUTER_API_KEY' },
      { id: 'zai', keyName: 'ZHIPU_API_KEY' },
    ]);
    expect(migrateProviders(after!)).toBeNull();
  });

  it("lists local servers first, then connected presets, then the user's own, each with its models and errors", () => {
    const saved = [
      { id: 'custom-acme', name: 'Acme', baseUrl: 'https://api.acme.test/v1', keyName: 'ACME_KEY', models: [{ id: 'acme-1', strength: 'fast' as const }] },
      { id: 'zai', keyName: 'ZHIPU_API_KEY' },
      { id: 'ollama', keyName: null, models: [{ id: 'llama3.2', strength: null }] },
    ];
    const engine = { error: null, models: [{ id: 'zai/glm-5.3', label: 'GLM-5.3', description: null, provider: 'zai' }] } as unknown as AgentInfo;
    const state = providersState({
      saved,
      installed: true,
      engine,
      downloadError: null,
      unreachable: new Map([['ollama', "Couldn't reach Ollama at http://127.0.0.1:11434. Is it running?"]]),
      storedKeys: new Set(['ZHIPU_API_KEY']),
      defaults: BUNDLED_PROVIDER_DEFAULTS,
      use: undefined,
      own: () => ({}),
    });
    expect(state.providers.slice(0, 3).map((item) => item.id)).toEqual(['ollama', 'lmstudio', 'zai']);
    expect(state.providers.at(-1)).toMatchObject({ id: 'custom-acme', kind: 'custom', description: 'api.acme.test', needsKey: true, connected: true });
    expect(state.providers.at(-1)?.error).toMatch(/The key ACME_KEY isn't stored/);
    expect(state.providers[0]).toMatchObject({ connected: true, needsKey: false, baseUrl: 'http://127.0.0.1:11434/v1', error: expect.stringContaining('Is it running?') });
    expect(state.providers.find((item) => item.id === 'zai')?.models.map((model) => model.id)).toEqual(['zai/glm-5.3']);
    expect(state.providers.find((item) => item.id === 'openrouter')).toMatchObject({ connected: false, models: [], keyUrl: 'https://openrouter.ai/settings/keys' });
    expect(endpointsOf(saved).map((endpoint) => [endpoint.id, endpoint.name, endpoint.kind, endpoint.baseUrl])).toEqual([
      ['custom-acme', 'Acme', 'custom', 'https://api.acme.test/v1'],
      ['ollama', 'Ollama', 'local', 'http://127.0.0.1:11434/v1'],
    ]);
  });

  it('downloads the engine on the first connect, and saves a custom provider under a new id with no key value', async () => {
    const settings = memorySettings({ keys: [stored('OPENROUTER_API_KEY'), stored('ACME_KEY')] });
    const calls: string[] = [];
    const events: EventOf<OrchestratorEvents>[] = [];
    const context = {
      dataDir: mkdtempSync(join(tmpdir(), 'dash-providers-')),
      settings,
      keychain: { get: async () => 'secret-value', set: async () => {}, delete: async () => {} },
      emit: (event: EventOf<OrchestratorEvents>) => void events.push(event),
      on: () => () => {},
      registry: { current: () => [] },
      call: async (method: string) => {
        calls.push(method);
        return { started: true, command: 'Download the model engine', error: null };
      },
    } as unknown as ServiceContext;
    const providers = createProviders(context, { fetch: (async () => json({ data: [] })) as unknown as typeof fetch });

    const connected = await providers['providers.connect']({ providerId: 'openrouter', keyName: 'OPENROUTER_API_KEY' });
    expect(calls).toEqual(['agents.install']);
    expect(connected.engine.installed).toBe(false);
    expect(connected.providers.find((item) => item.id === 'openrouter')).toMatchObject({ connected: true, keyName: 'OPENROUTER_API_KEY' });
    await expect(providers['providers.connect']({ providerId: 'ollama', keyName: 'OPENROUTER_API_KEY' })).rejects.toThrow(/needs no key/);
    await expect(providers['providers.connect']({ providerId: 'groq', keyName: 'GROQ_API_KEY' })).rejects.toThrow(/no stored key named GROQ_API_KEY/);

    const saved = await providers['providers.save']({
      provider: { name: 'Acme Cloud', baseUrl: 'https://api.acme.test/v1', keyName: 'ACME_KEY', models: [{ id: 'acme-1', strength: 'strong' }] },
    });
    expect(saved.providers.at(-1)).toMatchObject({ id: 'custom-acme-cloud', name: 'Acme Cloud', endpointModels: [{ id: 'acme-1', strength: 'strong' }] });
    // One download at a time, and nothing but names and addresses in the settings.
    expect(calls).toEqual(['agents.install']);
    expect(JSON.stringify(settings.get())).not.toContain('secret-value');
    expect(events.filter((event) => event.name === 'providers.changed')).toHaveLength(2);
  });
});
