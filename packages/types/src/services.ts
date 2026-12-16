import { z } from 'zod';
import { CompanyBasics, KeyName } from './environment';
import type { Contract } from './rpc';
import { CliStatus } from './clis';
import { FirstWin, ProfilePart, ServiceId, SetupQuestion } from './setup';
import { InputValue, SuiteId } from './suites';

/**
 * M11: the services a suite connects to, as the connect card shows them: the suite's `services:` merged with the
 * catalog (`catalog.ts`), and how each is connected now. The card is the same everywhere: the setup chat, the
 * just-in-time popup, the checklist and Connect. MCP sign-in comes first; the key is the fallback.
 */

export const ServiceKeyField = z.object({
  /** The environment variable scripts read, which is also the key's name in the keychain. */
  env: z.string(),
  title: z.string(),
  /** False for a value that isn't secret, such as a site address: an ordinary field, shown as typed. */
  secret: z.boolean(),
  placeholder: z.string().nullable(),
  /** In the keychain and linked to the suite. */
  stored: z.boolean(),
});
export type ServiceKeyField = z.infer<typeof ServiceKeyField>;

export const SuiteService = z.object({
  id: ServiceId,
  title: z.string(),
  /** One line on what it is, from the catalog. */
  about: z.string().nullable(),
  /** The service's site, for its logo; null outside the catalog. */
  domain: z.string().nullable(),
  logo: z.string().nullable(),
  /** Whether a free plan is enough (null: unknown), and a line on the price. */
  free: z.boolean().nullable(),
  note: z.string().nullable(),
  /** How it's connected now; null while it isn't. `cli`: its command-line tool is installed and signed in. */
  via: z.enum(['mcp', 'key', 'cli']).nullable(),
  /** Its official MCP server, signed in with OAuth: offered first. Null when there's none (or the suite didn't take it). */
  signIn: z.object({ serverId: z.string().nullable(), signedIn: z.boolean() }).nullable(),
  /** The key fallback; null when signing in is the only way. */
  key: z
    .object({
      fields: z.array(ServiceKeyField).min(1),
      /** The exact page where the key is made, built for this person when it can be; null until `linkNeeds` are filled, or when there's none. */
      link: z.string().nullable(),
      /** Non-secret fields the link is built from (a site address), still empty. */
      linkNeeds: z.array(z.string()),
      /** The link as a template (`{{WORDPRESS_URL}}/wp-admin/…`), so the card builds it as the address is typed. */
      template: z.string().nullable(),
      steps: z.array(z.string()),
      /** True when a saved key is checked at once ("Connected as …"). */
      checks: z.boolean(),
    })
    .nullable(),
  /**
   * Its official command-line tool, when the suite takes it (`cli: official`): Install, then Sign in, then Signed in.
   * Offered first; null when the suite doesn't use one.
   */
  cli: CliStatus.nullable(),
  /** "Connected as …", from the last check of its key; null when unknown. */
  account: z.string().nullable(),
  /** The features that need it, by title (what connecting it unlocks). */
  usedBy: z.array(z.string()),
  /** The person chose Later for it in setup. */
  later: z.boolean(),
});
export type SuiteService = z.infer<typeof SuiteService>;

/** A key's instant check. `ok` null: the service has no check, so it's taken as given. */
export const KeyCheckResult = z.object({ ok: z.boolean().nullable(), account: z.string().nullable(), error: z.string().nullable() });
export type KeyCheckResult = z.infer<typeof KeyCheckResult>;

const service = z.object({ suiteId: SuiteId, service: ServiceId });

// ---- The setup chat (M11): one shared flow for every suite, from `declares.onboarding` ----------------------------

/** `done`: answered; `later`: skipped for now (it's left on the checklist); `todo`: not reached yet. */
export const SetupStepState = z.enum(['todo', 'done', 'later']);
export type SetupStepState = z.infer<typeof SetupStepState>;

/**
 * The setup chat's steps, in order, only those the suite declares: the shared profile, the features, connecting what
 * the picked features need, each question, and the optional first result. Ids: `profile`, `features`, `connect`,
 * `q:<saves>`, `firstWin`.
 */
export const SetupStep = z.discriminatedUnion('kind', [
  /** `known`: the About you profile already has what it needs (from another suite), so one tap confirms it. */
  z.object({ kind: z.literal('profile'), id: z.literal('profile'), state: SetupStepState, parts: z.array(ProfilePart), known: z.boolean() }),
  z.object({ kind: z.literal('features'), id: z.literal('features'), state: SetupStepState }),
  /**
   * The services the picked features need, by id, and (M12) `browser`: the suite declares `browser:`, so the step shows
   * the browser's connect card next to the service cards. Done once every one is connected.
   */
  z.object({ kind: z.literal('connect'), id: z.literal('connect'), state: SetupStepState, services: z.array(ServiceId), browser: z.boolean() }),
  /**
   * `answer`: the person's, or the About you profile's website for a typed question asking for it (`saves: site`,
   * `website`, `domain` …), which then counts as answered.
   */
  z.object({ kind: z.literal('question'), id: z.string(), state: SetupStepState, question: SetupQuestion, answer: InputValue.nullable() }),
  z.object({ kind: z.literal('firstWin'), id: z.literal('firstWin'), state: SetupStepState, firstWin: FirstWin }),
]);
export type SetupStep = z.infer<typeof SetupStep>;

