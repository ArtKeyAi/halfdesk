import type { AgentInfo } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { PENDING_FOR_MS, pendingState, type Pending } from './pending';

const agent = (change: Partial<AgentInfo>) =>
  ({ installed: false, auth: { state: 'unknown', method: null, plan: null }, providers: [], ...change }) as unknown as AgentInfo;

const pending = (goal: Pending['goal'], since: number): Pending => ({ goal, since, command: 'claude auth login', terminal: null, ended: null });

describe('a pending terminal', () => {
  it('stops once the agent shows as installed, or signed in for a sign-in', () => {
    const since = 1_000;
    expect(pendingState(pending('installed', since), agent({}), since + 4_000)).toBe('waiting');
    expect(pendingState(pending('installed', since), agent({ installed: true }), since + 4_000)).toBe('met');
    const signedOut = agent({ installed: true, auth: { state: 'signedOut', method: null, plan: null } });
    expect(pendingState(pending('signedIn', since), signedOut, since + 4_000)).toBe('waiting');
    expect(pendingState(pending('signedIn', since), { ...signedOut, auth: { state: 'signedIn', method: 'claude.ai', plan: 'max' } }, since + 4_000)).toBe('met');
    // Codex on an API key counts as connected.
    expect(pendingState(pending('signedIn', since), { ...signedOut, providers: ['openai'] }, since + 4_000)).toBe('met');
  });

  it('stops checking by itself after ten minutes', () => {
    expect(pendingState(pending('signedIn', 0), agent({ installed: true }), PENDING_FOR_MS - 1)).toBe('waiting');
    expect(pendingState(pending('signedIn', 0), agent({ installed: true }), PENDING_FOR_MS)).toBe('expired');
  });

  it('ends when its window closes first, unless the last check shows it worked', () => {
    const signedOut = agent({ installed: true, auth: { state: 'signedOut', method: null, plan: null } });
    expect(pendingState(pending('signedIn', 0), signedOut, 8_000, true)).toBe('closed');
    expect(pendingState(pending('signedIn', 0), { ...signedOut, auth: { state: 'signedIn', method: null, plan: null } }, 8_000, true)).toBe('met');
  });
});
