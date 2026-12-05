import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MarketSlug, SubmissionListing, SubmissionReceipt } from '@halfdesk/types';
import { z } from 'zod';
import { writeJsonAtomic } from '../runs/files';

/**
 * What the marketplace keeps on this machine, in `<data>/market/`: the random rating key (made at the first rating and
 * never sent: each rating sends a key derived from it for that suite), this machine's own ratings, and the suites sent
 * for review: each one's receipt and listing, and the author name last sent (never the email).
 */

const RatingKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const MyRatings = z.record(MarketSlug, z.object({ stars: z.number().int().min(1).max(5), text: z.string() }));
export type MyRatings = z.infer<typeof MyRatings>;
const Sent = z.object({
  author: z.string().max(80).default(''),
  suites: z.record(z.string(), z.object({ name: z.string(), receipt: SubmissionReceipt, listing: SubmissionListing })).default({}),
});
type Sent = z.infer<typeof Sent>;
const NOTHING_SENT: Sent = { author: '', suites: {} };

function read<T>(file: string, schema: z.ZodType<T>, empty: T): T {
  try {
    return existsSync(file) ? schema.parse(JSON.parse(readFileSync(file, 'utf8'))) : empty;
  } catch {
    return empty;
  }
}

export function openMarketStore(dir: string) {
  const ratingsFile = join(dir, 'ratings.json');
  const sentFile = join(dir, 'submissions.json');
  /** 32 random bytes, base64url: made the first time it's asked for, then the same. */
  function machineKey(): string {
    const file = join(dir, 'rating-key');
    const kept = existsSync(file) ? RatingKey.safeParse(readFileSync(file, 'utf8').trim()) : null;
    if (kept?.success) return kept.data;
    const key = randomBytes(32).toString('base64url');
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, key, { mode: 0o600 });
    return key;
  }
  return {
    /**
     * The key a rating of `slug` is sent with: HMAC-SHA256 of the slug under this machine's key, base64url. The same for
     * one suite, so rating again replaces the rating, but unlinkable across suites.
     */
    ratingKey(slug: string): string {
      return createHmac('sha256', Buffer.from(machineKey(), 'base64url')).update(slug).digest('base64url');
    },
    myRatings: () => read(ratingsFile, MyRatings, {}),
    saveRating(slug: string, rating: MyRatings[string]): void {
      writeJsonAtomic(ratingsFile, { ...read(ratingsFile, MyRatings, {}), [slug]: rating });
    },
    submissions: () => read(sentFile, Sent, NOTHING_SENT).suites,
    saveSubmission(suiteId: string, value: Sent['suites'][string]): void {
      const sent = read(sentFile, Sent, NOTHING_SENT);
      writeJsonAtomic(sentFile, { ...sent, suites: { ...sent.suites, [suiteId]: value } });
    },
    author: () => read(sentFile, Sent, NOTHING_SENT).author,
    saveAuthor(author: string): void {
      writeJsonAtomic(sentFile, { ...read(sentFile, Sent, NOTHING_SENT), author });
    },
  };
}
export type MarketStore = ReturnType<typeof openMarketStore>;
