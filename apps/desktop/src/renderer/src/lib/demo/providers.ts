import type { AgentInfo, EndpointModel, EndpointProviderInput, ModelInfo, ProviderInfo, ProvidersState, SlotModels, Tier } from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: the model providers (M6f), in memory. Demo: Ollama set up with three models and their strengths,
 * LM Studio not running, OpenRouter connected, OpenCode Go and the other presets not connected, one endpoint of the
 * user's own. Empty: a first run (no engine yet, nothing set up). Worst: forty providers, long names and addresses,
 * failures everywhere. The engine's agent entry (`opencode`) follows: its models are the connected providers'.
 */

const strengthNumber: Record<Tier, number> = { fast: 1, standard: 2, strong: 3 };

interface Preset {
  id: string;
  name: string;
  description: string | null;
  keyUrl: string | null;
}

const presets: Preset[] = [
  { id: 'openrouter', name: 'OpenRouter', description: 'Hundreds of models behind one key', keyUrl: 'https://openrouter.ai/settings/keys' },
  { id: 'opencode-go', name: 'OpenCode Go', description: 'Open models on one low-cost subscription', keyUrl: 'https://opencode.ai/auth' },
  { id: 'openai', name: 'OpenAI', description: 'GPT models on the OpenAI API', keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'anthropic', name: 'Anthropic', description: 'Claude models on the Anthropic API', keyUrl: 'https://console.anthropic.com/settings/keys' },
  { id: 'google', name: 'Google Gemini', description: 'Gemini models on the Gemini API', keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'deepseek', name: 'DeepSeek', description: 'DeepSeek’s chat and reasoning models', keyUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'mistral', name: 'Mistral', description: 'Mistral’s models, from Europe', keyUrl: 'https://console.mistral.ai/api-keys' },
  { id: 'xai', name: 'xAI', description: 'Grok models', keyUrl: 'https://console.x.ai' },
  { id: 'groq', name: 'Groq', description: 'Open models on very fast hardware', keyUrl: 'https://console.groq.com/keys' },
  { id: 'zai', name: 'Z.ai', description: 'GLM models from their makers', keyUrl: 'https://z.ai/manage-apikey/apikey-list' },
  { id: 'opencode', name: 'OpenCode Zen', description: 'Models tested for coding agents, pay as you go', keyUrl: 'https://opencode.ai/auth' },
  { id: 'moonshotai', name: 'Moonshot AI', description: 'Kimi models', keyUrl: 'https://platform.moonshot.ai/console/api-keys' },
  { id: 'togetherai', name: 'Together AI', description: 'Open models, pay as you go', keyUrl: 'https://api.together.ai/settings/api-keys' },
  { id: 'fireworks', name: 'Fireworks AI', description: 'Open models, pay as you go', keyUrl: 'https://fireworks.ai/account/api-keys' },
  { id: 'cerebras', name: 'Cerebras', description: 'Open models on very fast hardware', keyUrl: 'https://cloud.cerebras.ai' },
  { id: 'deepinfra', name: 'DeepInfra', description: 'Open models, pay as you go', keyUrl: 'https://deepinfra.com/dash/api_keys' },
  { id: 'huggingface', name: 'Hugging Face', description: 'Open models through Inference Providers', keyUrl: 'https://huggingface.co/settings/tokens' },
];

const priced = (
  provider: string,
  id: string,
  label: string,
  strength: number,
  inputPerM: number,
  outputPerM: number,
  contextTokens: number | null,
  efforts?: string[],
  defaultEffort?: string,
): ModelInfo => ({
  id: `${provider}/${id}`,
  label,
  description: null,
  provider,
  strength,
  price: { inputPerM, outputPerM },
  free: inputPerM === 0 && outputPerM === 0,
  contextTokens,
  ...(efforts ? { efforts, defaultEffort: defaultEffort ?? null } : {}),
});

