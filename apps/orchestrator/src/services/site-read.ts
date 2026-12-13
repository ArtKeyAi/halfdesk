import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import type { AgentId, RouteInfo, SiteProfile, SiteRead } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import { fetchFetcher, fetchPage, httpsFetcher, isPrivateAddress, systemLookup, type FetchedPage, type Lookup } from '../env/find/fetch';
import type { HandlerGroup } from '../handlers';
import type { Work } from '../routing';
import { detectionOf } from '../runs/kit';
import { blankProfile, fetchLogo, keyPages, linksOf, logosOf, profileOf, sitemapLinks, siteTries, siteUrl } from './site';
import { mergeProfile, onSite, runSiteSession, siteHosts, SiteStopped } from './site-session';

/**
 * "Drop your website link", from the setup chat or the app chat (`site_read`): the page's head answers at once, so
 * the card shows the name and logo, then the person's own agent reads the home page and the site's key pages in the
 * background and fills the rest of About you (`site-session.ts`). Every address is taken, none is refused: one that
 * can't be opened (no https, only www., a firewall, a typo, the person's own network) keeps its address on the card,
 * with one line saying why, and the person adds the rest. With no agent, a failure, a stop or the 2-minute limit, the
 * head read stands. Reads live in memory, each change sent as `setup.siteChanged`; one read per address at a time.
 */

export type SiteReadMethods = 'setup.readSite' | 'setup.siteRead' | 'setup.siteStop' | 'setup.logo';

export interface SiteReaderDeps {
  context: Pick<ServiceContext, 'dataDir' | 'emit' | 'call' | 'routing' | 'registry' | 'bridge' | 'activity'>;
  /** Tests: a fake web. Without it, pages come through node's https and http. */
  fetch?: typeof fetch;
  /** Tests: host lookups. */
  lookup?: Lookup;
  now?: () => number;
  timeoutMs?: number;
}

const TIMEOUT_MS = 2 * 60_000;
/** Finished reads are kept this long, for the chat's `site_read` to pick up. */
const KEEP_MS = 30 * 60_000;
/** How long the sitemap may take: it only adds pages to the agent's list. */
const SITEMAP_MS = 5_000;
const EDIT = 'Add the rest with Edit.';

interface Job {
  info: SiteRead;
  controller: AbortController | null;
  running: Promise<void> | null;
}

/** The site as it opened: its page, or why not (`local`: the person's own network; `missing`: no such host). */
type Opened = { page: FetchedPage } | { problem: 'local' | 'missing' | 'failed'; message: string };

/** How long a preferred try (https before www., www. before http) may still win once a later one has answered. */
const PREFERRED_GRACE_MS = 1_500;

/**
 * The first page that opens among tries running at once, in their order of preference: a later try that answers wins
 * once every earlier one has failed, or after a short grace (an earlier one may hang until its timeout). Every failure
 * otherwise, in order.
 */
export function firstOpened(tries: Array<Promise<FetchedPage>>): Promise<{ page: FetchedPage } | { failures: string[] }> {
  return new Promise((resolve) => {
    const results: Array<{ page: FetchedPage } | { error: string } | undefined> = tries.map(() => undefined);
    let grace: NodeJS.Timeout | null = null;
    let done = false;
    const decide = (anyAnswered: boolean) => {
      if (done) return;
      for (const result of results) {
        if (result === undefined && !anyAnswered) return;
        if (result && 'page' in result) {
          done = true;
          if (grace) clearTimeout(grace);
          return resolve({ page: result.page });
        }
      }
      if (results.every((result) => result !== undefined)) {
        done = true;
        resolve({ failures: results.map((result) => (result && 'error' in result ? result.error : '')) });
      }
    };
    tries.forEach((attempt, index) =>
      attempt.then(
        (page) => {
          results[index] = { page };
          grace ??= setTimeout(() => decide(true), PREFERRED_GRACE_MS);
          decide(false);
        },
        (error: unknown) => {
          results[index] = { error: (error as Error).message };
          decide(false);
        },
      ),
    );
  });
}

const isLocalHost = (host: string) =>
  host === 'localhost' || !host.includes('.') || /\.(localhost|local|internal|home\.arpa|lan)$/.test(host) || (isIP(host) !== 0 && isPrivateAddress(host));

