import type { AgentInfo } from '@halfdesk/types';

/**
 * A terminal window Halfdesk opened (Run it in Terminal, Sign in) is pending until the agent shows as installed or
 * signed in. Until then the row checks the agent every few seconds, for up to ten minutes, and once more when the
 * window closes.
 */
export interface Pending {
  goal: 'installed' | 'signedIn';
  since: number;
  /** What the window runs, shown under the notice. */
  command: string;
  /** The window's id when the orchestrator watches it: `agents.terminalClosed` names it once it closes. */
  terminal: string | null;
  /** Why the row stopped checking by itself. The notice stays until the agent is ready or another window opens. */
  ended: 'expired' | 'closed' | null;
}

export const PENDING_EVERY_MS = 4_000;
export const PENDING_FOR_MS = 10 * 60_000;

/**
 * `met`: it worked, stop. `closed`: the window closed first (`windowClosed`, after one more check). `expired`: ten
 * minutes passed. Both stop the row's own checks; the window-focus check and Check again remain.
 */
export function pendingState(pending: Pending, agent: AgentInfo, now: number, windowClosed = false): 'met' | 'closed' | 'expired' | 'waiting' {
  const met = pending.goal === 'installed' ? agent.installed : agent.installed && (agent.auth.state === 'signedIn' || agent.providers.length > 0);
  if (met) return 'met';
  if (windowClosed) return 'closed';
  return now - pending.since >= PENDING_FOR_MS ? 'expired' : 'waiting';
}
