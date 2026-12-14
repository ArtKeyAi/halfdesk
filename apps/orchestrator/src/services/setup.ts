import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InputValue, SetupState, SuiteOnboarding } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { browserConnected } from '../suites/requirements';
import { profileAnswers, setupState, type ServiceState } from './state';
import { readOnboarding, updateOnboarding, type OnboardingFile } from './store';

/**
 * A failed save's system error in plain words (`EACCES: permission denied, open '…/preferences.md'` is "Halfdesk
 * couldn't write to this suite's folder…"), or null for an error already in words.
 */
export function plainSaveError(error: string): string | null {
  const code = /\b(EACCES|EPERM|EROFS|EBUSY|ENOSPC)\b/.exec(error)?.[1];
  if (!code) return null;
  const words = 'Halfdesk couldn’t write to this suite’s folder';
  if (code === 'ENOSPC') return `${words}: the disk is full. Free some space.`;
  if (code === 'EBUSY') return `${words}: another program has one of its files open. Close it.`;
  // On Windows a file another program holds open (an antivirus scan, a synced folder) is refused as EPERM too.
  return `${words}. Check its permissions${code === 'EPERM' ? ', or close any program that has its files open' : ''}.`;
}

/** Why the suite's last parameters save failed, from its job file; null when it didn't (or was something else). */
function failedSave(dataDir: string, suiteId: string): string | null {
  try {
    // The edit jobs' own file (`jobFile` in dashboards/edits), read here without pulling in the editor.
    const job = JSON.parse(readFileSync(join(dataDir, 'suites', suiteId, 'job.json'), 'utf8')) as { kind?: string; status?: string; error?: string | null };
    return job.kind === 'parameters' && job.status === 'failed' ? (job.error ?? 'The save failed.') : null;
  } catch {
    return null;
  }
}

/**
 * M11: the shared setup chat and the dashboard's checklist, from what a suite declares (`declares.onboarding`). The
 * app runs it, not each suite: the shared "About you" profile (kept once, in Environment), the features, connecting
 * what the picked features need, each question as quick replies, and an optional first result. Progress is saved per
 * suite, so setup continues at the next unanswered step and never asks an answered one again; anything already
 * connected counts as done.
 */

