import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  MARKET_HTTP,
  MarketHome,
  MarketIndex,
  MarketPublisherPage,
  MarketRating,
  MarketReviewList,
  MarketSlug,
  MarketSuiteDetail,
  MarketSuiteList,
  MarketVersion,
  type ImportInfo,
  type MarketInstalled,
  type MarketRateRequest,
  type MarketUpdate,
  type PermissionMode,
} from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import type { createImportService } from '../imports';
import { removeTree } from '../remove-tree';
import { createMarketClient, endpoint, MarketHttpError, NOT_SET_UP, serverUrlOf, type MarketClient } from './client';
import { trustedKeys } from './keys';
import { mediaDataUrl } from './media';
import { compareVersions, downloadFile, downloadPackage, latestRelease, newerVersions } from './packages';
import { openMarketStore } from './store';
import { listSubmissions, refreshReceipts, submitPreview, submitSuite, type SubmitDeps } from './submit';

type MarketMethod =
  | 'market.setup'
  | 'market.home'
  | 'market.search'
  | 'market.suite'
  | 'market.reviews'
  | 'market.publisher'
  | 'market.media'
  | 'market.install'
  | 'market.updates'
  | 'market.update'
  | 'market.rate'
  | 'market.submitPreview'
  | 'market.submit'
  | 'market.submissions';

/** The import service's marketplace entries: an install's job, an update's review, and each suite's origin. */
type MarketImports = Pick<ReturnType<typeof createImportService>, 'startInstall' | 'openInstall' | 'startMarket' | 'marketOrigin'>;

export interface MarketOptions {
  /** Where the server URL (`HALFDESK_SERVER_URL`), the test instance and its test keys are read. */
  env?: NodeJS.ProcessEnv;
  /** The first update check after start, in ms; null for none (tests check through `market.updates`). */
  firstCheckMs?: number | null;
}

const CHECK_EVERY_MS = 6 * 60 * 60_000;

/** A dashboard (or a chat turn its message started) never installs, updates, rates or sends a suite for review. */
function onlyYou(origin: CallOrigin | undefined): void {
  if (origin && (origin.by === 'dashboard' || origin.fromDashboard)) throw new Error("Only you install, update, rate or send marketplace suites for review: a dashboard's message can't.");
}

/**
 * M8: the marketplace (T4a). Browsing reads the server's public API; install and update download a package and check
 * its signature and hash. An install (M11) is a job that sets itself up and adds the suite, with no review; an update
 * goes to the import's update review. Ratings, media, and Send for review (no admin token and no signing key here: the
 * owner approves on the website). With no server URL in the build, `market.setup` says so and everything else refuses.
 */
