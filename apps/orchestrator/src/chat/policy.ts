import { allowedBy, type AllowRule, type AskLevel, type Risk } from '@halfdesk/types';
import type { Method } from './tools';

/**
 * M9: which of the chat's confirm cards still show ("a chat that does more and asks less"). The card's text is
 * `confirmFor`'s; this decides, from the chat's ask level and its "Allowed without asking", whether it shows. See the
 * card table in `docs/milestones/M9.md`.
 */

/**
 * What a card is about. `risk`: what "Only for risky things" asks before (null: it runs at once there). `safety`: a
 * safety change (agent access, connecting an agent, asking less, raising a mode, Approve all), which never offers or
 * honours "Always allow this". `protected`: an origin protection (a run's prompt answered in a dashboard's turn), which
 * shows at every level.
 */
export interface CardKind {
  risk: Risk | null;
  safety?: boolean;
  protected?: boolean;
  /** The card asks the person to choose (the mode of a suite being added): it shows at every level, with no "Always allow". */
  choice?: boolean;
}

/** The calls whose card stays under "Only for risky things", by what they risk. Every other card runs at once there. */
export const RISKS: Partial<Record<Method, Risk>> = {
  'records.delete': 'delete',
  'keys.delete': 'keys',
  'mcp.add': 'install',
  'mcp.remove': 'security',
  'suites.remove': 'delete',
  'schedules.remove': 'delete',
  'agents.install': 'install',
  'tools.install': 'install',
  'clis.install': 'install',
  'market.submit': 'send',
  // M11: a Marketplace install adds itself, with no review, and links stored keys it declares.
  'market.install': 'install',
  'market.rate': 'send',
  'updates.download': 'install',
  'updates.install': 'install',
  'context.remove': 'delete',
  'mcp.findAccept': 'install',
  'mcp.signIn': 'keys',
  'providers.connect': 'keys',
  'providers.save': 'keys',
};

export const SAFETY: CardKind = { risk: 'security', safety: true };

/**
 * Whether a call with a card shows it under the chat's policy, and whether the card offers "Always allow this"; null:
 * it runs at once. A remembered rule for the call's kind of action skips its card, except a safety or protected one.
 */
export function cardShows(policy: { level: AskLevel; allowed: readonly AllowRule[] }, method: Method, kind: CardKind): { always: boolean } | null {
  if (kind.protected || kind.choice) return { always: false };
  if (policy.level === 'nothing') return null;
  if (policy.level === 'risky' && kind.risk === null) return null;
  if (kind.safety) return { always: false };
  if (allowedBy(policy.allowed, { kind: 'action', name: method })) return null;
  return { always: true };
}

/** What "Allowed without asking" calls a kind of action: the card's title covers one call, the rule every one. */
const ACTION_LABELS: Partial<Record<Method, string>> = {
  'records.delete': 'Deleting rows',
  'keys.delete': 'Deleting keys',
  'mcp.add': 'Adding MCP servers',
  'mcp.remove': 'Removing MCP servers',
  'mcp.test': 'Testing MCP servers',
  'suites.remove': 'Removing suites',
  'runs.undo': 'Undoing runs',
  'suites.undoChange': 'Undoing changes',
  'suites.review': 'Keeping or discarding reviewed changes',
  'schedules.remove': 'Removing schedules',
  'schedules.accept': 'Turning on proposed schedules',
  'schedules.setOn': 'Turning on proposed schedules',
  'dev.start': 'Turning on developer mode',
  'suites.undoUpdate': 'Undoing updates from source',
  'agents.install': 'Installing agents',
  'tools.install': 'Installing tools',
  'clis.install': 'Installing command-line tools',
  'market.submit': 'Sending suites for review',
  'market.install': 'Installing Marketplace suites',
  'market.rate': 'Rating marketplace suites',
  'updates.download': 'Downloading Halfdesk updates',
  'updates.install': 'Installing Halfdesk updates',
  'updates.setSettings': 'Changing how Halfdesk updates',
  'settings.set': "Changing Halfdesk's settings",
  'agentAccess.set': 'Stopping other agents controlling Halfdesk',
  'imports.accept': 'Accepting imports',
  'context.setNotes': 'Changing context notes',
  'context.addFile': 'Adding files to a context',
  'context.addPage': 'Adding web pages to a context',
  'context.refreshPage': 'Refreshing web pages in a context',
  'context.remove': 'Removing context items',
  'mcp.findAccept': 'Adding found MCP servers',
  'mcp.signIn': 'Signing in to MCP servers',
  'suggestions.accept': 'Accepting suggested updates',
  'models.move': 'Moving work near a plan limit',
  'providers.connect': 'Connecting model providers',
  'providers.save': 'Saving model providers',
  'providers.remove': 'Removing model providers',
  'providers.use': 'Choosing which provider’s models run',
};

/** The rule "Always allow this" on a chat's card saves: its kind of action (the method the card confirms). */
export const actionRule = (method: Method): Omit<AllowRule, 'id' | 'at'> => ({ kind: 'action', name: method, prefix: null, label: ACTION_LABELS[method] ?? method });
