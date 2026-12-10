import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_NAMES } from '@halfdesk/types';
import type { AdapterContext, AgentAdapter, Detection, Inspection, ProviderEndpoint } from '../adapter';
import { activeProviders, connectedDefault, defaultTiers, toModels } from './catalog';
import { engineSetup } from './providers';
import { installPrivate, OPENCODE_VERSION, privateBinary } from './release';
import { launch, startOpenCodeSession, type LaunchContext } from './session';

export { installPrivate, privateBinary, OPENCODE_VERSION, sha256File, verifyDownload } from './release';
export { launch } from './session';
export { endpointKeyEnv, engineSetup, PROVIDER_PRESETS, presetOf, type ProviderPreset } from './providers';

const notInstalled: Detection = { installed: false, path: null, version: null, source: null };

/** Test seams for the live contract script. The app passes none. */
export interface OpenCodeSeams {
  fetch?: typeof fetch;
  /** Extra config merged into every session's `opencode.json`. */
  extraConfig?: Record<string, unknown>;
}

/**
 * The model engine (agent `opencode`): the app's pinned private OpenCode, which runs the user's model providers. Keys
 * come from our keychain as environment variables, local and custom providers from the session's config. A
 * user-installed OpenCode is never used.
 */
export function createOpenCodeAdapter(context: AdapterContext, seams: OpenCodeSeams = {}): AgentAdapter {
  async function launchContext(): Promise<LaunchContext & { endpoints: ProviderEndpoint[] }> {
    const [keys, endpoints] = await Promise.all([context.providerKeys(), context.endpoints?.() ?? []]);
    return { dataDir: context.dataDir, providers: engineSetup({ keys, endpoints }), extraConfig: seams.extraConfig, endpoints };
  }

  return {
    id: 'opencode',
    name: AGENT_NAMES.opencode,

    async detect() {
      // The folder is the pinned version; running it outside its sealed profile could touch the user's folders.
      const file = privateBinary(context.dataDir);
      return existsSync(file) ? { installed: true, path: file, version: OPENCODE_VERSION, source: 'private' } : notInstalled;
    },

    // M6: the engine has no plan windows; only its usage-limit errors hold a scheduled run.
    readUsage: async () => null,

    async inspect(detection): Promise<Inspection> {
      if (!detection.path) throw new Error('The model engine isn\'t downloaded yet.');
      const launched = await launchContext();
      const signedOut: Inspection = { auth: { state: 'signedOut', method: 'keys', plan: null }, providers: [], usage: null, models: [] };
      // Nothing connected: nothing to list, so the engine isn't started.
      if (launched.providers.connected.length === 0) return signedOut;
      const cwd = join(context.dataDir, 'opencode', 'probe');
      await mkdir(cwd, { recursive: true });
      const { server, stop } = await launch(detection.path, launched, { cwd });
      try {
        const location = { 'location[directory]': cwd };
        const active = new Set(activeProviders(await server.request('GET', '/api/provider', { query: location })));
        const providers = launched.providers.connected.filter((id) => active.has(id));
        if (providers.length === 0) return signedOut;
        const defaultId = connectedDefault(await server.request('GET', '/api/model/default', { query: location }).catch(() => null), providers);
        const endpoints = launched.endpoints.filter((endpoint) => active.has(endpoint.id));
        const presets = providers.filter((id) => !endpoints.some((endpoint) => endpoint.id === id));
        const models = toModels(await server.request('GET', '/api/model', { query: location }), presets, defaultId, endpoints);
        return {
          // "Connected" isn't proof a key works: an expired key still lists its provider.
          auth: { state: 'signedIn', method: 'keys', plan: null },
          providers,
          usage: null,
          models,
        };
      } finally {
        await stop();
      }
    },

    defaultTiers,

    installScript: () => null,

    // Providers connect with keys in the app; there's no sign-in to run.
    signInScript: () => null,

    async install(onProgress) {
      await installPrivate({ dataDir: context.dataDir, onProgress, fetch: seams.fetch });
    },

    async start(detection, options) {
      if (!detection.path) throw new Error('The model engine isn\'t downloaded yet.');
      return startOpenCodeSession(detection.path, await launchContext(), options);
    },

    takesImages: true,
  };
}
