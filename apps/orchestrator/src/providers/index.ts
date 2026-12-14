import { existsSync } from 'node:fs';
import { presetOf, privateBinary, PROVIDER_PRESETS } from '@halfdesk/agents';
import { BUNDLED_PROVIDER_DEFAULTS, type EndpointModel, type ProviderDefaults, type ProvidersState, type SlotModels } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import type { SavedProvider } from '../settings';
import type { DefaultsFeed } from './defaults-feed';
import { discoverModels } from './discover';
import { customId, endpointsOf, kindOf, migrateProviders, savedProviders } from './saved';
import { ownChoices, ownOf, withoutProvider, withUse } from './slots';
import { providersState } from './state';

/**
 * M6f: model providers on the app's engine (agent `opencode`). Settings keep each provider's id, URL, models and key
 * name; key values stay in the keychain. A change saves, downloads the engine on the first connect (progress as
 * `agents.download`), checks the engine again so `agents.changed` carries the new models, and sends `providers.changed`.
 */

export type ProviderMethods = 'providers.list' | 'providers.use' | 'providers.connect' | 'providers.save' | 'providers.remove' | 'providers.discover';

/** How long each saved local or custom provider gets to answer when the list is read. */
const REACH_TIMEOUT_MS = 2_500;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const sameServer = (a: string, b: string) => {
  const [x, y] = [new URL(a), new URL(b)];
  const host = (url: URL) => (LOOPBACK.has(url.hostname) ? 'loopback' : url.hostname);
  return host(x) === host(y) && x.port === y.port && x.protocol === y.protocol;
};

const upsert = (saved: SavedProvider[], item: SavedProvider) =>
  saved.some((each) => each.id === item.id) ? saved.map((each) => (each.id === item.id ? item : each)) : [...saved, item];

const uniqueModels = (models: EndpointModel[]) => models.filter((model, index) => models.findIndex((other) => other.id === model.id) === index);

export interface ProvidersOptions {
  fetch?: typeof fetch;
  /** The providers' default models (bundled, refreshed from the server). Absent: the bundled ones (tests). */
  defaults?: Pick<DefaultsFeed, 'current' | 'refresh'>;
}

const bundledOnly = { current: (): ProviderDefaults => BUNDLED_PROVIDER_DEFAULTS, refresh: async () => false };

