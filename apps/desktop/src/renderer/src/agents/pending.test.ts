import type { AgentInfo } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { PENDING_FOR_MS, pendingState } from './pending';

const agent = (change: Partial<AgentInfo>) =>
  ({ installed: false, auth: { state: 'unknown', method: null, plan: null }, providers: [], ...change }) as unknown as AgentInfo;

describe('a pending terminal', () => {
  it('stops once the agent shows as installed, or signed in for a sign-in', () => {
    const since = 1_000;
    expect(pendingState({ goal: 'installed', since }, agent({}), since + 4_000)).toBe('waiting');
    expect(pendingState({ goal: 'installed', since }, agent({ installed: true }), since + 4_000)).toBe('met');
    const signedOut = agent({ installed: true, auth: { state: 'signedOut', method: null, plan: null } });
    expect(pendingState({ goal: 'signedIn', since }, signedOut, since + 4_000)).toBe('waiting');
    expect(pendingState({ goal: 'signedIn', since }, { ...signedOut, auth: { state: 'signedIn', method: 'claude.ai', plan: 'max' } }, since + 4_000)).toBe('met');
    // Codex on an API key counts as connected.
    expect(pendingState({ goal: 'signedIn', since }, { ...signedOut, providers: ['openai'] }, since + 4_000)).toBe('met');
  });

  it('stops checking by itself after ten minutes', () => {
    expect(pendingState({ goal: 'signedIn', since: 0 }, agent({ installed: true }), PENDING_FOR_MS - 1)).toBe('waiting');
    expect(pendingState({ goal: 'signedIn', since: 0 }, agent({ installed: true }), PENDING_FOR_MS)).toBe('expired');
  });
});
