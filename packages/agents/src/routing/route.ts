import {
  AGENT_NAMES,
  type AgentId,
  type LimitedAgent,
  type ModelInfo,
  type ModelPick,
  type ModelSlot,
  type PaidFallback,
  type Role,
  type RouteInfo,
  type RouteMove,
  type RouteNudge,
  type SlotModels,
  type Tier,
  type Tiers,
  type UsageWindow,
} from '@halfdesk/types';
import { automatic, billingOf, effortFor, keysAllowed, pickHinted, pickModel, resolveModel, strengthOf, unmetered } from './pick';
import { ROLE_TARGET, ROLE_WORDS } from './roles';
import { clampStrength, type Strength } from './strength';
import { NUDGE_PERCENT, agentWords, exhausted, usedPercent, windowKind, windowWords, windowsFor, type UsageByAgent } from './usage';

/** One agent as routing sees it: its models carry strength, family, price and billing from its adapter. */
export interface RouteAgent {
  id: AgentId;
  name: string;
  signedIn: boolean;
  models: ModelInfo[];
  /** The agent's tier mapping (the adapter's, or the user's `agents.setTiers`): among equally fitting models, its pick for that strength wins. */
  tiers?: Tiers | null;
  /**
   * The model providers' slots (a provider's Use dialog): work of a slot runs its model, the same model in several if
   * so chosen, even one with no strength or paid per token, since the person chose it for this agent.
   */
  slots?: SlotModels | null;
}

export interface RouteRequest {
  /** Declared, else inferred by the caller. */
  role: Role;
  /** The tier hint as a minimum: fast 1, standard 2, strong 3. */
  floor: 1 | 2 | 3;
  /** A ceiling on the model (suggestion jobs: 2). */
  cap?: 1 | 2 | 3;
  /** A suite's `model:` hint: used when the chosen agent offers it, else the nearest of its family and strength. */
  modelHint?: string | null;
  /** The work's own slot (chats); absent: the slot of its target strength. */
  slot?: ModelSlot;
  /** The most specific pick of the user's, resolved by the caller. It wins over everything. */
  pin?: (ModelPick & { by: 'step' | 'suite' | 'global' | 'request' }) | null;
  /** The suite's agent setting, else the default agent. */
  preferred: AgentId | null;
  /** Who set `preferred`, for the reason: your default agent (when unset), this suite's agent, or the agent you chose. */
  preferredBy?: 'default' | 'suite' | 'request';
  movable: boolean;
  /**
   * Features the work needs. `hooks`: only Claude Code and Codex run them. `autoMode`: Claude Code's auto mode, which
   * only some of its models support; `autoModeModels` lists them (absent: no filter). Other agents aren't affected.
   */
  needs?: { hooks?: boolean; autoMode?: boolean; autoModeModels?: string[] };
  agents: RouteAgent[];
  usage: UsageByAgent;
  limited: LimitedAgent[];
  moves: RouteMove[];
  paid: PaidFallback;
  now: number;
}

export type RouteResult = RouteInfo | { error: string };

type Billing = 'plan' | 'free' | 'key';

/** What every pick needs to know, besides the agent. */
interface Pool {
  agents: RouteAgent[];
  usage: UsageByAgent;
  limited: LimitedAgent[];
  now: number;
  target: Strength;
  floor: Strength;
  cap?: Strength;
  hint?: string | null;
  slot?: ModelSlot;
  needs?: RouteRequest['needs'];
  paidOk: boolean;
}

/** The slot that names each strength. */
export const SLOT_OF: Readonly<Record<Strength, Tier>> = { 1: 'fast', 2: 'standard', 3: 'strong' };

/** The model id this agent's slots give the work: its own slot's (a chat's), else its target strength's. */
function slotId(pool: Pick<Pool, 'slot' | 'target'>, agent: RouteAgent): string | null {
  return (pool.slot && agent.slots?.[pool.slot]) || agent.slots?.[SLOT_OF[pool.target]] || null;
}

/** Every model the agent's slots name: automatic picks may use them, and on the agent chosen, whatever they cost. */
const slotted = (agent: RouteAgent): Set<string> => new Set(Object.values(agent.slots ?? {}));

const active = (until: number | null, now: number) => until === null || until > now;

const PREFERRED_REASON = { default: 'your default agent', suite: "this suite's agent", request: 'the agent you chose' } as const;

function pinReason(by: NonNullable<RouteRequest['pin']>['by'], role: Role): string {
  if (by === 'step') return 'the model you pinned here';
  if (by === 'suite') return 'your pick for this suite';
  if (by === 'global') return `your pick for ${ROLE_WORDS[role]}`;
  return 'the model you chose';
}

