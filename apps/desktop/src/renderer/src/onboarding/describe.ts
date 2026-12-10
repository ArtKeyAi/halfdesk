import { AGENT_PROGRAMS, ConfigAgent, type RequirementFix, type RequirementItem, type RequirementKind } from '@halfdesk/types';
import { formatCount } from '@halfdesk/ui';

/** How Connect reads. Wording only: every state and fix comes from `suites.requirements`. */

/** Required and not there: the only rows that stop a run. */
export const isMissing = (item: RequirementItem) => item.required && item.state === 'missing';

/** Something to act on: a required row that's missing, or an optional one that isn't there. */
export const isOpen = (item: RequirementItem) => item.state === 'missing' || item.state === 'warning';

export const canSkip = (item: RequirementItem) => item.fixes.some((fix) => fix.action === 'skip');

export type Section = 'needed' | 'optional' | 'done';

/** The checklist's sections, in order: what stops a run, then what's optional, then what's met or skipped. */
export const sections: Array<{ id: Section; label: string }> = [
  { id: 'needed', label: 'Needed to run' },
  { id: 'optional', label: 'Optional' },
  { id: 'done', label: 'Done' },
];

const sectionOf = (item: RequirementItem): Section => (isMissing(item) ? 'needed' : isOpen(item) ? 'optional' : 'done');

/** Within a section, the plan's order: servers first, files last. */
const kindRank: Record<RequirementKind, number> = { mcp: 0, browser: 0, key: 1, setup: 2, tool: 3, file: 4, deps: 4 };

/** The small caption that says what kind of thing a row is, now that the sections don't. */
export const kindLabels: Record<RequirementKind, string> = {
  mcp: 'MCP server',
  key: 'Key',
  setup: 'Setup',
  tool: 'Tool',
  file: 'File',
  deps: 'Dependencies',
  browser: 'Browser',
};

/**
 * The rows in the checklist's order, each with its section. `placed` remembers the section a row got when it was first
 * seen, so a row met while the checklist is open changes in place, and moves to Done on the next visit. The one move
 * allowed is up: a row that starts stopping a run joins "Needed to run". Fills `placed` for rows it hasn't seen.
 */
export function orderRows(items: RequirementItem[], placed: Map<string, Section>): Array<{ item: RequirementItem; section: Section }> {
  for (const item of items) if (!placed.has(item.id) || isMissing(item)) placed.set(item.id, sectionOf(item));
  const rank = (item: RequirementItem) =>
    sections.findIndex((section) => section.id === placed.get(item.id)) * 10 + (kindRank[item.kind] ?? 9);
  return [...items].sort((a, b) => rank(a) - rank(b)).map((item) => ({ item, section: placed.get(item.id)! }));
}

const metWords: Record<RequirementKind, string> = {
  mcp: 'Connected',
  key: 'In your keychain',
  setup: 'Filled in',
  tool: 'Installed',
  file: 'In the folder',
  deps: 'Installed',
  browser: 'Connected',
};

/** The one line under a row's title that says where it stands. */
export function stateLine(item: RequirementItem): string {
  switch (item.state) {
    case 'met':
      return item.detail ?? metWords[item.kind];
    case 'skipped':
      return 'Running without it';
    default:
      // Missing, required or not: an optional row's section heading already says it's optional.
      return item.detail ?? 'Not connected';
  }
}

/** "2 left before it can run", or null when nothing required is missing. */
export function missingLine(items: RequirementItem[]): string | null {
  const missing = items.filter(isMissing).length;
  if (missing === 0) return null;
  return `${formatCount(missing)} left before it can run`;
}

/** Names for a sentence: "DataForSEO and Exa", "DataForSEO, Exa and 2 more". */
export function names(items: RequirementItem[], shown = 3): string {
  return sentence(items.map((item) => item.title), shown);
}

/** Words for a sentence: "a", "a and b", "a, b and c", "a, b and 3 more". */
export function sentence(list: string[], shown = 3): string {
  if (list.length <= shown) return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '');
  return `${list.slice(0, shown - 1).join(', ')} and ${list.length - shown + 1} more`;
}

/** The source offer's button: the orchestrator names the project in the fix ("Import from studio"). */
export function sourceLabel(fixes: RequirementFix[]): string {
  const label = fixes.find((fix) => fix.action === 'importSource')?.label;
  return label && /^import from /i.test(label) ? label : 'Import from the source project';
}

/** Where each agent keeps its MCP config, for the sentence that says what's read. */
const agentFiles: Record<ConfigAgent, string> = {
  claude: '~/.claude.json and its plugins',
  codex: '~/.codex/config.toml',
  opencode: 'opencode.json',
  antigravity: 'mcp_config.json',
};

/**
 * Which agents' config an `importAgent` fix reads: its target names one (`claude`), or none for all of them. Several
 * fixes on the screen read the one agent they share, or all of them.
 */
export function agentOf(fixes: RequirementFix[]): ConfigAgent | null {
  const agents = new Set(fixes.filter((fix) => fix.action === 'importAgent').map((fix) => ConfigAgent.safeParse(fix.target).data ?? null));
  return agents.size === 1 ? ([...agents][0] ?? null) : null;
}

/** "Look in Claude Code": the orchestrator's label when the fixes agree on one, else from the agent they read. */
export function agentLabel(fixes: RequirementFix[]): string {
  const labels = new Set(fixes.filter((fix) => fix.action === 'importAgent').map((fix) => fix.label));
  const label = labels.size === 1 ? [...labels][0]! : null;
  if (label && /^look in /i.test(label)) return label;
  const agent = agentOf(fixes);
  return agent ? `Look in ${AGENT_PROGRAMS[agent]}` : 'Look in your agents’ MCP config';
}

/** "Claude Code’s MCP config (~/.claude.json and its plugins)", or all four agents' when none is named. */
export function agentConfigWords(agent: ConfigAgent | null): string {
  if (agent) return `${AGENT_PROGRAMS[agent]}’s MCP config (${agentFiles[agent]})`;
  return `the MCP config of ${sentence(Object.values(AGENT_PROGRAMS), 4)}`;
}

/** A link a model or a config gave: shown only when it's https, with its host as the words. */
export function httpsLink(url: string | null): { href: string; host: string } | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? { href: parsed.href, host: parsed.host.replace(/^www\./, '') } : null;
  } catch {
    return null;
  }
}
