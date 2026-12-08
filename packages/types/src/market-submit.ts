import { z } from 'zod';
import { MarketSlug } from './market';
import { SubmissionAuthor, SubmissionListing, SubmissionReceipt } from './submissions';
import { SuiteId } from './suites';
import type { Contract } from './rpc';

/**
 * Send for review (2026-12-06): the app's side of marketplace submissions (`submissions.ts` is the server's). Anyone
 * sends a suite; the owner approves it on the website, where the server signs it. The app keeps no admin token and no
 * signing key: only each suite's receipt, in `<data>/market/submissions.json`.
 */

/** What the Send for review dialog starts from. */
export const SubmitPreview = z.object({
  suiteId: SuiteId,
  name: z.string(),
  /** From `suite.yaml`'s `version:`; null when it has none (a submission needs one). */
  version: z.string().nullable(),
  slugSuggestion: MarketSlug,
  /** `suite.yaml`'s description, the listing's to start from. */
  description: z.string(),
  /** The listing this suite was last sent with, to start from again; its changelog only when it was this version. */
  last: SubmissionListing.nullable(),
  /** The author name last sent from this machine; '' the first time. */
  author: z.string(),
  /** What would be sent: the files and their size as packed. */
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  /** Images in the suite folder that can be screenshots, as paths relative to it. */
  images: z.array(z.string()).max(200),
  /** What stops sending it (no version, secrets found…), in words. */
  problems: z.array(z.string()),
});
export type SubmitPreview = z.infer<typeof SubmitPreview>;

export const SubmitParams = SubmissionListing.omit({ captions: true }).extend({
  suiteId: SuiteId,
  /** Paths relative to the suite folder, in order, each with its caption. */
  screenshots: z.array(z.object({ path: z.string().min(1).max(500), caption: z.string().max(140) })).max(8),
  author: SubmissionAuthor.omit({ url: true }),
  /** A note to the reviewer. */
  note: z.string().max(2000).default(''),
});
export type SubmitParams = z.infer<typeof SubmitParams>;

/** A suite sent for review from this machine, and its receipt as last read. */
export const MarketSubmission = z.object({
  suiteId: SuiteId,
  /** The suite's name when it was sent. */
  name: z.string(),
  receipt: SubmissionReceipt,
});
export type MarketSubmission = z.infer<typeof MarketSubmission>;

/** A receipt in the app's words: "In review", "Published" (its page is its slug's) or "Not accepted" with the reason. */
export function submissionState(receipt: SubmissionReceipt): { label: 'In review' | 'Published' | 'Not accepted'; reason: string | null } {
  if (receipt.status === 'approved') return { label: 'Published', reason: null };
  if (receipt.status === 'rejected') return { label: 'Not accepted', reason: receipt.reason?.trim() || null };
  return { label: 'In review', reason: null };
}

export const SENT_FOR_REVIEW = 'Sent for review. The Halfdesk team checks every suite before it’s listed.';

export const marketSubmitApi = {
  'market.submitPreview': { params: z.object({ suiteId: SuiteId }), result: SubmitPreview },
  /**
   * Exports without data, context, `preferences.md` or `rules.md`, refuses when a file holds a secret (it never removes
   * one) and sends it for review with the listing. Nothing is public until the Halfdesk team approves it. The chat asks
   * the user to confirm first.
   */
  'market.submit': { params: SubmitParams, result: MarketSubmission },
  /**
   * The suites sent for review from this machine. `refresh` asks the server for each one still in review (or only
   * `suiteId`'s); a receipt it can't read keeps its last status.
   */
  'market.submissions': { params: z.object({ refresh: z.boolean().optional(), suiteId: SuiteId.optional() }), result: z.array(MarketSubmission) },
} satisfies Contract;
export type MarketSubmitApi = typeof marketSubmitApi;

export const marketSubmitEvents = {
  /** The suites sent for review, after one is sent or a receipt changes. */
  'market.submissions': z.array(MarketSubmission),
};