type SetupMethod = 'setup.get' | 'setup.answer' | 'setup.later' | 'setup.skip' | 'setup.dismiss' | 'setup.expand' | 'setup.applyAgain';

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
    const store = readOnboarding(context.dataDir, suiteId);
    const failed = store.savedParameters ? failedSave(context.dataDir, suiteId) : null;
    const plain = failed ? plainSaveError(failed) : null;
    return {
      ...setupState({ suiteId, onboarding, services, store, profile: context.settings.get().company, browser: browser ? { connected } : null }),
      applyError: plain ?? failed,
      applyErrorDetail: plain ? failed : null,
      expanded: store.expanded === true,
    };
  }
  async function change(suiteId: string, apply: (current: OnboardingFile) => OnboardingFile): Promise<SetupState> {
    updateOnboarding(context.dataDir, suiteId, (current) => ({ ...apply(current), opened: true }));
    context.emit({ name: 'services.changed', payload: { suiteId } });
    return state(suiteId);
  }
  const without = (list: string[], id: string) => list.filter((item) => item !== id);
  const adding = (list: string[], id: string) => [...new Set([...list, id])];

  /**
   * Saves what setup answered into the suite. A setup answer (`into: answer`) goes in at once. Parameters go in together
   * (each save runs an agent edit) as soon as no parameter question still waits: each is answered, set to Later, or
   * setup was skipped. Then the answered ones go in, so a site taken from the profile reaches the suite even when the
   * other questions wait for later (the Linux re-test: "Add your site" stayed on the dashboard). What went in is
   * remembered, so the same values never run a second edit; a later answer sends them again with it. A profile answer
   * that's used (`profileAnswers`) is kept with the answers, so the chat shows what was saved even if the profile
   * changes later.
   */
  async function saveAnswers(suiteId: string, onboarding: SuiteOnboarding | undefined): Promise<void> {
    const questions = onboarding?.questions ?? [];
    const store = readOnboarding(context.dataDir, suiteId);
    const derived = profileAnswers(onboarding, store.answers, context.settings.get().company);
    const answers: Record<string, InputValue> = { ...derived, ...store.answers };
    const parameters = questions.filter((question) => question.into === 'parameter');
    const waits = (saves: string) => answers[saves] === undefined && !store.skipped && !store.laterSteps.includes(`q:${saves}`);
    const answered = parameters.filter((question) => answers[question.saves] !== undefined);
    const ready = answered.length > 0 && !parameters.some((question) => waits(question.saves));
    const used = questions.filter((question) => derived[question.saves] !== undefined && (question.into === 'answer' || ready));
    const setupValues = Object.fromEntries(used.filter((question) => question.into === 'answer').map((question) => [question.saves, derived[question.saves]!]));
    if (Object.keys(setupValues).length > 0) await context.call('suites.setSetup', { suiteId, values: setupValues });
    if (used.length > 0) {
      updateOnboarding(context.dataDir, suiteId, (current) => ({
        ...current,
        answers: { ...current.answers, ...Object.fromEntries(used.map((question) => [question.saves, derived[question.saves]!])) },
        done: used.reduce((list, question) => adding(list, `q:${question.saves}`), current.done),
      }));
    }
    if (!ready) return;
    const values = Object.fromEntries(answered.map((question) => [question.saves, answers[question.saves]!]));
    if (JSON.stringify(values) === JSON.stringify(store.savedParameters ?? null)) return;
    try {
      await context.call('suites.setParameters', { suiteId, values });
      updateOnboarding(context.dataDir, suiteId, (current) => ({ ...current, savedParameters: values }));
    } catch (error) {
      console.error(`[orchestrator] Couldn't save the setup answers as parameters: ${(error as Error).message}`);
    }
  }

  return {
    'setup.get': ({ suiteId }) => state(suiteId),

    'setup.answer': async ({ suiteId, step, features, value }, origin?: CallOrigin) => {
      fromThePerson(origin);
      const { onboarding } = await read(suiteId);
      let next: SetupState;
      if (step === 'features') {
        const known = new Set((onboarding?.features ?? []).map((feature) => feature.id));
        const picked = (features ?? []).filter((id) => known.has(id));
        next = await change(suiteId, (current) => ({ ...current, features: picked, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
      } else if (step.startsWith('q:')) {
        const question = onboarding?.questions.find((item) => `q:${item.saves}` === step);
        if (!question) throw new Error(`This suite has no setup question "${step.slice(2)}".`);
        if (value === undefined) throw new Error('Give the answer.');
        // A question with choices is a choice field, whose options are text (`setupFields`): 2 is saved as "2".
        if (question.into === 'answer') await context.call('suites.setSetup', { suiteId, values: { [question.saves]: question.choices.length > 0 ? String(value) : value } });
        next = await change(suiteId, (current) => ({ ...current, answers: { ...current.answers, [question.saves]: value }, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
      } else {
        if (step !== 'profile' && step !== 'connect' && step !== 'firstWin') throw new Error(`There's no setup step "${step}".`);
        next = await change(suiteId, (current) => ({ ...current, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
      }
      // What the profile answers (saved with `company.set` before its step) is used at the first answer that can use it.
      await saveAnswers(suiteId, onboarding);
      return next;
    },

    'setup.later': async ({ suiteId, step, later = true }, origin?: CallOrigin) => {
      fromThePerson(origin);
      const toggle = (list: string[]) => (later ? adding(list, step) : without(list, step));
      if (step === BROWSER_STEP) return change(suiteId, (current) => ({ ...current, later: toggle(current.later) }));
      const next = await change(suiteId, (current) => ({ ...current, laterSteps: toggle(current.laterSteps) }));
      // The last parameter question set to Later saves the answered ones.
      if (step.startsWith('q:')) await saveAnswers(suiteId, (await read(suiteId)).onboarding);
      return next;
    },

    'setup.skip': async ({ suiteId, skipped }, origin?: CallOrigin) => {
      fromThePerson(origin);
      // Continue setup asks the steps set to Later again, from the next one. Skip setup saves what was answered so far.
      const next = await change(suiteId, (current) => ({ ...current, skipped, ...(skipped ? {} : { laterSteps: [] }) }));
      if (skipped) await saveAnswers(suiteId, (await read(suiteId)).onboarding);
      return next;
    },

    'setup.applyAgain': async ({ suiteId }, origin?: CallOrigin) => {
      fromThePerson(origin);
      // What was sent last didn't go in: forget it, so the same values are sent again.
      updateOnboarding(context.dataDir, suiteId, ({ savedParameters: _sent, ...current }) => current);
      await saveAnswers(suiteId, (await read(suiteId)).onboarding);
      return state(suiteId);
    },

    // A dashboard's own checklist may hide itself; it never answers setup.
    'setup.dismiss': ({ suiteId, dismissed }) => change(suiteId, (current) => ({ ...current, dismissed })),

    // Only how the dashboard shows the checklist: it doesn't count as opening setup.
    'setup.expand': async ({ suiteId, expanded }) => {
      updateOnboarding(context.dataDir, suiteId, (current) => ({ ...current, expanded }));
      context.emit({ name: 'services.changed', payload: { suiteId } });
      return state(suiteId);
    },
  };
}
