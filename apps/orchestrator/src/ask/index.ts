import { DEFAULT_ASK, effectiveAsk, type AllowRule, type AskLevel, type AskState } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { shortId } from '../suites/store';

/**
 * M9: how much Halfdesk asks, app-wide (with a suite's override), and "Allowed without asking": what "Always allow
 * this" remembered for a suite's chat and runs (the suite's settings), or for the app chat (`settings.json`).
 */

export type AskMethods = 'ask.get' | 'ask.set' | 'ask.forget';

export const ONLY_YOU_ASK = 'Only you change how much Halfdesk asks, in the app or in your own words in the chat.';

type Rule = Omit<AllowRule, 'id' | 'at'>;

/** How the suite service saves a suite's "Allowed without asking" (and tells the app the suites changed). */
export type SetSuiteAllowed = (suiteId: string, allowed: AllowRule[]) => void;

const suiteWriters = new WeakMap<ServiceContext, SetSuiteAllowed>();

/** The suite service registers how it saves a suite's rules, for `remember` and `ask.forget`. */
export function registerSuiteAllowed(context: ServiceContext, write: SetSuiteAllowed): void {
  suiteWriters.set(context, write);
}

function setSuiteAllowed(context: ServiceContext, suiteId: string, allowed: AllowRule[]): void {
  const write = suiteWriters.get(context);
  if (!write) throw new Error("The suites aren't ready yet.");
  write(suiteId, allowed);
}

const suiteSettings = async (context: ServiceContext, suiteId: string) => (await context.call('suites.get', { suiteId })).settings;

/** The app-wide level. */
export const appLevel = (context: ServiceContext): AskLevel => context.settings.get().ask?.level ?? DEFAULT_ASK;

/** The level for a suite (its own, else the app's), or for the app chat (`suiteId` null). */
export async function levelFor(context: ServiceContext, suiteId: string | null): Promise<AskLevel> {
  return effectiveAsk(appLevel(context), suiteId ? (await suiteSettings(context, suiteId)).ask : null);
}

/** "Allowed without asking" for a suite's chat and runs, or for the app chat (`suiteId` null). */
export async function allowedFor(context: ServiceContext, suiteId: string | null): Promise<AllowRule[]> {
  return (suiteId ? (await suiteSettings(context, suiteId)).allowed : context.settings.get().ask?.allowed) ?? [];
}

const sameRule = (a: Rule, b: Rule) => a.kind === b.kind && a.name === b.name && a.prefix === b.prefix;

/** The rules with `rule` added, unless the same kind, name and prefix is there already. */
function withRule(allowed: AllowRule[], rule: Rule): AllowRule[] {
  if (allowed.some((item) => sameRule(item, rule))) return allowed;
  return [...allowed, { ...rule, id: shortId((id) => allowed.some((item) => item.id === id)), at: Date.now() }];
}

const appState = (context: ServiceContext): AskState => ({ level: appLevel(context), allowed: context.settings.get().ask?.allowed ?? [] });

async function saveApp(context: ServiceContext, change: (state: AskState) => AskState): Promise<AskState> {
  await context.settings.update((current) => ({ ...current, ask: change({ level: current.ask?.level ?? DEFAULT_ASK, allowed: current.ask?.allowed ?? [] }) }));
  const state = appState(context);
  context.emit({ name: 'ask.changed', payload: state });
  return state;
}

/** Saves an "Always allow this" for a suite, or for the app chat (`suiteId` null); a rule already there is kept once. */
export async function remember(context: ServiceContext, suiteId: string | null, rule: Rule): Promise<AllowRule> {
  let allowed: AllowRule[];
  if (suiteId) {
    allowed = withRule(await allowedFor(context, suiteId), rule);
    setSuiteAllowed(context, suiteId, allowed);
  } else {
    allowed = (await saveApp(context, (state) => ({ ...state, allowed: withRule(state.allowed, rule) }))).allowed;
  }
  return allowed.find((item) => sameRule(item, rule))!;
}

/** The app's own UI or a chat turn the user typed: never a dashboard, another agent, a schedule or a dashboard's turn. */
export const usersOwn = (origin: CallOrigin | undefined): boolean => !origin || ((origin.by === 'host' || origin.by === 'chat') && !origin.fromDashboard);

export function createAsk(context: ServiceContext): HandlerGroup<AskMethods> {
  return {
    'ask.get': () => appState(context),
    async 'ask.set'({ level }, origin?: CallOrigin) {
      if (!usersOwn(origin)) throw new Error(ONLY_YOU_ASK);
      return saveApp(context, (state) => ({ ...state, level }));
    },
    // A suite's rule: the answer is the suite's level and list, and the suites list carries the change to the app.
    async 'ask.forget'({ suiteId, ruleId }, origin?: CallOrigin) {
      if (!usersOwn(origin)) throw new Error(ONLY_YOU_ASK);
      if (!suiteId) return saveApp(context, (state) => ({ ...state, allowed: state.allowed.filter((rule) => rule.id !== ruleId) }));
      const allowed = (await allowedFor(context, suiteId)).filter((rule) => rule.id !== ruleId);
      setSuiteAllowed(context, suiteId, allowed);
      return { level: await levelFor(context, suiteId), allowed };
    },
  };
}
