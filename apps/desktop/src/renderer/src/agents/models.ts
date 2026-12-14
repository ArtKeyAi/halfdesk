import { AGENT_NAMES, type AgentId, type AgentInfo, type Effort, type ModelInfo, type ModelPick, type ModelsState, type SuiteSettings, type Role, type RouteInfo } from '@halfdesk/types';
import { providerName, providerOf } from '@/providers/names';

/**
 * How models read in the UI (M6b): the kinds of work, a route's one line, a model's price and context. Wording only:
 * every pick, route and reason comes from the API. Model names everywhere, never tier words.
 */

export const roleOrder: Role[] = ['code', 'writing', 'extraction', 'summary', 'general'];

export const roleInfo: Record<Role, { label: string; short: string; hint: string }> = {
  code: { label: 'UI code', short: 'UI code', hint: 'Create, dashboard changes and suggested updates.' },
  writing: { label: 'Writing and judgment', short: 'Writing', hint: 'Imports, tidying rules, and subagents that write or review.' },
  extraction: { label: 'Extraction and classification', short: 'Extraction', hint: 'Learning rules, and subagents that extract, tag or score.' },
  summary: { label: 'Quick summaries', short: 'Summaries', hint: 'Subagents that summarise, digest or recap.' },
  general: { label: 'General work', short: 'General', hint: 'Chats, orchestrators and anything else.' },
};

/** M6f: thinking levels in plain words. Others are capitalised ("thinking" becomes "Thinking"). */
const effortWords: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

/** "High", "Extra high". */
export function effortName(effort: Effort): string {
  const known = effortWords[effort];
  if (known) return known;
  const words = effort.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "high thinking", "no thinking": the level as it reads inside a model's line. */
export const thinkingPhrase = (effort: Effort) => (effort === 'none' ? 'no thinking' : `${effortName(effort).toLowerCase()} thinking`);

/**
 * Where a model runs, in words: its agent, or for a model of the model providers (agent `opencode`, which never shows
 * by name), its provider: "OpenRouter", "Ollama".
 */
export function placeName(agentId: AgentId, model?: { id?: string | null; label?: string | null; provider?: string } | null): string {
  if (agentId !== 'opencode') return AGENT_NAMES[agentId];
  const provider = providerOf(model);
  return provider ? providerName(provider) : AGENT_NAMES.opencode;
}

/** "Opus 5.5 on Claude Code", "GLM-5 on OpenRouter", "Opus 5.5, high thinking, on Claude Code". */
export const modelPhrase = (label: string, place: string, effort?: Effort | null) =>
  effort ? `${label}, ${thinkingPhrase(effort)}, on ${place}` : `${label} on ${place}`;

/** A route's model where it runs, with its thinking level when one was set or chosen. */
export const modelOn = (route: Pick<RouteInfo, 'modelLabel' | 'agentId'> & { model?: string | null; effort?: Effort | null }) =>
  modelPhrase(route.modelLabel, placeName(route.agentId, { id: route.model, label: route.modelLabel }), route.effort);

/**
 * A line with a model's label and agent (activity, changes): "GLM-5 on OpenRouter", else the agent's name. The model's
 * id, when recorded, names the provider it ran on: two providers may serve a model of the same name.
 */
export const labelOn = (agentId: AgentId, modelLabel: string | null | undefined, model?: string | null) =>
  modelLabel ? modelPhrase(modelLabel, placeName(agentId, { id: model ?? null, label: modelLabel })) : AGENT_NAMES[agentId];

/** A run step's or job's line: "Sonnet 5.5 on Claude Code · UI code · your default agent". */
export const routeLine = (route: RouteInfo) => `${modelOn(route)} · ${roleInfo[route.role].short} · ${route.reason}`;

/** An agent the user can pick models on: installed, reachable, signed in or connected, with models listed. */
export const canPickOn = (agent: AgentInfo) =>
  agent.installed && !agent.error && (agent.auth.state === 'signedIn' || agent.providers.length > 0) && agent.models.length > 0;

const usd = (value: number) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }).format(value);

/**
 * "Free", "Plan" (calls cost quota, not money), "$2 / $10 per M tokens", "Price unknown" (paid per token at a price
 * nobody listed, such as a custom endpoint's), or null when the catalog doesn't say.
 */
