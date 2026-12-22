import {
  agentWords,
  autoEffort,
  unmetered,
  limitedAgents,
  NUDGE_PERCENT,
  nudgesFor,
  parseUsageLimit,
  resolveModel,
  ROLE_TARGET,
  roleDefaults,
  route,
  SLOT_OF,
  targetStrength,
  usedPercent,
  type RouteAgent,
  type RouteRequest,
  type UsageByAgent,
} from '@halfdesk/agents';
import { loadSuite, SOP_INSTRUCTION, type Suite } from '@halfdesk/suite';
import {
  AGENT_NAMES,
  DEFAULT_WORKFLOW,
  Role,
  type AgentId,
  type LimitedAgent,
  type ModelPick,
  type ModelPreviewItem,
  type ModelsState,
  type ModelTarget,
  type PaidFallback,
  type RouteInfo,
  type RouteMove,
  type RouteNudge,
  type SlotModels,
  type Tier,
} from '@halfdesk/types';
import type { Registry } from '../agents/registry';
import type { Emit, HandlerGroup } from '../handlers';
import { detectionOf, problemText } from '../runs/kit';
import { DEFAULT_PAID, type RoutingSettings, type SettingsStore } from '../settings';
import { movedReason } from './labels';
import { pinOf, suiteEntry, readPins, savePin } from './pins';
import { MOVABLE, RUN_KINDS, type Work } from './types';
import { agentOf, declaredHint, ORCHESTRATOR_TARGET, orchestratorWork, roleOf, roleReason, subagentWork, taskWork } from './work';

export { DEFAULT_ROLE, MOVABLE, type Work, type WorkKind } from './types';

/**
 * Routing (M6b "Smart model choosing"): the one place that decides which agent and model run a piece of work, and why.
 * Every session start goes through it. It gathers the live state (signed-in agents and their models, plan readings,
 * limits, Moves, the user's picks, paid fallback and this month's spend) and asks the pure router (`route`).
 */

export type ModelsMethods = 'models.get' | 'models.set' | 'models.setPaidFallback' | 'models.move' | 'models.preview' | 'suites.setModelPin';

export interface Routing {
  /** Where the work runs: the user's pin, else the preferred agent (the one asked for, else the default) unless it can't take it. */
  pick(work: Work): Promise<RouteInfo>;
  /** The model for work on an agent already fixed (a chat's, a test's, a run's orchestrator). Never throws. */
  on(agentId: AgentId, work: Work): RouteInfo;
  /**
   * Runs a session on the route. `run` must start everything agent-specific from the route it is given (its `model` and
   * its `effort`). With `failureOf`, a session that fails on the agent's usage limit runs once more on the fallback, when
   * the work may move.
   */
  session<T>(work: Work, route: RouteInfo, run: (route: RouteInfo) => Promise<T>, failureOf?: (result: T) => string | null | undefined): Promise<T>;
  /** M6f: a pick as it's saved (a suite's too): its thinking level one the model offers. Throws in plain words. */
  checkPick(pick: ModelPick): Promise<ModelPick>;
  handlers: HandlerGroup<ModelsMethods>;
}

export interface RoutingDeps {
  registry: Registry;
  settings: SettingsStore;
  dataDir: string;
  emit: Emit;
  now?: () => number;
  /** The model providers' slots (the Used provider's): work of a slot runs its model on the engine. */
  slots?: () => SlotModels | null;
}

const FLOOR: Record<Tier, 1 | 2 | 3> = { fast: 1, standard: 2, strong: 3 };

/** What routing knows at one moment. */
interface Live {
  agents: RouteAgent[];
  usage: UsageByAgent;
  limited: LimitedAgent[];
  moves: RouteMove[];
  paid: PaidFallback;
}

