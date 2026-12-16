import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CompanyBasics, SuiteOnboarding } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import type { ServiceContext } from '../context';
import { defaultSettings } from '../settings';
import { createSetup } from './setup';
import { setupState } from './state';
import { profileOf } from './site';
import type { ServiceState } from './state';
import { readOnboarding, type OnboardingFile } from './store';

const onboarding: SuiteOnboarding = {
  profile: ['business', 'voice'],
  features: [
    { id: 'publish', title: 'Publish to your blog', unlocks: 'Posts go live when you approve them.', needs: [['wordpress', 'ghost']], recommended: true },
    { id: 'voice', title: 'Voiceovers', unlocks: null, needs: [['elevenlabs']], recommended: false },
  ],
  services: ['wordpress', 'ghost', 'elevenlabs'].map((id) => ({ id, title: null, mcp: false, cli: false, keys: [id.toUpperCase()], link: null, steps: [] })),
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
    // Progress counts the things the checklist lists, not the steps.
    expect(state).toMatchObject({ next: 'profile', fresh: true, progress: { done: 0, total: 4, minutesLeft: 1 } });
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
    expect(state).toMatchObject({ next: 'profile', fresh: false, progress: { done: 2, total: 4 } });
    expect(state.left).toMatchObject([
      { id: 'profile', later: false },
      { id: 'q:postsPerWeek', later: true },
    ]);
  });
});

