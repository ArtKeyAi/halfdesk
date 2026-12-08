import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { dsuiteFiles, DsuiteError, imageType, listFiles, safeBytes, skipReason } from '@halfdesk/importer';
import { loadSuite, type Suite } from '@halfdesk/suite';
import {
  MarketSlug,
  MarketVersion,
  SUBMISSION_HTTP,
  SubmissionInput,
  SubmissionListing,
  SubmissionReceipt,
  type MarketSubmission,
  type SubmitParams,
  type SubmitPreview,
} from '@halfdesk/types';
import type { ServiceContext } from '../context';
import { removeTree } from '../remove-tree';
import { exportSuite } from '../suites/export';
import { endpoint, type MarketClient } from './client';
import type { MarketStore } from './store';

/**
 * Send for review (2026-12-06): the suite's own Export without data, its context, `rules.md` or `preferences.md`,
 * refused when a text file holds a secret (listing where; files are never changed), sent with the listing and the
 * screenshots to `POST /v1/submissions`. The Halfdesk team approves it on the website, where the server signs it. Each
 * suite's receipt is kept, and read again while it's in review.
 */

const SCREENSHOT_BYTES = 2 * 1024 * 1024;
const IMAGE_NAME = /\.(png|jpe?g|webp)$/i;

export interface SubmitDeps {
  context: ServiceContext;
  client: MarketClient;
  store: MarketStore;
  /** A folder for the package while it's made and sent. */
  workDir: string;
}

