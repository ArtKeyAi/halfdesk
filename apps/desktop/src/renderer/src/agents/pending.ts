import type { AgentInfo } from '@halfdesk/types';

/**
 * A terminal window Halfdesk opened (Run it in Terminal, Sign in) is pending until the agent shows as installed or
 * signed in. Until then the row checks the agent every few seconds, for up to ten minutes.
 */
export interface Pending {
  goal: 'installed' | 'signedIn';
  since: number;
}

export const PENDING_EVERY_MS = 4_000;
export const PENDING_FOR_MS = 10 * 60_000;

/** `met`: it worked, stop. `expired`: stop checking by itself (the window-focus check and Check again remain). */
export function pendingState(pending: Pending, agent: AgentInfo, now: number): 'met' | 'expired' | 'waiting' {
  const met = pending.goal === 'installed' ? agent.installed : agent.installed && (agent.auth.state === 'signedIn' || agent.providers.length > 0);
  if (met) return 'met';
  return now - pending.since >= PENDING_FOR_MS ? 'expired' : 'waiting';
}
