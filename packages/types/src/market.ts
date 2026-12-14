import { z } from 'zod';
import { ImportInfo } from './imports';
import { GateKind, MediaId, SuiteId } from './suites';
import { PermissionMode, Tier } from './agents';
import type { Contract } from './rpc';

/**
 * M8: the AI Suites marketplace. Two halves share these schemas:
 * - the server's public HTTP API (`MARKET_HTTP`), which the app's orchestrator, the website and the server's own tests
 *   read, and the admin API only the owner calls;
 * - the app's own methods (`marketApi`), which the UI and the chat call on the orchestrator.
 * Public requests carry no ids and no cookies: only the app version, OS and channel (privacy rule, 2026-11-30).
 */

// ---- Shared values ----

/** A suite's address in the marketplace, chosen at its first publish and never changed. */
export const MarketSlug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, 'Lowercase letters, digits and dashes, up to 64.');
export type MarketSlug = z.infer<typeof MarketSlug>;

export const PublisherHandle = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'Lowercase letters, digits and dashes, up to 40.');
export type PublisherHandle = z.infer<typeof PublisherHandle>;

/** A published suite's version: plain `major.minor.patch`, each publish higher than the last. */
export const MarketVersion = z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/, 'A version like 1.2.0.');
export type MarketVersion = z.infer<typeof MarketVersion>;

export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

export const MarketCategory = z.enum([
  'ecommerce',
  'marketing',
  'sales',
  'content',
  'research',
  'finance',
  'accounting',
  'legal',
  'hr',
  'operations',
  'engineering',
  'other',
]);
export type MarketCategory = z.infer<typeof MarketCategory>;

/** Shown in the app and on the site. */
export const MARKET_CATEGORY_TITLES: Record<MarketCategory, string> = {
  ecommerce: 'E-commerce',
  marketing: 'Marketing',
  sales: 'Sales',
  content: 'Content',
  research: 'Research',
  finance: 'Finance',
  accounting: 'Accounting',
  legal: 'Legal',
  hr: 'HR',
  operations: 'Operations',
  engineering: 'Engineering',
  other: 'Other',
};

/**
 * On a publisher, shown on each of their suites. `official`: Halfdesk's own. `verified`: an outside author whose
 * identity the owner checked, published on their behalf with credit. Null: neither.
 */
export const PublisherBadge = z.enum(['official', 'verified']);
export type PublisherBadge = z.infer<typeof PublisherBadge>;

/**
 * Ed25519 over `signedMessage(slug, version, sha256)` (`@halfdesk/importer`'s `sign.ts`), made on the publisher's
 * machine. `keyId` is the first 16 hex characters of the sha256 of the raw public key.
 */
export const MarketSignature = z.object({
  keyId: z.string().regex(/^[0-9a-f]{16}$/),
  /** Base64 of the 64-byte signature. */
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});
export type MarketSignature = z.infer<typeof MarketSignature>;

// ---- Public API shapes ----

export const MarketPublisherRef = z.object({ handle: PublisherHandle, name: z.string().max(80), badge: PublisherBadge.nullable() });
export type MarketPublisherRef = z.infer<typeof MarketPublisherRef>;

export const MarketPublisher = MarketPublisherRef.extend({
  bio: z.string().max(500),
  url: z.string().url().max(300).nullable(),
  /** A GitHub user or organisation name. */
  github: z.string().max(39).nullable(),
  avatar: MediaId.nullable(),
  /** Listed suites. */
  suites: z.number().int().nonnegative(),
  joinedAt: z.number(),
});
export type MarketPublisher = z.infer<typeof MarketPublisher>;

export const MarketRating = z.object({
  /** 0 when there are no ratings. */
  average: z.number().min(0).max(5),
  count: z.number().int().nonnegative(),
});
export type MarketRating = z.infer<typeof MarketRating>;

/** A suite in a list or a grid. */
export const MarketSuiteCard = z.object({
  slug: MarketSlug,
  name: z.string().max(80),
  tagline: z.string().max(140),
  category: MarketCategory,
  publisher: MarketPublisherRef,
  icon: MediaId.nullable(),
  version: MarketVersion,
  /** Fresh installs, counted with no id. */
  installs: z.number().int().nonnegative(),
  rating: MarketRating,
  updatedAt: z.number(),
});
export type MarketSuiteCard = z.infer<typeof MarketSuiteCard>;

