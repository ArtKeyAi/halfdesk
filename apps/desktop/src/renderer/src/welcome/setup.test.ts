import type { AgentInfo, SuiteSummary } from '@halfdesk/types';
import { expect, it } from 'vitest';
import { setupOf, startPage } from './setup';

const agents = (checkedAt: number, isDefault: boolean) =>
  [
    { id: 'claude', isDefault: false, checkedAt },
    { id: 'opencode', isDefault, checkedAt },
  ] as AgentInfo[];
const suites: SuiteSummary[] = [];

it('opens on AI Suites with only a model provider, and on the Welcome page or Agents when nothing can run a suite', () => {
  // The first list goes out before the agents' first check: it says nothing yet about what's set up.
  expect(startPage(setupOf(agents(0, false), suites), false)).toBeNull();
  // Then the model providers are the default agent.
  expect(startPage(setupOf(agents(1, true), suites), false)).toBe('suites');
  expect(startPage(setupOf(agents(1, false), suites), false)).toBe('welcome');
  expect(startPage(setupOf(agents(1, false), suites), true)).toBe('agents');
});
