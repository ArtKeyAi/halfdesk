import type { AgentId, AgentInfo } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { describeAgent } from './describe';

const agent = (id: AgentId, fields: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name: id,
  installed: true,
  version: '1.0.0',
  path: `/bin/${id}`,
  source: 'user',
  auth: { state: 'signedIn', method: null, plan: null },
  providers: [],
  connections: [],
  usage: null,
  models: [],
  tiers: null,
  isDefault: false,
  error: null,
  checkedAt: 1,
  checkingSince: null,
  ...fields,
});

describe("an agent row's main action", () => {
  it('is Sign in for every agent CLI that is installed but not signed in: signed out, unknown, or a failed check', () => {
    for (const id of ['claude', 'codex', 'antigravity'] as const) {
      expect(describeAgent(agent(id, { auth: { state: 'signedOut', method: null, plan: null } }), null).action).toBe('signIn');
      expect(describeAgent(agent(id, { auth: { state: 'unknown', method: null, plan: null } }), null)).toMatchObject({ action: 'signIn', useInMenu: true });
      // The owner: "when codex is there but not signed in it shows check again but not a login button".
      expect(describeAgent(agent(id, { auth: { state: 'unknown', method: null, plan: null }, error: 'Not logged in' }), null)).toMatchObject({ action: 'signIn', label: 'Check failed' });
    }
  });

  it('is Check again only where there is no sign-in to offer, Install when it is missing, and Use when it is ready', () => {
    expect(describeAgent(agent('opencode', { error: 'The engine did not answer' }), null).action).toBe('recheck');
    expect(describeAgent(agent('codex', { installed: false, error: 'spawn ENOENT' }), null).action).toBe('recheck');
    expect(describeAgent(agent('codex', { installed: false }), null).action).toBe('install');
    expect(describeAgent(agent('codex'), null).action).toBe('use');
    expect(describeAgent(agent('codex', { isDefault: true }), null).action).toBeNull();
  });
});