export function createProviders(
  context: ServiceContext,
  { fetch: fetchImpl = fetch, defaults = bundledOnly }: ProvidersOptions = {},
): HandlerGroup<ProviderMethods> & { defaultsChanged(): void } {
  const { settings, keychain, registry } = context;
  const unreachable = new Map<string, string | null>();
  let downloadError: string | null = null;
  let downloading = false;
  let engineSeen: string | undefined;

  const saved = () => savedProviders(settings.get());
  const storedKeys = () => new Set(settings.get().keys.map((key) => key.name));
  const engineInstalled = () => existsSync(privateBinary(context.dataDir));
  const hasEngine = () => registry.current().some((agent) => agent.id === 'opencode');

  function state(): ProvidersState {
    const engine = registry.current().find((agent) => agent.id === 'opencode') ?? null;
    return providersState({
      saved: saved(),
      installed: engineInstalled(),
      engine,
      downloadError,
      unreachable,
      storedKeys: storedKeys(),
      defaults: defaults.current(),
      use: settings.get().providerUse,
      own: (id) => ownOf(settings.get(), id),
    });
  }

  /** Newer defaults arrived: the rows' slots and routing's automatic picks change with them. */
  function defaultsChanged(): void {
    changed();
    context.emit({ name: 'models.changed', payload: {} });
  }

  function changed(): ProvidersState {
    const next = state();
    context.emit({ name: 'providers.changed', payload: next });
    return next;
  }

  /** Asks each saved local and custom provider for its models, and remembers why one doesn't answer. */
  async function probe(): Promise<void> {
    const endpoints = endpointsOf(saved());
    for (const id of [...unreachable.keys()]) if (!endpoints.some((endpoint) => endpoint.id === id)) unreachable.delete(id);
    await Promise.all(
      endpoints.map(async (endpoint) => {
        try {
          const keyName = saved().find((item) => item.id === endpoint.id)?.keyName;
          const key = keyName ? await keychain.get(keyName) : null;
          await discoverModels({ baseUrl: endpoint.baseUrl, key, name: endpoint.name, fetch: fetchImpl, timeoutMs: REACH_TIMEOUT_MS });
          unreachable.set(endpoint.id, null);
        } catch (error) {
          unreachable.set(endpoint.id, (error as Error).message);
        }
      }),
    );
  }

  /** After a change: the first connect downloads the engine; otherwise the engine is checked again. */
  async function afterChange(): Promise<ProvidersState> {
    if (!engineInstalled()) {
      if (saved().length > 0 && !downloading) {
        downloading = true;
        downloadError = null;
        await context.call('agents.install', { agentId: 'opencode' });
      }
      return changed();
    }
    await Promise.all([hasEngine() ? registry.rescan('opencode') : null, probe()]);
    return changed();
  }

  async function update(change: (current: SavedProvider[]) => SavedProvider[]): Promise<void> {
    await settings.update((current) => ({ ...current, modelProviders: change(savedProviders(current)) }));
  }

  function checkKey(keyName: string | null): void {
    if (keyName && !storedKeys().has(keyName)) throw new Error(`There's no stored key named ${keyName}. Add it in Keys first.`);
  }

  // The download's end comes as events; each engine check sends the providers again.
  context.on((event) => {
    if (event.name === 'agents.download' && event.payload.agentId === 'opencode') {
      // A download the page started itself (`agents.install`) counts too.
      if (event.payload.state === 'downloading' && !downloading) {
        downloading = true;
        downloadError = null;
      } else if (event.payload.state === 'done') {
        downloading = false;
        downloadError = null;
      } else if (event.payload.state === 'failed') {
        downloading = false;
        downloadError = event.payload.error ?? "The model engine's download failed.";
        changed();
      }
    }
    if (event.name === 'agents.changed') {
      const engine = event.payload.find((agent) => agent.id === 'opencode');
      const seen = JSON.stringify(engine && [engine.installed, engine.checkedAt, engine.checkingSince, engine.error, engine.models.length, engine.isDefault]);
      if (seen !== engineSeen) {
        engineSeen = seen;
        changed();
      }
    }
  });

  // M6f: the engine's provider links from before move into the providers once, and the engine is checked with them.
  if (migrateProviders(settings.get())) {
    void settings
      .update((current) => migrateProviders(current) ?? current)
      .then(() => (hasEngine() ? registry.rescan('opencode') : null))
      .catch((error: unknown) => console.error(`[orchestrator] Moving the model providers failed: ${(error as Error).message}`));
  }

  return {
    'providers.list': async ({ refresh }) => {
      if (refresh) void defaults.refresh().then((newer) => newer && defaultsChanged());
      await probe();
      return state();
    },

    'providers.use': async ({ providerId, models: given }) => {
      const provider = state().providers.find((item) => item.id === providerId);
      if (!provider) throw new Error(`There's no model provider "${providerId}".`);
      if (!provider.connected) throw new Error(`${provider.name} isn't connected yet: connect it first.`);
      if (provider.models.length === 0) throw new Error(`${provider.name} lists no models yet, so there's nothing to use.`);
      const listed = new Set(provider.models.map((model) => model.id));
      const chosen: SlotModels = {};
      for (const [slot, id] of Object.entries(given) as Array<[keyof SlotModels, string | undefined]>) {
        if (!id) continue;
        // The chat may name a model as its provider does ("z-ai/glm-5"), without the provider in front.
        const full = listed.has(id) ? id : `${providerId}/${id}`;
        if (!listed.has(full)) throw new Error(`${provider.name} doesn't list the model "${id}". Its models are in providers_list.`);
        chosen[slot] = full;
      }
      // A slot left out keeps the model it runs now; one set to its default follows the default from now on. Every
      // other provider keeps its own choices, so Using it again restores them.
      const own = ownChoices({ ...provider.slots, ...chosen }, provider.defaults);
      await settings.update((current) => withUse(current, providerId, own));
      registry.changed();
      context.emit({ name: 'models.changed', payload: {} });
      return changed();
    },

    'providers.connect': async ({ providerId, keyName }) => {
      const preset = presetOf(providerId);
      if (!preset) throw new Error(`There's no model provider "${providerId}".`);
      if (preset.kind !== 'preset') throw new Error(`${preset.name} runs on this computer and needs no key: save it with its models instead.`);
      checkKey(keyName);
      await update((current) => (keyName ? upsert(current, { id: providerId, keyName }) : current.filter((item) => item.id !== providerId)));
      return afterChange();
    },

    'providers.save': async ({ provider }) => {
      const current = saved();
      const kind = provider.id ? kindOf(provider.id) : 'custom';
      if (kind === 'preset') throw new Error(`${presetOf(provider.id!)?.name ?? provider.id} connects with a key, not an address.`);
      if (!kind || (kind === 'custom' && provider.id && !current.some((item) => item.id === provider.id))) {
        throw new Error(`There's no model provider "${provider.id}".`);
      }
      checkKey(provider.keyName);
      const id = provider.id ?? customId(provider.name, current.map((item) => item.id));
      const models = uniqueModels(provider.models);
      const item: SavedProvider =
        kind === 'local'
          ? { id, baseUrl: provider.baseUrl, keyName: provider.keyName, models }
          : { id, name: provider.name, baseUrl: provider.baseUrl, keyName: provider.keyName, models };
      await update((list) => upsert(list, item));
      return afterChange();
    },

    'providers.remove': async ({ providerId }) => {
      if (!saved().some((item) => item.id === providerId)) return state();
      await update((current) => current.filter((item) => item.id !== providerId));
      // Its choices go with it, and so does it as the provider in use: routing picks among the other providers' models.
      await settings.update((current) => withoutProvider(current, providerId));
      return afterChange();
    },

    'providers.discover': async ({ baseUrl, keyName }) => {
      const key = keyName ? await keychain.get(keyName) : null;
      if (keyName && !key) throw new Error(`There's no stored key named ${keyName}. Add it in Keys first.`);
      // Errors name the provider at that address: a saved one, else a local server on its usual port.
      const servers = [...endpointsOf(saved()), ...PROVIDER_PRESETS.flatMap((preset) => (preset.baseUrl ? [{ name: preset.name, baseUrl: preset.baseUrl }] : []))];
      const name = servers.find((server) => sameServer(server.baseUrl, baseUrl))?.name ?? null;
      return { models: await discoverModels({ baseUrl, key, name, fetch: fetchImpl }) };
    },
    defaultsChanged,
  };
}