export function createMarketService(
  context: ServiceContext,
  imports: MarketImports,
  { env = process.env, firstCheckMs = 10_000 }: MarketOptions = {},
): HandlerGroup<MarketMethod> & { closeAll(): void } {
  const serverUrl = serverUrlOf(env);
  const client = serverUrl ? createMarketClient(serverUrl) : null;
  const trusted = trustedKeys(env);
  const dir = join(context.dataDir, 'market');
  const downloads = join(dir, 'downloads');
  const store = openMarketStore(dir);
  // Packages and submissions left by an app that stopped mid-way.
  removeTree(downloads);
  removeTree(join(dir, 'submit'));

  const need = (): MarketClient => {
    if (!client) throw new Error(NOT_SET_UP);
    return client;
  };
  const submitDeps = (): SubmitDeps => ({ context, client: need(), store, workDir: join(dir, 'submit') });
  const announceSubmissions = () => context.emit({ name: 'market.submissions', payload: listSubmissions(store) });

  async function installed(suiteIds?: string[]): Promise<MarketInstalled[]> {
    const ids = suiteIds ?? (await context.call('suites.list', {})).map((suite) => suite.id);
    return ids.flatMap((suiteId) => {
      const origin = imports.marketOrigin(suiteId);
      if (!origin || !MarketSlug.safeParse(origin.slug).success || !MarketVersion.safeParse(origin.version).success) return [];
      return [{ suiteId, slug: origin.slug, version: origin.version }];
    });
  }

  async function suitePage(slug: string): Promise<MarketSuiteDetail> {
    try {
      return await need().json(endpoint(MARKET_HTTP.suite, { slug }), MarketSuiteDetail);
    } catch (error) {
      if (error instanceof MarketHttpError && error.status === 404) throw new Error(`There's no ${slug} in the marketplace.`);
      throw error;
    }
  }

  /** M11: the install's job, answered at once; it downloads, checks and adds the suite in the background, in `mode` (Auto by default). */
  async function install({ slug, mode }: { slug: string; mode?: PermissionMode }): Promise<ImportInfo> {
    const working = imports.openInstall(slug);
    if (working) return working;
    const page = await suitePage(slug);
    if (page.slug !== slug) throw new Error('The marketplace answered with another suite, so nothing was installed.');
    if ((await installed()).some((item) => item.slug === slug)) throw new Error(`${page.name} is already installed here. Update it to get a newer version.`);
    const release = latestRelease(page.releases);
    const client = need();
    return imports.startInstall({
      market: { slug, version: release.version },
      label: `Marketplace · ${page.name}`,
      name: page.name,
      icon: page.icon,
      mode: mode ?? 'auto',
      download: (hooks) => downloadPackage(client, { slug, release, reason: 'install', trusted, ...hooks }),
    });
  }

  async function update({ suiteId }: { suiteId: string }): Promise<ImportInfo> {
    need();
    const origin = (await installed([suiteId]))[0];
    if (!origin) throw new Error("This suite wasn't installed from the marketplace.");
    const page = await suitePage(origin.slug);
    if (page.slug !== origin.slug) throw new Error('The marketplace answered with another suite, so nothing was updated.');
    const release = latestRelease(page.releases);
    if (compareVersions(release.version, origin.version) <= 0) throw new Error(`${page.name} is up to date (${origin.version}).`);
    const file = downloadFile(downloads);
    await downloadPackage(need(), { slug: origin.slug, release, reason: 'update', file, trusted });
    // The file goes once the import has read it.
    try {
      const { info, done } = imports.startMarket({ file, market: { slug: origin.slug, version: release.version }, label: `Marketplace · ${page.name}`, updateOf: suiteId });
      void done.finally(() => rmSync(file, { force: true }));
      return info;
    } catch (error) {
      rmSync(file, { force: true });
      throw error;
    }
  }

  async function rate({ slug, stars, text }: { slug: string; stars: number; text: string }): Promise<MarketRating> {
    const client = need();
    const here = (await installed()).find((item) => item.slug === slug);
    if (!here) throw new Error('Only a suite installed here from the marketplace can be rated.');
    // The rating key goes with ratings and nothing else, and differs for each suite.
    const body: MarketRateRequest = { key: store.ratingKey(slug), stars, text, version: here.version };
    const rating = await client.json(endpoint(MARKET_HTTP.rate, { slug }), MarketRating, body);
    store.saveRating(slug, { stars, text });
    return rating;
  }

  // Suite updates: the public index (every listed suite's latest version), compared here.
  let index: MarketIndex | null = null;
  let last: MarketUpdate[] = [];
  function announce(updates: MarketUpdate[], always: boolean): void {
    const changed = JSON.stringify(updates) !== JSON.stringify(last);
    last = updates;
    if (changed || always) context.emit({ name: 'market.updates', payload: updates });
  }
  async function check(): Promise<MarketUpdate[]> {
    // Nothing installed from the marketplace: nothing to compare, so the server isn't asked at all.
    const list = await installed();
    if (list.length === 0) {
      announce([], false);
      return [];
    }
    const fetched = await need().json(endpoint(MARKET_HTTP.index), MarketIndex);
    index = fetched;
    const updates = newerVersions(list, fetched);
    announce(updates, true);
    return updates;
  }
  const background = () => {
    check().catch((error: unknown) => console.error(`[orchestrator] The marketplace update check failed: ${(error as Error).message}`));
  };
  const timers: NodeJS.Timeout[] = [];
  if (client && firstCheckMs !== null) timers.push(setTimeout(background, firstCheckMs).unref(), setInterval(background, CHECK_EVERY_MS).unref());
  // An update accepted or undone, a suite removed: the list follows, without asking the server again.
  const off = context.on((event) => {
    const known = index;
    if (event.name !== 'suites.changed' || !known) return;
    installed(event.payload.map((suite) => suite.id))
      .then((list) => announce(newerVersions(list, known), false))
      .catch(() => {});
  });

  return {
    'market.setup': async () => ({ serverUrl }),
    'market.home': () => need().json(endpoint(MARKET_HTTP.home), MarketHome),
    'market.search': (query) => need().json(endpoint(MARKET_HTTP.suites, {}, query), MarketSuiteList),
    'market.suite': async ({ slug }) => ({
      suite: await suitePage(slug),
      installed: (await installed()).find((item) => item.slug === slug) ?? null,
      myRating: store.myRatings()[slug] ?? null,
    }),
    'market.reviews': ({ slug, cursor }) => need().json(endpoint(MARKET_HTTP.reviews, { slug }, { cursor }), MarketReviewList),
    'market.publisher': ({ handle }) => need().json(endpoint(MARKET_HTTP.publisher, { handle }), MarketPublisherPage),
    'market.media': async ({ id }) => ({ dataUrl: await mediaDataUrl(need(), join(dir, 'media'), id) }),
    'market.install': (params, origin?: CallOrigin) => {
      onlyYou(origin);
      return install(params);
    },
    'market.updates': async ({ refresh }) => {
      need();
      if (refresh || !index) return check();
      const updates = newerVersions(await installed(), index);
      announce(updates, false);
      return updates;
    },
    'market.update': (params, origin?: CallOrigin) => {
      onlyYou(origin);
      return update(params);
    },
    'market.rate': (params, origin?: CallOrigin) => {
      onlyYou(origin);
      return rate(params);
    },
    'market.submitPreview': ({ suiteId }) => submitPreview(submitDeps(), suiteId),
    'market.submit': async (params, origin?: CallOrigin) => {
      onlyYou(origin);
      const sent = await submitSuite(submitDeps(), params);
      announceSubmissions();
      return sent;
    },
    'market.submissions': async ({ refresh, suiteId }) => {
      if (refresh && client && (await refreshReceipts({ client, store }, suiteId))) announceSubmissions();
      return listSubmissions(store);
    },
    closeAll() {
      for (const timer of timers) clearTimeout(timer);
      off();
    },
  };
}
