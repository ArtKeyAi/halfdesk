import type { CompanyBasics, SuiteOnboarding } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { setupState } from './state';
import { profileOf } from './site';
import type { ServiceState } from './state';
import type { OnboardingFile } from './store';

const onboarding: SuiteOnboarding = {
  profile: ['business', 'voice'],
  features: [
    { id: 'publish', title: 'Publish to your blog', unlocks: 'Posts go live when you approve them.', needs: [['wordpress', 'ghost']], recommended: true },
    { id: 'voice', title: 'Voiceovers', unlocks: null, needs: [['elevenlabs']], recommended: false },
  ],
  services: ['wordpress', 'ghost', 'elevenlabs'].map((id) => ({ id, title: null, mcp: false, keys: [id.toUpperCase()], link: null, steps: [] })),
  questions: [{ ask: 'How often should I post?', choices: [1, 2, 3], default: 2, saves: 'postsPerWeek', into: 'parameter' }],
  firstWin: { kind: 'action', id: 'check-site', title: 'Check your site now' },
};
const services = (connected: string[]): ServiceState[] =>
  onboarding.services.map((service) => ({ service, entry: null, title: service.id === 'wordpress' ? 'WordPress' : service.id, via: connected.includes(service.id) ? 'key' : null }));
const store = (fields: Partial<OnboardingFile> = {}): OnboardingFile => ({
  version: 1,
  later: [],
  accounts: {},
  done: [],
  laterSteps: [],
  answers: {},
  features: null,
  opened: false,
  skipped: false,
  dismissed: false,
  ...fields,
});
const profile = (fields: Partial<CompanyBasics> = {}): CompanyBasics => ({ name: '', website: '', description: '', country: '', currency: '', language: '', ...fields });

describe('the setup chat (M11)', () => {
  it('asks the steps in order, with the recommended features on, and counts progress and what is left', () => {
    const state = setupState({ suiteId: 'abcdefgh', onboarding, services: services([]), store: store(), profile: profile(), browser: null });
    expect(state.steps.map((step) => `${step.id}:${step.state}`)).toEqual(['profile:todo', 'features:todo', 'connect:todo', 'q:postsPerWeek:todo', 'firstWin:todo']);
    expect(state.features.map((feature) => [feature.id, feature.on])).toEqual([['publish', true], ['voice', false]]);
    expect(state.steps.find((step) => step.kind === 'connect')).toMatchObject({ services: ['wordpress', 'ghost'] });
    expect(state).toMatchObject({ next: 'profile', fresh: true, progress: { done: 0, total: 5, minutesLeft: 1 } });
    expect(state.left.map((item) => item.id)).toEqual(['profile', 'q:postsPerWeek', 'service:wordpress', 'service:ghost']);
  });

  it('never asks an answered step again, counts what is already connected or known as done, and keeps Later on the checklist', () => {
    const state = setupState({
      suiteId: 'abcdefgh',
      onboarding,
      services: services(['wordpress', 'ghost']),
      store: store({ done: ['features'], features: ['publish'], laterSteps: ['q:postsPerWeek'], opened: true }),
      profile: profile({ name: 'Acme', description: 'Shoes for runners', voice: 'Warm and brief' }),
      browser: null,
    });
    expect(state.steps.map((step) => `${step.id}:${step.state}`)).toEqual(['profile:todo', 'features:done', 'connect:done', 'q:postsPerWeek:later', 'firstWin:todo']);
    // Known from another suite: one tap confirms it.
    expect(state.steps[0]).toMatchObject({ kind: 'profile', known: true });
    expect(state).toMatchObject({ next: 'profile', fresh: false, progress: { done: 3, total: 5 } });
    expect(state.left).toMatchObject([
      { id: 'profile', later: false },
      { id: 'q:postsPerWeek', later: true },
    ]);
  });
});

describe('the browser in the setup chat (M12)', () => {
  const question = onboarding.questions[0]!;

  it('shows the browser card in the connect step even with no services, done once connected, and keeps it on the checklist until then', () => {
    const only: SuiteOnboarding = { profile: [], features: [], services: [], questions: [question], firstWin: null };
    const input = { suiteId: 'abcdefgh', onboarding: only, services: [], store: store({ later: ['browser'] }), profile: profile() };
    const waiting = setupState({ ...input, browser: { connected: false } });
    expect(waiting.steps.map((step) => `${step.id}:${step.state}`)).toEqual(['connect:todo', 'q:postsPerWeek:todo']);
    expect(waiting.steps[0]).toMatchObject({ kind: 'connect', services: [], browser: true });
    // Later on its card keeps it on the checklist, marked so.
    expect(waiting.left.at(-1)).toEqual({ id: 'browser', kind: 'browser', title: 'Connect your browser', service: null, later: true });
    const connected = setupState({ ...input, browser: { connected: true } });
    expect(connected.steps[0]).toMatchObject({ kind: 'connect', state: 'done', browser: true });
    expect(connected.left.map((item) => item.id)).toEqual(['q:postsPerWeek']);
  });

  it('asks for the browser only in a setup, and with features only when a picked one needs it', () => {
    const base = { suiteId: 'abcdefgh', services: services(['wordpress', 'ghost']), profile: profile(), browser: { connected: false } };
    // No setup declared: the browser is connected when a run first needs it, or in Settings.
    expect(setupState({ ...base, onboarding: undefined, services: [], store: store() })).toMatchObject({ has: false, steps: [], left: [] });
    const orders = { id: 'orders', title: 'Read your orders', unlocks: null, needs: [['browser']], recommended: false };
    const withOrders: SuiteOnboarding = { ...onboarding, features: [...onboarding.features, orders] };
    const unpicked = setupState({ ...base, onboarding: withOrders, store: store() });
    expect(unpicked.steps.find((step) => step.kind === 'connect')).toMatchObject({ state: 'done', browser: false });
    expect(unpicked.left.map((item) => item.id)).not.toContain('browser');
    const picked = setupState({ ...base, onboarding: withOrders, store: store({ features: ['publish', 'orders'] }) });
    expect(picked.steps.find((step) => step.kind === 'connect')).toMatchObject({ state: 'todo', services: ['wordpress', 'ghost'], browser: true });
    expect(picked.left.map((item) => item.id)).toContain('browser');
  });
});

describe("reading a website for the profile card (M11)", () => {
  it('takes the name, what it does, the language, the icon and the brand colours from the head', () => {
    const html = `<!doctype html><html lang="en-GB"><head><title>Acme | Shoes for runners</title>
      <meta name="description" content="Light shoes for trail runners.">
      <meta name="theme-color" content="#0E7C66"><link rel="apple-touch-icon" href="/icon-180.png">
      <style>a{color:#0e7c66}b{color:#FFF}i{color:#f5a623}.x{color:#f5a623}</style></head><body></body></html>`;
    expect(profileOf(html, 'https://acme.example/shop')).toEqual({
      name: 'Acme',
      website: 'https://acme.example',
      description: 'Light shoes for trail runners.',
      language: 'en-GB',
      logo: 'https://acme.example/icon-180.png',
      colors: ['#0e7c66', '#f5a623'],
      country: '',
      audience: '',
      voice: '',
    });
  });
});