/** The strength work aims for: its role's target, raised to the floor, then held under the cap. */
export function targetStrength(role: Role, floor: number, cap?: number): Strength {
  const raised = Math.max(ROLE_TARGET[role], floor);
  return clampStrength(cap ? Math.min(raised, cap) : raised);
}

function limitOf(pool: Pool, agentId: AgentId): LimitedAgent | null {
  return pool.limited.find((item) => item.agentId === agentId && active(item.until, pool.now)) ?? null;
}

function capabilityProblem(agent: RouteAgent, needs: RouteRequest['needs']): string | null {
  const words = agentWords(agent.name);
  if (needs?.hooks && agent.id !== 'claude' && agent.id !== 'codex') return `${agent.name} ${words.doesnt} run hooks`;
  if (needs?.autoMode && agent.id === 'claude' && needs.autoModeModels && agent.models.length) {
    const auto = new Set(needs.autoModeModels);
    if (!agent.models.some((model) => auto.has(model.id))) return `${agent.name} ${words.has} no model with auto mode`;
  }
  return null;
}

/** True when a window at 100% limits this model (Antigravity's group windows limit only their models). */
const blocked = (pool: Pool, agentId: AgentId, model: ModelInfo) => windowsFor(pool.usage[agentId], model.id).some((window) => exhausted(window, pool.now));

/**
 * An agent's models that work may run on (never a pay-per-token model with no known price, which nothing could hold
 * under a cap, nor a local or custom provider's model the user gave no strength: `automatic`):
 * - `own`: the agent the user chose (the suite's or the default): its free and plan models; its pay-per-token ones
 *   too when paid fallback is on and under its cap, or when it has no free or plan model at all (Codex on an API key).
 *   A mixed agent (OpenCode with OpenRouter beside Copilot) never uses its keys with paid fallback off, even when a
 *   key model would fit better. The pick still prefers free and plan models when they fit equally;
 * - `moving`: an agent the work moves onto (a Move, a fallback, another agent): free and plan models, and
 *   pay-per-token ones only when paid fallback is on and under its cap and nothing else is left;
 * - a billing kind: only those (the fallback's stages).
 */
function modelsOf(pool: Pool, agent: RouteAgent, which: Billing | 'own' | 'moving', { windows = true } = {}): ModelInfo[] {
  const auto = pool.needs?.autoMode && agent.id === 'claude' && pool.needs.autoModeModels ? new Set(pool.needs.autoModeModels) : null;
  const chosen = slotted(agent);
  const usable = agent.models.filter(
    (model) => (automatic(model) || chosen.has(model.id)) && (!auto || auto.has(model.id)) && (!windows || !blocked(pool, agent.id, model)),
  );
  if (which === 'own') return keysAllowed(agent.models, pool.paidOk) ? usable : usable.filter((model) => unmetered(model) || chosen.has(model.id));
  if (which !== 'moving') return usable.filter((model) => billingOf(model) === which);
  const unpaid = usable.filter(unmetered);
  return unpaid.length || !pool.paidOk ? unpaid : usable;
}

function choose(pool: Pool, agent: RouteAgent, models: ModelInfo[]): ModelInfo | null {
  const known = pool.agents.flatMap((item) => item.models);
  const { target, floor, cap } = pool;
  const hinted = pool.hint ? pickHinted(models, { hint: pool.hint, target, floor, cap, known, tiers: agent.tiers }) : null;
  const id = slotId(pool, agent);
  const slot = id ? (models.find((model) => model.id === id) ?? null) : null;
  return hinted ?? slot ?? pickModel(models, target, cap, agent.tiers);
}

const canTake = (pool: Pool, agent: RouteAgent) => agent.signedIn && !capabilityProblem(agent, pool.needs) && !limitOf(pool, agent.id);

/**
 * The best agent other than `exclude`: plan models first, then free ones, then pay-per-token ones only when paid
 * fallback is on and under its cap. Within each, by fit (the pick's strength against the target, below it worst), then
 * headroom (an agent at 80% or more of a window comes after the rest; agents with no reading count as having room),
 * then the agents' order. Agents with no listed models can't be judged and are skipped.
 */
function bestOther(pool: Pool, exclude: AgentId | null): { agent: RouteAgent; model: ModelInfo } | null {
  const stages: Billing[] = pool.paidOk ? ['plan', 'free', 'key'] : ['plan', 'free'];
  for (const stage of stages) {
    const options = pool.agents.flatMap((agent, index) => {
      if (agent.id === exclude || !canTake(pool, agent)) return [];
      const model = choose(pool, agent, modelsOf(pool, agent, stage));
      if (!model) return [];
      const strength = strengthOf(model);
      const fit = strength >= pool.target ? strength - pool.target : 10 + pool.target - strength;
      const near = (usedPercent(pool.usage[agent.id], model.id) ?? 0) >= NUDGE_PERCENT ? 1 : 0;
      return [{ agent, model, index, fit, near }];
    });
    options.sort((a, b) => a.fit - b.fit || a.near - b.near || a.index - b.index);
    if (options[0]) return options[0];
  }
  return null;
}

