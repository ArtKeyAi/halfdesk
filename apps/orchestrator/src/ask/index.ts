import { DEFAULT_ASK, type AllowRule, type AskLevel, type AskState } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';

/**
 * M9: how much Halfdesk asks, app-wide (with a suite's override), and "Allowed without asking": what "Always allow
 * this" remembered for a suite's chat and runs, or for the app chat. Stubs until the M9 approvals task lands.
 */

export type AskMethods = 'ask.get' | 'ask.set' | 'ask.forget';

/** The level for a suite (its own, else the app's), or for the app chat (`suiteId` null). */
export async function levelFor(_context: ServiceContext, _suiteId: string | null): Promise<AskLevel> {
  return DEFAULT_ASK;
}

/** "Allowed without asking" for a suite's chat and runs, or for the app chat (`suiteId` null). */
export async function allowedFor(_context: ServiceContext, _suiteId: string | null): Promise<AllowRule[]> {
  return [];
}

/** Saves an "Always allow this" for a suite, or for the app chat (`suiteId` null); a rule already there is kept once. */
export async function remember(_context: ServiceContext, _suiteId: string | null, _rule: Omit<AllowRule, 'id' | 'at'>): Promise<AllowRule> {
  throw new Error('Not ready yet.');
}

export function createAsk(_context: ServiceContext): HandlerGroup<AskMethods> {
  const state = (): AskState => ({ level: DEFAULT_ASK, allowed: [] });
  return {
    'ask.get': () => state(),
    'ask.set': () => {
      throw new Error('Not ready yet.');
    },
    'ask.forget': () => {
      throw new Error('Not ready yet.');
    },
  };
}