export const SetupFeature = z.object({
  id: z.string(),
  title: z.string(),
  unlocks: z.string().nullable(),
  recommended: z.boolean(),
  /** Picked: the person's choice, or the recommended ones until they choose. */
  on: z.boolean(),
  /** Its services, by id, connected or not (any one of a group meets it). */
  services: z.array(ServiceId),
  /** It works in the person's browser (`needs: [browser]`): the browser is needed only while a feature like it is on. */
  browser: z.boolean(),
});
export type SetupFeature = z.infer<typeof SetupFeature>;

/** One thing left, for the dashboard's "Setup · N things left" checklist; each opens its connect card or question. */
export const SetupLeft = z.object({
  id: z.string(),
  /** M12 `browser`: connect the person's browser (`id: 'browser'`), for a suite with `browser:`. */
  kind: z.enum(['profile', 'service', 'question', 'browser']),
  title: z.string(),
  /** A service's id (`kind: service`). */
  service: ServiceId.nullable(),
  /** Set to Later. */
  later: z.boolean(),
});
export type SetupLeft = z.infer<typeof SetupLeft>;

export const SetupState = z.object({
  suiteId: SuiteId,
  /** False when the suite declares no setup (no `profile`, `features`, `services` or `setup.questions`). */
  has: z.boolean(),
  steps: z.array(SetupStep),
  features: z.array(SetupFeature),
  /** The step to ask next; null when every step is answered or set to Later. */
  next: z.string().nullable(),
  /**
   * "3 of 8 done · about 2 minutes left": the things `left` counts (the profile, each question, each wanted service, the
   * browser), so `total` is `done` + `left.length`. The setup chat's own "Setup · 2 of 5" counts its steps.
   */
  progress: z.object({ done: z.number().int(), total: z.number().int(), minutesLeft: z.number().int() }),
  /** "Skip setup": the dashboard shows; the checklist and Continue setup still offer what's left. */
  skipped: z.boolean(),
  /** The setup chat hasn't been opened yet: the suite's first open shows it. */
  fresh: z.boolean(),
  left: z.array(SetupLeft),
  /** The dashboard's checklist was dismissed. */
  dismissed: z.boolean(),
  /** The dashboard's checklist is open: it starts as one line, and each suite keeps it open or closed (`setup.expand`). */
  expanded: z.boolean().optional(),
  /**
   * Why setup's answers couldn't be saved into the suite (its last parameters save failed), or null. The setup chat
   * says so with Try again (`setup.applyAgain`), so a dashboard's "Add your site" never leads to a finished setup.
   * A system error comes in plain words ("Halfdesk couldn't write to this suite's folder…"), its own text in
   * `applyErrorDetail`.
   */
  applyError: z.string().nullable().optional(),
  /** The system's own error behind `applyError` (`EACCES: permission denied, open '…'`), for Details. */
  applyErrorDetail: z.string().nullable().optional(),
  /**
   * While an agent updates the suite after the answers were saved, why, in one line ("Updating 2 lines in the suite that
   * still say the old value."). Null when code saved them alone, as it does unless a file still states an old value.
   */
  updating: z.string().nullable().optional(),
});
export type SetupState = z.infer<typeof SetupState>;

/** What reading a website found, for the profile card (Looks good / Edit). Empty strings: not found. */
export const SiteProfile = z.object({
  name: z.string(),
  website: z.string(),
  description: z.string(),
  language: z.string(),
  /** An https image: the site's touch icon, logo or share image. */
  logo: z.string(),
  /** Hex colours, most used first. */
  colors: z.array(z.string()),
  // The agent's reading fills these from the site's pages; the head read leaves them empty.
  /** The country they're based in, when the site says. */
  country: z.string(),
  /** Who they serve. */
  audience: z.string(),
  /** Their tone, and words their own copy uses. */
  voice: z.string(),
});
export type SiteProfile = z.infer<typeof SiteProfile>;

/**
 * "Drop your website link": the page's head gives the card at once, then the person's own agent reads the home page and
 * a few key pages in the background. `reading`: the agent is at it; `done`: its reading is in `profile`; `headOnly`:
 * there was no agent, it failed, timed out or was stopped, or the site couldn't be opened, and `profile` is what the
 * page's head says, or only the address (`note` says why). Every address is taken: none is refused.
 */
