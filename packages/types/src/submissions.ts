import { z } from 'zod';
import { MarketPermissions, MarketSlug, MarketVersion, PublisherHandle, PublishListing, PublishResult, Sha256Hex } from './market';
import { SetupFinding } from './setup';

/**
 * Marketplace submissions (2026-12-06, the owner's call): anyone can send a suite for review from the app; only the
 * owner publishes, from the admin page on the website. The server signs what the owner approves with the official key,
 * so no signing key or admin token lives in the app.
 *
 * - The app sends `POST /v1/submissions` (multipart): `package` (the `.dsuite`, exported without data or context),
 *   `submission` (JSON, `SubmissionInput`), `screenshot0` … `screenshot7` (PNG, JPEG or WebP, 2 MB each) and an
 *   optional `icon`. Nothing is published until the owner approves it.
 * - The owner's admin page (website) calls the admin routes with `Authorization: Bearer <admin token>`.
 */

/** A submission's listing: a publish listing without the publisher, which the owner picks on approval. */
export const SubmissionListing = PublishListing.omit({ publisher: true });
export type SubmissionListing = z.infer<typeof SubmissionListing>;

/** Who sent it. The email is optional and only the owner sees it, to reply about the review. */
export const SubmissionAuthor = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(254).nullable().default(null),
  url: z.string().url().max(300).nullable().default(null),
});
export type SubmissionAuthor = z.infer<typeof SubmissionAuthor>;

/** The `submission` field of `POST /v1/submissions`. */
export const SubmissionInput = z.object({
  listing: SubmissionListing,
  author: SubmissionAuthor,
  /** A note to the reviewer. */
  note: z.string().max(2000).default(''),
});
export type SubmissionInput = z.infer<typeof SubmissionInput>;

export const SubmissionStatus = z.enum(['pending', 'approved', 'rejected']);
export type SubmissionStatus = z.infer<typeof SubmissionStatus>;

/** A submission id: 24 random hex characters, unguessable, so it doubles as the sender's receipt. */
export const SubmissionId = z.string().regex(/^[0-9a-f]{24}$/);

/** `POST /v1/submissions` (201) and `GET /v1/submissions/:id`: what the sender may see. */
export const SubmissionReceipt = z.object({
  id: SubmissionId,
  status: SubmissionStatus,
  slug: MarketSlug,
  version: MarketVersion,
  /** The owner's reason, when rejected. */
  reason: z.string().max(2000).nullable(),
  /** Set once approved: the published version's page is `/v1/suites/<slug>`. */
  published: PublishResult.nullable(),
  createdAt: z.number(),
  decidedAt: z.number().nullable(),
});
export type SubmissionReceipt = z.infer<typeof SubmissionReceipt>;

/** What the server reads from a package, for review and for the admin page's Publish form. */
export const PackageInspection = z.object({
  name: z.string(),
  version: MarketVersion,
  description: z.string().nullable(),
  license: z.string().nullable(),
  permissions: MarketPermissions,
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  sha256: Sha256Hex,
  hasIcon: z.boolean(),
  /** When a suite with this slug is listed: its publisher and latest version (a new publish must be higher). */
  listed: z.object({ slug: MarketSlug, publisher: PublisherHandle, latestVersion: MarketVersion }).nullable(),
  /** M11: the setup rules' findings, as `halfdesk validate` reports them. The admin page publishes only without errors. Absent before M11. */
  setup: z.array(SetupFinding).optional(),
});
export type PackageInspection = z.infer<typeof PackageInspection>;

/** `GET /admin/submissions` rows, and `GET /admin/submissions/:id` (with the package's facts). */
export const SubmissionSummary = SubmissionReceipt.extend({
  name: z.string(),
  author: SubmissionAuthor,
  listing: SubmissionListing,
  note: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: Sha256Hex,
  /** Stored screenshot file names, in order, served by `GET /admin/submissions/:id/files/:name`. */
  screenshots: z.array(z.string()).max(8),
  icon: z.string().nullable(),
});
export type SubmissionSummary = z.infer<typeof SubmissionSummary>;

export const SubmissionDetail = SubmissionSummary.extend({ inspection: PackageInspection });
export type SubmissionDetail = z.infer<typeof SubmissionDetail>;

/** `POST /admin/submissions/:id/approve`: the publisher, plus any listing fields the owner edits. */
export const ApproveSubmission = z.object({
  publisher: PublisherHandle,
  listing: SubmissionListing.partial().default({}),
});
export type ApproveSubmission = z.infer<typeof ApproveSubmission>;

/** `POST /admin/submissions/:id/reject`: the reason the sender sees. */
export const RejectSubmission = z.object({ reason: z.string().trim().min(1).max(2000) });
export type RejectSubmission = z.infer<typeof RejectSubmission>;

/** The submission routes. Admin ones need `Authorization: Bearer <admin token>`. */
export const SUBMISSION_HTTP = {
  submit: 'POST /v1/submissions',
  receipt: 'GET /v1/submissions/:id',
  /** Multipart `package`: reads a package without storing it (the Publish form prefills from it). */
  inspect: 'POST /admin/packages/inspect',
  list: 'GET /admin/submissions',
  detail: 'GET /admin/submissions/:id',
  /** The `.dsuite`, a screenshot or the icon, by its stored name (`package.dsuite` for the package). */
  file: 'GET /admin/submissions/:id/files/:name',
  approve: 'POST /admin/submissions/:id/approve',
  reject: 'POST /admin/submissions/:id/reject',
} as const;
