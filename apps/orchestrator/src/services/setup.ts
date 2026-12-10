import type { CompanyBasics, InputValue, ProfilePart, SetupFeature, SetupLeft, SetupState, SetupStep, SuiteOnboarding } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import type { ServiceState } from './state';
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

/** About how long a step takes, for "about 1 minute left". */
const SECONDS_PER_STEP = 15;

/** Whether the profile already holds a part, from this suite or another. */
const KNOWN: Record<ProfilePart, (profile: CompanyBasics) => boolean> = {
  business: (profile) => !!profile.name.trim() && !!profile.description.trim(),
  voice: (profile) => !!profile.voice?.trim(),
  audience: (profile) => !!profile.audience?.trim(),
  brand: (profile) => !!profile.logo?.trim() || (profile.colors?.length ?? 0) > 0,
};

export interface SetupInput {
  suiteId: string;
  onboarding: SuiteOnboarding | undefined;
  services: ServiceState[];
  store: OnboardingFile;
  profile: CompanyBasics;
}

/** The setup chat's state (pure, for tests). */
export function setupState({ suiteId, onboarding, services, store, profile }: SetupInput): SetupState {
  const has = !!onboarding && (onboarding.profile.length > 0 || onboarding.features.length > 0 || onboarding.services.length > 0 || onboarding.questions.length > 0);
  const serviceIds = new Set(services.map((state) => state.service.id));
  const stateOf = (id: string): SetupStep['state'] => (store.done.includes(id) ? 'done' : store.laterSteps.includes(id) ? 'later' : 'todo');

  const features: SetupFeature[] = (onboarding?.features ?? []).map((feature) => ({
    id: feature.id,
    title: feature.title,
    unlocks: feature.unlocks,
    recommended: feature.recommended,
    on: store.features ? store.features.includes(feature.id) : feature.recommended,
    services: [...new Set(feature.needs.flat().filter((name) => serviceIds.has(name)))],
  }));
  // With features, the picked ones' services; without, every service the suite has.
  const wanted = features.length > 0 ? [...new Set(features.filter((feature) => feature.on).flatMap((feature) => feature.services))] : [...serviceIds];
  const connected = (id: string) => services.find((state) => state.service.id === id)?.via != null;

  const steps: SetupStep[] = [];
  if (has && onboarding!.profile.length > 0) {
    steps.push({ kind: 'profile', id: 'profile', state: stateOf('profile'), parts: onboarding!.profile, known: onboarding!.profile.every((part) => KNOWN[part](profile)) });
  }
  if (features.length > 0) steps.push({ kind: 'features', id: 'features', state: stateOf('features') });
  if (wanted.length > 0) {
    // Already connected (by another suite, or before this setup) counts as done.
    const state = wanted.every(connected) ? 'done' : stateOf('connect');
    steps.push({ kind: 'connect', id: 'connect', state, services: wanted });
  }
  for (const question of onboarding?.questions ?? []) {
    const id = `q:${question.saves}`;
    const answer = store.answers[question.saves] ?? null;
    steps.push({ kind: 'question', id, state: answer !== null ? 'done' : stateOf(id), question, answer });
  }
  if (onboarding?.firstWin) steps.push({ kind: 'firstWin', id: 'firstWin', state: stateOf('firstWin'), firstWin: onboarding.firstWin });

  const remaining = steps.filter((item) => item.state === 'todo').length;
  const left: SetupLeft[] = [];
  for (const item of steps) {
    if (item.kind === 'profile' && item.state !== 'done') left.push({ id: 'profile', kind: 'profile', title: 'Tell it about your business', service: null, later: item.state === 'later' });
    if (item.kind === 'question' && item.state !== 'done') left.push({ id: item.id, kind: 'question', title: item.question.ask, service: null, later: item.state === 'later' });
  }
  for (const id of wanted.filter((service) => !connected(service))) {
    const state = services.find((item) => item.service.id === id)!;
    left.push({ id: `service:${id}`, kind: 'service', title: `Connect ${state.title}`, service: id, later: store.later.includes(id) });
  }

  return {
    suiteId,
    has,
    steps,
    features,
    next: steps.find((item) => item.state === 'todo')?.id ?? null,
    progress: { done: steps.length - remaining, total: steps.length, minutesLeft: remaining === 0 ? 0 : Math.max(1, Math.round((remaining * SECONDS_PER_STEP) / 60)) },
    skipped: store.skipped,
    fresh: has && !store.opened,
    left,
    dismissed: store.dismissed,
  };
}

export interface SetupDeps {
  context: ServiceContext;
  /** The suite's onboarding and its services' states, read now. */
  read(suiteId: string): Promise<{ onboarding: SuiteOnboarding | undefined; services: ServiceState[] }>;
}

/** Answers and choices come from the person: the setup chat in the app, or a dashboard's checklist (dismiss only). */
function fromThePerson(origin: CallOrigin | undefined): void {
  if (origin && origin.by !== 'host' && origin.by !== 'chat') throw new Error('Only you answer setup, in Halfdesk.');
}

export function createSetup({ context, read }: SetupDeps): HandlerGroup<SetupMethod> {
  async function state(suiteId: string): Promise<SetupState> {
    const { onboarding, services } = await read(suiteId);
    return setupState({ suiteId, onboarding, services, store: readOnboarding(context.dataDir, suiteId), profile: context.settings.get().company });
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
        if (question.into === 'answer') await context.call('suites.setSetup', { suiteId, values: { [question.saves]: value } });
        const next = await change(suiteId, (current) => ({ ...current, answers: { ...current.answers, [question.saves]: value }, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
        if (question.into === 'parameter') await saveParameters(suiteId, onboarding, readOnboarding(context.dataDir, suiteId).answers);
        return next;
      }
      if (step !== 'profile' && step !== 'connect' && step !== 'firstWin') throw new Error(`There's no setup step "${step}".`);
      return change(suiteId, (current) => ({ ...current, done: adding(current.done, step), laterSteps: without(current.laterSteps, step) }));
    },

    'setup.later': async ({ suiteId, step }, origin?: CallOrigin) => {
      fromThePerson(origin);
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