export function createSiteReader({ context, fetch: fetchImpl, lookup = systemLookup, now = Date.now, timeoutMs = TIMEOUT_MS }: SiteReaderDeps) {
  const jobs = new Map<string, Job>();
  // The person's own site may have no https: plain http is allowed here, never in the agent search.
  const deps = { fetcher: fetchImpl ? fetchFetcher(fetchImpl) : httpsFetcher, lookup, http: true };

  function set(job: Job, change: Partial<SiteRead>): void {
    job.info = { ...job.info, ...change };
    context.emit({ name: 'setup.siteChanged', payload: job.info });
  }
  const say = (job: Job, line: string) => set(job, { progress: [...job.info.progress, line].slice(-20) });

  function jobOf(readId: string): Job {
    const job = jobs.get(readId);
    if (!job) throw new Error('That website read is no longer here: read the address again.');
    return job;
  }

  /** The agent the suite runs on; the default agent for the app chat. */
  async function wantedBy(suiteId: string | null): Promise<AgentId | null> {
    if (!suiteId) return null;
    const detail = await context.call('suites.get', { suiteId }).catch(() => null);
    return detail?.settings.agentId ?? null;
  }

  /**
   * Opens the site: as typed over https, then with www., then over http, all at once (a site without https often lets
   * the https try hang until its timeout), taking the first that answers in that order.
   */
  async function open(address: string): Promise<Opened> {
    const host = new URL(address).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (isLocalHost(host)) return { problem: 'local', message: `${host} is on your own network.` };
    const rest = new AbortController();
    const outcome = await firstOpened(siteTries(address).map((url) => fetchPage(url, deps, rest.signal)));
    rest.abort();
    if ('page' in outcome) return outcome;
    const failures = outcome.failures;
    if (failures.some((message) => /private or local|local address/.test(message))) return { problem: 'local', message: failures[0]! };
    if (failures.every((message) => /Couldn't find the host/.test(message))) return { problem: 'missing', message: failures[0]! };
    return { problem: 'failed', message: failures.find((message) => !/Couldn't find the host/.test(message)) ?? failures[0]! };
  }

  /** One of the site's pages for the agent; an https address the site doesn't answer is read over http, as the site opened. */
  async function readPage(url: string, signal: AbortSignal): Promise<FetchedPage> {
    try {
      return await fetchPage(url, deps, signal);
    } catch (error) {
      if (!url.startsWith('https:') || signal.aborted) throw error;
      return fetchPage(url.replace(/^https:/, 'http:'), deps, signal).catch(() => {
        throw error;
      });
    }
  }

  /** The site's key pages for the agent: from the page's links and the sitemap, most useful first. */
  async function pagesOf(page: FetchedPage | null, address: string, hosts: string[], signal: AbortSignal): Promise<string[]> {
    const found = page?.html ? linksOf(page.html, page.url) : [];
    const sitemap = async (url: string) => sitemapLinks((await fetchPage(url, deps, AbortSignal.any([signal, AbortSignal.timeout(SITEMAP_MS)]))).text);
    try {
      let listed = await sitemap(new URL('/sitemap.xml', page?.url ?? address).href);
      // A sitemap index lists more sitemaps: its pages' one first.
      const inner = listed.filter((url) => /\.xml(\.gz)?$/i.test(url));
      if (inner.length > 0 && inner.length === listed.length) listed = await sitemap(inner.find((url) => /page/i.test(url)) ?? inner[0]!);
      found.push(...listed.slice(0, 500));
    } catch {
      // No sitemap: the links will do.
    }
    return keyPages(found, (url) => onSite(url, hosts));
  }

  async function readMore(job: Job, work: Work, route: RouteInfo, page: FetchedPage | null, signal: AbortSignal): Promise<void> {
    const { info } = job;
    const finalUrl = page?.url ?? info.url;
    const hosts = siteHosts(info.url, finalUrl);
    const host = new URL(finalUrl).hostname.replace(/^www\./, '');
    const keyPagesFound = await pagesOf(page, info.url, hosts, signal);
    const found = await context.routing.session(
      work,
      route,
      async (used) => {
        set(job, { modelLabel: used.modelLabel });
        const cwd = join(context.dataDir, 'site', job.info.id.slice(0, 8));
        mkdirSync(cwd, { recursive: true });
        try {
          return await runSiteSession({
            context,
            label: `Read your website · ${host}`,
            suiteId: info.suiteId,
            agentId: used.agentId,
            detection: await detectionOf(context.registry, used.agentId),
            model: used.model,
            effort: used.effort ?? null,
            modelLabel: used.modelLabel,
            cwd: realpathSync.native(cwd),
            url: finalUrl,
            head: page ? info.profile : null,
            pages: keyPagesFound,
            hosts,
            fetchPage: (url, callSignal) => readPage(url, callSignal),
            logosOf,
            lookup,
            signal,
            timeoutMs,
            say: (line) => say(job, line),
            read: (url) => set(job, { pages: [...job.info.pages, url] }),
          });
        } finally {
          await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) =>
            console.error(`[orchestrator] Couldn't remove ${cwd}: ${(error as Error).message}`),
          );
        }
      },
      // A reading ends in a thrown error, never a failed result.
      () => null,
    );
    if (job.info.status !== 'reading') return;
    set(job, { status: 'done', profile: mergeProfile(info.profile, found, new URL(finalUrl).origin), progress: [...job.info.progress, 'Done'] });
  }

  /** The head read (or the address alone) stands: no agent, a failure, a stop or the limit. */
  const headOnly = (job: Job, note: string) => set(job, { status: 'headOnly', note });

  /** A read that ends at once, with what's known and why there's no more. */
  function ended(url: string, suiteId: string | null, profile: SiteProfile, note: string): SiteRead {
    const job: Job = { info: { ...fresh(url, suiteId, profile), status: 'headOnly', note }, controller: null, running: null };
    jobs.set(job.info.id, job);
    set(job, {});
    return job.info;
  }

  async function start(raw: string, suiteId: string | null): Promise<SiteRead> {
    const address = siteUrl(raw);
    // Not a web address at all: it's kept as typed.
    if (!address) return ended(raw.trim(), suiteId, blankProfile(raw.trim().slice(0, 500)), `That isn't an address I can open, so it's kept as you typed it. ${EDIT}`);
    const host = new URL(address).hostname;
    // The page's head first: the card shows at once. A site that doesn't open keeps its address on the card.
    const opened = await open(address);
    const page = 'page' in opened ? opened.page : null;
    const profile = page ? profileOf(page.html ?? '', page.url) : blankProfile(new URL(address).origin);
    if ('problem' in opened && opened.problem === 'local') return ended(address, suiteId, profile, `${host} is on your own network, so I can't read it from here. ${EDIT}`);
    if ('problem' in opened && opened.problem === 'missing') return ended(address, suiteId, profile, `I couldn't find ${host}. Check the spelling, or add the rest with Edit.`);
    const unopened = page ? null : `I couldn't open ${host} (${('message' in opened ? opened.message : '').replace(/\.$/, '')}).`;
    const work: Work = { kind: 'rule', tier: 'fast', role: 'summary', suiteId, wanted: await wantedBy(suiteId), wantedBy: 'suite' };
    let route: RouteInfo;
    try {
      route = await context.routing.pick(work);
    } catch (error) {
      return ended(address, suiteId, profile, unopened ? `${unopened} ${EDIT}` : `${(error as Error).message} Then I can read more of your site.`);
    }
    const controller = new AbortController();
    const job: Job = { info: { ...fresh(address, suiteId, profile), modelLabel: route.modelLabel }, controller, running: null };
    jobs.set(job.info.id, job);
    set(job, { progress: unopened ? [`${unopened} Trying with the agent.`] : [] });
    job.running = readMore(job, work, route, page, controller.signal)
      .catch((error: unknown) => {
        if (job.info.status !== 'reading') return;
        const why = error instanceof SiteStopped ? error.message : (error as Error).message;
        headOnly(job, unopened ? `${unopened} ${EDIT}` : why);
      })
      .finally(() => {
        job.controller = null;
        job.running = null;
      });
    return job.info;
  }

  const fresh = (url: string, suiteId: string | null, profile: SiteProfile): SiteRead => ({
    id: randomUUID(),
    url,
    suiteId,
    status: 'reading',
    profile,
    pages: [],
    progress: [],
    modelLabel: null,
    note: null,
    startedAt: now(),
  });

  const handlers = {
    async 'setup.readSite'({ url, suiteId }): Promise<SiteRead> {
      for (const [id, job] of jobs) if (job.info.status !== 'reading' && now() - job.info.startedAt > KEEP_MS) jobs.delete(id);
      const address = siteUrl(url) ?? url.trim();
      // One read per address: asking again (the chat calling back, a second tab) gets the one going.
      const live = [...jobs.values()].find((job) => job.info.url === address && job.info.status === 'reading');
      return live?.info ?? start(url, suiteId ?? null);
    },
    async 'setup.siteRead'({ readId }): Promise<SiteRead> {
      return jobOf(readId).info;
    },
    async 'setup.siteStop'({ readId }): Promise<SiteRead> {
      const job = jobOf(readId);
      if (job.info.status === 'reading') {
        job.controller?.abort();
        headOnly(job, 'You stopped the reading.');
      }
      return job.info;
    },
    async 'setup.logo'({ url }) {
      return { dataUrl: await fetchLogo(url, deps) };
    },
  } satisfies HandlerGroup<SiteReadMethods>;

  return {
    ...handlers,
    /** Stops every reading (the app is closing). */
    async closeAll(): Promise<void> {
      const running = [...jobs.values()].flatMap((job) => (job.running ? [job] : []));
      for (const job of running) job.controller?.abort();
      await Promise.all(running.map((job) => job.running));
    },
  };
}
