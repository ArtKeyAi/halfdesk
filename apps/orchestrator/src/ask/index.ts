import { DEFAULT_ASK, type AskState } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';

/**
 * M9: how much Halfdesk asks, app-wide, and the app chat's "Allowed without asking". A stub until the M9 approvals task
 * lands: the level is always the default and nothing can change yet.
 */

export type AskMethods = 'ask.get' | 'ask.set' | 'ask.forget';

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