export function priceText(model: ModelInfo): string | null {
  if (model.free) return 'Free';
  // A plan's price is notional (its calls cost quota, M6b decision 13), so it must never read as pay-per-token.
  if (model.billing === 'plan') return 'Plan';
  if (model.price) return `${usd(model.price.inputPerM)} / ${usd(model.price.outputPerM)} per M tokens`;
  // No price: a model provider's model (a custom endpoint) or one on a key is paid per token, so it's no plan. An
  // agent's own model of unknown billing is most likely on its sign-in's plan.
  if (model.price === null) return model.provider || model.billing === 'key' ? 'Price unknown' : 'Plan';
  return null;
}

/** "1M context", "262K context". */
export function contextText(tokens: number | null | undefined): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(tokens % 1_000_000 < 50_000 ? 0 : 1))}M context`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K context`;
  return `${tokens} context`;
}

/** Price (or plan) and context, for a picker's option line. */
export const modelFacts = (model: ModelInfo) => [priceText(model), contextText(model.contextTokens)].filter(Boolean).join(' · ');

export const encodePick = (pick: ModelPick) => `${pick.agentId}:${pick.model}`;
export function decodePick(value: string): ModelPick | null {
  const at = value.indexOf(':');
  if (at < 1) return null;
  return { agentId: value.slice(0, at) as AgentId, model: value.slice(at + 1) };
}
export const samePick = (a: ModelPick | null | undefined, b: ModelPick | null | undefined) =>
  (a ?? null) === (b ?? null) ||
  (Boolean(a) && Boolean(b) && a!.agentId === b!.agentId && a!.model === b!.model && (a!.effort ?? null) === (b!.effort ?? null));

/** A pick's model in its agent's list, or null when the agent doesn't list it (or the lists haven't arrived). */
export const modelOf = (pick: ModelPick | null | undefined, agents: AgentInfo[] | null): ModelInfo | null =>
  (pick && agents?.find((agent) => agent.id === pick.agentId)?.models.find((m) => m.id === pick.model)) || null;

/** The same pick at another thinking level; null drops the level (Automatic). */
export const withEffort = (pick: ModelPick, effort: Effort | null): ModelPick => {
  const { effort: _old, ...rest } = pick;
  return effort ? { ...rest, effort } : rest;
};

/**
 * A pick in words: its model's name from the agent's list (or its id when the agent no longer lists it), where it runs
 * (`agent`: the agent, or the model's provider), and `text`, the whole phrase with its thinking level.
 */
export function pickName(pick: ModelPick, agents: AgentInfo[] | null): { model: string; agent: string; listed: boolean; text: string } {
  const model = modelOf(pick, agents);
  const label = model?.label ?? pick.model;
  const agent = placeName(pick.agentId, model ?? { id: pick.model });
  return { model: label, agent, listed: Boolean(model), text: modelPhrase(label, agent, pick.effort) };
}

/**
 * What a suite's work of one kind runs on, in the order your picks pin it: the suite's pick for the role, its
 * pick for all work, then your pick in Settings → Models. Without a pick it's Automatic, named by the app's own
 * automatic pick when it runs on that agent. Wording only: the orchestrator routes the work.
 */
export function roleModelText(
  role: Role,
  models: ModelsState | null,
  agents: AgentInfo[] | null,
  suite?: { models?: SuiteSettings['models']; agentId?: AgentId | null } | null,
): { text: string; short: string; pinned: boolean; phrase: string } {
  const own = suite?.models?.[role] ?? suite?.models?.all ?? null;
  const global = models?.roles.find((row) => row.role === role) ?? null;
  const pick = own ?? global?.pick ?? null;
  if (pick) {
    const name = pickName(pick, agents);
    return { text: name.text, short: name.model, pinned: true, phrase: name.text };
  }
  const auto = global?.auto ?? null;
  const agent = suite?.agentId ?? null;
  const kind = roleInfo[role].short.toLowerCase();
  if (agent && auto && agent !== (auto.movedFrom ?? auto.agentId)) {
    return { text: `Automatic on ${AGENT_NAMES[agent]}`, short: `on ${AGENT_NAMES[agent]}`, pinned: false, phrase: `${AGENT_NAMES[agent]}’s automatic pick for ${kind}` };
  }
  if (!auto) return { text: 'Automatic', short: '', pinned: false, phrase: `the automatic pick for ${kind}` };
  return { text: modelOn(auto), short: auto.modelLabel, pinned: false, phrase: modelOn(auto) };
}
