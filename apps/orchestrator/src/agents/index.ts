import { addAgentDirs, type AdapterContext, type AgentAdapter } from '@halfdesk/agents';
import { AGENT_PROGRAMS, type AgentId } from '@halfdesk/types';
import type { Activity } from '../activity';
import type { Emit, HandlerGroup } from '../handlers';
import type { Keychain } from '../keychain';
import type { SettingsStore } from '../settings';
import type { Routing } from '../routing';
import type { LaunchTerminal } from '../terminal';
import { endpointsOf, engineKeys, savedProviders } from '../providers/saved';
import { createInstalls, testInstallScript, type RunHidden } from './install';
import { createRegistry, type Registry } from './registry';
import { createSessions } from './sessions';

/** Agents, onboarding and test sessions (M2 task 11). */

export type AgentMethods =
  | 'agents.list'
  | 'agents.scan'
  | 'agents.install'
  | 'agents.installs'
  | 'agents.installStop'
  | 'agents.check'
  | 'agents.signIn'
  | 'agents.connect'
  | 'agents.setDefault'
  | 'agents.setTiers'
  | 'agents.usage'
  | 'session.start'
  | 'session.answer'
  | 'session.stop';

export interface AgentsDeps {
  dataDir: string;
  settings: SettingsStore;
  keychain: Keychain;
  emit: Emit;
  activity: Activity;
  launchTerminal: LaunchTerminal;
  /** Builds the adapters. Tests pass fakes; the app passes the real four. */
  adapters?: (context: (agentId: AgentId) => AdapterContext) => AgentAdapter[];
  /** Routing, made once the registry exists: test sessions take their model from it. */
  routing: () => Routing;
  /** M6f: `agents.connect` for the engine is a model provider's connect (`providers.connect`). */
  connectProvider?: (providerId: string, keyName: string | null) => Promise<unknown>;
  /** Runs an install script with no window. Tests pass a fake. */
  runHidden?: RunHidden;
}

export function createAgents({
  dataDir,
  settings,
  keychain,
  emit,
  activity,
  launchTerminal,
  adapters = () => [],
  routing,
  connectProvider,
  runHidden,
}: AgentsDeps): HandlerGroup<AgentMethods> & { closeAll(): Promise<void>; registry: Registry } {
  const context = (agentId: AgentId): AdapterContext => ({
    dataDir,
    async providerKeys() {
      // M6f: the engine's keys are its model providers'.
      if (agentId === 'opencode') return engineKeys(savedProviders(settings.get()), keychain);
      const keys: Record<string, string> = {};
      for (const { provider, keyName } of settings.get().providers.filter((item) => item.agentId === agentId)) {
        const value = await keychain.get(keyName);
        if (value) keys[provider] = value;
      }
      return keys;
    },
    ...(agentId === 'opencode' ? { endpoints: async () => endpointsOf(savedProviders(settings.get())) } : {}),
  });
  const registry = createRegistry(adapters(context), settings, emit, Date.now, { dataDir });
  // M6b: every agent is checked again at start. Routing needs each model's billing and strength from this version's
  // adapters, and Antigravity's per-group windows need its model list before its usage is read.
  void registry.scan().catch((error: unknown) => console.error(`[orchestrator] The first check of the agents failed: ${(error as Error).message}`));
  const sessions = createSessions({ registry, routing, dataDir, emit, activity });
  /** A check after an install: the folders installers use go on PATH first, so an agent installed a moment ago is found. */
  const check = (agentId: AgentId) => {
    addAgentDirs();
    return registry.rescan(agentId);
  };
  const installs = createInstalls({ emit, detect: check, ...(runHidden ? { run: runHidden } : {}) });
  /** A row waiting on a terminal checks once more when its window closes, instead of waiting out ten minutes. */
  const closed = (id: string) => emit({ name: 'agents.terminalClosed', payload: { id } });

  return {
    'agents.list': () => registry.list(),
    'agents.scan': () => {
      addAgentDirs();
      return registry.scan();
    },
    'agents.check': ({ agentId }) => check(agentId),

    'agents.install': async ({ agentId, terminal = false }) => {
      const adapter = registry.adapter(agentId);
      if (adapter.install) {
        // The app's own download: progress arrives as events, and a rescan follows.
        void adapter
          .install((progress) => emit({ name: 'agents.download', payload: progress }))
          .then(() => registry.rescan(agentId))
          .catch((error: unknown) => {
            emit({
              name: 'agents.download',
              payload: { agentId, state: 'failed', receivedBytes: 0, totalBytes: null, error: (error as Error).message },
            });
          });
        return { started: true, command: agentId === 'opencode' ? 'Download the model engine' : `Download ${AGENT_PROGRAMS[agentId]}`, error: null };
      }
      const script = testInstallScript(agentId, process.env) ?? adapter.installScript(process.platform);
      if (!script) return { started: false, command: '', error: `${AGENT_PROGRAMS[agentId]} has no installer for this system.` };
      // The fallback: the same script in a visible terminal, where it can ask for a password.
      if (terminal) return launchTerminal(script, `Install ${AGENT_PROGRAMS[agentId]}`, closed);
      installs.start(agentId, script);
      return { started: true, command: script, error: null };
    },
    'agents.installs': () => installs.list(),
    'agents.installStop': ({ agentId }) => {
      installs.stop(agentId);
      return {};
    },

    'agents.signIn': async ({ agentId }) => {
      if (agentId === 'opencode') return { started: false, command: '', error: 'Model providers connect with a key in the app, not a sign-in: connect one under Model providers.' };
      const adapter = registry.adapter(agentId);
      const detection = registry.detection(agentId);
      const script = detection?.installed ? adapter.signInScript(detection, process.platform) : null;
      if (!script) return { started: false, command: '', error: `${AGENT_PROGRAMS[agentId]} has no sign-in command to run.` };
      return launchTerminal(script, `Sign in to ${AGENT_PROGRAMS[agentId]}`, closed);
    },

    'agents.connect': async ({ agentId, provider, keyName }) => {
      if (agentId === 'opencode') {
        if (!connectProvider) throw new Error('Connect model providers under Model providers.');
        await connectProvider(provider, keyName);
        return registry.info(agentId);
      }
      await settings.update((current) => ({
        ...current,
        providers: [
          ...current.providers.filter((item) => !(item.agentId === agentId && item.provider === provider)),
          ...(keyName ? [{ agentId, provider, keyName }] : []),
        ],
      }));
      return registry.rescan(agentId);
    },

    'agents.setDefault': async ({ agentId }) => {
      await settings.update((current) => ({ ...current, defaultAgent: agentId }));
      return registry.changed();
    },

    'agents.setTiers': async ({ agentId, tiers }) => {
      await settings.update((current) => ({ ...current, tiers: { ...current.tiers, [agentId]: tiers } }));
      registry.changed();
      return registry.info(agentId);
    },

    // M6: a cheap read of the plan windows where the agent has one; a full check otherwise.
    'agents.usage': async ({ agentId }) => {
      if (!registry.adapter(agentId).readUsage || !registry.detection(agentId)?.installed) return (await registry.rescan(agentId)).usage;
      const usage = await registry.limits.fresh(agentId, 0);
      registry.changed();
      return usage;
    },

    'session.start': (params) => sessions.start(params),
    'session.answer': (params) => sessions.answer(params),
    'session.stop': (params) => sessions.stop(params),
    closeAll: () => sessions.closeAll(),
    registry,
  };
}
