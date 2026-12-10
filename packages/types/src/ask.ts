import { z } from 'zod';
import type { PermissionMode } from './agents';

/**
 * M9: how much Halfdesk asks before it acts ("How much should Halfdesk ask?"). App-wide, and a suite can override it.
 *
 * - `risky` (the default): asks only before spending money, sending or publishing outside, deleting your data for
 *   good, installing software, keys and sign-ins, and safety changes. Everything else runs at once, with Undo where it
 *   can be undone.
 * - `everything`: every confirm card, as before M9.
 * - `nothing`: full auto, gates included: no confirm cards, every gate approves itself and runs go in Auto.
 *
 * Whatever the level, a dashboard, another agent over agent access, or a chat turn a dashboard started never escalate;
 * key values never pass through the chat; and a stranger's Marketplace suite is never added in Auto unless you pick it.
 */
export const AskLevel = z.enum(['risky', 'everything', 'nothing']);
export type AskLevel = z.infer<typeof AskLevel>;

export const DEFAULT_ASK: AskLevel = 'risky';

/** The levels in the order the app shows them, in its words. */
export const ASK_LEVELS: ReadonlyArray<{ level: AskLevel; title: string; description: string }> = [
  {
    level: 'risky',
    title: 'Only for risky things',
    description:
      'Asks before spending money, sending or publishing, deleting your data for good, installing software, keys and sign-ins, and safety changes. Everything else runs at once, with Undo where it can be undone.',
  },
  { level: 'everything', title: 'Everything', description: 'Asks before every change and command.' },
  {
    level: 'nothing',
    title: 'Nothing',
    description: 'Runs everything on its own, gates included: paying, publishing, sending and deleting go ahead without asking.',
  },
];

export const askTitle = (level: AskLevel): string => ASK_LEVELS.find((item) => item.level === level)!.title;

/** The only things `risky` asks before. Every confirm card is about one of these, or about none (then it's free). */
export const Risk = z.enum(['money', 'send', 'delete', 'install', 'keys', 'security']);
export type Risk = z.infer<typeof Risk>;

const ASK_RANK: Record<AskLevel, number> = { nothing: 0, risky: 1, everything: 2 };
const MODE_RANK: Record<PermissionMode, number> = { manual: 0, acceptEdits: 1, auto: 2 };

/** Whether going from one level to another makes Halfdesk ask less: a safety change, behind a card from the chat. */
export const asksLess = (from: AskLevel, to: AskLevel): boolean => ASK_RANK[to] < ASK_RANK[from];

/** Whether a mode change lets the agent do more without asking ("raising a mode"): a safety change. */
export const raisesMode = (from: PermissionMode, to: PermissionMode): boolean => MODE_RANK[to] > MODE_RANK[from];

/** The app chat's mode when it has none of its own: what the ask level implies. */
export function modeForAsk(level: AskLevel): PermissionMode {
  if (level === 'everything') return 'manual';
  if (level === 'nothing') return 'auto';
  // A command can install software or delete data, so `risky` still asks before commands (Always allow remembers one).
  return 'acceptEdits';
}

/** A suite's level: its own, else the app's. */
export const effectiveAsk = (app: AskLevel, suite: AskLevel | null | undefined): AskLevel => suite ?? app;

// ---- Always allow this --------------------------------------------------------------------------------

/**
 * One "Always allow this", kept per suite (or for the app chat) and shown in "Allowed without asking", where it can be
 * removed. `action`: a chat card's kind of action, by method or tool name (`keys.delete`, `mcp_find_accept`). `tool`: an
 * agent's permission prompt for a tool (`Bash`, `Edit`), and for a command its first words in `prefix`.
 */
export const AllowRule = z.object({
  id: z.string().min(1).max(40),
  kind: z.enum(['action', 'tool']),
  name: z.string().min(1).max(200),
  /** For a command: its first words ("npm test"). A longer command with the same start matches; a chained one never does. Null: any use. */
  prefix: z.string().min(1).max(500).nullable(),
  /** What the user sees in "Allowed without asking", for example "Commands that start with npm test". */
  label: z.string().max(300),
  at: z.number(),
});
export type AllowRule = z.infer<typeof AllowRule>;

/** What a rule is checked against: a card's action, or an agent's permission prompt (with its command, if any). */
export type AllowAsk = { kind: 'action'; name: string } | { kind: 'tool'; name: string; command: string | null };

/** Shell syntax that runs more than one thing, or redirects: a command with any of it never matches a prefix. */
const CHAINED = /&&|\|\||[;|`<>\n\r]|\$\(/;

export const isChained = (command: string): boolean => CHAINED.test(command);

/**
 * The first words of a simple command that "Always allow" remembers: up to three leading words, stopping at an option
 * (`-x`), a quote or shell syntax. "npm run build" → "npm run build", "git commit -m x" → "git commit", "ls -la" → "ls".
 * Null for a chained command, which is never remembered.
 */
export function commandPrefix(command: string): string | null {
  const trimmed = command.trim();
  if (!trimmed || isChained(trimmed)) return null;
  const words: string[] = [];
  for (const word of trimmed.split(/\s+/)) {
    if (words.length === 3 || word.startsWith('-') || /["'$\\*?{}[\]]/.test(word)) break;
    words.push(word);
  }
  return words.length > 0 ? words.join(' ') : null;
}

/** The rule that allows this without asking, or null. */
export function allowedBy(rules: readonly AllowRule[] | undefined, ask: AllowAsk): AllowRule | null {
  for (const rule of rules ?? []) {
    if (rule.kind !== ask.kind || rule.name !== ask.name) continue;
    if (ask.kind === 'action' || rule.prefix === null) return rule;
    const command = ask.command?.trim() ?? null;
    if (command === null || isChained(command)) continue;
    if (command === rule.prefix || command.startsWith(`${rule.prefix} `)) return rule;
  }
  return null;
}

/**
 * The rule "Always allow this" saves for an agent's permission prompt: its tool, and for a command the command's first
 * words. Null when there's nothing safe to remember (a chained command).
 */
export function toolRule(toolName: string, command: string | null): Omit<AllowRule, 'id' | 'at'> | null {
  if (command === null || !command.trim()) return { kind: 'tool', name: toolName, prefix: null, label: `${toolName}, any use` };
  const prefix = commandPrefix(command);
  return prefix ? { kind: 'tool', name: toolName, prefix, label: `Commands that start with ${prefix}` } : null;
}

/** The app chat's level and its "Allowed without asking" list (a suite's list is in its settings). */
export const AskState = z.object({ level: AskLevel, allowed: z.array(AllowRule) });
export type AskState = z.infer<typeof AskState>;