/** " (weekly 96%)": the agent's most-used window, for "moved from …". */
function usageNote(windows: UsageWindow[] | null | undefined): string {
  const top = [...(windows ?? [])].sort((a, b) => b.usedPercent - a.usedPercent)[0];
  if (!top) return '';
  const kind = windowKind(top);
  const word = kind === 'weekly' ? 'weekly' : kind === 'fiveHour' ? '5-hour' : windowWords(top).replace(/ window.*$/, '');
  return ` (${word} ${Math.round(top.usedPercent)}%)`;
}

/** Why the chosen agent has no model for this work: its windows are used up, or it lists only unpriced pay-per-token ones. */
function whyNoModel(pool: Pool, agent: RouteAgent): string {
  const window = (pool.usage[agent.id] ?? []).find((item) => exhausted(item, pool.now));
  const words = agentWords(agent.name);
  return window ? `${agent.name}${words.s} ${windowWords(window)} is used up` : `${agent.name} ${words.has} no model ${words.it} can pick for this work`;
}

/** The route to a model the router chose: it thinks at Automatic's level for the work's target strength. */
function info(role: Role, target: Strength, agent: RouteAgent, model: ModelInfo | null, reason: string, movedFrom: AgentId | null): RouteInfo {
  return {
    agentId: agent.id,
    model: model?.id ?? null,
    modelLabel: model?.label ?? `${agent.name}${agentWords(agent.name).s} default model`,
    effort: effortFor(model, target),
    role,
    reason,
    movedFrom,
    pinned: false,
  };
}

/**
 * The route to the user's pick: its level when the model offers it, else Automatic's. An id saved before M6f
 * (`gpt-6-luna@low`) runs as the model it names, at that level unless the pick names another.
 */
function routePin(req: RouteRequest, pin: NonNullable<RouteRequest['pin']>): RouteResult {
  const agent = req.agents.find((item) => item.id === pin.agentId);
  const where = pin.by === 'step' ? 'the model you pinned here' : pin.by === 'request' ? 'the model you chose' : 'your pick';
  const name = agent?.name ?? AGENT_NAMES[pin.agentId];
  if (!agent) return { error: `${name} ${agentWords(name).isnt} installed, and ${where} runs there.` };
  if (!agent.signedIn) return { error: `${name} ${agentWords(name).isnt} signed in, and ${where} runs there.` };
  const resolved = resolveModel(agent.models, pin.model);
  return {
    agentId: agent.id,
    model: resolved?.model.id ?? pin.model,
    modelLabel: resolved?.model.label ?? pin.model,
    effort: effortFor(resolved?.model, targetStrength(req.role, req.floor, req.cap), pin.effort ?? resolved?.effort),
    role: req.role,
    reason: pinReason(pin.by, req.role),
    movedFrom: null,
    pinned: true,
  };
}

/**
 * Where a piece of work runs, and why (M6b "Smart model choosing"):
 * 1. **A pin** (the user's pick) wins: never moved, even to leave a limited agent (the caller holds or fails, as M6 does).
 * 2. **The preferred agent** (the suite's, else the default), if it's signed in and can do the work (hooks: Claude
 *    Code and Codex; auto mode: Claude's models that support it). If not, movable work and work it can't run at all
 *    go to the best other agent; unmovable work it can't reach is an error.
 * 3. **A Move** you accepted sends movable work from that agent to the Move's agent until the window resets.
 * 4. **A limited agent** (a window at 100%, a usage-limit error) sends movable work to the best other agent: other
 *    plans first, then free models, then pay-per-token ones if paid fallback allows. Pinned or unmovable work stays.
 * 5. **The model:** the hint when offered, else the closest strength at or above the target (role, floor, cap); among
 *    equals, free and plan models first, then the agent's tier pick for that strength, then the cheapest. Paid fallback
 *    governs only moves: on the agent the user chose, pay-per-token models are fine; work moving onto another agent
 *    lands on one only when paid fallback is on and under its cap. Windows at 100% skip only the models they limit.
 * 6. **Thinking (M6f):** the pick's level when the model offers it, else Automatic's for the target (`autoEffort`).
 */
