import {
  BROWSER_NEED,
  catalogService,
  type CatalogService,
  type CompanyBasics,
  type DeclaredFeature,
  type DeclaredService,
  type InputValue,
  type ProfilePart,
  type RequirementItem,
  type ServiceCatalog,
  type SetupFeature,
  type SetupLeft,
  type SetupQuestion,
  type SetupState,
  type SetupStep,
  type SuiteOnboarding,
} from '@halfdesk/types';

/**
 * M11: the setup chat's and the connect card's state, from what a suite declares (`declares.onboarding`), what it
 * needs (its requirements) and the person's progress. Pure, so the app and `halfdesk dev` agree.
 */

/**
 * M11: how each of a suite's services is connected, read from its requirements: its official MCP server (the need
 * named after the service) signed in and linked, or every one of its keys stored and linked. Pure, so the connect
 * card, a run's wait and the connection helper agree.
 */
export interface ServiceState {
  service: DeclaredService;
  entry: CatalogService | null;
  title: string;
  via: 'mcp' | 'key' | 'cli' | null;
}

const met = (items: RequirementItem[], id: string) => items.find((item) => item.id === id)?.state === 'met';

/**
 * `cliSignedIn`: whether a command-line tool (`gh`) is installed and says it's signed in, as last checked. A service
 * that takes its catalog CLI (`cli: official`) is connected that way too.
 */
export function serviceStates(
  onboarding: SuiteOnboarding | undefined,
  items: RequirementItem[],
  catalog: ServiceCatalog,
  cliSignedIn: (command: string) => boolean = () => false,
): ServiceState[] {
  return (onboarding?.services ?? []).map((service) => {
    const entry = catalogService(catalog, service.id);
    const mcp = service.mcp && met(items, `mcp:${service.id}`);
    const key = service.keys.length > 0 && service.keys.every((name) => met(items, `key:${name}`));
    const cli = service.cli && !!entry?.cli && cliSignedIn(entry.cli.command);
    return { service, entry, title: service.title ?? entry?.title ?? service.id, via: mcp ? 'mcp' : key ? 'key' : cli ? 'cli' : null };
  });
}

/** The service a requirement belongs to (its MCP need, or one of its keys), by id. */
export function serviceOf(onboarding: SuiteOnboarding | undefined, requirementId: string): string | null {
  for (const service of onboarding?.services ?? []) {
    if (service.mcp && requirementId === `mcp:${service.id}`) return service.id;
    if (service.keys.some((name) => requirementId === `key:${name}`)) return service.id;
  }
  return null;
}

/**
 * Whether the person's browser is needed: a picked feature needs it (`needs: [browser]`). A suite whose features don't
 * name the browser, or whose browser features are all off, uses it only when it's there (optional). `off`: the browser
 * features left off, for the hint that says what turning one on adds. `picked`: the person's choice, null until they
 * choose (then the recommended ones count).
 */
export function browserUse(onboarding: SuiteOnboarding | undefined, picked: string[] | null): { needed: boolean; off: DeclaredFeature[] } {
  const features = (onboarding?.features ?? []).filter((feature) => feature.needs.flat().includes(BROWSER_NEED));
  const on = (feature: DeclaredFeature) => (picked ? picked.includes(feature.id) : feature.recommended);
  return { needed: features.some(on), off: features.filter((feature) => !on(feature)) };
}

/** The person's setup progress for one suite (the app keeps it in `onboarding.json`). */
export interface SetupProgress {
  /** Service ids set to Later. */
  later: string[];
  /** Steps answered, and steps set to Later, by id. */
  done: string[];
  laterSteps: string[];
  /** The questions' answers, by what they save. */
  answers: Record<string, InputValue>;
  /** The features picked; null until chosen. */
  features: string[] | null;
  opened: boolean;
  skipped: boolean;
  dismissed: boolean;
}

/** About how long one thing left takes, for "about 1 minute left". */
const SECONDS_PER_THING = 15;

/** Whether the profile already holds a part, from this suite or another. */
const KNOWN: Record<ProfilePart, (profile: CompanyBasics) => boolean> = {
  business: (profile) => !!profile.name.trim() && !!profile.description.trim(),
  voice: (profile) => !!profile.voice?.trim(),
  audience: (profile) => !!profile.audience?.trim(),
  brand: (profile) => !!profile.logo?.trim() || (profile.colors?.length ?? 0) > 0,
};

/** Setup answer names that mean the person's website, with case, `_` and `-` aside (`siteUrl`, `website_url`). */
const WEBSITE_NAMES = new Set(['site', 'siteurl', 'siteaddress', 'website', 'websiteurl', 'websiteaddress', 'web', 'weburl', 'webaddress', 'homepage', 'homepageurl', 'domain', 'sitedomain']);

/** A typed-answer question (no choices) whose answer is the person's website. */
const asksWebsite = (question: SetupQuestion): boolean =>
  question.choices.length === 0 && WEBSITE_NAMES.has(question.saves.toLowerCase().replace(/[-_\s]/g, ''));