/** What a suite can do, read by the server from its manifest at publish (never from the publisher's words). */
export const MarketPermissions = z.object({
  keys: z.array(z.object({ name: z.string().max(100), purpose: z.string().max(300).nullable() })).max(100),
  domains: z.array(z.string().max(253)).max(200),
  mcpServers: z.array(z.string().max(100)).max(100),
  gates: z.array(z.object({ kind: GateKind, what: z.string().max(200) })).max(200),
  /** Typed actions (M6d), by title. */
  actions: z.array(z.string().max(120)).max(200),
  /** Tools a run needs on the machine (ffmpeg, Python…). */
  requirements: z.array(z.string().max(100)).max(100),
  minTier: Tier.nullable(),
  /**
   * M10: the suite drives the person's own browser, signed in as them (`browser:`); `vision` adds clicks by position.
   * Optional: listings and packages from before M10 have none.
   */
  browser: z.object({ why: z.string().max(300).nullable(), vision: z.boolean() }).nullable().optional(),
});
export type MarketPermissions = z.infer<typeof MarketPermissions>;

export const MarketRelease = z.object({
  version: MarketVersion,
  publishedAt: z.number(),
  /** Markdown, rendered with no raw HTML. */
  changelog: z.string().max(5000),
  bytes: z.number().int().positive(),
  /** Of the `.dsuite` file. */
  sha256: Sha256Hex,
  signature: MarketSignature,
});
export type MarketRelease = z.infer<typeof MarketRelease>;

export const MarketScreenshot = z.object({ id: MediaId, caption: z.string().max(140) });
export type MarketScreenshot = z.infer<typeof MarketScreenshot>;

export const MarketSuiteDetail = MarketSuiteCard.extend({
  /** Markdown, rendered with no raw HTML. */
  description: z.string().max(20000),
  screenshots: z.array(MarketScreenshot).max(8),
  permissions: MarketPermissions,
  /** Newest first, up to 20. */
  releases: z.array(MarketRelease).min(1).max(20),
  /** The original authors, when the suite wraps someone else's open-source workflow. */
  credits: z.object({ name: z.string().max(100), url: z.string().url().max(300) }).nullable(),
  /** The suite's own `license:`. */
  license: z.string().max(100).nullable(),
  sourceUrl: z.string().url().max(300).nullable(),
  featured: z.boolean(),
});
export type MarketSuiteDetail = z.infer<typeof MarketSuiteDetail>;

export const MarketReview = z.object({
  id: z.string().regex(/^[0-9a-f]{24}$/),
  stars: z.number().int().min(1).max(5),
  /** Plain text; may be empty. */
  text: z.string().max(2000),
  version: MarketVersion,
  createdAt: z.number(),
});
export type MarketReview = z.infer<typeof MarketReview>;

export const MarketSort = z.enum(['popular', 'rating', 'new', 'name']);
export type MarketSort = z.infer<typeof MarketSort>;

export const MarketQuery = z.object({
  q: z.string().max(100).optional(),
  category: MarketCategory.optional(),
  publisher: PublisherHandle.optional(),
  /** Only suites by official or verified publishers. */
  badge: PublisherBadge.optional(),
  sort: MarketSort.optional(),
  /** From the previous page's `next`. */
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(60).optional(),
});
export type MarketQuery = z.infer<typeof MarketQuery>;

export const MarketSuiteList = z.object({
  suites: z.array(MarketSuiteCard),
  total: z.number().int().nonnegative(),
  next: z.string().max(200).nullable(),
});
export type MarketSuiteList = z.infer<typeof MarketSuiteList>;

export const MarketHome = z.object({
  featured: z.array(MarketSuiteCard).max(12),
  /** By official publishers, newest first. */
  official: z.array(MarketSuiteCard).max(12),
  newest: z.array(MarketSuiteCard).max(12),
  popular: z.array(MarketSuiteCard).max(12),
  /** Every category with at least one suite. */
  categories: z.array(z.object({ category: MarketCategory, count: z.number().int().positive() })),
  totals: z.object({ suites: z.number().int().nonnegative(), publishers: z.number().int().nonnegative() }),
});
export type MarketHome = z.infer<typeof MarketHome>;