describe('a question asking for the website', () => {
  const site = { ask: "What's your site's address?", choices: [], default: null, saves: 'site', into: 'parameter' as const };
  const domain = { ...site, ask: 'Your domain?', saves: 'site_domain', into: 'answer' as const };
  const asking: SuiteOnboarding = { ...onboarding, questions: [site, domain, ...onboarding.questions] };
  const input = { suiteId: 'abcdefgh', onboarding: asking, services: services([]), browser: null };

  it("counts as answered from the profile's website, and asks as before without one", () => {
    const known = setupState({ ...input, store: store(), profile: profile({ website: 'https://www.acme.example' }) });
    expect(known.steps.filter((step) => step.kind === 'question').map((step) => [step.id, step.state, step.kind === 'question' && step.answer])).toEqual([
      ['q:site', 'done', 'https://www.acme.example'],
      ['q:site_domain', 'done', 'www.acme.example'],
      ['q:postsPerWeek', 'todo', null],
    ]);
    expect(known.left.map((item) => item.id)).not.toContain('q:site');
    expect(known.progress).toMatchObject({ done: 2, total: 2 + known.left.length });
    // The person's own answer wins; with no website the question asks.
    expect(setupState({ ...input, store: store({ answers: { site: 'acme.shop' } }), profile: profile({ website: 'https://acme.example' }) }).steps[3]).toMatchObject({ answer: 'acme.shop' });
    const unknown = setupState({ ...input, store: store(), profile: profile() });
    expect(unknown.steps.find((step) => step.id === 'q:site')).toMatchObject({ state: 'todo', answer: null });
    expect(unknown.left.map((item) => item.id)).toContain('q:site');
  });

  it('saves the profile answer with the parameters once they are all answered, and keeps it', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'dash-setup-'));
    try {
      const calls: Array<[string, unknown]> = [];
      let company = profile({ website: 'https://acme.example' });
      const context = {
        dataDir,
        settings: { get: () => ({ ...defaultSettings(), company }) },
        emit: () => {},
        call: async (method: string, params: unknown) => void calls.push([method, params]),
      } as unknown as ServiceContext;
      const handlers = createSetup({ context, read: async () => ({ onboarding: asking, services: services([]), browser: false }) });
      await handlers['setup.answer']({ suiteId: 'abcdefgh', step: 'profile' });
      // The domain is a setup answer: saved at once. The site waits for the other parameter.
      expect(calls).toEqual([['suites.setSetup', { suiteId: 'abcdefgh', values: { site_domain: 'acme.example' } }]]);
      await handlers['setup.answer']({ suiteId: 'abcdefgh', step: 'q:postsPerWeek', value: 2 });
      expect(calls.at(-1)).toEqual(['suites.setParameters', { suiteId: 'abcdefgh', values: { site: 'https://acme.example', postsPerWeek: 2 } }]);
      expect(readOnboarding(dataDir, 'abcdefgh').answers).toMatchObject({ site: 'https://acme.example', site_domain: 'acme.example' });
      // A later change to the profile doesn't change what was saved.
      company = profile({ website: 'https://other.example' });
      expect((await handlers['setup.get']({ suiteId: 'abcdefgh' })).steps.find((step) => step.id === 'q:site')).toMatchObject({ answer: 'https://acme.example' });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('saves the answered parameters once the rest are set to Later or setup is skipped, and never the same values twice', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'dash-setup-'));
    try {
      const calls: Array<[string, unknown]> = [];
      const context = {
        dataDir,
        settings: { get: () => ({ ...defaultSettings(), company: profile({ website: 'https://acme.example' }) }) },
        emit: () => {},
        call: async (method: string, params: unknown) => void calls.push([method, params]),
      } as unknown as ServiceContext;
      const handlers = createSetup({ context, read: async () => ({ onboarding: asking, services: services([]), browser: false }) });
      const saved = () => calls.filter(([method]) => method === 'suites.setParameters').map(([, params]) => (params as { values: unknown }).values);
      await handlers['setup.answer']({ suiteId: 'abcdefgh', step: 'profile' });
      expect(saved()).toEqual([]);
      // The Linux re-test: the site came from the profile and the other question went to Later, so the site goes in now.
      await handlers['setup.later']({ suiteId: 'abcdefgh', step: 'q:postsPerWeek' });
      expect(saved()).toEqual([{ site: 'https://acme.example' }]);
      await handlers['setup.skip']({ suiteId: 'abcdefgh', skipped: true });
      expect(saved()).toHaveLength(1);
      // Answered after all: both go in once.
      await handlers['setup.answer']({ suiteId: 'abcdefgh', step: 'q:postsPerWeek', value: 3 });
      expect(saved()).toEqual([{ site: 'https://acme.example' }, { site: 'https://acme.example', postsPerWeek: 3 }]);
      // A save that failed is said, and Try again sends the same values once more.
      mkdirSync(join(dataDir, 'suites', 'abcdefgh'), { recursive: true });
      writeFileSync(join(dataDir, 'suites', 'abcdefgh', 'job.json'), JSON.stringify({ kind: 'parameters', status: 'failed', error: 'The agent stopped.' }));
      expect((await handlers['setup.get']({ suiteId: 'abcdefgh' })).applyError).toBe('The agent stopped.');
      // A system error reads in plain words, its own text kept for Details (the Linux re-test's raw EACCES).
      const raw = "EACCES: permission denied, open '/home/tester/seo-studio-6/preferences.md'";
      writeFileSync(join(dataDir, 'suites', 'abcdefgh', 'job.json'), JSON.stringify({ kind: 'parameters', status: 'failed', error: raw }));
      const plain = { applyError: 'Halfdesk couldn’t write to this suite’s folder. Check its permissions.', applyErrorDetail: raw };
      expect(await handlers['setup.get']({ suiteId: 'abcdefgh' })).toMatchObject(plain);
      // As the edit jobs write it now: the plain words, with the system's text beside them.
      writeFileSync(join(dataDir, 'suites', 'abcdefgh', 'job.json'), JSON.stringify({ kind: 'parameters', status: 'failed', error: plain.applyError, errorDetail: raw }));
      expect(await handlers['setup.get']({ suiteId: 'abcdefgh' })).toMatchObject(plain);
      // A save at work says so only when an agent rewords the suite: code saving the values alone says nothing.
      const updating = 'Updating 2 lines in the suite that still say the old value.';
      writeFileSync(join(dataDir, 'suites', 'abcdefgh', 'job.json'), JSON.stringify({ kind: 'parameters', status: 'working', updating }));
      expect(await handlers['setup.get']({ suiteId: 'abcdefgh' })).toMatchObject({ updating, applyError: null });
      writeFileSync(join(dataDir, 'suites', 'abcdefgh', 'job.json'), JSON.stringify({ kind: 'parameters', status: 'working', updating: null }));
      expect((await handlers['setup.get']({ suiteId: 'abcdefgh' })).updating).toBeNull();
      await handlers['setup.applyAgain']({ suiteId: 'abcdefgh' });
      expect(saved()).toHaveLength(3);
      expect(saved().at(-1)).toEqual({ site: 'https://acme.example', postsPerWeek: 3 });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("the dashboard's checklist", () => {
  it('stays open or folded per suite, without counting as opening setup', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'dash-setup-'));
    try {
      const context = { dataDir, settings: { get: () => defaultSettings() }, emit: () => {}, call: async () => {} } as unknown as ServiceContext;
      const handlers = createSetup({ context, read: async () => ({ onboarding, services: services([]), browser: false }) });
      expect((await handlers['setup.get']({ suiteId: 'abcdefgh' })).expanded).toBe(false);
      expect((await handlers['setup.expand']({ suiteId: 'abcdefgh', expanded: true })).expanded).toBe(true);
      expect((await handlers['setup.get']({ suiteId: 'other123' })).expanded).toBe(false);
      // Only how the dashboard shows it: the suite's first open still shows the setup chat.
      expect(readOnboarding(dataDir, 'abcdefgh').opened).toBe(false);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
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
