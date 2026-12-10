import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { COPY_LIMITS, sha256File, verifyPackage, type TrustedKeys } from '@halfdesk/importer';
import { MARKET_HTTP, type MarketIndex, type MarketInstalled, type MarketRelease, type MarketUpdate } from '@halfdesk/types';
import { endpoint, TooBigError, type MarketClient } from './client';

/**
 * A package from the marketplace, checked before anything else reads it: signed by a key built into the app, and the
 * file's sha256 the one the signature covers with this slug and version. Then it goes to the import, as a `.dsuite`.
 */

/** Plain `major.minor.patch` versions (`MarketVersion`), compared as numbers. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/** A suite page's newest release (the server lists them newest first; this doesn't rely on it). */
export function latestRelease(releases: readonly MarketRelease[]): MarketRelease {
  return [...releases].sort((a, b) => compareVersions(b.version, a.version))[0]!;
}

/** The installed suites the index lists at a higher version. Compared here, so the server never learns what's installed. */
export function newerVersions(installed: readonly MarketInstalled[], index: MarketIndex): MarketUpdate[] {
  return installed.flatMap((suite) => {
    const listed = index.suites[suite.slug];
    return listed && compareVersions(listed.version, suite.version) > 0 ? [{ ...suite, latest: listed.version }] : [];
  });
}

/** A new file in `dir` for a download. */
export const downloadFile = (dir: string): string => join(dir, `${randomBytes(8).toString('hex')}.dsuite`);

/** How often a download's percent is reported, at most. */
const PERCENT_EVERY_MS = 200;

export interface DownloadOptions {
  slug: string;
  release: MarketRelease;
  reason: 'install' | 'update';
  /** A new file, from `downloadFile`. */
  file: string;
  trusted: TrustedKeys;
  /** Cancel: the download stops, and its file goes. */
  signal?: AbortSignal;
  /** The whole percent received, when it changes, at most every 200 ms. */
  onPercent?: (percent: number) => void;
  /** Every byte is in: the hash and signature checks start. */
  onChecking?: () => void;
}

/**
 * Downloads a release to `file` and checks it. Throws with a plain reason (and leaves no file) when the key isn't
 * trusted, the file is too big, its hash differs or the signature doesn't verify.
 */
export async function downloadPackage(client: MarketClient, options: DownloadOptions): Promise<void> {
  const { slug, release, trusted, file } = options;
  const nothing = `so nothing was ${options.reason === 'install' ? 'installed' : 'updated'}`;
  if (!trusted[release.signature.keyId]) throw new Error(`This package is signed by a key this app doesn't trust, ${nothing}.`);
  if (release.bytes > COPY_LIMITS.maxBytes) throw new Error(`This package is over 200 MB, ${nothing}.`);
  mkdirSync(dirname(file), { recursive: true });
  const to = endpoint(MARKET_HTTP.package, { slug, version: release.version }, { reason: options.reason });
  let shown = -1;
  let shownAt = 0;
  const onBytes = (received: number) => {
    const percent = Math.min(100, Math.floor((received / Math.max(1, release.bytes)) * 100));
    if (percent === shown || Date.now() - shownAt < PERCENT_EVERY_MS) return;
    shown = percent;
    shownAt = Date.now();
    options.onPercent?.(percent);
  };
  await client.download(to, file, release.bytes, { timeoutMs: 10 * 60_000, signal: options.signal, onBytes }).catch((error: unknown) => {
    throw error instanceof TooBigError ? new Error(`This package doesn't match its listing (it's bigger), ${nothing}.`) : error;
  });
  options.onChecking?.();
  try {
    const sha256 = await sha256File(file);
    if (sha256 !== release.sha256) throw new Error(`This package doesn't match its listing (its hash differs), ${nothing}.`);
    if (!verifyPackage({ slug, version: release.version, sha256 }, release.signature, trusted)) throw new Error(`This package's signature doesn't check, ${nothing}.`);
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
}