export const MarketPublisherPage = z.object({ publisher: MarketPublisher, suites: z.array(MarketSuiteCard) });
export type MarketPublisherPage = z.infer<typeof MarketPublisherPage>;

export const MarketReviewList = z.object({ reviews: z.array(MarketReview), next: z.string().max(200).nullable() });
export type MarketReviewList = z.infer<typeof MarketReviewList>;

/**
 * Every listed suite's latest version. The app compares it with what it installed on the user's machine, so the server
 * never learns which suites anyone has.
 */
export const MarketIndex = z.object({
  suites: z.record(MarketSlug, z.object({ version: MarketVersion, sha256: Sha256Hex })),
  generatedAt: z.number(),
});
export type MarketIndex = z.infer<typeof MarketIndex>;

/**
 * A rating, from the app only, for an installed suite. `key` is random, made on the user's machine the first time
 * they rate and sent only with ratings; the server keeps its sha256. One rating per key and suite: a second replaces
 * the first.
 */
export const MarketRateRequest = z.object({
  key: z.string().regex(/^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url.'),
  stars: z.number().int().min(1).max(5),
  text: z.string().max(2000),
  version: MarketVersion,
});
export type MarketRateRequest = z.infer<typeof MarketRateRequest>;

/** Why a package is downloaded: only `install` counts. */
export const DownloadReason = z.enum(['install', 'update']);

// ---- Admin API (the owner's token) ----

export const PublisherInput = z.object({
  handle: PublisherHandle,
  name: z.string().min(1).max(80),
  bio: z.string().max(500).default(''),
  url: z.string().url().max(300).nullable().default(null),
  github: z.string().max(39).nullable().default(null),
  badge: PublisherBadge.nullable().default(null),
});
export type PublisherInput = z.infer<typeof PublisherInput>;

/**
 * The listing sent with a package (multipart field `listing`, JSON). The package itself is the `package` field, the
 * signature the `signature` field (JSON), screenshots `screenshot0` … `screenshot7` (PNG, JPEG or WebP, 2 MB each)
 * and the icon `icon` (optional; else the suite's own `icon.png`). Name, version, agents, licence and permissions come
 * from the package, never from here.
 */
export const PublishListing = z.object({
  slug: MarketSlug,
  publisher: PublisherHandle,
  category: MarketCategory,
  tagline: z.string().min(1).max(140),
  description: z.string().max(20000),
  changelog: z.string().max(5000),
  captions: z.array(z.string().max(140)).max(8).default([]),
  credits: z.object({ name: z.string().max(100), url: z.string().url().max(300) }).nullable().default(null),
  sourceUrl: z.string().url().max(300).nullable().default(null),
});
export type PublishListing = z.infer<typeof PublishListing>;

export const PublishResult = z.object({ slug: MarketSlug, version: MarketVersion, sha256: Sha256Hex });
export type PublishResult = z.infer<typeof PublishResult>;

/** A listing's fields the owner can change without a new version. */
export const ListingPatch = z.object({
  category: MarketCategory.optional(),
  tagline: z.string().min(1).max(140).optional(),
  description: z.string().max(20000).optional(),
  featured: z.boolean().optional(),
  /** Unlisted suites leave lists, search and the index; their page and packages still answer for installed copies. */
  listed: z.boolean().optional(),
});
export type ListingPatch = z.infer<typeof ListingPatch>;

/** The server's error body, on every 4xx and 5xx. */
export const MarketError = z.object({ error: z.string().max(2000) });

/**
 * The server's routes. Public ones take no credentials; admin ones need `Authorization: Bearer <admin token>`.
 * Paths are relative to the server URL.
 */
export const MARKET_HTTP = {
  home: 'GET /v1/home',
  suites: 'GET /v1/suites',
  suite: 'GET /v1/suites/:slug',
  reviews: 'GET /v1/suites/:slug/reviews',
  rate: 'POST /v1/suites/:slug/ratings',
  /** The `.dsuite` bytes; `?reason=install|update`. */
  package: 'GET /v1/suites/:slug/:version/package',
  publisher: 'GET /v1/publishers/:handle',
  index: 'GET /v1/index',
  media: 'GET /v1/media/:id',
  publishers: 'GET /admin/publishers',
  createPublisher: 'POST /admin/publishers',
  publish: 'POST /admin/suites',
  patchListing: 'PATCH /admin/suites/:slug',
  hideReview: 'DELETE /admin/reviews/:id',
  /** Uploads one update-feed file to a channel; the `.yml` files go last. */
  updateFile: 'PUT /admin/updates/:channel/:file',
  rollout: 'PATCH /admin/updates/:channel/rollout',
  /** The update feed, electron-builder's own layout: `latest.yml`, `latest-mac.yml`, `latest-linux.yml`, installers. */
  feed: 'GET /updates/:channel/:file',
  /** `BrowserExtensionListing`: whether the browser extension is live in the Chrome Web Store, and the owner's switch. */
  browserExtension: 'GET /v1/browser-extension',
  setBrowserExtension: 'PUT /admin/browser-extension',
  /** `ProviderDefaults`: each model provider's default model per slot, which the owner edits on the admin page. */
  providerDefaults: 'GET /v1/provider-defaults',
  setProviderDefaults: 'PUT /admin/provider-defaults',
} as const;

// ---- The app's own methods (the UI and the chat, on the orchestrator) ----

export const MarketSetup = z.object({
  /** The server URL this build talks to; null when the build has none (no domain yet). */
  serverUrl: z.string().nullable(),
});
export type MarketSetup = z.infer<typeof MarketSetup>;

/** A suite installed from the marketplace, as the app recorded it. */
export const MarketInstalled = z.object({ suiteId: SuiteId, slug: MarketSlug, version: MarketVersion });
export type MarketInstalled = z.infer<typeof MarketInstalled>;

export const MarketSuitePage = z.object({
  suite: MarketSuiteDetail,
  /** Set when this suite is installed here. */
  installed: MarketInstalled.nullable(),
  /** This machine's own rating of it, when it rated it. */
  myRating: z.object({ stars: z.number().int().min(1).max(5), text: z.string() }).nullable(),
});
export type MarketSuitePage = z.infer<typeof MarketSuitePage>;

export const MarketUpdate = MarketInstalled.extend({ latest: MarketVersion });
export type MarketUpdate = z.infer<typeof MarketUpdate>;

export const marketApi = {
  /** The server URL this build talks to. */
  'market.setup': { params: z.object({}), result: MarketSetup },
  'market.home': { params: z.object({}), result: MarketHome },
  'market.search': { params: MarketQuery, result: MarketSuiteList },
  'market.suite': { params: z.object({ slug: MarketSlug }), result: MarketSuitePage },
  'market.reviews': { params: z.object({ slug: MarketSlug, cursor: z.string().max(200).optional() }), result: MarketReviewList },
  'market.publisher': { params: z.object({ handle: PublisherHandle }), result: MarketPublisherPage },
  /** A stored image, as a data URL the renderer can show (its CSP allows `data:` images only). */
  'market.media': { params: z.object({ id: MediaId }), result: z.object({ dataUrl: z.string() }) },
  /**
   * M11: starts a one-click install and answers at once with its job (`install` set): it downloads the latest version,
   * checks its signature and every file's hash, sets it up and adds it, with no review, in `mode` (Auto when absent).
   * A slug already installing answers with that job; one whose install failed starts again (Try again).
   */
  'market.install': { params: z.object({ slug: MarketSlug, mode: PermissionMode.optional() }), result: ImportInfo },
  /** Installed marketplace suites with a newer version listed (from the public index, compared here). */
  'market.updates': { params: z.object({ refresh: z.boolean().optional() }), result: z.array(MarketUpdate) },
  /** Downloads the newer version and opens the update review, which merges it with the user's own changes. */
  'market.update': { params: z.object({ suiteId: SuiteId }), result: ImportInfo },
  /** Rates an installed suite (1–5 stars, an optional review). Rating again replaces it. */
  'market.rate': {
    params: z.object({ slug: MarketSlug, stars: z.number().int().min(1).max(5), text: z.string().max(2000) }),
    result: MarketRating,
  },
} satisfies Contract;
export type MarketApi = typeof marketApi;

export const marketEvents = {
  /** Installed marketplace suites with a newer version, after each check (start, then every 6 hours). */
  'market.updates': z.array(MarketUpdate),
};
