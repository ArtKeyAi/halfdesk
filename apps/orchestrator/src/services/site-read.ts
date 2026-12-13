import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentId, RouteInfo, SiteProfile, SiteRead } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import { fetchFetcher, fetchPage, httpsFetcher, systemLookup, urlProblem, type Lookup } from '../env/find/fetch';
import type { HandlerGroup } from '../handlers';
import type { Work } from '../routing';
import { detectionOf } from '../runs/kit';
import { logosOf, profileOf, siteUrl } from './site';
import { mergeProfile, runSiteSession, siteHosts, SiteStopped } from './site-session';

/**
 * "Drop your website link", from the setup chat or the app chat (`site_read`): the page's head answers at once, so
 * the card shows the name and logo, then the person's own agent reads the home page and a few key pages in the
 * background and fills the rest of About you (`site-session.ts`). Never a wall: with no agent, a failure, a stop or
 * the 2-minute limit, the head read stands, with one line saying why. Reads live in memory, each change sent as
 * `setup.siteChanged`; one read per address at a time.
 */

export type SiteReadMethods = 'setup.readSite' | 'setup.siteRead' | 'setup.siteStop';

export interface SiteReaderDeps {
  context: Pick<ServiceContext, 'dataDir' | 'emit' | 'call' | 'routing' | 'registry' | 'bridge' | 'activity'>;
  /** Tests: a fake web. Without it, pages come through node's https. */
  fetch?: typeof fetch;
  /** Tests: host lookups. */
  lookup?: Lookup;
  now?: () => number;
  timeoutMs?: number;
}

const TIMEOUT_MS = 2 * 60_000;
/** Finished reads are kept this long, for the chat's `site_read` to pick up. */
const KEEP_MS = 30 * 60_000;

interface Job {
  info: SiteRead;
  controller: AbortController | null;
  running: Promise<void> | null;
}

export function createSiteReader({ context, fetch: fetchImpl, lookup = systemLookup, now = Date.now, timeoutMs = TIMEOUT_MS }: SiteReaderDeps) {
  const jobs = new Map<string, Job>();
  const deps = { fetcher: fetchImpl ? fetchFetcher(fetchImpl) : httpsFetcher, lookup };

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

  async function readMore(job: Job, work: Work, route: RouteInfo, finalUrl: string, signal: AbortSignal): Promise<void> {
    const { info } = job;
    const host = new URL(info.url).hostname.replace(/^www\./, '');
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
            head: info.profile,
            hosts: siteHosts(info.url, finalUrl),
            fetchPage: (url, callSignal) => fetchPage(url, deps, callSignal),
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

  /** The head read stands: no agent, a failure, a stop or the limit. */
  const headOnly = (job: Job, note: string) => set(job, { status: 'headOnly', note });

  async function start(url: string, suiteId: string | null): Promise<SiteRead> {
    // An address that can't be read at all (not https, a private host, no such host) is said at once.
    const problem = await urlProblem(url, lookup);
    if (problem) throw new Error(problem);
    // The page's head first: the card shows at once. A page that can't be read now may still be read by the agent.
    let head: SiteProfile | null = null;
    let finalUrl = url;
    let headError: Error | null = null;
    try {
      const page = await fetchPage(url, deps);
      head = profileOf(page.html ?? '', page.url);
      finalUrl = page.url;
    } catch (error) {
      headError = error as Error;
    }
    const work: Work = { kind: 'rule', tier: 'fast', role: 'summary', suiteId, wanted: await wantedBy(suiteId), wantedBy: 'suite' };
    let route: RouteInfo;
    try {
      route = await context.routing.pick(work);
    } catch (error) {
      if (headError) throw headError;
      const info: SiteRead = { ...fresh(url, suiteId, head), status: 'headOnly', note: `${(error as Error).message} Then I can read more of your site.` };
      const job: Job = { info, controller: null, running: null };
      jobs.set(info.id, job);
      set(job, {});
      return job.info;
    }
    const controller = new AbortController();
    const job: Job = { info: { ...fresh(url, suiteId, head), modelLabel: route.modelLabel }, controller, running: null };
    jobs.set(job.info.id, job);
    set(job, { progress: [headError ? `Couldn't read the page myself: ${headError.message}` : `Read the home page's summary`] });
    job.running = readMore(job, work, route, finalUrl, controller.signal)
      .catch((error: unknown) => {
        if (job.info.status !== 'reading') return;
        headOnly(job, error instanceof SiteStopped ? error.message : (error as Error).message);
      })
      .finally(() => {
        job.controller = null;
        job.running = null;
      });
    return job.info;
  }

  const fresh = (url: string, suiteId: string | null, profile: SiteProfile | null): SiteRead => ({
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
      const address = siteUrl(url);
      // One read per address: asking again (the chat calling back, a second tab) gets the one going.
      const live = [...jobs.values()].find((job) => job.info.url === address && job.info.status === 'reading');
      return live?.info ?? start(address, suiteId ?? null);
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