export function createRouting({ registry, settings, dataDir, emit, now = Date.now, slots = () => null }: RoutingDeps): Routing {
  const own = (): RoutingSettings => settings.get().routing ?? {};
  // Routing's own words for each agent: the model providers' engine never shows by its name (M6f).
  const nameOf = (agentId: AgentId): string => AGENT_NAMES[agentId];

  function live(): Live {
    const listed = registry.current().filter((agent) => agent.installed);
    const agents: RouteAgent[] = listed.map((agent) => ({
      id: agent.id,
      name: nameOf(agent.id),
      // As before M6b, only a check that says signed out refuses an agent.
      signedIn: agent.auth.state !== 'signedOut',
      models: agent.models,
      tiers: agent.tiers,
      ...(agent.id === 'opencode' ? { slots: slots() } : {}),
    }));
    const usage: UsageByAgent = {};
    for (const agent of listed) usage[agent.id] = registry.limits.get(agent.id)?.windows ?? null;
    const at = now();
    const limited = limitedAgents({ usage, errors: registry.limits.errors(), now: at });
    const { on, capUsd } = own().paid ?? DEFAULT_PAID;
    const paid = { on, capUsd, spentUsd: registry.spend.spent(), month: registry.spend.month() };
    // A Move with no reset time lasts while its agent stays at 80% or more of a window.
    const moves = (own().moves ?? []).filter((move) =>
      move.until === null ? (usedPercent(usage[move.from], null) ?? 0) >= NUDGE_PERCENT : move.until > at,
    );
    return { agents, usage, limited, moves, paid };
  }

  async function suiteFor(work: Work): Promise<Suite | null> {
    if (work.suite) return work.suite;
    if (!work.target || !work.suiteId) return null;
    const entry = suiteEntry(dataDir, work.suiteId);
    const loaded = entry ? await loadSuite(entry.folder).catch(() => null) : null;
    return loaded?.ok ? loaded.suite : null;
  }

  /**
   * The user's pick that covers the work, most specific first: the model asked for with this job, the step's or the
   * subagent's own (a subagent's applies wherever it runs), the suite's for the role or for all its work, then the
   * global one for the role. `only` keeps the picks on one agent (work already fixed to it).
   */
  function pinFor(work: Work, role: Role, suite: Suite | null, only?: AgentId): RouteRequest['pin'] {
    const found = ((): NonNullable<RouteRequest['pin']> | null => {
      if (work.model) {
        const agentId = only ?? work.wanted ?? registry.defaultAgent();
        return agentId ? { agentId, model: work.model, effort: work.effort ?? null, by: 'request' } : null;
      }
      if (work.suiteId) {
        const pins = readPins(dataDir, work.suiteId);
        const target = work.target;
        const agent = target && suite ? agentOf(suite, target) : null;
        const targeted = target ? (pinOf(pins, target) ?? (agent ? pinOf(pins, { kind: 'agent', agent }) : null)) : null;
        if (targeted) return { ...targeted, by: 'step' };
        const models = suiteEntry(dataDir, work.suiteId)?.settings.models;
        const chosen = models?.[role] ?? models?.all;
        if (chosen) return { ...chosen, by: 'suite' };
      }
      const global = own().picks?.[role];
      return global ? { ...global, by: 'global' } : null;
    })();
    return found && (!only || found.agentId === only) ? found : null;
  }

  function request(work: Work, suite: Suite | null, state: Live): RouteRequest {
    const role = roleOf(work, suite);
    const pin = pinFor(work, role, suite);
    const hooks = RUN_KINDS.has(work.kind) && (suite?.declares.hooks.length ?? 0) > 0;
    return {
      role,
      floor: work.tier ? FLOOR[work.tier] : 1,
      ...(work.kind === 'suggestion' ? { cap: 2 as const } : {}),
      modelHint: work.modelHint ?? (suite && work.target ? declaredHint(suite, work.target) : null),
      pin,
      preferred: work.wanted ?? registry.defaultAgent(),
      preferredBy: work.wanted ? (work.wantedBy ?? 'request') : 'default',
      ...(work.kind === 'chat' ? { slot: 'chat' as const } : {}),
      movable: MOVABLE[work.kind] && !pin,
      needs: { ...(hooks ? { hooks: true } : {}), ...(work.mode === 'auto' ? { autoMode: true } : {}) },
      agents: state.agents,
      usage: state.usage,
      limited: state.limited,
      moves: state.moves,
      paid: state.paid,
      now: now(),
    };
  }

  function tierModel(agentId: AgentId, tier: Tier): string | null {
    try {
      return registry.tiers(agentId)?.[tier] ?? null;
    } catch {
      return null;
    }
  }

  function labelOf(agentId: AgentId, model: string): string {
    try {
      return registry.info(agentId).models.find((item) => item.id === model)?.label ?? model;
    } catch {
      return model;
    }
  }

  /**
   * The router's answer as the app shows it. An agent that lists no models runs its tier pick, as before M6b (fakes
   * and agents whose check failed), and a move says where from.
   */
  function finish(result: RouteInfo, work: Work): RouteInfo {
    let out = result;
    if (out.model === null && !out.pinned) {
      const model = tierModel(out.agentId, work.tier ?? 'standard');
      if (model) out = { ...out, model, modelLabel: labelOf(out.agentId, model) };
    }
    if (out.movedFrom) out = { ...out, reason: movedReason(nameOf(out.movedFrom), out.reason) };
    // Why this kind of work (M6b): a step's reason said only which agent, never why it counted as writing.
    const why = out.pinned ? null : roleReason(work, work.suite ?? null);
    if (why) out = { ...out, reason: `${out.reason}; ${why}` };
    return out;
  }

  /** Today's answer on a fixed agent, for when the live state can't be read. */
  function fallback(agentId: AgentId, work: Work): RouteInfo {
    const model = work.model ?? tierModel(agentId, work.tier ?? 'standard');
    const reason = !work.wanted ? 'your default agent' : work.wantedBy === 'suite' ? "this suite's agent" : 'the agent you chose';
    const role = work.role ?? roleOf(work, work.suite ?? null);
    const name = nameOf(agentId);
    const modelLabel = model ? labelOf(agentId, model) : `${name}${agentWords(name).s} default model`;
    return { agentId, model, modelLabel, effort: work.model ? (work.effort ?? null) : null, role, reason, movedFrom: null, pinned: !!work.model };
  }

  function on(agentId: AgentId, work: Work): RouteInfo {
    try {
      const state = live();
      const listed = state.agents.find((agent) => agent.id === agentId);
      const agent: RouteAgent = listed ? { ...listed, signedIn: true } : { id: agentId, name: nameOf(agentId), signedIn: true, models: [], tiers: null };
      const base = request(work, work.suite ?? null, state);
      const pin = pinFor(work, base.role, work.suite ?? null, agentId);
      const result = route({ ...base, pin, agents: [agent], preferred: agentId, movable: false });
      return 'error' in result ? fallback(agentId, work) : finish(result, work);
    } catch {
      return fallback(agentId, work);
    }
  }

  async function pick(work: Work): Promise<RouteInfo> {
    await registry.list();
    const preferred = work.wanted ?? registry.defaultAgent();
    if (!preferred) throw new Error(`No agent is ready${work.kind === 'import' ? ' to import' : ''}. Sign in to one or connect a model provider on the Agents page.`);
    // An agent not found yet is looked for again, as before M6b.
    if (!registry.detection(preferred)) await registry.rescan(preferred).catch(() => null);
    const result = route(request(work, await suiteFor(work), live()));
    if ('error' in result) throw new Error(result.error);
    await detectionOf(registry, result.agentId);
    if (registry.info(result.agentId).auth.state === 'signedOut') {
      const name = nameOf(result.agentId);
      throw new Error(`${name} ${agentWords(name).isnt} signed in.`);
    }
    return finish(result, work);
  }

  async function session<T>(work: Work, used: RouteInfo, run: (route: RouteInfo) => Promise<T>, failureOf?: (result: T) => string | null | undefined): Promise<T> {
    if (!failureOf) return run(used);
    const startedAt = now();
    let result: T | undefined;
    let thrown: unknown = null;
    try {
      result = await run(used);
    } catch (error) {
      thrown = error ?? new Error('The session failed.');
    }
    const failure = thrown ? (thrown as Error).message : failureOf(result as T);
    const done = (): T => {
      if (thrown) throw thrown;
      return result as T;
    };
    // A usage limit: the failure says so, or the session's agent hit its limit while it ran (the registry's watcher saw
    // the turn end on it, and the job failed in its own words, as a rules session does).
    const limited =
      !!parseUsageLimit(failure) || (!!failure && registry.limits.errors().some((item) => item.agentId === used.agentId && item.at >= startedAt));
    if (!limited || used.pinned || !MOVABLE[work.kind]) return done();
    registry.limits.noteError(used.agentId, failure);
    const next = await pick(work).catch(() => null);
    if (!next || next.agentId === used.agentId) return done();
    const limit = live().limited.find((item) => item.agentId === used.agentId);
    const from = nameOf(used.agentId);
    return run({ ...next, movedFrom: used.agentId, reason: movedReason(from, limit?.reason ?? `${from} hit ${agentWords(from).its} usage limit`) });
  }

  async function checkPick(pick: ModelPick): Promise<ModelPick> {
    registry.adapter(pick.agentId);
    const agent = (await registry.list()).find((item) => item.id === pick.agentId);
    // A model the agent doesn't list (not checked yet, or gone) is kept as given: routing resolves it when work runs.
    const resolved = agent ? resolveModel(agent.models, pick.model) : null;
    if (!resolved) return pick;
    const { model } = resolved;
    // An id saved with its level before M6f (`gpt-6-luna@low`) is kept as the model and that level.
    const effort = pick.effort ?? resolved.effort;
    if (effort && !model.efforts?.includes(effort)) {
      throw new Error(
        model.efforts?.length
          ? `${model.label} has no "${effort}" thinking. Choose ${model.efforts.join(', ')} or Automatic.`
          : `${model.label} has no thinking levels to choose: leave it on Automatic.`,
      );
    }
    return { agentId: pick.agentId, model: model.id, ...(effort ? { effort } : {}) };
  }

  // ---- The 80% suggestions, Moves and what `models.get` shows ------------------------------------------------------

  /** When each suggestion was first seen, so `since` stays put while it waits. */
  const firstSeen = new Map<string, number>();

  function nudges(state: Live): RouteNudge[] {
    const found = nudgesFor({ agents: state.agents, usage: state.usage, now: now(), moves: state.moves, dismissed: own().dismissed ?? [], limited: state.limited });
    return found.map((nudge) => {
      if (!firstSeen.has(nudge.id)) firstSeen.set(nudge.id, nudge.since);
      return { ...nudge, since: firstSeen.get(nudge.id) ?? nudge.since };
    });
  }

  /**
   * Each role's automatic pick on the default agent, at Automatic's level (the model providers' leave out pay-per-token
   * models while paid fallback is off).
   */
  function autoFor(role: Role, state: Live): RouteInfo | null {
    const agentId = registry.defaultAgent();
    const agent = state.agents.find((item) => item.id === agentId);
    if (!agent) return null;
    // The Used provider's slot for the role's strength, else the automatic pick among the agent's models.
    const slotted = agent.slots?.[SLOT_OF[ROLE_TARGET[role]]];
    const models = agent.id === 'opencode' && !state.paid.on ? agent.models.filter(unmetered) : agent.models;
    const chosen =
      agent.models.find((model) => model.id === slotted) ?? models.find((model) => model.id === roleDefaults(models, undefined, agent.tiers)[role]) ?? null;
    const base: RouteInfo = {
      agentId: agent.id,
      model: chosen?.id ?? null,
      modelLabel: chosen?.label ?? `${agent.name}${agentWords(agent.name).s} default model`,
      effort: autoEffort(chosen, targetStrength(role, 1)),
      role,
      reason: 'your default agent',
      movedFrom: null,
      pinned: false,
    };
    return chosen ? base : finish(base, { kind: 'step', tier: null });
  }

  function state(): ModelsState {
    const current = live();
    return {
      roles: Role.options.map((role) => ({ role, auto: autoFor(role, current), pick: own().picks?.[role] ?? null })),
      paidFallback: current.paid,
      nudges: nudges(current),
      moves: current.moves,
      limited: current.limited,
    };
  }

  /** `models.changed` only when what the app shows changed: the suggestions, the Moves or the limited agents. */
  let shown = '';
  function check(): void {
    const current = live();
    const next = JSON.stringify([nudges(current).map((nudge) => nudge.id), current.moves, current.limited.map((item) => [item.agentId, item.until])]);
    if (next === shown) return;
    shown = next;
    emit({ name: 'models.changed', payload: {} });
  }
  const changed = () => {
    shown = '';
    check();
  };
  // A fake registry (some tests) has no change feed.
  registry.limits.onChange?.(() => {
    try {
      check();
    } catch (error) {
      console.error('[orchestrator] Checking the model suggestions failed:', error);
    }
  });

  const update = (change: (current: RoutingSettings) => RoutingSettings) =>
    settings.update((current) => ({ ...current, routing: change(current.routing ?? {}) }));

  // ---- Preview -----------------------------------------------------------------------------------------------------

  async function preview(suiteId: string, workflow?: string): Promise<ModelPreviewItem[]> {
    const entry = suiteEntry(dataDir, suiteId);
    if (!entry) throw new Error('That suite is no longer in the app.');
    const loaded = await loadSuite(entry.folder);
    if (!loaded.ok) throw new Error(`This suite can't load: ${problemText(loaded.problems)}`);
    const suite = loaded.suite;
    const workflows = workflow ? suite.workflows.filter((item) => item.id === workflow) : suite.workflows;
    if (workflow && workflows.length === 0) throw new Error(`This suite has no workflow "${workflow}".`);
    const pins = readPins(dataDir, suiteId);
    const options = { suite, suiteId, agentId: entry.settings.agentId, mode: entry.settings.mode };
    const routeOf = (work: Work) => pick(work).catch(() => null);
    const describe = (agent: string) => suite.agents.find((item) => item.name === agent)?.description ?? agent;

    // The orchestrator first: the named workflow's, else the default run's (or the first workflow when there's no SOP).
    const flow = workflows.find((item) => item.id === DEFAULT_WORKFLOW) ?? workflows[0];
    const items: ModelPreviewItem[] = [];
    if (flow) {
      const base = { ...options, title: flow.title, instruction: flow.instructions ?? SOP_INSTRUCTION, tier: flow.tier };
      const work = flow.agents.length > 0 ? orchestratorWork({ ...base, workflow: flow }) : taskWork(base);
      items.push({ target: ORCHESTRATOR_TARGET, title: 'Orchestrator', route: await routeOf(work), pick: pinOf(pins, ORCHESTRATOR_TARGET) });
    }
    const agents = new Set<string>();
    for (const flow of workflows) for (const agent of flow.agents) agents.add(agent);
    // Every subagent, wherever it runs, when no workflow is named (the editor's picker); the workflow's otherwise.
    if (!workflow) for (const agent of suite.agents) agents.add(agent.name);
    for (const agent of agents) {
      const target: ModelTarget = { kind: 'agent', agent };
      items.push({ target, title: describe(agent), route: await routeOf(subagentWork({ ...options, agent })), pick: pinOf(pins, target) });
    }
    return items;
  }

  return {
    pick,
    on,
    session,
    checkPick,
    handlers: {
      async 'models.get'(): Promise<ModelsState> {
        await registry.list();
        return state();
      },
      async 'models.set'({ role, pick: given }): Promise<ModelsState> {
        const chosen = given ? await checkPick(given) : null;
        await update((current) => {
          const picks = { ...current.picks };
          if (chosen) picks[role] = chosen;
          else delete picks[role];
          return { ...current, picks };
        });
        changed();
        return state();
      },
      async 'models.setPaidFallback'({ on: paidOn, capUsd }): Promise<ModelsState> {
        await update((current) => ({ ...current, paid: { on: paidOn, capUsd } }));
        changed();
        return state();
      },
      async 'models.move'({ agentId, accept }): Promise<ModelsState> {
        await registry.list();
        const waiting = nudges(live()).filter((nudge) => nudge.agentId === agentId);
        const name = nameOf(agentId);
        const words = agentWords(name);
        const at = now();
        // Stop on an active Move (Settings → Models): a moved agent has no nudge, so "not now" ends its Move. Its
        // windows' nudges are answered too, so work comes back without being asked again until they reset.
        if (!accept && waiting.length === 0 && live().moves.some((move) => move.from === agentId)) {
          await update((routing) => ({ ...routing, moves: (routing.moves ?? []).filter((move) => move.from !== agentId) }));
          const again = nudges(live()).filter((nudge) => nudge.agentId === agentId).map((nudge) => nudge.id);
          if (again.length) await update((routing) => ({ ...routing, dismissed: [...new Set([...(routing.dismissed ?? []), ...again])] }));
          changed();
          return state();
        }
        if (waiting.length === 0) throw new Error(`${name} ${words.isnt} near a limit now, so there's nothing to move.`);
        if (accept) {
          const to = waiting.find((nudge) => nudge.to)?.to;
          if (!to) throw new Error(`No other signed-in agent can take ${name}${words.s} work now.`);
          const until = waiting.some((nudge) => nudge.resetsAt === null) ? null : Math.max(...waiting.map((nudge) => nudge.resetsAt ?? 0));
          await update((current) => ({
            ...current,
            moves: [...(current.moves ?? []).filter((move) => move.from !== agentId && (move.until === null || move.until > at)), { from: agentId, to, until, acceptedAt: at }],
          }));
        } else {
          // A suggestion's id ends with its window's reset: ids whose reset has passed are dropped.
          const current = (id: string) => {
            const reset = Number(id.slice(id.lastIndexOf(':') + 1));
            return !Number.isFinite(reset) || reset > at;
          };
          await update((routing) => ({ ...routing, dismissed: [...new Set([...(routing.dismissed ?? []).filter(current), ...waiting.map((nudge) => nudge.id)])] }));
        }
        changed();
        return state();
      },
      'models.preview': ({ suiteId, workflow }) => preview(suiteId, workflow),
      async 'suites.setModelPin'({ suiteId, target, pick: given }): Promise<ModelPreviewItem[]> {
        const entry = suiteEntry(dataDir, suiteId);
        if (!entry) throw new Error('That suite is no longer in the app.');
        const chosen = given ? await checkPick(given) : null;
        const loaded = await loadSuite(entry.folder);
        if (target.kind === 'agent' && loaded.ok && !loaded.suite.agents.some((agent) => agent.name === target.agent)) throw new Error(`There is no agents/${target.agent}.md.`);
        savePin(dataDir, suiteId, target, chosen);
        changed();
        return preview(suiteId);
      },
    },
  };
}
