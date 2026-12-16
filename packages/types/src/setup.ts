import { z } from 'zod';

/**
 * M11: how a suite is set up, as `suite.yaml` declares it (`profile`, `features`, `services`, `setup.questions`,
 * `setup.firstWin`), and the contract scripts use to reach a connected service. The app runs one shared setup chat
 * from this; no suite writes its own onboarding screen.
 */

/** The parts of the shared "About you" profile a suite uses. Kept once, in Environment → About you. */
export const ProfilePart = z.enum(['business', 'voice', 'audience', 'brand']).meta({
  description:
    'A part of the shared "About you" profile: `business` (name, website, what they do), `voice` (tone, words to use and avoid), `audience` (who they serve) or `brand` (logo and colours).',
});
export type ProfilePart = z.infer<typeof ProfilePart>;

/** A setup answer: text, a number, or true or false (`InputValue`, repeated here: `suites.ts` imports this file). */
const AnswerValue = z.union([z.string(), z.number(), z.boolean()]);

/** A service's id: the catalog's id (`elevenlabs`), or the suite's own name for a service outside the catalog. */
export const ServiceId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and -, starting with a letter (up to 40).');
export type ServiceId = z.infer<typeof ServiceId>;

/** `needs` may name the browser (M10 `browser:`) as well as services and MCP servers. */
export const BROWSER_NEED = 'browser';

/** A feature the person can pick in the setup chat: one chip, with what it unlocks and what it needs connected. */
export const DeclaredFeature = z.object({
  id: z.string(),
  title: z.string(),
  /** One line on what it unlocks. */
  unlocks: z.string().nullable(),
  /**
   * What it needs connected. Each entry is met by any one of its names: a service (`services:`), an MCP server
   * (`mcp:`), or `browser`. `[['wordpress', 'ghost'], ['ahrefs']]` needs WordPress or Ghost, and Ahrefs.
   */
  needs: z.array(z.array(z.string())),
  /** On by default in the setup chat. */
  recommended: z.boolean(),
});
export type DeclaredFeature = z.infer<typeof DeclaredFeature>;

/**
 * A service the suite connects to (`services:`). With the same id as a catalog entry, it inherits the catalog's title,
 * MCP sign-in, key page, steps and key check; the suite's own `title`, `link` and `steps` override them.
 */
export const DeclaredService = z.object({
  id: ServiceId,
  /** The suite's own title, or null for the catalog's. */
  title: z.string().nullable(),
  /** True when the suite takes the catalog's official MCP server with OAuth sign-in (`mcp: official`), offered first. */
  mcp: z.boolean(),
  /** True when the agents run the catalog's official command-line tool for it (`cli: official`): installed and signed in. */
  cli: z.boolean(),
  /** The key fallback: the environment variables scripts read. Empty: MCP sign-in only. */
  keys: z.array(z.string()),
  /** The suite's own key page (a template may hold `{{NAME}}` of a non-secret key), or null for the catalog's. */
  link: z.string().nullable(),
  /** The suite's own short steps to get the key, or empty for the catalog's. */
  steps: z.array(z.string()),
});
export type DeclaredService = z.infer<typeof DeclaredService>;

/** Where a setup answer goes. */
export const AnswerTarget = z.enum(['parameter', 'answer']).meta({
  description:
    '`parameter`: the answer sets the parameter of that id (in `preferences.md`, changeable from the dashboard). `answer`: it is kept with the setup answers every agent sees under "Setup".',
});
export type AnswerTarget = z.infer<typeof AnswerTarget>;

/** A setup question, asked as quick-reply buttons (or a short answer when it has no choices). */
export const SetupQuestion = z.object({
  ask: z.string(),
  /** The quick replies, in order. Empty: a short typed answer. */
  choices: z.array(AnswerValue),
  /** The recommended answer, already selected. */
  default: AnswerValue.nullable(),
  /** The id the answer is saved under: a parameter's id, or a setup answer's name. Unique per suite. */
  saves: z.string(),
  into: AnswerTarget,
});
export type SetupQuestion = z.infer<typeof SetupQuestion>;

/** An optional first result the setup chat offers at the end, such as "Check your site now". */
export const FirstWin = z.object({
  kind: z.enum(['action', 'workflow']),
  /** The action's name or the workflow's id. */
  id: z.string(),
  /** The button's label. */
  title: z.string(),
});
export type FirstWin = z.infer<typeof FirstWin>;

/** Everything the shared setup chat runs for one suite. Present only when the suite declares any of it. */
export const SuiteOnboarding = z.object({
  profile: z.array(ProfilePart),
  features: z.array(DeclaredFeature),
  services: z.array(DeclaredService),
  questions: z.array(SetupQuestion),
  firstWin: FirstWin.nullable(),
});
export type SuiteOnboarding = z.infer<typeof SuiteOnboarding>;

/** A finding of the setup rules (`halfdesk validate` and the Marketplace's package check), on a line of `suite.yaml`. */
export const SetupFinding = z.object({
  severity: z.enum(['error', 'warning']),
  line: z.number().int().nullable(),
  message: z.string(),
  fix: z.string(),
});
export type SetupFinding = z.infer<typeof SetupFinding>;

// ---- The connection helper: how a script reaches a connected service -----------------------------------------------

/**
 * A script (an action's `run` file) reaches the suite's services through Halfdesk, over loopback HTTP, whichever way the
 * person connected each one: MCP sign-in (the script calls tools through Halfdesk's proxy) or a key (the script gets the
 * values). Keys also still arrive as environment variables, so a script that only reads env keeps working.
 *
 * - `GET  {HALFDESK_SERVICES_URL}/{service}` answers a `ServiceConnection`.
 * - `POST {HALFDESK_SERVICES_URL}/{service}/tools/{tool}`, with the tool's arguments as the JSON body, answers the MCP
 *   tool's `CallToolResult` (`{ content, structuredContent?, isError? }`). Gated tools wait for approval, as an agent's
 *   call does.
 *
 * Every request sends `Authorization: Bearer {HALFDESK_SERVICES_TOKEN}`. While a service isn't connected, the run
 * pauses (its timeout too), the connect card opens as a popup with a notification, and the request answers once the
 * person connects. So no HTTP client times out, a request waits at most about a minute: a 202 `ServiceWaiting` means
 * "still waiting for the person, send the same request again". With `?wait=0` it answers at once instead. A 409
 * `ServiceError` means not connected (with `wait=0`, or the person chose Later); a script then goes on without the
 * service or stops with a clear message.
 */
export const SERVICES_URL_ENV = 'HALFDESK_SERVICES_URL';
export const SERVICES_TOKEN_ENV = 'HALFDESK_SERVICES_TOKEN';

export const ServiceConnection = z.discriminatedUnion('via', [
  z.object({ service: ServiceId, via: z.literal('mcp') }),
  /** The key's values, by environment variable name. */
  z.object({ service: ServiceId, via: z.literal('key'), keys: z.record(z.string(), z.string()) }),
  /** Connected through its command-line tool, installed and signed in: run that command (such as `gh`) yourself. */
  z.object({ service: ServiceId, via: z.literal('cli'), command: z.string() }),
]);
export type ServiceConnection = z.infer<typeof ServiceConnection>;

export const ServiceWaiting = z.object({ status: z.literal('waiting'), service: ServiceId });
export type ServiceWaiting = z.infer<typeof ServiceWaiting>;

export const ServiceError = z.object({
  error: z.enum(['not_connected', 'unknown_service', 'connected_by_key', 'needs_sign_in']),
  service: z.string(),
  message: z.string(),
});
export type ServiceError = z.infer<typeof ServiceError>;