/** What a preset serves once connected. Some models offer thinking levels (the engine's variants). */
function presetModels(id: string, name: string): ModelInfo[] {
  switch (id) {
    case 'openrouter':
      return [
        priced(id, 'z-ai/glm-5', 'GLM-5', 2, 0.6, 2.2, 200_000, ['low', 'medium', 'high'], 'medium'),
        priced(id, 'moonshotai/kimi-k3', 'Kimi K3', 3, 0.6, 2.5, 262_144),
        priced(id, 'anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5', 2, 3, 15, 1_000_000, ['low', 'medium', 'high', 'max'], 'medium'),
        priced(id, 'deepseek/deepseek-v4', 'DeepSeek V4', 3, 0.3, 1.2, 163_840, ['none', 'high']),
        priced(id, 'qwen/qwen3-coder:free', 'Qwen3 Coder, free', 1, 0, 0, 262_144),
        priced(id, 'google/gemma-4-31b-it:free', 'Gemma 4 31B, free', 1, 0, 0, 131_072),
      ];
    case 'opencode-go':
      return [
        priced(id, 'glm-5.3', 'GLM-5.3', 2, 1.4, 4.4, 1_000_000, ['minimal', 'low', 'medium', 'high'], 'medium'),
        priced(id, 'kimi-k3.1-pro', 'Kimi K3.1 Pro', 3, 2, 10, 1_048_576),
        priced(id, 'hy4-flash-free', 'Hy4 Flash Free', 1, 0, 0, 1_048_576),
      ];
    case 'openai':
      return [
        priced(id, 'gpt-6.1-sol', 'GPT-6.1 Sol', 3, 1.25, 10, 1_050_000, ['minimal', 'low', 'medium', 'high', 'xhigh'], 'medium'),
        priced(id, 'gpt-6-luna', 'GPT-6 Luna', 1, 0.1, 0.4, 1_050_000, ['minimal', 'low', 'medium'], 'low'),
      ];
    case 'anthropic':
      return [
        priced(id, 'claude-opus-5-5', 'Claude Opus 5.5', 3, 5, 25, 1_000_000, ['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
        priced(id, 'claude-haiku-5-5', 'Claude Haiku 5.5', 1, 1, 5, 1_000_000),
      ];
    default:
      return [priced(id, `${id}-large`, `${name} Large`, 3, 2, 8, 128_000), priced(id, `${id}-small`, `${name} Small`, 1, 0.2, 0.6, 128_000)];
  }
}

/** A local or custom provider's models as routing sees them: its own list, with the strengths the user gave. */
function endpointModels(provider: string, list: EndpointModel[], free: boolean): ModelInfo[] {
  return list.map((model) => ({
    id: `${provider}/${model.id}`,
    label: model.name ?? model.id,
    description: null,
    provider,
    ...(model.strength ? { strength: strengthNumber[model.strength] } : {}),
    auto: model.strength !== null,
    ...(free ? { price: { inputPerM: 0, outputPerM: 0 }, free: true } : {}),
    contextTokens: null,
  }));
}

const base = (partial: Partial<ProviderInfo> & Pick<ProviderInfo, 'id' | 'name' | 'kind'>): ProviderInfo => ({
  description: null,
  baseUrl: null,
  needsKey: partial.kind === 'preset',
  keyUrl: null,
  keyName: null,
  connected: false,
  models: [],
  endpointModels: [],
  error: null,
  slots: {},
  defaults: {},
  ...partial,
});

/** Each slot's default, as the app picks it without the server's list: the strength that fits, else the first model. */
function demoDefaults(models: ModelInfo[]): SlotModels {
  const first = models[0];
  if (!first) return {};
  const at = (strength: number) => (models.find((model) => model.strength === strength) ?? first).id;
  return { chat: at(2), standard: at(2), strong: at(3), fast: at(1) };
}

const ollamaModels: EndpointModel[] = [
  { id: 'qwen3:32b', strength: 'strong' },
  { id: 'gemma3:12b', strength: 'standard' },
  { id: 'llama3.2:3b', strength: 'fast' },
];

function local(id: 'ollama' | 'lmstudio', change: Partial<ProviderInfo> = {}): ProviderInfo {
  return base({
    id,
    name: id === 'ollama' ? 'Ollama' : 'LM Studio',
    kind: 'local',
    description: 'Models on this computer',
    baseUrl: id === 'ollama' ? 'http://localhost:11434/v1' : 'http://localhost:1234/v1',
    ...change,
  });
}

function preset(entry: Preset, change: Partial<ProviderInfo> = {}): ProviderInfo {
  return base({ id: entry.id, name: entry.name, kind: 'preset', description: entry.description, keyUrl: entry.keyUrl, ...change });
}

function custom(id: string, name: string, baseUrl: string, keyName: string | null, models: EndpointModel[], change: Partial<ProviderInfo> = {}): ProviderInfo {
  return base({
    id,
    name,
    kind: 'custom',
    baseUrl,
    keyName,
    needsKey: keyName !== null,
    connected: true,
    endpointModels: models,
    models: endpointModels(id, models, false),
    ...change,
  });
}

function initial(fixture: DemoContext['fixture']): ProvidersState {
  if (fixture === 'empty') {
    return { engine: { installed: false, error: null }, inUse: null, instead: null, providers: [local('ollama'), local('lmstudio'), ...presets.map((entry) => preset(entry))] };
  }
  if (fixture === 'demo') {
    return {
      engine: { installed: true, error: null },
      inUse: null,
      instead: null,
      providers: [
        local('ollama', { connected: true, endpointModels: ollamaModels, models: endpointModels('ollama', ollamaModels, true) }),
        local('lmstudio', { error: 'Couldn’t reach LM Studio at localhost:1234. Start its server in LM Studio, then check again.' }),
        ...presets.map((entry) =>
          entry.id === 'openrouter'
            ? preset(entry, { connected: true, keyName: 'OPENROUTER_API_KEY', models: presetModels(entry.id, entry.name) })
            : preset(entry),
        ),
        custom('custom-studio-gateway', 'Studio gateway', 'https://llm.northwind.example.com/v1', 'NORTHWIND_GATEWAY_KEY', [
          { id: 'qwen3-coder-480b', name: 'Qwen3 Coder 480B', strength: 'standard' },
          { id: 'llama-4-maverick', name: 'Llama 4 Maverick', strength: null },
        ]),
      ],
    };
  }
  // Worst: forty providers, failures of every kind, names and addresses at their limits.
  const longName = 'Wiśniewska-Kowalczyk Industries research gateway (EU, prod)';
  const many: EndpointModel[] = Array.from({ length: 200 }, (_, i) => ({
    id: `org-${i}/a-very-long-model-identifier-with-a-date-and-a-variant-2026-11-${String(i % 30).padStart(2, '0')}-instruct-${i}`,
    strength: i % 4 === 0 ? 'fast' : i % 4 === 1 ? 'standard' : i % 4 === 2 ? 'strong' : null,
  }));
  const extra: Preset[] = Array.from({ length: 13 }, (_, i) => ({
    id: `preset-${i}`,
    name: i === 0 ? 'Amazon Bedrock (us-east-1, cross-region inference profiles, provisioned throughput)' : i === 1 ? 'J' : `Provider ${i + 18}`,
    description: i === 0 ? 'Claude, Llama, Mistral, Titan and Nova models in your own AWS account, billed by AWS, with your region’s data residency' : i % 3 === 0 ? null : 'Open models, pay as you go',
    keyUrl: i % 2 ? null : 'https://example.com/keys',
  }));
  return {
    inUse: null,
    instead: null,
    engine: { installed: true, error: 'The model runtime exited with code 3221225477 (0xC0000005) while starting. Try again; if it keeps failing, copy the diagnostics in Settings → About.' },
    providers: [
      local('ollama', {
        connected: true,
        endpointModels: ollamaModels,
        error: 'Couldn’t reach Ollama at http://localhost:11434/v1: connect ECONNREFUSED 127.0.0.1:11434. Is Ollama running? Start it from the Start menu, then check again.',
      }),
      local('lmstudio', { connected: true, baseUrl: 'http://192.168.178.104:1234/v1' }),
      ...[...presets, ...extra].map((entry, i) =>
        entry.id === 'openrouter'
          ? preset(entry, {
              connected: true,
              keyName: 'OPENROUTER_API_KEY',
              models: Array.from({ length: 120 }, (_, n) => priced('openrouter', `vendor-${n}/model-${n}-instruct-preview`, `Vendor ${n} model ${n} instruct preview`, (n % 3) + 1, n % 5 ? n / 10 : 0, n % 5 ? n / 4 : 0, 128_000)),
            })
          : entry.id === 'anthropic'
            ? preset(entry, {
                connected: true,
                keyName: 'NORTHWIND_INDUSTRIES_HOLDINGS_ENTERPRISE_ANALYTICS_WAREHOUSE_READ',
                error: 'Anthropic refused the key (401 invalid x-api-key). Check NORTHWIND_INDUSTRIES_HOLDINGS_ENTERPRISE_ANALYTICS_WAREHOUSE_READ in Environment → Keys, or connect another key.',
              })
            : i === 4
              ? preset(entry, { keyName: 'A' })
              : preset(entry),
      ),
      custom('custom-research', longName, 'https://research-gateway.eu-central-1.internal.wisniewska-kowalczyk-industries.example.com/openai/deployments/v1', 'GITHUB_PERSONAL_ACCESS_TOKEN_FOR_THE_RELEASE_AUTOMATION_SUITE', many),
      custom('custom-j', 'J', 'http://10.0.0.1/v1', null, [{ id: 'j', strength: null }]),
      custom('custom-down', 'Staging vLLM', 'https://vllm.staging.example.com/v1', null, [{ id: 'meta-llama/Llama-4-Scout-17B-16E-Instruct', strength: 'standard' }], {
        connected: false,
        models: [],
        error: 'Couldn’t reach https://vllm.staging.example.com/v1/models: the certificate for vllm.staging.example.com expired on 2026-11-02.',
      }),
      custom('custom-none', 'LiteLLM proxy', 'http://localhost:4000/v1', null, [], { models: [] }),
      ...Array.from({ length: 4 }, (_, i) =>
        custom(`custom-team-${i}`, `Team gateway ${i + 2}`, `https://gw${i}.example.com/v1`, null, [{ id: `team-model-${i}`, strength: 'fast' }]),
      ),
    ],
  };
}

/** What `providers.discover` finds at an address. */
function discovered(baseUrl: string, worst: boolean): Array<{ id: string; name: string | null }> {
  if (worst) return Array.from({ length: 260 }, (_, i) => ({ id: `huggingface/organisation-${i}/model-with-an-unreasonably-long-identifier-${i}-q4_K_M-gguf`, name: null }));
  if (baseUrl.includes(':1234')) throw new Error('Couldn’t reach http://localhost:1234/v1/models: connection refused. Is LM Studio’s server running?');
  if (baseUrl.includes(':11434')) {
    return ['qwen3:32b', 'gemma3:12b', 'llama3.2:3b', 'deepseek-r1:14b', 'mistral-small3.2:24b', 'nomic-embed-text:latest'].map((id) => ({ id, name: null }));
  }
  return [
    { id: 'qwen3-coder-480b', name: 'Qwen3 Coder 480B' },
    { id: 'llama-4-maverick', name: 'Llama 4 Maverick' },
    { id: 'gpt-oss-120b', name: 'gpt-oss 120B' },
    { id: 'mistral-medium-3', name: null },
  ];
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'endpoint';

export function providersDemo(
  context: DemoContext,
  engine: { update: (change: Partial<AgentInfo>) => void; changed: () => void },
): Record<string, Handler> {
  const { fixture, sleep, emit } = context;
  const worst = fixture === 'worst';
  let state = initial(fixture);
  let firstList = true;
  /** The provider last Used, and each provider's slots set away from their default. */
  let inUseId: string | null = null;
  const choices: Record<string, SlotModels> = {};

  /** The state with each provider's slots, and the one in use. */
  const shown = (): ProvidersState => {
    const providers = state.providers.map((provider) => {
      const defaults = demoDefaults(provider.models);
      return { ...provider, defaults, slots: { ...defaults, ...choices[provider.id] } };
    });
    const inUse = providers.some((provider) => provider.id === inUseId && provider.connected) ? inUseId : null;
    const next = providers.find((provider) => provider.connected && provider.models.length > 0 && !provider.error && provider.id !== inUse);
    const instead = inUse && next ? { kind: 'provider' as const, id: next.id, name: next.name } : null;
    return structuredClone({ ...state, providers, inUse, instead });
  };

  /** The engine's agent entry follows the providers: installed with the engine, its models the connected ones'. */
  const syncEngine = () => {
    const connected = state.providers.filter((provider) => provider.connected && !provider.error);
    engine.update({
      installed: state.engine.installed,
      source: state.engine.installed ? 'private' : null,
      version: state.engine.installed ? '2.3.2' : null,
      providers: connected.map((provider) => provider.id),
      models: connected.flatMap((provider) => provider.models),
      auth: { state: 'unknown', method: null, plan: null },
    });
  };
  syncEngine();

  const publish = () => {
    syncEngine();
    engine.changed();
    emit({ name: 'providers.changed', payload: shown() });
    return shown();
  };

  const change = (id: string, next: (provider: ProviderInfo) => ProviderInfo) => {
    const found = state.providers.find((provider) => provider.id === id);
    if (!found) throw new Error('That provider isn’t in the list any more.');
    state = { ...state, providers: state.providers.map((provider) => (provider.id === id ? next(provider) : provider)) };
  };

  /** The first connect downloads the engine, as `agents.download` for `opencode`, like the real one. */
  const ensureEngine = async () => {
    if (state.engine.installed) return;
    const total = 38_400_000;
    let received = 0;
    const progress = (status: 'downloading' | 'verifying' | 'done') =>
      emit({ name: 'agents.download', payload: { agentId: 'opencode', state: status, receivedBytes: received, totalBytes: total, error: null } });
    for (let i = 0; i < 24; i++) {
      await sleep(120);
      received += 1_600_000;
      progress('downloading');
    }
    progress('verifying');
    await sleep(600);
    progress('done');
    state = { ...state, engine: { installed: true, error: null } };
  };

  // "Try again" on the engine (agents.install for opencode) downloads it through the backend: follow its end.
  context.tap((event) => {
    if (event.name === 'agents.download' && event.payload.agentId === 'opencode' && event.payload.state === 'done' && !state.engine.installed) {
      state = { ...state, engine: { installed: true, error: null } };
      publish();
    }
  });

  return {
    'providers.list': async () => {
      await sleep(firstList ? 700 : 150);
      firstList = false;
      return shown();
    },
    'providers.use': (async ({ providerId, models }: { providerId: string; models: SlotModels }) => {
      await sleep(350);
      if (worst) throw new Error('Couldn’t write the providers’ settings: EPERM: operation not permitted, rename settings.json.tmp.');
      const found = shown().providers.find((provider) => provider.id === providerId);
      if (!found?.connected) throw new Error('That provider isn’t connected any more.');
      const own: SlotModels = {};
      for (const [slot, id] of Object.entries({ ...found.slots, ...models }) as Array<[keyof SlotModels, string]>) if (id !== found.defaults[slot]) own[slot] = id;
      choices[providerId] = own;
      inUseId = providerId;
      engine.update({ isDefault: true });
      return publish();
    }) as Handler,
    'providers.connect': (async ({ providerId, keyName }: { providerId: string; keyName: string | null }) => {
      await sleep(400);
      if (keyName === null) {
        change(providerId, (provider) => ({ ...provider, connected: false, keyName: null, models: [], error: null }));
        return publish();
      }
      if (worst) throw new Error(`Couldn’t connect: the provider answered 403 Forbidden for ${keyName}. The key may be for another project, or out of credit.`);
      await ensureEngine();
      change(providerId, (provider) => ({ ...provider, connected: true, keyName, error: null, models: presetModels(provider.id, provider.name) }));
      return publish();
    }) as Handler,
    'providers.save': (async ({ provider: input }: { provider: EndpointProviderInput }) => {
      await sleep(600);
      if (worst) throw new Error('Couldn’t write the providers’ settings: EPERM: operation not permitted, rename settings.json.tmp. Another program may have the file open.');
      await ensureEngine();
      const existing = input.id ? state.providers.find((provider) => provider.id === input.id) : undefined;
      if (existing) {
        const isLocal = existing.kind === 'local';
        change(existing.id, (provider) => ({
          ...provider,
          name: isLocal ? provider.name : input.name,
          baseUrl: input.baseUrl,
          keyName: input.keyName,
          needsKey: provider.kind === 'local' ? false : input.keyName !== null,
          connected: true,
          error: null,
          endpointModels: input.models,
          models: endpointModels(provider.id, input.models, isLocal),
        }));
      } else {
        let id = `custom-${slug(input.name)}`;
        for (let n = 2; state.providers.some((provider) => provider.id === id); n++) id = `custom-${slug(input.name)}-${n}`;
        state = { ...state, providers: [...state.providers, custom(id, input.name, input.baseUrl, input.keyName, input.models)] };
      }
      return publish();
    }) as Handler,
    'providers.remove': (async ({ providerId }: { providerId: string }) => {
      await sleep(350);
      const found = state.providers.find((provider) => provider.id === providerId);
      if (!found) throw new Error('That provider isn’t in the list any more.');
      if (found.kind === 'custom') state = { ...state, providers: state.providers.filter((provider) => provider.id !== providerId) };
      else change(providerId, (provider) => ({ ...provider, connected: false, keyName: null, models: [], error: null }));
      return publish();
    }) as Handler,
    'providers.discover': (async ({ baseUrl }: { baseUrl: string; keyName: string | null }) => {
      await sleep(worst ? 1600 : 900);
      return { models: discovered(baseUrl, worst) };
    }) as Handler,
  };
}
