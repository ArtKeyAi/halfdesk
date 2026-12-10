import type { InputValue, SetupState, SuiteOnboarding } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { browserConnected } from '../suites/requirements';
import { setupState, type ServiceState } from './state';
import { readSite } from './site';
import { readOnboarding, updateOnboarding, type OnboardingFile } from './store';

/**
 * M11: the shared setup chat and the dashboard's checklist, from what a suite declares (`declares.onboarding`). The
 * app runs it, not each suite: the shared "About you" profile (kept once, in Environment), the features, connecting
 * what the picked features need, each question as quick replies, and an optional first result. Progress is saved per
 * suite, so setup continues at the next unanswered step and never asks an answered one again; anything already
 * connected counts as done.
 */

type SetupMethod = 'setup.get' | 'setup.answer' | 'setup.later' | 'setup.skip' | 'setup.dismiss' | 'setup.readSite';

export interface SetupDeps {
  context: ServiceContext;
  /** The suite's onboarding and its services' states, read now, and (M12) whether it declares `browser:`. */
  read(suiteId: string): Promise<{ onboarding: SuiteOnboarding | undefined; services: ServiceState[]; browser: boolean }>;
}

/** M12: Later on the setup chat's browser card puts the browser on the checklist, as a service's Later does. */
const BROWSER_STEP = 'browser';

/** Answers and choices come from the person: the setup chat in the app, or a dashboard's checklist (dismiss only). */
function fromThePerson(origin: CallOrigin | undefined): void {
  if (origin && origin.by !== 'host' && origin.by !== 'chat') throw new Error('Only you answer setup, in Halfdesk.');
}

export function createSetup({ context, read }: SetupDeps): HandlerGroup<SetupMethod> {
  async function state(suiteId: string): Promise<SetupState> {
    const { onboarding, services, browser } = await read(suiteId);
    const connected = browser && context.browser ? browserConnected((await context.browser.state()).state) : false;
    return setupState({
      suiteId,
      onboarding,
      services,
      store: readOnboarding(context.dataDir, suiteId),
      profile: context.settings.get().company,
      browser: browser ? { connected } : null,
    });
  }
  async function change(suiteId: string, apply: (current: OnboardingFile) => OnboardingFile): Promise<SetupState> {
    updateOnboarding(context.dataDir, suiteId, (current) => ({ ...apply(current), opened: true }));
    context.emit({ name: 'services.changed', payload: { suiteId } });
    return state(suiteId);
  }
  const without = (list: string[], id: string) => list.filter((item) => item !== id);
  const adding = (list: string[], id: string) => [...new Set([...list, id])];

  /** The parameter answers go in once, when the last parameter question is answered (each save runs an agent edit). */
  async function saveParameters(suiteId: string, onboarding: SuiteOnboarding | undefined, answers: Record<string, InputValue>): Promise<void> {
    const questions = (onboarding?.questions ?? []).filter((question) => question.into === 'parameter');
    if (questions.length === 0 || questions.some((question) => answers[question.saves] === undefined)) return;
    const values = Object.fromEntries(questions.map((question) => [question.saves, answers[question.saves]!]));
    await context.call('suites.setParameters', { suiteId, values }).catch((error: unknown) => {
      console.error(`[orchestrator] Couldn't save the setup answers as parameters: ${(error as Error).message}`);
    });
  }

  return {
    'setup.get': ({ suiteId }) => state(suiteId),

    'setup.answer': async ({ suiteId, step, features, value }, origin?: CallOrigin) => {
      fromThePerson(origin);
      const { onboarding } = await read(suiteId);
      if (step === 'features') {
        const known = new Set((onboarding?.features ?? []).map((feature) => feature.id));
        const picked = (features ?? []).filter((id) => known.has(id));
        return change(suiteId, (current) => ({ ...current, features: picked, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
      }
      if (step.startsWith('q:')) {
        const question = onboarding?.questions.find((item) => `q:${item.saves}` === step);
        if (!question) throw new Error(`This suite has no setup question "${step.slice(2)}".`);
        if (value === undefined) throw new Error('Give the answer.');
        // A question with choices is a choice field, whose options are text (`setupFields`): 2 is saved as "2".
        if (question.into === 'answer') await context.call('suites.setSetup', { suiteId, values: { [question.saves]: question.choices.length > 0 ? String(value) : value } });
        const next = await change(suiteId, (current) => ({ ...current, answers: { ...current.answers, [question.saves]: value }, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
        if (question.into === 'parameter') await saveParameters(suiteId, onboarding, readOnboarding(context.dataDir, suiteId).answers);
        return next;
      }
      if (step !== 'profile' && step !== 'connect' && step !== 'firstWin') throw new Error(`There's no setup step "${step}".`);
      return change(suiteId, (current) => ({ ...current, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
    },

    'setup.later': async ({ suiteId, step }, origin?: CallOrigin) => {
      fromThePerson(origin);
      if (step === BROWSER_STEP) return change(suiteId, (current) => ({ ...current, later: adding(current.later, BROWSER_STEP) }));
      return change(suiteId, (current) => ({ ...current, laterSteps: adding(current.laterSteps, step) }));
    },

    'setup.skip': async ({ suiteId, skipped }, origin?: CallOrigin) => {
      fromThePerson(origin);
      // Continue setup asks the steps set to Later again, from the next one.
      return change(suiteId, (current) => ({ ...current, skipped, ...(skipped ? {} : { laterSteps: [] }) }));
    },

    // A dashboard's own checklist may hide itself; it never answers setup.
    'setup.dismiss': ({ suiteId, dismissed }) => change(suiteId, (current) => ({ ...current, dismissed })),

    'setup.readSite': ({ url }) => readSite(url),
  };
}