export const SiteRead = z.object({
  id: z.string(),
  /** The address read (https). */
  url: z.string(),
  suiteId: SuiteId.nullable(),
  status: z.enum(['reading', 'done', 'headOnly']),
  /** The best so far: the head read (or only the address, when the page couldn't be opened), then the agent's. */
  profile: SiteProfile,
  /** The pages the agent read. */
  pages: z.array(z.string()),
  /** What the agent did, as it goes (the last few lines). */
  progress: z.array(z.string()),
  modelLabel: z.string().nullable(),
  /** `headOnly`: why the agent's reading isn't there, in one line. */
  note: z.string().nullable(),
  startedAt: z.number(),
});
export type SiteRead = z.infer<typeof SiteRead>;

const readId = z.object({ readId: z.string().min(1).max(100) });

const step = z.object({ suiteId: SuiteId, step: z.string().min(1).max(120) });

export const servicesApi = {
  /** The suite's services, merged with the catalog, each with how it's connected now. */
  'services.list': { params: z.object({ suiteId: SuiteId }), result: z.array(SuiteService) },
  /**
   * Signs in to the service's official MCP server: adds it to Halfdesk (once, shared by every suite), links it, and
   * starts the browser sign-in (`mcp.openUrl`); the result comes as `mcp.changed`.
   */
  'services.signIn': { params: service, result: z.object({ url: z.string() }) },
  /**
   * The key fallback, from the connect card's secure fields only (never the chat or a dashboard): each value goes
   * straight to the keychain under its field's name, is linked to the suite, and is checked at once.
   */
  'services.saveKeys': {
    params: service.extend({ values: z.record(KeyName, z.string().min(1).max(4096)) }),
    result: z.object({ service: SuiteService, check: KeyCheckResult }),
  },
  /** Checks the stored key again ("Connected as …"). */
  'services.check': { params: service, result: KeyCheckResult },
  /** "Later" in setup or the popup: it's asked again when it's needed. False takes it back. */
  'services.later': { params: service.extend({ later: z.boolean() }), result: SuiteService },

  /** The suite's setup chat and checklist: its steps, what's next, progress and what's left. */
  'setup.get': { params: z.object({ suiteId: SuiteId }), result: SetupState },
  /**
   * Answers a step: `features` takes the picked ids, a question its value; `profile`, `connect` and `firstWin` take
   * none (the profile is saved with `company.set`, services through the connect card, the first result is a run).
   */
  'setup.answer': {
    params: step.extend({ features: z.array(z.string()).optional(), value: InputValue.optional() }),
    result: SetupState,
  },
  /** Later on a step: it's skipped for now and stays on the checklist. `later: false` takes it back (Connect now). */
  'setup.later': { params: step.extend({ later: z.boolean().optional() }), result: SetupState },
  /** "Skip setup" (true), or Continue setup (false). */
  'setup.skip': { params: z.object({ suiteId: SuiteId, skipped: z.boolean() }), result: SetupState },
  /** Hides (or shows again) the dashboard's checklist. */
  'setup.dismiss': { params: z.object({ suiteId: SuiteId, dismissed: z.boolean() }), result: SetupState },
  /** Opens the dashboard's checklist (true) or folds it back to one line; kept per suite. */
  'setup.expand': { params: z.object({ suiteId: SuiteId, expanded: z.boolean() }), result: SetupState },
  /** Saves setup's answered parameters into the suite again, after a save that failed. */
  'setup.applyAgain': { params: z.object({ suiteId: SuiteId }), result: SetupState },
  /**
   * Reads a website (https, public hosts only) for the About you profile: answers with what the page's head says (name,
   * what it does, logo, colours), while the person's agent (the suite's, else the default) reads more of the site in
   * the background; follow it with `setup.siteChanged`. A read of the same address that's still going is answered again.
   */
  'setup.readSite': { params: z.object({ url: z.string().min(3).max(500), suiteId: SuiteId.optional() }), result: SiteRead },
  /** A website read, as it is now. */
  'setup.siteRead': { params: readId, result: SiteRead },
  /** Stops the agent's reading: the head read stands. */
  'setup.siteStop': { params: readId, result: SiteRead },
  /**
   * The profile's logo as a data: URL, for the profile card (the window loads no outside images): fetched like a site's
   * page (public hosts only), an image of at most 256 KB. Null when it can't be fetched or isn't such an image.
   */
  'setup.logo': { params: z.object({ url: z.string().min(1).max(1000) }), result: z.object({ dataUrl: z.string().nullable() }) },
} satisfies Contract;
export type ServicesApi = typeof servicesApi;
