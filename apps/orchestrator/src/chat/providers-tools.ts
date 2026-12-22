import { EndpointProviderInput, insteadText, KeyName, ModelSlot, ProviderId, SLOT_ORDER, type KeyInfo, type ProviderInfo, type ProvidersState } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { askFirst, type ChatToolHooks } from './tools';

/**
 * The chat's tools for Model providers (M6f), the parity of the Agents page's section: list them, connect a preset
 * with a stored key, save a local server or a custom OpenAI-compatible provider, remove one, and find a server's models.
 * Connecting, saving and removing wait for the user's Confirm, because each sends a key or the user's work somewhere;
 * a key the user hasn't stored yet is asked for on the secure key card, never in the chat. A turn a dashboard's message
 * started does none of them.
 */

export const ONLY_YOU_PROVIDERS = "Only you connect, add or remove model providers: a dashboard's message can't. Ask in your own words, or use Model providers on the Agents page.";

/** Model ids per provider in providers_list: a big catalog (OpenRouter's) would crowd the turn. */
const MODELS_SHOWN = 60;

const ConnectParams = z.object({
  providerId: ProviderId.describe('A preset\'s id from providers_list (kind "preset"), for example "openrouter".'),
  keyName: KeyName.describe('The stored key to connect it with, by name (keys_list). A name not stored yet opens the secure key card first.'),
});
const SaveParams = z.object({ provider: EndpointProviderInput });
const RemoveParams = z.object({ providerId: ProviderId.describe('The provider\'s id from providers_list.') });
const UseParams = z.object({
  providerId: ProviderId.describe('A connected provider\'s id from providers_list.'),
  models: z
    .partialRecord(ModelSlot, z.string().min(1).max(200))
    .default({})
    .describe(
      'Optional: a model id from that provider\'s models for any slot: chat (the app chat and suite chats), standard (suite runs, dashboards, Create), strong (writing, reviews, imports), fast (summaries, extraction, learning rules). The same model may fill several slots. A slot left out keeps the model it runs now.',
    ),
});

/** The slots in the user's words, for the confirm card. */
const SLOT_WORDS: Record<ModelSlot, string> = { chat: 'Chats', standard: 'Most work', strong: 'Hardest work', fast: 'Quick work' };
const DiscoverParams = z.object({
  baseUrl: z.url({ protocol: /^https?$/ }).describe('The OpenAI-compatible base URL, usually ending in /v1, for example http://127.0.0.1:11434/v1.'),
  keyName: KeyName.nullable().optional().describe("The key of a saved provider at this address; leave it out for a server that needs none."),
});

const strengthWords = { strong: 'Strong', standard: 'Standard', fast: 'Fast' } as const;

/** A provider as the chat's agent gets it: no model details, and model ids capped. */
function providerForChat(item: ProviderInfo) {
  const ids = item.models.map((model) => model.id);
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    description: item.description,
    connected: item.connected,
    keyName: item.keyName,
    needsKey: item.needsKey,
    keyUrl: item.keyUrl,
    baseUrl: item.baseUrl,
    error: item.error,
    models: ids.slice(0, MODELS_SHOWN),
    ...(ids.length > MODELS_SHOWN ? { moreModels: ids.length - MODELS_SHOWN } : {}),
    endpointModels: item.endpointModels,
    ...(item.connected && item.models.length ? { slots: item.slots, defaults: item.defaults } : {}),
  };
}

