import { billingOf, estimateCost, type AgentAdapter, type Detection, type Inspection } from '@halfdesk/agents';
import { AGENT_PROGRAMS, type AgentId, type AgentInfo, type ModelInfo, type Tiers } from '@halfdesk/types';
import type { Emit } from '../handlers';
import type { SettingsStore } from '../settings';
import { createUsageCache } from '../usage/cache';
import { createSpend } from '../usage/spend';
import { testUsage } from '../usage/test-usage';
import { watchAdapter, type TurnSpend } from './watch';

/** Build order from build-plan 2.3: it also decides the default agent until the user picks one. */
export const AGENT_ORDER: AgentId[] = ['claude', 'opencode', 'codex', 'antigravity'];

/**
 * Each step of a check (finding the agent, then reading it) ends here at the latest. The adapters' own limits end their
 * processes sooner (an agent that doesn't start within 30 seconds); this one is the backstop.
 */
const INSPECT_TIMEOUT_MS = 60_000;

interface AgentState {
  detection: Detection;
  inspection: Inspection | null;
  error: string | null;
  checkedAt: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

const tooSlow = (item: AgentAdapter) =>
  item.id === 'opencode'
    ? `The model engine didn't answer within ${INSPECT_TIMEOUT_MS / 1000} seconds. Check again in a moment.`
    : `${AGENT_PROGRAMS[item.id]} didn't answer within ${INSPECT_TIMEOUT_MS / 1000} seconds. Check again, or start it in a terminal to see why.`;

const notInstalled: Detection = { installed: false, path: null, version: null, source: null };

export interface RegistryOptions {
  /** Where `spend.json` lives; empty keeps spend in memory (tests). */
  dataDir?: string;
  /** For the done-check's injected usage readings (`HALFDESK_TEST_USAGE`, in a test instance only). */
  env?: NodeJS.ProcessEnv;
}

/** Finds each agent, checks its sign-in, usage and models, and turns that into the list the UI shows. */
export function createRegistry(given: AgentAdapter[], settings: SettingsStore, emit: Emit, now = Date.now, { dataDir = '', env = process.env }: RegistryOptions = {}) {
  const states = new Map<AgentId, AgentState>();
  /** The checks going now, one per agent at most, and when each started. */
  const checking = new Map<AgentId, { since: number; done: Promise<void> }>();
  let scanning: Promise<AgentInfo[]> | null = null;
  // M6: plan windows per agent, for the usage guard and the Agents page: the newest of checks, session events and reads.
  const limits = createUsageCache(
    async (id) => {
      const item = adapter(id);
      // M6b: an agent never checked is checked in full first. Its usage then comes with its models, which Antigravity's
      // per-group windows are mapped through (a bare read before that would limit the whole agent).
      if (!states.get(id)?.inspection) return (await rescan(id)).usage;
      const detection = states.get(id)?.detection;
      if (!item.readUsage || !detection?.installed) return null;
      return withTimeout(item.readUsage(detection), INSPECT_TIMEOUT_MS, tooSlow(item));
    },
    now,
    testUsage(env),
  );
  // M6b: pay-per-token spend this month, against the paid-fallback cap.
  const spend = createSpend(dataDir, now);

  /** A listed model of the agent's, by id. */
  function modelInfo(agentId: AgentId, model: string | null): ModelInfo | null {
    return model ? (states.get(agentId)?.inspection?.models.find((item) => item.id === model) ?? null) : null;
  }

  /** A turn on a pay-per-token model adds what it cost (the agent's figure, else the estimate) to this month's spend. */
  function noteSpend(agentId: AgentId, turn: TurnSpend): void {
    const info = modelInfo(agentId, turn.model);
    if (!info || billingOf(info) !== 'key') return;
    const usd = turn.costUsd ?? estimateCost({ model: info, inputTokens: turn.inputTokens, outputTokens: turn.outputTokens, textChars: turn.textChars }).usd;
    spend.add(usd);
  }

  // M6b: every session any part of the app starts is watched here: its readings, its usage-limit failures and its spend.
  const adapters = given.map((item) =>
    watchAdapter(item, {
      limits: (agentId, usage) => limits.note(agentId, usage),
      failed: (agentId, error) => limits.noteError(agentId, error),
      turn: noteSpend,
    }),
  );
  const byId = new Map(adapters.map((item) => [item.id, item]));

  function adapter(id: AgentId): AgentAdapter {
    const found = byId.get(id);
    if (!found) throw new Error(`No adapter for ${id}.`);
    return found;
  }

  async function check(item: AgentAdapter): Promise<AgentState> {
    let detection = notInstalled;
    try {
      detection = await withTimeout(item.detect(), INSPECT_TIMEOUT_MS, tooSlow(item));
      const inspection = detection.installed ? await withTimeout(item.inspect(detection), INSPECT_TIMEOUT_MS, tooSlow(item)) : null;
      return { detection, inspection, error: null, checkedAt: now() };
    } catch (error) {
      return { detection, inspection: null, error: (error as Error).message, checkedAt: now() };
    }
  }

  function tiersFor(item: AgentAdapter, state: AgentState | undefined): Tiers | null {
    return settings.get().tiers[item.id] ?? (state?.inspection ? item.defaultTiers(state.inspection.models) : null);
  }

  /**
   * The user's pick, or else the first signed-in agent in build order. None while an agent before it hasn't been
   * checked yet, so the default doesn't change hands as the first checks come in.
   */
  function defaultAgent(): AgentId | null {
    const chosen = settings.get().defaultAgent;
    if (chosen) return chosen;
    for (const id of AGENT_ORDER.filter((agent) => byId.has(agent))) {
      const state = states.get(id);
      if (!state) return null;
      if (state.inspection?.auth.state === 'signedIn') return id;
    }
    return null;
  }

  /** The first signed-in agent in build order besides this one: what takes over when it can't be the default any more. */
  function defaultWithout(gone: AgentId): AgentId | null {
    return AGENT_ORDER.find((id) => id !== gone && byId.has(id) && states.get(id)?.inspection?.auth.state === 'signedIn') ?? null;
  }

  /** Providers linked to a stored key: Codex's, or (M6f) the engine's model providers that have one. */
  function connectionsOf(id: AgentId): AgentInfo['connections'] {
    const current = settings.get();
    if (id === 'opencode') return (current.modelProviders ?? []).flatMap(({ id: provider, keyName }) => (keyName ? [{ provider, keyName }] : []));
    return current.providers.filter((link) => link.agentId === id).map(({ provider, keyName }) => ({ provider, keyName }));
  }

  function info(item: AgentAdapter): AgentInfo {
    const state = states.get(item.id);
    const detection = state?.detection ?? notInstalled;
    return {
      id: item.id,
      name: item.name,
      installed: detection.installed,
      version: detection.version,
      path: detection.path,
      source: detection.source,
      auth: state?.inspection?.auth ?? { state: 'unknown', method: null, plan: null },
      providers: state?.inspection?.providers ?? [],
      connections: connectionsOf(item.id),
      usage: limits.get(item.id),
      models: state?.inspection?.models ?? [],
      tiers: tiersFor(item, state),
      isDefault: defaultAgent() === item.id,
      error: state?.error ?? null,
      checkedAt: state?.checkedAt ?? 0,
      checkingSince: checking.get(item.id)?.since ?? null,
    };
  }

  function list(): AgentInfo[] {
    return AGENT_ORDER.filter((id) => byId.has(id)).map((id) => info(adapter(id)));
  }

  function changed(): AgentInfo[] {
    const agents = list();
    emit({ name: 'agents.changed', payload: agents });
    return agents;
  }

  /**
   * Checks one agent, or joins its check going now; `again` waits for that one and then checks anew (something changed
   * since it started: an install, a key). Each agent is checked on its own, so a slow one holds up no other: the list
   * goes out again as each check ends.
   */
  function begin(item: AgentAdapter, again = false): Promise<void> {
    const going = checking.get(item.id);
    if (going) return again ? going.done.then(() => begin(item)) : going.done;
    const done = check(item)
      .then((state) => {
        states.set(item.id, state);
        limits.note(item.id, state.inspection?.usage ?? null);
      })
      .finally(() => {
        checking.delete(item.id);
        changed();
      });
    checking.set(item.id, { since: now(), done });
    return done;
  }

  /**
   * Checks every agent at once. A scan already running is shared, not repeated. The list goes out at once with the
   * agents being checked marked (`checkingSince`), so a page shows them while they're checked.
   */
  function scan(): Promise<AgentInfo[]> {
    scanning ??= Promise.all(adapters.map((item) => begin(item)))
      .then(list)
      .finally(() => {
        scanning = null;
      });
    changed();
    return scanning;
  }

  async function rescan(id: AgentId): Promise<AgentInfo> {
    const done = begin(adapter(id), true);
    changed();
    await done;
    return info(adapter(id));
  }

  /**
   * The list once every agent has been checked at least once: the first check of each is waited for (and started if
   * none is going), a later one isn't. Routing, a chat's agent and pages that need a checked list read this.
   */
  async function checked(): Promise<AgentInfo[]> {
    const first = adapters.filter((item) => !states.has(item.id));
    if (first.length === 0) return list();
    const started = first.some((item) => !checking.has(item.id));
    const done = first.map((item) => begin(item));
    if (started) changed();
    await Promise.all(done);
    return list();
  }

  return {
    adapter,
    scan,
    rescan,
    changed,
    /** The list as last checked, waiting only for agents never checked yet (`checked`). */
    list: checked,
    info: (id: AgentId) => info(adapter(id)),
    /** M6b: the list as checked so far, without waiting (routing reads it on every pick). */
    current: list,
    defaultAgent,
    defaultWithout,
    detection: (id: AgentId) => states.get(id)?.detection ?? null,
    tiers: (id: AgentId) => tiersFor(adapter(id), states.get(id)),
    /** M6: the usage guard's readings. M6b: and the usage-limit failures, for routing. */
    limits,
    /** M6b: pay-per-token spend this month. */
    spend,
  };
}

export type Registry = ReturnType<typeof createRegistry>;