/** What sending would send, and what stops it, in words. */
export async function submitPreview({ context, store }: SubmitDeps, suiteId: string): Promise<SubmitPreview> {
  const { folder, name } = await context.call('suites.get', { suiteId });
  const problems: string[] = [];
  const loaded = await loadSuite(folder);
  const version = loaded.ok ? (loaded.suite.version ?? null) : null;
  const last = store.submissions()[suiteId] ?? null;
  let files = 0;
  let bytes = 0;
  if (!loaded.ok) {
    problems.push(`The suite doesn't load: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  } else {
    const problem = versionProblem(loaded.suite.version);
    if (problem) problems.push(problem);
    try {
      const found = await packageFiles(folder, loaded.suite);
      files = found.paths.length;
      bytes = found.bytes;
      if (found.secrets.length > 0) problems.push(secretsProblem(found.secrets));
    } catch (error) {
      if (!(error instanceof DsuiteError)) throw error;
      problems.push(error.message);
    }
  }
  return {
    suiteId,
    name,
    version,
    // The owner may change the slug on approval: the published one wins.
    slugSuggestion: last?.receipt.published?.slug ?? last?.listing.slug ?? slugFrom(name),
    description: (loaded.ok ? loaded.suite.description : null)?.trim().slice(0, 20000) ?? '',
    // "What's new" belongs to a version: kept only when this version is sent again (after "Not accepted").
    last: last ? { ...last.listing, changelog: last.receipt.version === version ? last.listing.changelog : '' } : null,
    author: store.author(),
    files,
    bytes,
    images: (await screenshotCandidates(folder)).slice(0, 200),
    problems,
  };
}

export async function submitSuite({ context, client, store, workDir }: SubmitDeps, params: SubmitParams): Promise<MarketSubmission> {
  const { folder, name } = await context.call('suites.get', { suiteId: params.suiteId });
  const loaded = await loadSuite(folder);
  if (!loaded.ok) throw new Error(`The suite doesn't load: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  const problem = versionProblem(loaded.suite.version);
  if (problem) throw new Error(problem);
  const { secrets } = await packageFiles(folder, loaded.suite);
  if (secrets.length > 0) throw new Error(secretsProblem(secrets));
  const screenshots = params.screenshots.map((shot) => ({ ...readScreenshot(folder, shot.path), caption: shot.caption }));

  const listing = SubmissionListing.parse({
    slug: params.slug,
    category: params.category,
    tagline: params.tagline,
    description: params.description,
    changelog: params.changelog,
    captions: screenshots.map((shot) => shot.caption),
    credits: params.credits,
    sourceUrl: params.sourceUrl,
  });
  const input = SubmissionInput.parse({ listing, author: { ...params.author, url: null }, note: params.note });

  const work = join(workDir, randomBytes(6).toString('hex'));
  mkdirSync(work, { recursive: true });
  try {
    // The user's own Export, without data and without what's theirs alone: the files the preview counted.
    const exported = await exportSuite(context, params.suiteId, false, work, false);
    const form = new FormData();
    form.set('package', new Blob([readFileSync(exported.path)], { type: 'application/octet-stream' }), `${listing.slug}-${loaded.suite.version}.dsuite`);
    form.set('submission', JSON.stringify(input));
    for (const [index, shot] of screenshots.entries()) form.set(`screenshot${index}`, new Blob([shot.data], { type: shot.type }), shot.name);
    const receipt = await client.json(endpoint(SUBMISSION_HTTP.submit), SubmissionReceipt, form, { timeoutMs: 10 * 60_000 });
    // The server holds it now, so the receipt is kept whatever it says.
    store.saveSubmission(params.suiteId, { name, receipt, listing });
    store.saveAuthor(input.author.name);
    if (receipt.slug !== listing.slug || receipt.version !== loaded.suite.version) {
      throw new Error(`The marketplace took it as ${receipt.slug} ${receipt.version}, not ${listing.slug} ${loaded.suite.version}. It's in review as that; tell the Halfdesk team in a note if it's wrong.`);
    }
    return { suiteId: params.suiteId, name, receipt };
  } finally {
    removeTree(work);
  }
}

/**
 * Reads again each receipt still in review (or only `suiteId`'s). One that can't be read (offline, gone) keeps its last
 * status. True when any changed.
 */
export async function refreshReceipts({ client, store }: Pick<SubmitDeps, 'client' | 'store'>, suiteId?: string): Promise<boolean> {
  let changed = false;
  for (const [id, kept] of Object.entries(store.submissions())) {
    if ((suiteId && id !== suiteId) || kept.receipt.status !== 'pending') continue;
    const receipt = await client.json(endpoint(SUBMISSION_HTTP.receipt, { id: kept.receipt.id }), SubmissionReceipt).catch(() => null);
    if (!receipt || receipt.id !== kept.receipt.id || JSON.stringify(receipt) === JSON.stringify(kept.receipt)) continue;
    store.saveSubmission(id, { ...kept, receipt });
    changed = true;
  }
  return changed;
}

/** This machine's sent suites, newest first. */
export function listSubmissions(store: MarketStore): MarketSubmission[] {
  return Object.entries(store.submissions())
    .map(([suiteId, kept]) => ({ suiteId, name: kept.name, receipt: kept.receipt }))
    .sort((a, b) => b.receipt.createdAt - a.receipt.createdAt);
}

function versionProblem(version: string | undefined | null): string | null {
  if (!version) return 'suite.yaml has no version. Add one, like version: 1.0.0.';
  return MarketVersion.safeParse(version).success ? null : `suite.yaml's version ${version} isn't like 1.2.0.`;
}

/** The files a package holds (as the export picks them), their size as packed, and every literal secret in them. */
async function packageFiles(folder: string, suite: Suite): Promise<{ paths: string[]; bytes: number; secrets: string[] }> {
  const paths = await dsuiteFiles(folder, suite, false, false);
  let bytes = 0;
  const secrets: string[] = [];
  for (const path of paths) {
    const safe = safeBytes(path, readFileSync(join(folder, ...path.split('/'))));
    bytes += safe.data.length;
    for (const hit of safe.secrets) secrets.push(`${path} (${hit.where}, ${hit.pattern})`);
  }
  return { paths, bytes, secrets };
}

const secretsProblem = (secrets: string[]) =>
  `Secrets found, so it can't be sent for review: ${secrets.slice(0, 10).join('; ')}${secrets.length > 10 ? `; and ${secrets.length - 10} more` : ''}. Move each into a key and use the key instead.`;

/** Images in the folder that can be screenshots: PNG, JPEG or WebP by their bytes, 2 MB at most. */
async function screenshotCandidates(folder: string): Promise<string[]> {
  const images: string[] = [];
  for (const path of await listFiles(folder)) {
    if (!IMAGE_NAME.test(path) || skipReason(path, false)) continue;
    const full = join(folder, ...path.split('/'));
    if (statSync(full).size > SCREENSHOT_BYTES) continue;
    if (imageType(readFileSync(full).subarray(0, 12))) images.push(path);
  }
  return images;
}

/** A screenshot by its path in the suite folder: refused outside it, over 2 MB, or not a PNG, JPEG or WebP. */
function readScreenshot(folder: string, path: string): { data: Buffer; type: string; name: string } {
  const root = realpathSync.native(folder);
  const full = resolve(root, path);
  let real: string;
  try {
    real = realpathSync.native(full);
  } catch {
    throw new Error(`There's no ${path} in the suite folder.`);
  }
  const inside = relative(root, real);
  if (!inside || inside.startsWith('..') || isAbsolute(inside) || skipReason(inside, false)) throw new Error(`${path} can't be a screenshot: it isn't an image in the suite folder.`);
  if (statSync(real).size > SCREENSHOT_BYTES) throw new Error(`${path} is over 2 MB; a screenshot can be 2 MB at most.`);
  const data = readFileSync(real);
  const type = imageType(data);
  if (!type) throw new Error(`${path} isn't a PNG, JPEG or WebP image.`);
  return { data, type, name: inside.replaceAll('\\', '/').split('/').pop()! };
}

/** A marketplace slug from a suite's name: lowercase letters, digits and dashes. */
export function slugFrom(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return MarketSlug.safeParse(slug).success ? slug : 'suite';
}