/** A website's host (`https://www.acme.com/shop` → www.acme.com), or the text itself when it isn't an address. */
function hostOf(website: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(website) ? website : `https://${website}`).hostname || website;
  } catch {
    return website;
  }
}

/**
 * The answers the About you profile already gives, for the questions not answered yet: a website question takes the
 * profile's website (a `domain` its host), so setup doesn't ask for it again. By what they save.
 */
export function profileAnswers(onboarding: SuiteOnboarding | undefined, answers: Record<string, InputValue>, profile: CompanyBasics): Record<string, InputValue> {
  const website = profile.website.trim();
  const found: Record<string, InputValue> = {};
  if (!website) return found;
  for (const question of onboarding?.questions ?? []) {
    if (answers[question.saves] !== undefined || !asksWebsite(question)) continue;
    found[question.saves] = /domain$/i.test(question.saves) ? hostOf(website) : website;
  }
  return found;
}

export interface SetupInput {
  suiteId: string;
  onboarding: SuiteOnboarding | undefined;
  services: ServiceState[];
  store: SetupProgress;
  profile: CompanyBasics;
  /** M12: the person's browser, for a suite that declares `browser:`; null when it doesn't. */
  browser: { connected: boolean } | null;
}

/**
 * The setup chat's state (pure, for tests). M12: the connect step shows the browser's card next to the services' when
 * the suite has a setup and declares `browser:` (with features: when a picked one needs the browser, or none names it).
 * A suite with `browser:` and no setup (`has` false) gets no setup chat for it: its browser is connected when a run
 * first needs it (the run waits) or in Settings → Browser.
 */
export function setupState({ suiteId, onboarding, services, store, profile, browser }: SetupInput): SetupState {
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
    browser: feature.needs.flat().includes(BROWSER_NEED),
  }));
  // With features, the picked ones' services; without, every service the suite has.
  const wanted = features.length > 0 ? [...new Set(features.filter((feature) => feature.on).flatMap((feature) => feature.services))] : [...serviceIds];
  const connected = (id: string) => services.find((state) => state.service.id === id)?.via != null;
  const browserWanted = has && browser !== null && (!features.some((feature) => feature.browser) || features.some((feature) => feature.on && feature.browser));
  const browserLeft = browserWanted && !browser?.connected;

  const steps: SetupStep[] = [];
  if (has && onboarding!.profile.length > 0) {
    steps.push({ kind: 'profile', id: 'profile', state: stateOf('profile'), parts: onboarding!.profile, known: onboarding!.profile.every((part) => KNOWN[part](profile)) });
  }
  if (features.length > 0) steps.push({ kind: 'features', id: 'features', state: stateOf('features') });
  if (wanted.length > 0 || browserWanted) {
    // Already connected (by another suite, or before this setup) counts as done.
    const state = wanted.every(connected) && !browserLeft ? 'done' : stateOf('connect');
    steps.push({ kind: 'connect', id: 'connect', state, services: wanted, browser: browserWanted });
  }
  // The profile's website answers a question asking for it, until the person answers it themselves.
  const fromProfile = profileAnswers(onboarding, store.answers, profile);
  for (const question of onboarding?.questions ?? []) {
    const id = `q:${question.saves}`;
    const answer = store.answers[question.saves] ?? fromProfile[question.saves] ?? null;
    steps.push({ kind: 'question', id, state: answer !== null ? 'done' : stateOf(id), question, answer });
  }
  if (onboarding?.firstWin) steps.push({ kind: 'firstWin', id: 'firstWin', state: stateOf('firstWin'), firstWin: onboarding.firstWin });

  const left: SetupLeft[] = [];
  for (const item of steps) {
    if (item.kind === 'profile' && item.state !== 'done') left.push({ id: 'profile', kind: 'profile', title: 'Tell it about your business', service: null, later: item.state === 'later' });
    if (item.kind === 'question' && item.state !== 'done') left.push({ id: item.id, kind: 'question', title: item.question.ask, service: null, later: item.state === 'later' });
  }
  for (const id of wanted.filter((service) => !connected(service))) {
    const state = services.find((item) => item.service.id === id)!;
    left.push({ id: `service:${id}`, kind: 'service', title: `Connect ${state.title}`, service: id, later: store.later.includes(id) });
  }
  if (browserLeft) left.push({ id: 'browser', kind: 'browser', title: 'Connect your browser', service: null, later: store.later.includes('browser') });
  // The same things `left` counts, done: the profile saved, questions answered, wanted services and the browser connected.
  const done =
    steps.filter((item) => (item.kind === 'profile' || item.kind === 'question') && item.state === 'done').length +
    wanted.filter(connected).length +
    (browserWanted && !browserLeft ? 1 : 0);

  return {
    suiteId,
    has,
    steps,
    features,
    next: steps.find((item) => item.state === 'todo')?.id ?? null,
    progress: { done, total: done + left.length, minutesLeft: left.length === 0 ? 0 : Math.max(1, Math.round((left.length * SECONDS_PER_THING) / 60)) },
    skipped: store.skipped,
    fresh: has && !store.opened,
    left,
    dismissed: store.dismissed,
  };
}
