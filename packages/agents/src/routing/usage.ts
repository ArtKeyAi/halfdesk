import { AGENT_NAMES, type AgentId, type LimitedAgent, type UsageWindow, type UsageWindowKind } from '@halfdesk/types';
import { parseUsageLimit } from '../limits';

/** Plan windows per agent, as routing reads them. */
export type UsageByAgent = Partial<Record<AgentId, UsageWindow[] | null | undefined>>;

/**
 * Words that agree with an agent's name (`AGENT_NAMES`) in a reason: "OpenAI subscription isn't signed in", "Model
 * providers aren't signed in".
 */
export function agentWords(name: string) {
  const many = name === AGENT_NAMES.opencode;
  return {
    is: many ? 'are' : 'is',
    isnt: many ? "aren't" : "isn't",
    doesnt: many ? "don't" : "doesn't",
    has: many ? 'have' : 'has',
    it: many ? 'they' : 'it',
    its: many ? 'their' : 'its',
    /** The possessive ending: "OpenAI subscription's", "Model providers'". */
    s: many ? "'" : "'s",
  };
}

/** A usage-limit failure stops an agent for this long when it gives no reset time. */
export const LIMIT_WITHOUT_RESET_MS = 15 * 60_000;

/** At this share of a 5-hour or weekly window, Halfdesk suggests moving movable work. */
export const NUDGE_PERCENT = 80;

/** A window's kind. Readings from before M6b have none: Claude's ids and the labels still tell. */
export function windowKind(window: Pick<UsageWindow, 'id' | 'label' | 'kind'>): UsageWindowKind {
  if (window.kind) return window.kind;
  if (/five_hour|\b5h\b|5-hour/i.test(`${window.id} ${window.label}`)) return 'fiveHour';
  if (/seven_day|weekly/i.test(`${window.id} ${window.label}`)) return 'weekly';
  return 'other';
}

/** A window in words: "weekly window", "5-hour window", "30-day window"; a model group's adds its name. */
export function windowWords(window: UsageWindow): string {
  const kind = windowKind(window);
  const group = window.models && window.label.includes(':') ? ` (${window.label.slice(0, window.label.indexOf(':')).trim()})` : '';
  const base = kind === 'fiveHour' ? '5-hour' : kind === 'weekly' ? 'weekly' : window.label.replace(/\s*limit$/i, '').toLowerCase();
  return `${base} window${group}`;
}

/** The windows that limit a model: a window with `models` limits only those ids. A null model (the agent's default) meets all. */
export function windowsFor(usage: UsageWindow[] | null | undefined, modelId: string | null): UsageWindow[] {
  return (usage ?? []).filter((window) => !window.models || modelId === null || window.models.includes(modelId));
}

/** The highest share used of the windows that limit a model, or null with no reading. */
export function usedPercent(usage: UsageWindow[] | null | undefined, modelId: string | null): number | null {
  const windows = windowsFor(usage, modelId);
  return windows.length ? Math.max(...windows.map((window) => window.usedPercent)) : null;
}

/** True while a window is used up: 100% with its reset ahead (or no reset given). */
export function exhausted(window: UsageWindow, now: number): boolean {
  return window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now);
}

/** A usage-limit failure a session reported (its `turnEnd` or `error` text), and when. */
export interface UsageError {
  agentId: AgentId;
  error: string | null | undefined;
  at: number;
}

const later = (a: number | null, b: number | null) => (a === null || b === null ? null : Math.max(a, b));

/**
 * The agents that can't take work now, each until its reset:
 * - a window at 100% with its reset ahead (no reset given: until a new reading);
 * - a model group's windows (Antigravity's) only when every group of that agent is used up, since one group's limit
 *   leaves the others' models usable (routing skips just those models);
 * - a usage-limit error (the `[usage_limit resets=…]` marker) until its reset, or 15 minutes without one.
 */
export function limitedAgents({ usage, errors = [], now }: { usage: UsageByAgent; errors?: UsageError[]; now: number }): LimitedAgent[] {
  const found = new Map<AgentId, LimitedAgent>();
  const add = (entry: LimitedAgent) => {
    const known = found.get(entry.agentId);
    if (!known || later(known.until, entry.until) !== known.until) found.set(entry.agentId, entry);
  };

  for (const [agentId, windows] of Object.entries(usage) as Array<[AgentId, UsageWindow[] | null | undefined]>) {
    const name = AGENT_NAMES[agentId];
    const words = agentWords(name);
    const used = (windows ?? []).filter((window) => exhausted(window, now));
    for (const window of used.filter((item) => !item.models)) {
      add({ agentId, until: window.resetsAt, reason: `${name}${words.s} ${windowWords(window)} is used up` });
    }
    const groups = new Map<string, UsageWindow[]>();
    for (const window of windows ?? []) {
      if (!window.models) continue;
      const key = window.models.join('\n');
      groups.set(key, [...(groups.get(key) ?? []), window]);
    }
    const blocked = [...groups.values()].map((group) => group.filter((window) => exhausted(window, now)));
    if (blocked.length && blocked.every((group) => group.length)) {
      // Each group waits for its latest used-up window; the agent is free again when the first group is.
      const untils = blocked.map((group) => (group.some((window) => window.resetsAt === null) ? null : Math.max(...group.map((window) => window.resetsAt ?? 0))));
      const known = untils.filter((until): until is number => until !== null);
      add({ agentId, until: known.length ? Math.min(...known) : null, reason: `${name}${words.s} model groups are all used up` });
    }
  }

  for (const { agentId, error, at } of errors) {
    const limit = parseUsageLimit(error);
    if (!limit) continue;
    const until = limit.resetsAt ?? at + LIMIT_WITHOUT_RESET_MS;
    const name = AGENT_NAMES[agentId];
    if (until > now) add({ agentId, until, reason: `${name} hit ${agentWords(name).its} usage limit` });
  }
  return [...found.values()];
}