export function providerTools(hooks: ChatToolHooks): BridgeTool[] {
  const yours = () => {
    if (hooks.fromDashboard?.()) throw new Error(ONLY_YOU_PROVIDERS);
  };
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  const list = async () => (await hooks.call('providers.list', {})) as ProvidersState;
  const stored = async (keyName: string) => ((await hooks.call('keys.list', {})) as KeyInfo[]).some((key) => key.name === keyName);
  /** A key not stored yet: the secure card asks for it, and the agent calls the tool again once it's saved. */
  async function askForKey(keyName: string, label: string, tool: string, keyUrl: string | null): Promise<string> {
    await hooks.keyInput(keyName, label);
    const where = keyUrl ? ` They get one at ${keyUrl}.` : '';
    return `There's no stored key named ${keyName}, so a secure card in the chat asks the user to type it; the value never reaches you or the chat.${where} When the note says it is saved, call ${tool} again with the same arguments.`;
  }
  const engineLine = (state: ProvidersState) => (state.engine.installed ? [] : ['Downloads the model engine first (about 120 MB), then connects.']);

  return [
    {
      name: 'providers_list',
      description:
        "Lists the model providers suites can run on besides the agent CLIs: local servers first (Ollama, LM Studio), then presets connected with a stored key (OpenCode Go, OpenRouter, Z.ai, OpenAI, Anthropic, Google Gemini, DeepSeek…), then the user's custom OpenAI-compatible providers. Each with connected, keyName, keyUrl (where to get a key), baseUrl, error, model ids (agent \"opencode\" in model picks; the UI reads them as \"model on Provider\") and, for local and custom ones, endpointModels with the strength the user gave each (null: used only where picked). A connected one with models has slots (the model each slot runs while it's in use) and defaults (each slot's default). inUse is the provider whose models run by default, if any (providers_use); instead is what would take over if it were removed (null: nothing could). engine says whether the app's model engine is downloaded.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        const state = await list();
        return { engine: state.engine, inUse: state.inUse, instead: state.instead, providers: state.providers.map(providerForChat) };
      },
    },
    {
      name: 'providers_connect',
      description:
        "Connects a preset model provider (kind \"preset\" in providers_list) with a stored key, by the key's name. A key not stored yet opens the secure key card first (never ask for a key in the chat); call again once it's saved. It waits on a confirm card, since the key is sent to that provider, unless the user chose to be asked nothing (or always allows it); the first provider also downloads the model engine. To disconnect, use providers_remove.",
      inputSchema: inputSchema(ConnectParams),
      async run(args) {
        const params = parse(ConnectParams, 'providers_connect', args);
        yours();
        const state = await list();
        const provider = state.providers.find((item) => item.id === params.providerId);
        if (!provider) throw new Error(`There's no model provider "${params.providerId}". providers_list names them.`);
        if (provider.kind !== 'preset') throw new Error(`${provider.name} is set up with its address and models, not a key: use providers_save.`);
        if (!(await stored(params.keyName))) return askForKey(params.keyName, provider.name, 'providers_connect', provider.keyUrl);
        return askFirst(hooks, 'providers.connect', params, {
          title: `Connect ${provider.name} with the key ${params.keyName}`,
          detail: [`The key is sent only to ${provider.name}.`, ...engineLine(state)].join('\n'),
        });
      },
    },
    {
      name: 'providers_save',
      description:
        "Saves a local server (id \"ollama\" or \"lmstudio\", with its baseUrl) or a custom OpenAI-compatible provider (no id: a new one; its id from providers_list: a change), with the models to use: find them with providers_discover. Each model's strength (fast, standard, strong) lets automatic picks use it; null runs it only where the user picks it. keyName: a stored key for a server that needs one, else null; a key not stored yet opens the secure key card first. It waits on a confirm card, since the provider gets the user's work (and the key), unless the user chose to be asked nothing (or always allows it).",
      inputSchema: inputSchema(SaveParams),
      async run(args) {
        const { provider } = parse(SaveParams, 'providers_save', args);
        yours();
        if (provider.keyName && !(await stored(provider.keyName))) return askForKey(provider.keyName, provider.name, 'providers_save', null);
        const state = await list();
        const existing = provider.id ? state.providers.find((item) => item.id === provider.id) : undefined;
        const name = existing?.kind === 'local' ? existing.name : provider.name;
        const host = new URL(provider.baseUrl).host;
        const models = provider.models.map((model) => `${model.name ?? model.id} (${model.strength ? strengthWords[model.strength] : 'only when picked'})`);
        return askFirst(hooks, 'providers.save', { provider }, {
          title: existing ? `Save ${name}` : `Add the model provider ${name}`,
          detail: [
            `Address: ${provider.baseUrl}`,
            provider.keyName ? `Sends the key ${provider.keyName} to ${host}.` : 'No key.',
            `Models: ${models.length ? models.join(', ') : 'none yet'}`,
            ...(provider.models.some((model) => model.strength) ? ['Models with a strength can run suites\' work automatically.'] : []),
            ...engineLine(state),
          ].join('\n'),
        });
      },
    },
    {
      name: 'providers_use',
      description:
        "Uses a connected model provider, as its Use button on the Agents page does: Model providers become the default agent, and each slot runs that provider's model: chat, standard, strong and fast (providers_list shows each slot's model now and its default). Give models only for the slots the user wants changed; the same model may fill several slots. The user's own pins in Settings → Models still win.",
      inputSchema: inputSchema(UseParams),
      async run(args) {
        const params = parse(UseParams, 'providers_use', args);
        yours();
        const provider = (await list()).providers.find((item) => item.id === params.providerId);
        if (!provider?.connected) throw new Error(`${provider?.name ?? params.providerId} isn't connected. Connect it first (providers_connect or providers_save).`);
        const label = (id: string) => provider.models.find((model) => model.id === id || model.id === `${provider.id}/${id}`)?.label ?? id;
        const slots = { ...provider.slots, ...params.models };
        return askFirst(hooks, 'providers.use', params, {
          title: `Use ${provider.name}`,
          detail: SLOT_ORDER.flatMap((slot) => (slots[slot] ? [`${SLOT_WORDS[slot]}: ${label(slots[slot])}`] : [])).join('\n'),
        });
      },
    },
    {
      name: 'providers_remove',
      description:
        "Disconnects a preset or a local server, or deletes a custom provider, by id. Its stored key stays in Keys. Removing the one in use hands the chats and suites to instead (providers_list): tell the user which. Disconnecting runs at once, or on a confirm card, as the user's ask level decides; deleting a custom provider waits on a card unless they chose to be asked nothing.",
      inputSchema: inputSchema(RemoveParams),
      async run(args) {
        const params = parse(RemoveParams, 'providers_remove', args);
        yours();
        const state = await list();
        const provider = state.providers.find((item) => item.id === params.providerId);
        if (!provider?.connected) return `${provider?.name ?? params.providerId} isn't connected; nothing to remove.`;
        const ask = {
          title: provider.kind === 'custom' ? `Delete the model provider ${provider.name}` : `Disconnect ${provider.name}`,
          detail: [
            ...(state.inUse === provider.id ? [insteadText(state.instead)] : ['Its models stop being used.']),
            ...(provider.keyName ? [`The key ${provider.keyName} stays in Keys.`] : []),
          ].join('\n'),
        };
        return askFirst(hooks, 'providers.remove', params, ask, undefined, provider.kind === 'custom' ? 'delete' : null);
      },
    },
    {
      name: 'providers_discover',
      description:
        "Lists the models an OpenAI-compatible server serves (GET <baseUrl>/models), to pick from before providers_save: for example Ollama at http://127.0.0.1:11434/v1 or LM Studio at http://127.0.0.1:1234/v1. A plain error says when the server can't be reached. keyName only for a saved provider at that address that has the key; for a new server that needs a key, save it first.",
      inputSchema: inputSchema(DiscoverParams),
      async run(args) {
        const params = parse(DiscoverParams, 'providers_discover', args);
        const keyName = params.keyName ?? null;
        if (keyName) {
          // A stored key goes only where the user already sent it: to a saved provider at this address.
          const saved = (await list()).providers.some((item) => item.connected && item.keyName === keyName && item.baseUrl === params.baseUrl);
          if (!saved) throw new Error(`The key ${keyName} goes only to a provider saved with it at this address. Save the provider first (providers_save), then find its models.`);
        }
        return hooks.call('providers.discover', { baseUrl: params.baseUrl, keyName });
      },
    },
  ];
}
