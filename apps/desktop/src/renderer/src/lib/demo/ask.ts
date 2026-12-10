import type { AllowRule, AskLevel, AskState, SuiteId } from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only (M9): how much Halfdesk asks, app-wide, and the app chat's "Allowed without asking". A suite's own
 * rules live in its settings (the suites demo), so `ask.forget` for a suite goes to it. "Demo" starts at Only for
 * important things with a few rules; "Worst case" starts at Never (it never checks with you anywhere) with many long rules; "Empty"
 * has none.
 */
export function askDemo(context: DemoContext, base: Record<string, Handler>): Record<string, Handler> {
  const { mode, emit, sleep } = context;
  const now = Date.now();
  let level: AskLevel = mode === 'worst' ? 'nothing' : 'risky';
  let allowed: AllowRule[] = mode === 'demo' || mode === 'offline' ? demoRules(now) : mode === 'worst' ? worstRules(now) : [];
  // Worst case: the first change is refused, so the error and the choice going back can be checked.
  let failNextSet = mode === 'worst';

  const state = (): AskState => ({ level, allowed: [...allowed] });
  const changed = () => {
    emit({ name: 'ask.changed', payload: state() });
    return state();
  };

  return {
    'ask.get': async () => {
      await sleep(mode === 'worst' ? 500 : 120);
      return state();
    },
    'ask.set': (async ({ level: next }: { level: AskLevel }) => {
      await sleep(200);
      if (failNextSet) {
        failNextSet = false;
        throw new Error('settings.json is locked by another program (EBUSY). Close it there, then try again.');
      }
      level = next;
      return changed();
    }) as Handler,
    'ask.forget': (async ({ suiteId, ruleId }: { suiteId: SuiteId | null; ruleId: string }) => {
      if (suiteId !== null) return (base['ask.forget'] as (params: unknown) => Promise<AskState>)({ suiteId, ruleId });
      await sleep(200);
      if (!allowed.some((rule) => rule.id === ruleId)) throw new Error('That rule was already removed.');
      allowed = allowed.filter((rule) => rule.id !== ruleId);
      return changed();
    }) as Handler,
    // Demo only, never called by the app: the app chat's Always allow (the chat demo), kept once, as the service does.
    [REMEMBER]: (async (rule: Omit<AllowRule, 'id' | 'at'>) => {
      if (allowed.some((item) => item.kind === rule.kind && item.name === rule.name && item.prefix === rule.prefix)) return state();
      allowed = [...allowed, { ...rule, id: `r${Date.now().toString(36)}`, at: Date.now() }];
      return changed();
    }) as Handler,
  };
}

/** The demo's own method for the app chat's Always allow (the chat demo calls it through `context.request`). */
export const REMEMBER = 'demo.askRemember';

function demoRules(now: number): AllowRule[] {
  return [
    { id: 'rapp01', kind: 'tool', name: 'Bash', prefix: 'git status', label: 'Commands that start with git status', at: now - 2 * 3_600_000 },
    { id: 'rapp02', kind: 'action', name: 'keys.delete', prefix: null, label: 'Remove a key from your keychain', at: now - 4 * 86_400_000 },
  ];
}

function worstRules(now: number): AllowRule[] {
  return [
    {
      id: 'rwap01',
      kind: 'tool',
      name: 'Bash',
      prefix: 'winget install',
      label: 'Commands that start with winget install, including every package from the Microsoft Store and any other source winget knows about on this computer',
      at: now - 30_000,
    },
    { id: 'rwap02', kind: 'action', name: 'market.rate', prefix: null, label: '', at: now - 5 * 86_400_000 },
    { id: 'rwap03', kind: 'tool', name: 'WebFetch', prefix: null, label: 'WebFetch, any use', at: now - 40 * 86_400_000 },
    ...Array.from({ length: 20 }, (_, i): AllowRule => ({
      id: `rwap1${i}`,
      kind: 'tool',
      name: 'Bash',
      prefix: `npm run task-${i + 1}`,
      label: `Commands that start with npm run task-${i + 1}`,
      at: now - (i + 1) * 3_600_000,
    })),
  ];
}