export function route(req: RouteRequest): RouteResult {
  if (req.pin) return routePin(req, req.pin);
  const pool: Pool = {
    agents: req.agents,
    usage: req.usage,
    limited: req.limited,
    now: req.now,
    target: targetStrength(req.role, req.floor, req.cap),
    floor: req.floor,
    cap: req.cap,
    hint: req.modelHint,
    ...(req.slot ? { slot: req.slot } : {}),
    needs: req.needs,
    paidOk: req.paid.on && req.paid.spentUsd < req.paid.capUsd,
  };
  const elsewhere = (reason: string, from: AgentId | null, failure: string): RouteResult => {
    const other = bestOther(pool, from);
    return other ? info(req.role, pool.target, other.agent, other.model, reason, from) : { error: failure };
  };

  const preferred = req.preferred ? (req.agents.find((agent) => agent.id === req.preferred) ?? null) : null;
  if (!req.preferred) return elsewhere('the best fit, with no default agent set', null, 'No signed-in agent can take this work.');
  const capability = preferred ? capabilityProblem(preferred, req.needs) : null;
  const name = preferred?.name ?? AGENT_NAMES[req.preferred];
  const missing = !preferred ? `${name} ${agentWords(name).isnt} installed` : !preferred.signedIn ? `${name} ${agentWords(name).isnt} signed in` : null;
  if (!preferred || missing || capability) {
    const problem = (capability ?? missing)!;
    if (!req.movable && !capability) return { error: `${problem}.` };
    return elsewhere(problem, req.preferred, `${problem}, and no other signed-in agent can take this work.`);
  }

  if (req.movable) {
    const move = req.moves.find((item) => item.from === preferred.id && active(item.until, req.now));
    if (move) {
      const reason = `moved from ${preferred.name}${usageNote(req.usage[preferred.id])}`;
      const to = req.agents.find((agent) => agent.id === move.to);
      const model = to && canTake(pool, to) ? choose(pool, to, modelsOf(pool, to, 'moving')) : null;
      if (to && model) return info(req.role, pool.target, to, model, reason, preferred.id);
      const other = bestOther(pool, preferred.id);
      if (other) return info(req.role, pool.target, other.agent, other.model, reason, preferred.id);
    }
  }

  const reason = PREFERRED_REASON[req.preferredBy ?? 'default'];
  const limit = limitOf(pool, preferred.id);
  // An agent that listed no models runs its own default (as before M6b), unless it's limited and the work can move.
  const pick = preferred.models.length ? choose(pool, preferred, modelsOf(pool, preferred, 'own')) : null;
  if (req.movable && (limit || (preferred.models.length && !pick))) {
    const why = limit?.reason ?? whyNoModel(pool, preferred);
    const other = bestOther(pool, preferred.id);
    if (other) return info(req.role, pool.target, other.agent, other.model, why, preferred.id);
  }
  if (pick || !preferred.models.length) return info(req.role, pool.target, preferred, pick, reason, null);
  // Nothing usable here: unmovable work, or nowhere else to go. Its windows don't stop it: the caller holds or fails on
  // the limit.
  const stay = choose(pool, preferred, modelsOf(pool, preferred, 'own', { windows: false }));
  return stay ? info(req.role, pool.target, preferred, stay, reason, null) : { error: `${whyNoModel(pool, preferred)}.` };
}

export interface NudgeInput {
  agents: RouteAgent[];
  usage: UsageByAgent;
  now: number;
  moves: RouteMove[];
  /** Nudges answered "Not now", by id (`<agentId>:<window>:<resetsAt>`). */
  dismissed: Iterable<string>;
  limited?: LimitedAgent[];
}

/**
 * The 80% suggestions: one per agent per 5-hour or weekly window at 80% or more (and under 100%, where fallback takes
 * over), unless a Move from that agent is active or you answered that window "Not now". `to` is the best other agent
 * for general work (plans, then free models; never pay-per-token), or null.
 */
export function nudgesFor({ agents, usage, now, moves, dismissed, limited = [] }: NudgeInput): RouteNudge[] {
  const skip = new Set(dismissed);
  const pool: Pool = { agents, usage, limited, now, target: ROLE_TARGET.general, floor: 1, paidOk: false };
  const nudges = new Map<string, RouteNudge>();
  for (const agent of agents) {
    if (!agent.signedIn || moves.some((move) => move.from === agent.id && active(move.until, now))) continue;
    for (const window of usage[agent.id] ?? []) {
      const kind = windowKind(window);
      if (kind === 'other' || window.usedPercent < NUDGE_PERCENT || window.usedPercent >= 100) continue;
      if (window.resetsAt !== null && window.resetsAt <= now) continue;
      const id = `${agent.id}:${kind}:${window.resetsAt}`;
      const known = nudges.get(id);
      if (skip.has(id) || (known && known.usedPercent >= window.usedPercent)) continue;
      nudges.set(id, {
        id,
        agentId: agent.id,
        window: kind,
        windowLabel: windowWords(window),
        usedPercent: window.usedPercent,
        resetsAt: window.resetsAt,
        to: bestOther(pool, agent.id)?.agent.id ?? null,
        since: now,
      });
    }
  }
  return [...nudges.values()];
}
