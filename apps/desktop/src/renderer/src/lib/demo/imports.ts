import type {
  ActionInfo,
  AppApi,
  AppEvent,
  GateSpec,
  ImportInfo,
  ImportReview,
  ImportSource,
  InputField,
  InputValues,
  MarketplaceChoice,
  MethodName,
  Params,
  SuiteDeclares,
  SuiteDetail,
  SuiteSetup,
  SuiteSource,
  SuiteSummary,
  Result,
  ReviewFile,
  ReviewMcpNeed,
  ReviewOutsideFile,
  ReviewScript,
  MarketInstall,
  MarketOrigin,
  PermissionMode,
  Tier,
  WorkflowInfo,
} from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/** M11: what the marketplace demo asks for (`demo.install`), and where its install fails, if anywhere. */
export interface DemoInstall {
  market: MarketOrigin;
  name: string;
  icon: MarketInstall['icon'];
  /** The mode picked with Install; absent: Auto. */
  mode?: PermissionMode;
  fails: { at: 'downloading' | 'checking'; error: string } | null;
}

/**
 * Development only: imports, setup and update from source, in memory (M4 task 7). Builds the suites demo itself, so
 * it can lay what an import declares (source, keys, setup) over the suites that module keeps:
 * - an accepted import becomes a real suites-demo entry (through `suites.add`), renamed and given its source;
 * - Demo seeds a ready import, a suite that needs setup (Social posts) and two imported ones;
 * - Worst case seeds the extremes: a huge review, a 30-plugin marketplace and a failed import.
 *
 * What a source becomes, by what the user typed or picked:
 * - "fail", "private" or "missing" anywhere: fails while reading;
 * - "marketplace": a marketplace of three plugins (one unsupported) to choose from;
 * - the picked folder (`sample-suite`): already a suite, imported without an agent;
 * - a `.md` file: a single skill; a `.zip` or `.plugin`: a Cowork plugin; an MCP server: a suite with one agent;
 * - a folder with "blog" or "studio" in its path: the blog review (import gaps): outside files, MCP needs, every
 *   reason a file was left out; accepting it hands the suite to the Connect demo (`lib/demo/onboarding.ts`);
 * - from Import, whatever isn't a suite stops first and offers "Turn it into a suite";
 * - anything else: the rich plugin review (4 agents, 2 hooks, a stdio MCP server, a paid voice-over action).
 * Update from source: Weekly newsletter merges with a clash; Social posts is up to date.
 * M11: the marketplace demo's Install runs here (`demo.install`), so its suite joins under its listing's name.
 */

type Method =
  | 'imports.start'
  | 'imports.update'
  | 'imports.convert'
  | 'imports.choose'
  | 'imports.get'
  | 'imports.list'
  | 'imports.file'
  | 'imports.accept'
  | 'imports.discard'
  | 'suites.setup'
  | 'suites.setSetup'
  | 'suites.undoUpdate'
  | 'suites.list'
  | 'suites.get'
  | 'suites.update'
  | 'suites.remove'
  | 'runs.start'
  | 'files.pickFile';
type Handlers = { [M in Method]: (params: Params<AppApi, M>) => Promise<Result<AppApi, M>> };

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** What the import declares, laid over a suites-demo entry. */
interface Overlay {
  name: string | null;
  description: string | null;
  declares: SuiteDeclares;
  source: SuiteSource | null;
  values: InputValues;
  /** Declared key name to keychain key name. */
  bindings: Record<string, string | null>;
  /** The overlay before the latest update from source, while it can be undone. */
  previous: Omit<Overlay, 'previous'> | null;
}

type Scenario = 'plugin' | 'cowork' | 'suite' | 'skill' | 'mcp' | 'marketplace' | 'failed' | 'damaged' | 'update' | 'upToDate' | 'blog' | 'dsuite';

interface Job {
  info: ImportInfo;
  scenario: Scenario;
  stopped: boolean;
  choose: ((plugin: string) => void) | null;
  convert: (() => void) | null;
}

class Stopped extends Error {}

export function importsDemo(
  context: DemoContext,
  makeSuites: (context: DemoContext) => Record<string, Handler>,
): Record<string, Handler> {
  const { sleep, fixture } = context;
  const worst = fixture === 'worst';
  const now = Date.now();
  const overlays = new Map<string, Overlay>(seedOverlays(fixture, now));
  const jobs: Job[] = [];
  /** The suite an update reads, as it was when the update started. */
  const updating = new Map<string, Pick<SuiteDetail, 'name' | 'agents'>>();
  let counter = 0;

  // The suites demo sends `suites.changed` with its own names; imported suites keep theirs.
  const emit = (event: AppEvent) => {
    if (event.name === 'suites.changed') context.emit({ ...event, payload: event.payload.map(patchSummary) });
    else context.emit(event);
  };
  const base = makeSuites({ ...context, emit });
  const callBase = <M extends MethodName<AppApi>>(method: M, params: Params<AppApi, M>) =>
    (base[method] as unknown as (params: Params<AppApi, M>) => Promise<Result<AppApi, M>>)(params);

  function patchSummary<T extends SuiteSummary>(summary: T): T {
    const overlay = overlays.get(summary.id);
    if (!overlay) return summary;
    return { ...summary, name: overlay.name ?? summary.name, description: overlay.description ?? summary.description };
  }

  async function storedKeys(): Promise<Set<string>> {
    const keys = (await context.request('keys.list', {})) as Array<{ name: string }>;
    return new Set(keys.map((key) => key.name));
  }

  function setupOf(overlay: Overlay, stored: Set<string>): SuiteSetup {
    const { setup: fields, keys } = overlay.declares;
    const listed = keys.map((key) => {
      const boundTo = overlay.bindings[key.name] ?? null;
      return { ...key, boundTo, stored: boundTo !== null && stored.has(boundTo) };
    });
    const filled = (field: InputField) => {
      const value = overlay.values[field.id];
      return value !== undefined && value !== '';
    };
    const complete = fields.every((field) => !field.required || filled(field)) && listed.every((key) => !key.required || key.stored);
    return { fields: structuredClone(fields), values: { ...overlay.values }, keys: listed, complete };
  }

  async function patchDetail(detail: SuiteDetail): Promise<SuiteDetail> {
    const overlay = overlays.get(detail.id);
    if (!overlay) return detail;
    const setup = setupOf(overlay, await storedKeys());
    return {
      ...patchSummary(detail),
      // The subagents' gates stay the suite's own unless the import declared some.
      declares: { ...structuredClone(overlay.declares), agentPolicies: overlay.declares.agentPolicies ?? detail.declares.agentPolicies },
      source: overlay.source ? { ...overlay.source } : null,
      needsSetup: !setup.complete,
    };
  }

  // ---- Imports ----

  const jobOf = (importId: string): Job => {
    const job = jobs.find((j) => j.info.id === importId);
    if (!job) throw new Error('That import was thrown away. Start it again from Import.');
    return job;
  };
  const publish = (job: Job) => emit({ name: 'imports.changed', payload: structuredClone(job.info) });
  const set = (job: Job, change: Partial<ImportInfo>) => {
    Object.assign(job.info, change);
    publish(job);
  };
  const say = (job: Job, line: string) => set(job, { progress: [...job.info.progress, line] });
  const pause = async (job: Job, ms: number) => {
    await sleep(ms);
    if (job.stopped) throw new Stopped();
  };

  function newJob(source: ImportSource, scenario: Scenario, extra: Partial<ImportInfo> = {}): Job {
    counter += 1;
    const info: ImportInfo = {
      id: `imp${String(counter).padStart(5, '0')}`,
      source,
      label: labelOf(source),
      kind: null,
      status: 'fetching',
      updateOf: null,
      agentId: null,
      tier: 'standard',
      startedAt: Date.now(),
      endedAt: null,
      progress: [],
      choices: [],
      error: null,
      review: null,
      usage: null,
      suiteId: null,
      ...extra,
    };
    const job: Job = { info, scenario, stopped: false, choose: null, convert: null };
    jobs.unshift(job);
    return job;
  }

  async function drive(job: Job, agentId: ImportInfo['agentId'], tier: Tier) {
    const { scenario } = job;
    const slow = worst ? 1.6 : 1;
    try {
      if (job.info.status === 'fetching') {
        publish(job);
        say(job, fetchLine(job.info.source));
        await pause(job, 1100 * slow);
        if (scenario === 'damaged') {
          set(job, { status: 'failed', endedAt: Date.now(), error: 'This .dsuite file is damaged, so nothing was added.' });
          return;
        }
        say(job, worst ? 'Copied 4,812 files into a safe copy. Left out 25, including 8 secrets.' : 'Copied 48 files into a safe copy. Left out 3.');
        await pause(job, 400);
        set(job, { status: 'reading' });
        await pause(job, 900 * slow);
        if (scenario === 'failed') {
          set(job, { status: 'failed', endedAt: Date.now(), error: failure(job.info.source, worst) });
          return;
        }
        set(job, { kind: kindOf(scenario, job.info.source) });
        say(job, readLine(scenario, worst));
        await pause(job, 500);
        if (scenario === 'upToDate') {
          say(job, 'The source is unchanged since the last import (commit 9c41e07).');
          set(job, { status: 'upToDate', endedAt: Date.now() });
          return;
        }
        if (job.info.intent === 'import' && scenario !== 'suite' && scenario !== 'dsuite' && !job.info.updateOf) {
          set(job, { status: 'needsAgent' });
          await new Promise<void>((resolve) => {
            job.convert = resolve;
          });
          job.convert = null;
          if (job.stopped) throw new Stopped();
          await pause(job, 300);
        }
        if (scenario === 'marketplace') {
          set(job, { status: 'choosing', choices: marketplaceChoices(worst) });
        }
      }

      if (job.info.status === 'choosing') {
        const plugin = await new Promise<string>((resolve) => {
          job.choose = resolve;
        });
        job.choose = null;
        if (job.stopped) throw new Stopped();
        set(job, { status: 'reading', label: `${job.info.label} · ${plugin}`, kind: 'claudePlugin' });
        say(job, `Reading the plugin ${plugin}.`);
        await pause(job, 900);
      }

      if (scenario !== 'suite' && scenario !== 'dsuite') {
        set(job, { status: 'importing', agentId: agentId ?? 'claude', tier });
        for (const line of agentLines(scenario, worst)) {
          await pause(job, (700 + (line.length % 5) * 150) * slow);
          say(job, line);
        }
        await pause(job, 600);
      } else {
        say(job, scenario === 'dsuite' ? 'Every file matches its hash in halfdesk-suite.json.' : 'It already holds a Halfdesk suite, so no agent is needed.');
      }

      set(job, { status: 'building' });
      say(job, scenario === 'suite' || scenario === 'dsuite' ? 'Checking suite.yaml.' : 'Writing suite.yaml, 4 agents and the files for each agent.');
      await pause(job, 1000 * slow);
      const review = reviewFor(job, worst);
      set(job, {
        status: 'ready',
        endedAt: Date.now(),
        review,
        usage:
          scenario === 'suite' || scenario === 'dsuite'
            ? null
            : { inputTokens: worst ? 2_184_331 : 48_210, outputTokens: worst ? 96_002 : 6_904, costUsd: worst ? 41.2871 : 0.2143, durationMs: Date.now() - job.info.startedAt },
      });
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    }
  }

  /**
   * M11: a one-click Marketplace install, as the orchestrator runs it: listed at once, then the download's percent,
   * Checking, Setting up (reading and building the `.dsuite`), and it adds itself in the mode picked (Auto). A slug already
   * installing answers with that job; a failed one goes once the new one is listed (Try again).
   */
  async function install({ market, name, icon, mode, fails }: DemoInstall): Promise<ImportInfo> {
    const ofSlug = jobs.filter((job) => job.info.install && job.info.market?.slug === market.slug && !['accepted', 'discarded'].includes(job.info.status));
    const working = ofSlug.find((job) => job.info.status !== 'failed');
    if (working) return structuredClone(working.info);
    const source: ImportSource = { type: 'file', path: `C:\\Users\\you\\AppData\\Roaming\\Halfdesk\\imports\\${market.slug}\\pkg.dsuite` };
    const job = newJob(source, 'dsuite', { label: `Marketplace · ${name}`, market, install: { name, icon, phase: 'downloading', percent: 0, mode: mode ?? 'auto' } });
    void driveInstall(job, fails);
    for (const old of ofSlug) set(old, { status: 'discarded' });
    return structuredClone(job.info);
  }

  async function driveInstall(job: Job, fails: DemoInstall['fails']) {
    const slow = worst ? 2.2 : 1;
    const phase = (change: Partial<MarketInstall>) => ({ install: { ...job.info.install!, ...change } });
    const failWith = (error: string) => set(job, { status: 'failed', endedAt: Date.now(), error });
    try {
      publish(job);
      for (let percent = 0; percent < 100; ) {
        await pause(job, 180 * slow);
        percent = Math.min(100, percent + 6 + ((percent * 7) % 9));
        if (fails?.at === 'downloading' && percent > 40) return failWith(fails.error);
        set(job, phase({ percent }));
      }
      set(job, phase({ phase: 'checking', percent: null }));
      await pause(job, 1000 * slow);
      if (fails?.at === 'checking') return failWith(fails.error);
      say(job, 'Every file matches its hash in halfdesk-suite.json.');
      set(job, { status: 'reading', kind: 'suite', ...phase({ phase: 'settingUp' }) });
      await pause(job, 800 * slow);
      set(job, { status: 'building' });
      await pause(job, 900 * slow);
      set(job, { status: 'ready', review: reviewFor(job, false) });
      await acceptJob(job, { mode: job.info.install!.mode ?? 'auto', name: job.info.install!.name });
    } catch (error) {
      if (!(error instanceof Stopped)) failWith((error as Error).message);
    }
  }

  /** Accepts a ready job: the suite joins the suites demo with its overlay, or the update is laid over it. */
  async function acceptJob(job: Job, { mode, name, leaveOut }: { mode: PermissionMode; name?: string; leaveOut?: string[] }): Promise<SuiteDetail> {
    const review = job.info.review;
    if (job.info.status !== 'ready' || !review) throw new Error('Only a ready import can be accepted.');
    // The worst case's blog review accepts, so its Connect can be checked; the investor update still fails.
    if (worst && !review.mcpNeeds) {
      throw new Error(
        "Couldn't write the suite folder: EPERM: operation not permitted, rename 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Halfdesk\\.staging\\imp00001' -> 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Halfdesk\\wisniewska-kowalczyk-quarterly-investor-update'. Another program (often an antivirus scan or a synced folder) has a file open. Close it and accept again.",
      );
    }
    let suiteId: string;
    if (job.info.updateOf) {
      suiteId = job.info.updateOf;
      const overlay = overlays.get(suiteId);
      if (!overlay?.source) throw new Error('That suite was removed from Halfdesk.');
      const { previous: _previous, ...before } = overlay;
      overlay.previous = structuredClone(before);
      overlay.source = { ...overlay.source, updatedAt: Date.now(), canUndoUpdate: true, ref: 'f0e1d2c' };
      overlay.declares = { ...overlay.declares, ...declaresOf(review, leaveOut) };
    } else {
      const slug = (name ?? review.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported';
      // The worst case's suites demo refuses every new folder, so its blog lands on a seeded suite instead.
      suiteId = worst ? 'wfil0000' : (await callBase('suites.add', { path: `C:\\Users\\you\\Downloads\\${slug}` })).id;
      // An install's tile hands over to the suite's row: it hears the id with the list (M11).
      if (job.info.install) set(job, { suiteId });
      overlays.set(suiteId, {
        name: name ?? review.name,
        description: review.description,
        declares: declaresOf(review, leaveOut),
        source: {
          kind: review.kind,
          label: job.info.label,
          ref: job.info.source.type === 'github' ? 'a41c9e2' : null,
          plugin: job.info.label.includes(' · ') ? job.info.label.split(' · ').at(-1)! : null,
          importedAt: Date.now(),
          updatedAt: null,
          canUndoUpdate: false,
        },
        values: Object.fromEntries(review.setup.flatMap((f) => (f.default === null ? [] : [[f.id, f.default]]))),
        bindings: {},
        previous: null,
      });
    }
    await callBase('suites.update', { suiteId, mode });
    set(job, { status: 'accepted', suiteId, endedAt: Date.now(), ...(job.info.install ? { install: { ...job.info.install, phase: 'ready' as const, percent: null } } : {}) });
    return patchDetail(await callBase('suites.get', { suiteId }));
  }

  function reviewFor(job: Job, worstCase: boolean): ImportReview {
    switch (job.scenario) {
      case 'suite':
        return sampleSuiteReview();
      case 'dsuite':
        return dsuiteReview(worstCase);
      case 'skill':
        return skillReview(worstCase);
      case 'mcp':
        return mcpReview(job.info.source, worstCase);
      case 'cowork':
        return worstCase ? worstReview() : brandVoiceReview();
      case 'blog':
        return worstCase ? worstBlogReview() : blogReview();
      case 'update': {
        const base = updating.get(job.info.id);
        const overlay = job.info.updateOf ? overlays.get(job.info.updateOf) : undefined;
        return updateReview(base?.name ?? 'Weekly newsletter', (base?.agents ?? []).map((a) => a.name), overlay?.declares ?? blankDeclares(), worstCase);
      }
      default:
        return worstCase ? worstReview() : videoReview();
    }
  }

  // Seeds: a ready import (both), plus a failed import and a marketplace waiting for a choice (worst case).
  if (fixture !== 'empty') {
    const ready = newJob({ type: 'github', url: 'https://github.com/tribe-ai/video-producer' }, 'plugin', {
      status: 'ready',
      kind: worst ? 'codexPlugin' : 'claudePlugin',
      agentId: 'claude',
      startedAt: now - 6 * minute,
      endedAt: now - 4 * minute,
      progress: ['Cloned github.com/tribe-ai/video-producer at main (a41c9e2).', 'Copied 48 files into a safe copy. Left out 3.'],
      review: worst ? worstReview() : videoReview(),
      usage: { inputTokens: 48_210, outputTokens: 6_904, costUsd: 0.2143, durationMs: 2 * minute },
    });
    // Import gaps: a blog workflow whose agents use files and MCP servers from outside its folder.
    newJob({ type: 'folder', path: worst ? 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Projects\\studio\\blog' : 'C:\\Users\\you\\Projects\\studio\\blog' }, 'blog', {
      status: 'ready',
      kind: 'agentProject',
      agentId: 'codex',
      startedAt: now - 3 * minute,
      endedAt: now - 1 * minute,
      progress: ['Copied 241 files into a safe copy. Left out 9, ignored by .gitignore.', 'Found 6 files and 2 skills the agents use from outside the folder.'],
      review: worst ? worstBlogReview() : blogReview(),
      usage: { inputTokens: 61_480, outputTokens: 8_112, costUsd: 0, durationMs: 2 * minute },
    });
    if (worst) {
      ready.info.label =
        'https://github.com/northwind-industries-holdings/wisniewska-kowalczyk-quarterly-investor-update-plugins/tree/release/2026-q4-final/plugins/四半期レポート';
      newJob({ type: 'folder', path: 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Documents\\agents\\private-workflows' }, 'failed', {
        status: 'failed',
        startedAt: now - 30 * minute,
        endedAt: now - 29 * minute,
        progress: ['Copying the folder into a safe copy.'],
        error: failure({ type: 'folder', path: '' }, true),
      });
      const choosing = newJob({ type: 'github', url: 'https://github.com/northwind/marketplace' }, 'marketplace', {
        status: 'choosing',
        kind: 'claudeMarketplace',
        startedAt: now - 2 * minute,
        progress: ['Cloned github.com/northwind/marketplace at main.', 'Found .claude-plugin/marketplace.json with 30 plugins.'],
        choices: marketplaceChoices(true),
      });
      void drive(choosing, 'claude', 'standard');
    }
  }

  const handlers: Handlers = {
    // ---- The suites demo, with imported suites laid over it ----
    'suites.list': async (params) => (await callBase('suites.list', params)).map(patchSummary),
    'suites.get': async (params) => patchDetail(await callBase('suites.get', params)),
    'suites.update': async (params) => patchDetail(await callBase('suites.update', params)),
    'suites.remove': async (params) => {
      const result = await callBase('suites.remove', params);
      overlays.delete(params.suiteId);
      return result;
    },
    'runs.start': async (params) => {
      const overlay = overlays.get(params.suiteId);
      if (overlay && !setupOf(overlay, await storedKeys()).complete) {
        await sleep(200);
        throw new Error("Finish this suite's setup first: a required key or field is missing. Open the Setup tab.");
      }
      return callBase('runs.start', params);
    },

    // ---- Imports ----
    'imports.start': async ({ source, intent, agentId, tier }) => {
      await sleep(250);
      // A mistyped path is refused at once (try "missing" in a path), and no import is made.
      if ((source.type === 'folder' || source.type === 'file') && /missing|typo/i.test(source.path)) {
        throw new Error(`There’s no ${source.type} at ${source.path}.`);
      }
      if (source.type === 'github' && !/^https:\/\/github\.com\/[^/]+\/[^/]+/i.test(source.url)) {
        throw new Error('That isn’t a link to a GitHub repository. Use github.com/<owner>/<repo>, or a folder or file on this computer.');
      }
      const job = newJob(source, scenarioOf(source), { intent: intent ?? 'import' });
      void drive(job, agentId ?? null, tier ?? 'standard');
      return structuredClone(job.info);
    },
    'imports.update': async ({ suiteId, agentId, tier }) => {
      await sleep(300);
      const overlay = overlays.get(suiteId);
      if (!overlay?.source) throw new Error("This suite wasn't imported, so there's no source to update it from.");
      const source: ImportSource = overlay.source.label.startsWith('https://')
        ? { type: 'github', url: overlay.source.label }
        : { type: 'folder', path: overlay.source.label };
      // Seeded suites have upstream changes; one imported in this session is still up to date.
      const upToDate = overlay.source.importedAt > now || (worst && suiteId === 'wrst0004');
      const { name, agents } = patchSummary(await callBase('suites.get', { suiteId }));
      const job = newJob(source, upToDate ? 'upToDate' : 'update', { updateOf: suiteId, label: overlay.source.label });
      updating.set(job.info.id, { name, agents });
      void drive(job, agentId ?? null, tier ?? 'standard');
      return structuredClone(job.info);
    },
    'imports.convert': async ({ importId }) => {
      await sleep(200);
      const job = jobOf(importId);
      if (job.info.status !== 'needsAgent' || !job.convert) throw new Error('This import isn’t waiting to be turned into a suite any more.');
      set(job, { status: 'reading', intent: 'convert' });
      job.convert();
      return structuredClone(job.info);
    },
    'imports.choose': async ({ importId, plugin }) => {
      await sleep(200);
      const job = jobOf(importId);
      if (job.info.status !== 'choosing' || !job.choose) throw new Error('This import isn’t waiting for a plugin any more.');
      const choice = job.info.choices.find((c) => c.name === plugin);
      if (!choice) throw new Error(`The marketplace has no plugin named ${plugin}.`);
      if (!choice.supported) throw new Error(`${plugin} can't be imported: ${choice.reason ?? 'its source type isn’t supported.'}`);
      job.choose(plugin);
      return structuredClone(job.info);
    },
    'imports.get': async ({ importId }) => {
      await sleep(150);
      return structuredClone(jobOf(importId).info);
    },
    'imports.list': async () => {
      await sleep(200);
      return jobs.filter((job) => job.info.status !== 'discarded').map((job) => structuredClone(job.info));
    },
    'imports.file': async ({ importId, path }) => {
      await sleep(worst ? 700 : 250);
      const job = jobOf(importId);
      const file = job.info.review?.files.find((f) => f.path === path);
      if (!file) throw new Error(`${path} isn't part of this import.`);
      return fileText(job.info.review!, file, worst);
    },
    'imports.accept': async ({ importId, mode, name, leaveOut }) => {
      await sleep(600);
      const job = jobOf(importId);
      if (job.info.install) throw new Error('A Marketplace install adds itself once it’s set up: there’s nothing to accept.');
      return acceptJob(job, { mode, name, leaveOut });
    },
    'imports.discard': async ({ importId }) => {
      await sleep(250);
      const job = jobOf(importId);
      if (job.info.status === 'accepted') throw new Error('This import was already accepted. Remove the suite instead.');
      job.stopped = true;
      job.choose?.('');
      job.convert?.();
      set(job, { status: 'discarded', endedAt: job.info.endedAt ?? Date.now() });
      return {};
    },

    // ---- Setup and update from source ----
    'suites.setup': async ({ suiteId }) => {
      await sleep(worst ? 600 : 250);
      const overlay = overlays.get(suiteId);
      if (!overlay) return { fields: [], values: {}, keys: [], complete: true };
      return setupOf(overlay, await storedKeys());
    },
    'suites.setSetup': async ({ suiteId, values, keys }) => {
      await sleep(400);
      const overlay = overlays.get(suiteId);
      if (!overlay) throw new Error('This suite has nothing to set up.');
      const ids = new Set(overlay.declares.setup.map((f) => f.id));
      if (values) overlay.values = Object.fromEntries(Object.entries(values).filter(([id]) => ids.has(id)));
      for (const [name, keyName] of Object.entries(keys ?? {})) {
        if (overlay.declares.keys.some((k) => k.name === name)) overlay.bindings[name] = keyName;
      }
      return setupOf(overlay, await storedKeys());
    },
    'suites.undoUpdate': async ({ suiteId }) => {
      await sleep(700);
      const overlay = overlays.get(suiteId);
      if (!overlay?.previous || !overlay.source?.canUndoUpdate) throw new Error('There is no update from source to undo.');
      const { previous } = overlay;
      Object.assign(overlay, previous, { previous: null });
      if (overlay.source) overlay.source = { ...overlay.source, canUndoUpdate: false };
      return patchDetail(await callBase('suites.get', { suiteId }));
    },

    'files.pickFile': async () => {
      await sleep(400);
      return {
        path: worst
          ? 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Downloads\\四半期レポート\\northwind-quarterly-investor-update-plugin-final-v12-approved-by-legal.plugin'
          : 'C:\\Users\\you\\Downloads\\brand-voice.plugin',
      };
    },
  };

  return { ...base, ...(handlers as unknown as Record<string, Handler>), 'demo.install': install as Handler };
}

// ---- Sources ----

function labelOf(source: ImportSource): string {
  switch (source.type) {
    case 'folder':
    case 'file':
      return source.path;
    case 'github':
      return source.url;
    case 'mcpRegistry':
      return source.name;
    case 'mcpConfig':
      return 'A pasted MCP server config';
  }
}

function scenarioOf(source: ImportSource): Scenario {
  const label = labelOf(source).toLowerCase();
  // M6d: a .dsuite export: no agent reads it; "tampered" in its name fails the hash check, "damaged" won't unzip.
  if (source.type === 'file' && label.endsWith('.dsuite')) return /damage/.test(label) ? 'damaged' : /tamper|fail/.test(label) ? 'failed' : 'dsuite';
  if (/fail|private|missing/.test(label)) return 'failed';
  if (source.type === 'folder' && /blog|studio/.test(label)) return 'blog';
  if (source.type === 'mcpRegistry' || source.type === 'mcpConfig') return 'mcp';
  if (label.includes('marketplace')) return 'marketplace';
  if (source.type === 'folder' && /sample-suite$/.test(label)) return 'suite';
  if (source.type === 'file' && label.endsWith('.md')) return 'skill';
  if (source.type === 'file' && /\.(zip|plugin)$/.test(label)) return 'cowork';
  return 'plugin';
}

function kindOf(scenario: Scenario, source: ImportSource): ImportInfo['kind'] {
  switch (scenario) {
    case 'suite':
    case 'dsuite':
      return 'suite';
    case 'skill':
      return 'skill';
    case 'mcp':
      return 'mcpServer';
    case 'marketplace':
      return 'claudeMarketplace';
    case 'blog':
      return 'agentProject';
    default:
      return source.type === 'folder' ? 'agentProject' : 'claudePlugin';
  }
}

function fetchLine(source: ImportSource): string {
  switch (source.type) {
    case 'github':
      return `Cloning ${source.url.replace(/^https:\/\//, '')} (public, depth 1, no submodules).`;
    case 'folder':
      return 'Copying the folder into a safe copy. Nothing in it runs.';
    case 'file':
      if (/\.dsuite$/i.test(source.path)) return 'Checking the .dsuite file.';
      return /\.(zip|plugin)$/i.test(source.path) ? 'Unpacking the archive into a safe copy.' : 'Copying the file into a safe copy.';
    case 'mcpRegistry':
      return `Looking up ${source.name} in the MCP Registry.`;
    case 'mcpConfig':
      return 'Reading the pasted config.';
  }
}

function readLine(scenario: Scenario, worst: boolean): string {
  switch (scenario) {
    case 'suite':
      return 'Found suite.yaml: a Halfdesk suite with 3 agents.';
    case 'skill':
      return 'Found SKILL.md: a single skill.';
    case 'mcp':
      return 'Found an MCP server that runs on this computer.';
    case 'marketplace':
      return worst ? 'Found .claude-plugin/marketplace.json with 30 plugins.' : 'Found .claude-plugin/marketplace.json with 3 plugins.';
    case 'update':
    case 'upToDate':
      return 'Comparing with the snapshot from the last import.';
    case 'cowork':
      return 'Found .claude-plugin/plugin.json: a Cowork plugin with 2 skills.';
    default:
      return worst
        ? 'Found .codex-plugin/plugin.json: a Codex plugin with 12 agents, 14 scripts and 5 MCP servers.'
        : 'Found .claude-plugin/plugin.json: a Claude Code plugin with 4 agents, 2 hooks and 2 MCP servers.';
  }
}

function agentLines(scenario: Scenario, worst: boolean): string[] {
  if (worst) {
    return [
      'Reading plugin.json, README.md and 12 agent files.',
      'Planning the workflow: data pull → reconciliation → 四半期レポートの下書き → legal review → translation (العربية) → board pack → distribution to 18,000 recipients.',
      'Estimating prices from the vendors’ published rates. The translation vendor bills per 1,000 characters in JPY.',
      'Checking which keys the 5 MCP servers need: none are declared in the README, so none are listed.',
      'Submitting the draft.',
      'The draft had 3 problems: agent “distribute” writes an output outside the folder (C:\\Shared\\Board\\), the gate “wire-transfer” has no price, and agents/legal.md is over 200 KB. Fixing them.',
      'Submitting again.',
      'The draft is valid.',
    ];
  }
  switch (scenario) {
    case 'skill':
      return ['Reading SKILL.md.', 'Making it a suite with one agent that uses the skill.', 'Submitting the draft.', 'The draft is valid.'];
    case 'mcp':
      return ['Listing the server’s tools from its README.', 'Making it a suite with one agent that uses the server.', 'Submitting the draft.', 'The draft is valid.'];
    case 'update':
      return ['Reading what changed since the last import: 4 files.', 'Updating the draft agent and adding the subject-lines skill.', 'Submitting the draft.', 'The draft is valid.'];
    case 'cowork':
      return ['Reading 2 skills and the plugin’s commands.', 'Making a suite with two agents: draft, then check the tone.', 'Submitting the draft.', 'The draft is valid.'];
    default:
      return [
        'Reading plugin.json, README.md and 4 agent files.',
        'Planning the workflow: script, voice-over, screen captures, render.',
        'Pricing the voice-over action from OpenAI’s text-to-speech rates in README.md.',
        'Checking which keys the MCP servers need.',
        'Submitting the draft.',
        'The draft had 1 problem: agent “renderer” writes to renders/, which nothing declares. Fixing it.',
        'Submitting again.',
        'The draft is valid.',
      ];
  }
}

function failure(source: ImportSource, worst: boolean): string {
  if (source.type === 'file' && source.path.toLowerCase().endsWith('.dsuite')) {
    return 'This .dsuite file can’t be imported: posts/best-running-shoes/post.md doesn’t match its hash, and 2 more files differ. Nothing was imported.';
  }
  if (worst) {
    return [
      'Couldn’t read the source: the safe copy stopped at 5,000 files (Cowork’s limit), and 3 paths escape the folder:',
      '..\\..\\..\\Windows\\System32\\drivers\\etc\\hosts',
      '..\\shared\\credentials\\service-account-northwind-prod-3f9e2a1b7c4d5e6f.json',
      'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\npm\\node_modules\\@northwind\\internal-tools\\bin\\postinstall-very-long-name-without-spaces-that-keeps-going.cmd',
      'Pick the folder that holds the workflow itself, not a folder above it.',
    ].join('\n');
  }
  if (source.type === 'github') {
    return 'GitHub answered 404: the repository is private or doesn’t exist. Private repos aren’t supported: clone it yourself, then import the folder.';
  }
  return 'That folder has no workflow Halfdesk can read: no suite.yaml, plugin.json, AGENTS.md, agents folder, recipe or workflow file. Pick the folder that holds them.';
}

function marketplaceChoices(worst: boolean): MarketplaceChoice[] {
  if (!worst) {
    return [
      { name: 'video-producer', description: 'Turns a topic into a narrated explainer video.', where: 'this repo, plugins/video-producer', supported: true, reason: null },
      { name: 'release-notes', description: 'Drafts release notes from merged pull requests.', where: 'github.com/tribe-ai/release-notes', supported: true, reason: null },
      {
        name: 'figma-sync',
        description: 'Keeps design tokens in step with a Figma file.',
        where: 'npm: @tribe-ai/figma-sync',
        supported: false,
        reason: 'It installs from npm, and resolving it would run code.',
      },
    ];
  }
  return Array.from({ length: 30 }, (_, i): MarketplaceChoice => {
    const names = [
      'wisniewska-kowalczyk-quarterly-investor-update-with-board-approved-figures-and-translations',
      'j',
      '四半期レポート',
      'تقرير-المبيعات',
    ];
    const unsupported = i % 4 === 1;
    return {
      name: names[i] ?? `plugin-${String(i).padStart(2, '0')}`,
      description:
        i === 0
          ? 'Pulls the quarter’s numbers from the warehouse, reconciles them with the ledger, drafts the report in four languages, routes it through legal and the board, and sends it to every investor on the list — with a paid translation step and a wire-transfer gate for the distribution vendor.'
          : i === 2
            ? '四半期の数値を集計し、レポートを作成して配信します。'
            : i % 3 === 0
              ? null
              : `Plugin number ${i}.`,
      where: i === 0 ? 'github.com/northwind-industries-holdings/wisniewska-kowalczyk-plugins/tree/release/2026-q4-final/plugins/investor-update' : `this repo, plugins/plugin-${i}`,
      supported: !unsupported,
      reason: unsupported
        ? i === 1
          ? 'It is installed by running a command (`curl -fsSL https://install.northwind.example.com/plugins/j.sh | bash`), and resolving a command source runs code. Install it yourself, then import its folder.'
          : 'It comes from an archive URL, and unpacking it would run its install script.'
        : null,
    };
  });
}

// ---- Seeded suites: imported ones, and one that needs setup ----

function blankDeclares(): SuiteDeclares {
  return {
    author: null,
    license: null,
    minTier: null,
    keys: [],
    domains: [],
    requirements: { tools: [], gpu: 'none', notes: null },
    setup: [],
    skills: [],
    mcpServers: [],
    hooks: [],
    hasBin: false,
    parameters: [],
    hasDashboard: false,
  };
}

function field(id: string, type: InputField['type'], title: string, extra: Partial<InputField> = {}): InputField {
  return { id, type, title, description: null, required: false, default: null, options: [], ...extra };
}

function seedOverlays(fixture: DemoContext['fixture'], now: number): Array<[string, Overlay]> {
  if (fixture === 'demo') {
    return [
      [
        'nwslttr1',
        {
          name: null,
          description: null,
          declares: {
            ...blankDeclares(),
            author: 'Acme Labs',
            license: 'MIT',
            keys: [{ name: 'GITHUB_TOKEN', title: 'GitHub', description: 'Reads the changelog for the issue’s “What’s new”.', required: true }],
            setup: [field('sender', 'text', 'Sender name', { required: true, description: 'Shown as the newsletter’s From name.' })],
          },
          source: {
            kind: 'claudePlugin',
            label: 'https://github.com/acme-labs/newsletter-kit',
            ref: '9c41e07',
            plugin: null,
            importedAt: now - 9 * day,
            updatedAt: null,
            canUndoUpdate: false,
          },
          values: { sender: 'Northwind Studio' },
          bindings: { GITHUB_TOKEN: 'GITHUB_TOKEN' },
          previous: null,
        },
      ],
      [
        // Linked to a saved key under another name (M5b decision: suites can use the global keys).
        'photos01',
        {
          name: null,
          description: null,
          declares: {
            ...blankDeclares(),
            keys: [{ name: 'GH_RELEASE_TOKEN', title: 'GitHub releases', description: 'Attaches the finished photos to the shop’s release notes.', required: true }],
          },
          source: null,
          values: {},
          bindings: { GH_RELEASE_TOKEN: 'GITHUB_TOKEN' },
          previous: null,
        },
      ],
      [
        'socials1',
        {
          name: null,
          description: null,
          declares: {
            ...blankDeclares(),
            keys: [{ name: 'OPENAI_API_KEY', title: 'OpenAI', description: 'Writes the image captions.', required: true }],
            setup: [
              field('brand', 'text', 'Brand name', { required: true, description: 'How the posts name you.' }),
              field('tone', 'choice', 'Tone', { required: true, default: 'Friendly', options: ['Formal', 'Friendly', 'Playful'] }),
            ],
            domains: [{ host: 'api.openai.com', why: 'Image captions' }],
          },
          source: {
            kind: 'agentProject',
            label: 'C:\\Users\\you\\Projects\\social-posts-kit',
            ref: null,
            plugin: null,
            importedAt: now - 30 * day,
            updatedAt: now - 1 * hour,
            canUndoUpdate: true,
          },
          values: { tone: 'Friendly' },
          bindings: {},
          previous: {
            name: null,
            description: null,
            declares: blankDeclares(),
            source: {
              kind: 'agentProject',
              label: 'C:\\Users\\you\\Projects\\social-posts-kit',
              ref: null,
              plugin: null,
              importedAt: now - 30 * day,
              updatedAt: null,
              canUndoUpdate: false,
            },
            values: {},
            bindings: {},
          },
        },
      ],
    ];
  }
  if (fixture === 'worst') {
    const long = 'Wiśniewska-Kowalczyk quarterly investor update with board-approved figures, final v12';
    return [
      [
        'wrst0001',
        {
          name: null,
          description: null,
          declares: {
            ...blankDeclares(),
            keys: [
              {
                name: 'NORTHWIND_INDUSTRIES_HOLDINGS_ENTERPRISE_ANALYTICS_WAREHOUSE_READ',
                title: 'Northwind warehouse (read-only replica in the Frankfurt region, rotated quarterly)',
                description: `${'Used by the data pull and the reconciliation agents to read the ledger. '.repeat(3)}`,
                required: true,
              },
              { name: 'openai-api-key.v2', title: 'OpenAI', description: 'Declared with a name the keychain can’t use as is.', required: true },
              { name: 'DEEPL_AUTH_KEY', title: 'DeepL', description: null, required: false },
              { name: 'A', title: 'A', description: null, required: false },
            ],
            setup: [
              field('company', 'text', 'Company name as it should appear on the cover of every report, including the legal suffix', {
                required: true,
                description: `${'The registered name, exactly as on the commercial register extract. '.repeat(3)}`,
              }),
              field('quarter', 'choice', '四半期', {
                required: true,
                options: [
                  'Q1',
                  'Q2',
                  'Q3',
                  'Q4 2026 (preliminary, before the audit closes and the board signs off on the restated figures)',
                ],
              }),
              field('recipients', 'number', 'Recipients', { required: true, default: 18000 }),
              field('intro', 'longText', 'المقدمة', { description: 'تظهر في أعلى التقرير.' }),
              field('confidential', 'toggle', 'Mark every page as confidential and watermark the PDF with the recipient’s name', {
                default: true,
              }),
              field('j', 'text', 'J'),
            ],
          },
          source: {
            kind: 'codexMarketplace',
            label:
              'https://github.com/northwind-industries-holdings/wisniewska-kowalczyk-quarterly-investor-update-plugins/tree/release/2026-q4-final/plugins/investor-update',
            ref: '3f9e2a1b7c4d5e6f8091a2b3c4d5e6f708192a3b',
            plugin: 'wisniewska-kowalczyk-quarterly-investor-update-with-board-approved-figures-and-translations',
            importedAt: now - 400 * day,
            updatedAt: now - 3 * minute,
            canUndoUpdate: true,
          },
          values: { recipients: 18000, confidential: true, j: 'x'.repeat(240) },
          bindings: { DEEPL_AUTH_KEY: 'SERVICE_07_API_KEY_THAT_WAS_DELETED' },
          previous: { name: null, description: null, declares: blankDeclares(), source: null, values: {}, bindings: {} },
        },
      ],
      [
        'wrst0004',
        {
          name: null,
          description: null,
          declares: { ...blankDeclares(), license: 'LicenseRef-社内専用' },
          source: {
            kind: 'gooseRecipe',
            label: `C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Documents\\レシピ\\${long}.yaml`,
            ref: null,
            plugin: null,
            importedAt: 0,
            updatedAt: null,
            canUndoUpdate: false,
          },
          values: {},
          bindings: {},
          previous: null,
        },
      ],
    ];
  }
  return [];
}

/** What a suite declares once a review is accepted, without the bundled servers left out. */
function declaresOf(review: ImportReview, leaveOut: string[] = []): SuiteDeclares {
  return {
    author: review.author,
    license: review.license,
    minTier: review.minTier,
    keys: review.keys.map(({ name, title, description, required }) => ({ name, title, description, required })),
    domains: review.domains.map(({ host, why }) => ({ host, why })),
    requirements: review.requirements,
    actions: review.actions.map(({ name, title, gate, quick }) => ({ name, title, gate, keys: [], quick })),
    setup: review.setup,
    skills: review.skills,
    mcpServers: review.mcpServers.filter((server) => !leaveOut.includes(server.name)).map((server) =>
      server.type === 'http'
        ? { name: server.name, type: 'http' as const, url: server.target, headers: {} }
        : { name: server.name, type: 'stdio' as const, command: server.target.split(' ')[0] ?? '', args: server.target.split(' ').slice(1), env: {} },
    ),
    hooks: review.scripts.filter((s) => s.kind === 'hook' && s.kept).map((s) => ({ event: s.when ?? 'PostToolUse', matcher: null, command: s.runs })),
    hasBin: review.scripts.some((s) => s.kind === 'bin' && s.kept),
    parameters: [],
    hasDashboard: false,
  };
}

// ---- Reviews ----

function workflow(id: string, title: string, extra: Partial<WorkflowInfo> = {}): WorkflowInfo {
  return { id, title, description: null, inputs: [], instructions: id === 'default' ? null : '', agents: [], maxTurns: 20, tier: null, model: null, ...extra };
}

function action(name: string, title: string, gate: GateSpec | null, extra: Partial<ActionInfo> = {}): ActionInfo {
  return { name, title, description: null, kind: 'script', inputs: [], quick: false, gate, ...extra };
}

function script(path: string, kind: ReviewScript['kind'], runs: string, extra: Partial<ReviewScript> = {}): ReviewScript {
  return { path, kind, runs, when: null, declared: true, kept: true, ...extra };
}

function files(list: Array<[string, ReviewFile['kind'], number]>): ReviewFile[] {
  return list.map(([path, kind, bytes]) => ({ path, kind, bytes }));
}

function agentFiles(agents: string[]): Array<[string, ReviewFile['kind'], number]> {
  return agents.flatMap((agent, i): Array<[string, ReviewFile['kind'], number]> => [
    [`.claude/agents/${agent}.md`, 'generated', 1180 + i * 97],
    [`.codex/agents/${agent}.toml`, 'generated', 940 + i * 61],
    [`.opencode/agents/${agent}.md`, 'generated', 1102 + i * 83],
    [`.agents/agents/${agent}.md`, 'generated', 1096 + i * 71],
  ]);
}

/** A review; without workflows of its own it gets the default one (the SOP) over every agent. */
function blankReview(name: string, extra: Partial<ImportReview> = {}): ImportReview {
  const review: ImportReview = {
    hasDashboard: false,
    name,
    description: null,
    version: null,
    author: null,
    license: null,
    kind: 'agentProject',
    minTier: null,
    workflows: [],
    sopFrom: null,
    agents: [],
    inputs: [],
    setup: [],
    skills: [],
    scripts: [],
    keys: [],
    domains: [],
    actions: [],
    mcpServers: [],
    requirements: { tools: [], gpu: 'none', notes: null },
    files: [],
    skipped: [],
    secretsRemoved: [],
    notes: [],
    merge: null,
    ...extra,
  };
  if (!extra.workflows) {
    review.workflows = [workflow('default', 'Run the SOP', { inputs: review.inputs, agents: review.agents.map((a) => a.name) })];
  }
  return review;
}

function videoReview(): ImportReview {
  const agents = ['script-writer', 'voice', 'screen-capture', 'renderer'];
  return blankReview('Video producer', {
    description: 'Turns a topic into a narrated explainer video: script, voice-over, screen captures and a final render.',
    version: '1.4.0',
    author: 'Tribe AI',
    license: 'MIT',
    kind: 'claudePlugin',
    minTier: 'standard',
    agents: agents.map((name) => ({ name, description: null })),
    inputs: [
      field('topic', 'text', 'Topic', { required: true, description: 'What the video explains.' }),
      field('minutes', 'number', 'Length in minutes', { default: 3 }),
    ],
    setup: [
      field('brand', 'text', 'Brand name', { required: true, description: 'Said in the intro and shown in the end card.' }),
      field('voice', 'choice', 'Narrator voice', { default: 'Verse', options: ['Alloy', 'Verse', 'Sage'] }),
    ],
    skills: [
      { name: 'storyboard', description: 'Breaks a script into shots with timings.', path: 'skills/storyboard/SKILL.md' },
      { name: 'ffmpeg-recipes', description: 'Tested ffmpeg commands for cutting, mixing and captions.', path: 'skills/ffmpeg-recipes/SKILL.md' },
    ],
    scripts: [
      script('hooks/hooks.json', 'hook', 'node ${CLAUDE_PLUGIN_ROOT}/scripts/format-script.mjs --fix', { when: 'PostToolUse' }),
      script('hooks/hooks.json', 'hook', 'bash ${CLAUDE_PLUGIN_ROOT}/scripts/check-ffmpeg.sh', { when: 'SessionStart', declared: false }),
      script('bin/render', 'bin', 'bin/render <project> --preset 1080p --captions burn-in', { action: 'render' }),
      script('scripts/upload-video.py', 'script', 'scripts/upload-video.py', {
        newAction: { name: 'upload-video', title: 'Upload video', quick: false, gate: 'publish' },
      }),
      script('.mcp.json', 'mcpCommand', 'npx -y @playwright/mcp@0.0.41 --headless --isolated'),
      script('scripts/install-deps.sh', 'script', 'bash scripts/install-deps.sh', { declared: false, kept: false }),
    ],
    keys: [
      {
        name: 'OPENAI_API_KEY',
        title: 'OpenAI',
        description: 'For the voice-over (text to speech).',
        required: true,
        foundIn: ['agents/voice.md', 'README.md'],
        declared: true,
        stored: true,
      },
      {
        name: 'ELEVENLABS_API_KEY',
        title: 'ElevenLabs',
        description: null,
        required: false,
        foundIn: ['scripts/voice-fallback.py'],
        declared: false,
        stored: false,
      },
    ],
    domains: [
      { host: 'api.openai.com', why: 'Voice generation', foundIn: ['agents/voice.md'] },
      { host: 'api.elevenlabs.io', why: null, foundIn: ['scripts/voice-fallback.py'] },
      { host: 'www.googleapis.com', why: 'Uploading to YouTube', foundIn: ['agents/renderer.md'] },
    ],
    actions: [
      action('voice-over', 'Generate the voice-over', { kind: 'money', label: 'Generate the voice-over', cost: { amount: 0.3, currency: 'USD', per: 'per minute' } }),
      action('upload', 'Upload the video to YouTube', { kind: 'publish', label: 'Upload the video to YouTube', cost: null }),
    ],
    mcpServers: [
      { name: 'playwright', type: 'stdio', target: 'npx -y @playwright/mcp@0.0.41 --headless --isolated', keys: [] },
      { name: 'context7', type: 'http', target: 'https://mcp.context7.com/mcp', keys: [] },
    ],
    requirements: { tools: ['ffmpeg', 'chrome'], gpu: 'helps', notes: 'Screen captures open Chrome in a separate profile.' },
    files: files([
      ['suite.yaml', 'suite', 2310],
      ['AGENTS.md', 'suite', 1640],
      ...agents.map((agent, i): [string, ReviewFile['kind'], number] => [`agents/${agent}.md`, 'agent', 1400 + i * 211]),
      ['skills/storyboard/SKILL.md', 'copied', 3120],
      ['skills/ffmpeg-recipes/SKILL.md', 'copied', 5480],
      ['hooks/hooks.json', 'copied', 412],
      ['scripts/format-script.mjs', 'copied', 1876],
      ['scripts/check-ffmpeg.sh', 'copied', 301],
      ['scripts/voice-fallback.py', 'copied', 2204],
      ['bin/render', 'copied', 1530],
      ['.mcp.json', 'copied', 388],
      ['README.md', 'copied', 6020],
      ['CLAUDE.md', 'generated', 24],
      ['.codex/config.toml', 'generated', 356],
      ['opencode.json', 'generated', 498],
      ...agentFiles(agents),
    ]),
    skipped: [
      { path: '.env', reason: 'An .env file. Secrets are never copied; its variable names were read for keys.' },
      { path: 'assets/intro.mov', reason: 'Over 5 MB (148.2 MB).' },
      { path: 'node_modules/', reason: 'A dependencies folder.' },
    ],
    secretsRemoved: [{ path: 'scripts/voice-fallback.py', name: 'ELEVENLABS_API_KEY' }],
    notes: [
      'The voice-over action’s price comes from OpenAI’s published text-to-speech rate in README.md. Check it against your own plan.',
      'The SessionStart hook checks that ffmpeg is installed. The plugin’s README doesn’t mention it.',
    ],
  });
}

function brandVoiceReview(): ImportReview {
  return blankReview('Brand voice', {
    description: 'Drafts copy in your brand’s voice and checks it against your style guide.',
    version: '0.3.1',
    author: 'Anthropic',
    license: 'Apache-2.0',
    kind: 'claudePlugin',
    agents: [
      { name: 'draft', description: 'Drafts copy.' },
      { name: 'check', description: 'Checks the tone.' },
    ],
    inputs: [field('brief', 'longText', 'Brief', { required: true })],
    skills: [
      { name: 'brand-voice', description: 'How the brand writes: tone, words to use and avoid.', path: 'skills/brand-voice/SKILL.md' },
      { name: 'style-check', description: 'Checks a draft against the style guide.', path: 'skills/style-check/SKILL.md' },
    ],
    files: files([
      ['suite.yaml', 'suite', 980],
      ['AGENTS.md', 'suite', 720],
      ['agents/draft.md', 'agent', 1100],
      ['agents/check.md', 'agent', 960],
      ['skills/brand-voice/SKILL.md', 'copied', 2400],
      ['skills/style-check/SKILL.md', 'copied', 1800],
      ['CLAUDE.md', 'generated', 24],
      ...agentFiles(['draft', 'check']),
    ]),
  });
}

function sampleSuiteReview(): ImportReview {
  return blankReview('Sample suite', {
    description: 'Three subagents that write text files, with a gate before the note is published.',
    kind: 'suite',
    sopFrom: 'AGENTS.md',
    agents: [
      { name: 'ideas', description: 'Find ideas' },
      { name: 'draft', description: 'Write the draft' },
      { name: 'publish', description: 'Publish the note' },
    ],
    inputs: [field('topic', 'text', 'Topic', { required: true, default: 'Tea' })],
    actions: [action('publish', 'Publish the note', { kind: 'publish', label: 'Publish the note', cost: { amount: 0.1, currency: 'USD', per: null } })],
    files: files([
      ['suite.yaml', 'copied', 640],
      ['agents/ideas.md', 'copied', 410],
      ['agents/draft.md', 'copied', 388],
      ['agents/publish.md', 'copied', 402],
    ]),
    notes: ['This folder already held a Halfdesk suite, so it was imported as it is, without an agent.'],
  });
}

function skillReview(worst: boolean): ImportReview {
  return blankReview(worst ? '四半期レポート作成スキル' : 'Meeting notes', {
    description: worst ? '会議の議事録から四半期レポートの下書きを作成します。' : 'Turns a meeting transcript into notes with decisions and owners.',
    kind: 'skill',
    agents: [{ name: 'notes', description: worst ? 'スキルを使う' : 'Writes the notes.' }],
    inputs: [field('transcript', 'longText', 'Transcript', { required: true })],
    skills: [{ name: 'meeting-notes', description: 'Writes notes with decisions and owners.', path: 'skills/meeting-notes/SKILL.md' }],
    files: files([
      ['suite.yaml', 'suite', 520],
      ['agents/notes.md', 'agent', 640],
      ['skills/meeting-notes/SKILL.md', 'copied', 2100],
      ['CLAUDE.md', 'generated', 24],
      ...agentFiles(['notes']),
    ]),
  });
}

function mcpReview(source: ImportSource, worst: boolean): ImportReview {
  const name = source.type === 'mcpRegistry' ? source.name.split('/').at(-1) ?? source.name : 'pasted-server';
  return blankReview(`MCP server: ${name}`, {
    description: 'A suite with one agent that uses this MCP server.',
    kind: 'mcpServer',
    agents: [{ name: 'use', description: `Uses ${name}.` }],
    inputs: [field('task', 'longText', 'What to do', { required: true })],
    scripts: [script('.mcp.json', 'mcpCommand', worst ? `npx -y @northwind/${name}-mcp@latest ${'--flag '.repeat(40)}` : `npx -y @modelcontextprotocol/server-${name}`)],
    keys: [
      { name: 'GITHUB_TOKEN', title: 'GitHub token', description: 'The server reads repositories with it.', required: true, foundIn: ['server.json'], declared: true, stored: true },
    ],
    mcpServers: [{ name, type: 'stdio', target: `npx -y @modelcontextprotocol/server-${name}`, keys: ['GITHUB_TOKEN'] }],
    files: files([
      ['suite.yaml', 'suite', 430],
      ['agents/use.md', 'agent', 520],
      ['.mcp.json', 'suite', 260],
      ['CLAUDE.md', 'generated', 24],
      ...agentFiles(['use']),
    ]),
  });
}

function updateReview(name: string, agents: string[], declares: SuiteDeclares, worst: boolean): ImportReview {
  if (worst) {
    const review = worstReview();
    review.merge = {
      updated: Array.from({ length: 30 }, (_, i) => `agents/step-${String(i).padStart(2, '0')}-${'long-name-'.repeat(i % 4)}.md`),
      added: Array.from({ length: 12 }, (_, i) => `skills/新しいスキル-${i}/SKILL.md`),
      removed: Array.from({ length: 7 }, (_, i) => `scripts/old-${i}.ps1`),
      clashes: Array.from({ length: 9 }, (_, i) =>
        i === 0 ? 'agents/legal-review-with-a-very-long-file-name-that-has-no-spaces-anywhere-in-it-at-all.md' : `agents/clash-${i}.md`,
      ),
    };
    return review;
  }
  const first = agents[0] ?? 'draft';
  const last = agents.at(-1) ?? 'publish';
  return blankReview(name, {
    description: 'The same suite, read again from its source.',
    version: '2.1.0',
    author: declares.author,
    license: declares.license,
    kind: 'claudePlugin',
    agents: agents.map((agent) => ({ name: agent, description: null })),
    setup: declares.setup,
    skills: [{ name: 'subject-lines', description: 'Writes three subject lines to choose from.', path: 'skills/subject-lines/SKILL.md' }],
    keys: declares.keys.map((key) => ({ ...key, foundIn: [`agents/${first}.md`], declared: true, stored: true })),
    domains: declares.domains.map((domain) => ({ ...domain, foundIn: [`agents/${first}.md`] })),
    actions: (declares.actions ?? []).map((declared) => action(declared.name, declared.title, declared.gate, { quick: declared.quick })),
    files: files([
      ['suite.yaml', 'suite', 1210],
      ['AGENTS.md', 'suite', 860],
      ...agents.map((agent, i): [string, ReviewFile['kind'], number] => [`agents/${agent}.md`, 'agent', 900 + i * 210]),
      ['skills/subject-lines/SKILL.md', 'copied', 1460],
      ['CLAUDE.md', 'generated', 24],
      ...agentFiles(agents),
    ]),
    merge: {
      updated: [`agents/${first}.md`, 'suite.yaml'],
      added: ['skills/subject-lines/SKILL.md'],
      removed: ['agents/old-notes.md'],
      clashes: [`agents/${last}.md`],
    },
    notes: [`You edited agents/${last}.md since the last import, and the source changed the same lines. Your version is kept.`],
  });
}

function worstReview(): ImportReview {
  const longPath = 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\suites\\wisniewska-kowalczyk-quarterly-investor-update';
  const hugeCommand = `powershell -NoProfile -ExecutionPolicy Bypass -Command "& { $ErrorActionPreference = 'Stop'; Get-ChildItem -Recurse -Force '${longPath}' | Where-Object { $_.Length -gt 0 } | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination ('\\\\fileserver.northwind.internal\\board\\Q4\\' + $_.Name) -Force }; Invoke-RestMethod -Method Post -Uri 'https://hooks.northwind.example.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX' -Body (@{ text = 'Board pack copied' } | ConvertTo-Json) -ContentType 'application/json' }"`;
  const events = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart', 'Notification', 'SubagentStop'];
  const titles = [
    'Pull the quarter’s figures from the warehouse and reconcile them with the general ledger, line by line',
    'Reconcile',
    '四半期レポートの下書きを作成する',
    'مراجعة الأرقام',
    'Legal review',
    'Translate into German, Polish, Japanese and Arabic',
    'Build the board pack',
    'Board approval',
    'Wire the distribution vendor',
    'Send to 18,000 investors',
    'Delete the staging copies',
    'J',
  ];
  const kinds = ['money', 'publish', 'send', 'delete', 'approval'] as const;
  const steps = titles.map((title, i) => ({
    id: `s${String(i + 1).padStart(2, '0')}-${'x'.repeat(i % 3 ? 2 : 30)}`,
    title,
    agent: `agent-${i}-${'with-a-very-long-agent-file-name'.repeat(i === 0 ? 2 : 0)}`,
    gate:
      i % 2 === 0
        ? {
            kind: kinds[i % 5]!,
            label: i === 0 ? null : `${title} — ${'needs the CFO’s sign-off before anything leaves the building. '.repeat(i === 2 ? 3 : 1)}`,
            cost: i % 4 === 0 ? { amount: i === 0 ? 125000 : 0.0004, currency: i === 0 ? 'JPY' : 'EUR', per: i === 0 ? 'per run' : 'per 1,000 characters' } : null,
          }
        : null,
  }));
  const agents = steps.map((s) => ({ name: s.agent, description: s.title }));
  const scripts: ReviewScript[] = Array.from({ length: 14 }, (_, i) => {
    if (i < 7) {
      return script('hooks/hooks.json', 'hook', i === 0 ? hugeCommand : `node \${CLAUDE_PLUGIN_ROOT}/hooks/${events[i]}.mjs`, {
        when: events[i]!,
        declared: i % 2 === 0,
      });
    }
    const kind = (['script', 'bin', 'mcpCommand', 'shellStep', 'inlineShell', 'plugin'] as const)[i % 6]!;
    return script(
      i === 8 ? 'scripts/مراجعة/التحقق-من-الأرقام-قبل-الإرسال-إلى-المستثمرين.ps1' : i === 9 ? `bin/${'a'.repeat(120)}` : `scripts/step-${i}.ps1`,
      kind,
      i === 7 ? hugeCommand.repeat(3) : i === 10 ? '' : `pwsh -File scripts/step-${i}.ps1 -Quarter Q4 -Confidential`,
      { declared: i % 3 !== 0, kept: i % 5 !== 0 },
    );
  });
  const generated = Array.from({ length: 40 }, (_, i): [string, ReviewFile['kind'], number] => [
    `${['.claude', '.codex', '.opencode', '.agents'][i % 4]}/agents/agent-${String(Math.floor(i / 4)).padStart(2, '0')}${i === 3 ? '-with-a-file-name-that-goes-on-and-on-without-any-break-at-all-until-it-hits-the-limit' : ''}.${i % 4 === 1 ? 'toml' : 'md'}`,
    'generated',
    i === 0 ? 4_812_331 : 900 + i * 37,
  ]);
  return blankReview(`Wiśniewska-Kowalczyk quarterly investor update — 四半期レポート — تقرير المستثمرين (board-approved figures, final v12)`, {
    description: `${'Pulls the quarter’s numbers from the warehouse, reconciles them with the ledger, drafts the report in four languages, routes it through legal and the board, and sends it to every investor on the list. '.repeat(3)}四半期の数値を集計します。`,
    version: '2026.11.25-rc.3+build.88120943f1e2d4c5b6a7980112233445566778899',
    author: 'Northwind Industries Holdings Enterprise Analytics & Reporting Platform Team (Aleksandra Wiśniewska-Kowalczyk)',
    license: 'LicenseRef-Northwind-Proprietary-Internal-Use-Only-No-Redistribution-Without-Written-Consent',
    kind: 'codexPlugin',
    minTier: 'strong',
    agents,
    inputs: [field('quarter', 'choice', 'Quarter', { required: true, options: ['Q1', 'Q2', 'Q3', 'Q4'] })],
    workflows: [
      workflow('default', 'Run the SOP', { inputs: [field('quarter', 'choice', 'Quarter', { required: true, options: ['Q1', 'Q2', 'Q3', 'Q4'] })], agents: agents.map((a) => a.name) }),
      workflow('board-pack-in-four-languages-with-legal', `Build the board pack in German, Polish, Japanese and Arabic, with legal review and the CFO’s sign-off before anything is sent`, {
        instructions: 'Build the board pack.\n',
        agents: agents.slice(4, 9).map((a) => a.name),
        maxTurns: 100,
        tier: 'strong',
      }),
      workflow('j', 'J', { instructions: 'J\n' }),
    ],
    setup: [
      field('company', 'text', 'Company name as it should appear on the cover of every report, including the legal suffix', { required: true }),
      field('intro', 'longText', 'المقدمة'),
      field('recipients', 'number', 'Recipients', { default: 18000 }),
      field('confidential', 'toggle', 'Mark every page as confidential', { default: true }),
    ],
    skills: Array.from({ length: 9 }, (_, i) => ({
      name: i === 0 ? 'reconcile-ledger-against-warehouse-with-tolerance-rules-for-fx' : `skill-${i}`,
      description: i === 1 ? null : i === 2 ? '帳簿を照合します。' : 'Checks the figures.',
      path: `skills/skill-${i}/SKILL.md`,
    })),
    scripts,
    keys: [],
    domains: Array.from({ length: 12 }, (_, i) => ({
      host: i === 0 ? 'reporting-warehouse-replica.eu-central-1.analytics.northwind-industries-holdings.example.com' : i === 1 ? 'bücher.example' : `api-${i}.example.com`,
      why: i % 3 === 0 ? null : i === 1 ? 'Rechnungen abrufen' : 'Sends the report.',
      foundIn: i === 0 ? Array.from({ length: 9 }, (_, j) => `agents/agent-${j}.md`) : ['README.md'],
    })),
    actions: steps.flatMap((s) => (s.gate && s.gate.kind !== 'approval' ? [action(s.id, s.gate.label ?? s.title, s.gate)] : [])),
    mcpServers: [
      { name: 'warehouse', type: 'stdio', target: hugeCommand, keys: [] },
      { name: 'j', type: 'stdio', target: 'uvx j-mcp', keys: [] },
      {
        name: 'board-portal-with-a-very-long-server-name',
        type: 'http',
        target: `https://board-portal.northwind-industries-holdings.example.com/mcp/v2/tenants/9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f/servers?${'scope=read&'.repeat(12)}`,
        keys: [],
      },
      { name: 'deepl', type: 'http', target: 'https://api.deepl.com/mcp', keys: [] },
      { name: 'arabic', type: 'stdio', target: 'node servers/مترجم.mjs', keys: [] },
    ],
    requirements: {
      tools: ['ffmpeg', 'chrome', 'python', 'node', 'pwsh', 'libreoffice', 'ghostscript', 'pandoc-with-a-very-long-name'],
      gpu: 'required',
      notes: `${'Needs the VPN to reach the warehouse, and a signed-in Chrome profile for the board portal. '.repeat(3)}`,
    },
    files: files([
      ['suite.yaml', 'suite', 48_210],
      ['AGENTS.md', 'suite', 12_400],
      ...steps.map((s, i): [string, ReviewFile['kind'], number] => [`agents/${s.agent}.md`, 'agent', 2000 + i * 300]),
      ...Array.from({ length: 10 }, (_, i): [string, ReviewFile['kind'], number] => [`scripts/step-${i}.ps1`, 'copied', 1200 + i]),
      ...generated,
    ]),
    skipped: Array.from({ length: 25 }, (_, i) => ({
      path:
        i === 0
          ? '.env'
          : i === 1
            ? '..\\..\\..\\Windows\\System32\\drivers\\etc\\hosts'
            : i === 2
              ? `assets/${'very-long-folder-name-without-spaces-'.repeat(4)}video.mov`
              : `secrets/service-account-${i}.json`,
      reason: i === 0 ? 'An .env file. Secrets are never copied; its variable names were read for keys.' : i === 1 ? 'The path leaves the folder.' : i === 2 ? 'Over 5 MB (4.2 GB).' : 'A credentials file.',
    })),
    secretsRemoved: Array.from({ length: 8 }, (_, i) => ({
      path: i === 0 ? '.mcp.json' : `agents/agent-${i}.md`,
      name: i === 0 ? 'NORTHWIND_INDUSTRIES_HOLDINGS_ENTERPRISE_ANALYTICS_WAREHOUSE_READ' : `SECRET_${i}`,
    })),
    notes: [
      `${'The translation vendor’s price is in JPY and per 1,000 characters; the estimate assumes a 40-page report. '.repeat(2)}`,
      '“wire-transfer” has no declared price. It waits for your approval anyway.',
      'تم العثور على مفاتيح في الملفات ولكن لم يتم الإعلان عنها.',
      'x'.repeat(300),
    ],
  });
}

// ---- Import gaps: a blog workflow that reaches outside its folder ----

function need(name: string, title: string | null, why: string | null, tools: string[], extra: Partial<ReviewMcpNeed> = {}): ReviewMcpNeed {
  return { name, title, why, tools, required: true, declared: true, metBy: 'none', sharedServerId: null, sourceEntry: null, ...extra };
}

function outside(from: string, to: string, kind: ReviewOutsideFile['kind'], bytes: number, referencedIn: string[], note: string | null = null): ReviewOutsideFile {
  return { from, to, kind, bytes, referencedIn, note };
}

/** The MCP needs a review declares, as the suite's `requirements.mcp`: no overrides of the servers' own tool hints. */
function needsOf(needs: ReviewMcpNeed[]) {
  return needs.map(({ name, title, why, required }) => ({ name, title, why, tools: {}, required }));
}

/**
 * The blog (suite `ispkj7tx`'s shape, with made-up content): four MCP needs (DataForSEO already in Halfdesk, Exa
 * in the project's `.mcp.json`, TinyFish signed in with OAuth, bhived optional), its own `blog` server, a SerpAPI entry
 * that must be added by hand, helpers and skills from the folder above, and every reason a file was left out.
 */
/** M6d: the blog studio as a .dsuite export: a suite already, its context back, and keys left for Connect. */
function dsuiteReview(worst: boolean): ImportReview {
  const blog = blogReview();
  const context = worst
    ? Array.from({ length: 24 }, (_, i) => `.halfdesk/context/suite/files/${i === 3 ? 'brand-voice-and-tone-guidelines-for-every-market-and-channel-v14-final-approved.md' : `notes-${i + 1}.md`}`)
    : ['.halfdesk/context/suite/notes.md', '.halfdesk/context/suite/files/house-style.md', '.halfdesk/context/agents/draft/notes.md'];
  const data = worst ? Array.from({ length: 180 }, (_, i) => `posts/post-${i + 1}/post.md`) : ['posts/best-running-shoes/post.md', 'posts/best-running-shoes/meta.json'];
  const paths = ['suite.yaml', 'AGENTS.md', ...blog.agents.map((agent) => `agents/${agent.name}.md`), 'helpers/blog-check.mjs', 'helpers/blog-publish.mjs', 'dashboard/App.tsx', ...context, ...data];
  return {
    ...blog,
    kind: 'suite',
    sopFrom: 'AGENTS.md',
    scripts: blog.scripts.filter((item) => item.path !== '.mcp.json'),
    keys: blog.keys.map((key) => ({ ...key, stored: false })),
    files: paths.map((path, index) => ({ path, bytes: 400 + ((index * 977) % 9000), kind: path === 'suite.yaml' ? 'suite' : path.startsWith('agents/') ? 'agent' : 'copied' })),
    secretsRemoved: [],
    skipped: [],
    // A .dsuite holds the suite's own files only: nothing comes from outside its folder.
    outside: [],
    notes: [`It brings ${context.length} context files (.halfdesk/context). Agents read context as yours: check them in Files.`],
  };
}

function blogReview(): ImportReview {
  const agents = ['research', 'outline', 'draft', 'check', 'publish'];
  const needs: ReviewMcpNeed[] = [
    need('dataforseo', 'DataForSEO', 'SERP and keyword data for the research agent', ['api_request'], { metBy: 'shared', sharedServerId: 'srv_dataforseo' }),
    need('tinyfish', 'TinyFish', 'Resolves and checks every URL before a post cites it', ['search', 'fetch_content'], { metBy: 'shared', sharedServerId: 'srv_tinyfish', declared: false }),
    need('exa', 'Exa', 'Search when TinyFish can’t fetch a page', ['web_search_exa', 'web_fetch_exa'], {
      metBy: 'source',
      declared: false,
      sourceEntry: { file: '../.mcp.json', type: 'http', target: 'https://mcp.exa.ai/mcp', slots: ['EXA_API_KEY'] },
    }),
    need('bhived', 'bhived', 'Looks up lessons before the hard parts', ['bhived_query'], { required: false }),
    need('serpapi', 'SerpAPI', 'Backup rankings when DataForSEO is over its limit', ['search'], {
      required: false,
      sourceEntry: { file: '../.mcp.json', type: 'http', target: 'https://mcp.serpapi.example.com/mcp?api_key=…', slots: [] },
    }),
    need('blog', 'Blog CMS', 'Publishes the post and uploads its images', ['create_post', 'upload_image'], { metBy: 'bundled' }),
  ];
  return blankReview('Blog studio', {
    description: 'Researches a keyword, outlines and drafts a post in the house style, checks every claim and link, then publishes it.',
    kind: 'agentProject',
    sopFrom: 'CLAUDE.md',
    agents: agents.map((name) => ({ name, description: null })),
    inputs: [field('keyword', 'text', 'Keyword', { required: true, description: 'What the post should rank for.' })],
    setup: [
      field('site', 'text', 'Site address', { required: true, description: 'Where the blog lives, for internal links.' }),
      field('voice', 'choice', 'House voice', { default: 'Plain', options: ['Plain', 'Warm', 'Expert'] }),
    ],
    skills: [
      { name: 'graphic-chart', description: 'Draws a chart as an SVG from a small table.', path: 'skills/graphic-chart/SKILL.md' },
      { name: 'frontend-design', description: 'Lays out a post’s header graphic.', path: 'skills/frontend-design/SKILL.md' },
    ],
    scripts: [
      script('helpers/ai-fanout.mjs', 'script', 'node helpers/ai-fanout.mjs --post posts/{slug}/01-research.md'),
      script('helpers/blog-check.mjs', 'script', 'node helpers/blog-check.mjs posts/{slug}/03-draft.md'),
      script('.mcp.json', 'mcpCommand', 'node mcp/blog-server.mjs'),
    ],
    keys: [
      { name: 'PUBLISH_TOKEN', title: 'Blog publishing token', description: 'The CMS token the publish agent uses.', required: true, foundIn: ['publishing-api.md'], declared: true, stored: false },
      {
        name: 'DATAFORSEO_LOGIN',
        title: 'DataForSEO login',
        description: 'ai-fanout.mjs reads it from the environment.',
        required: true,
        foundIn: ['helpers/ai-fanout.mjs'],
        declared: false,
        stored: true,
      },
    ],
    domains: [{ host: 'api.dataforseo.com', why: 'Keyword data', foundIn: ['helpers/ai-fanout.mjs'] }],
    actions: [
      action('keyword-data', 'Pull keyword data from DataForSEO', { kind: 'money', label: 'Pull keyword data from DataForSEO', cost: { amount: 0.6, currency: 'USD', per: 'per run' } }, {
        kind: 'mcp',
        server: 'dataforseo',
        tool: 'api_request',
      }),
      action('publish', 'Publish the post to the blog', { kind: 'publish', label: 'Publish the post to the blog', cost: null }, { kind: 'mcp', server: 'blog', tool: 'create_post' }),
    ],
    mcpServers: [{ name: 'blog', type: 'stdio', target: 'node mcp/blog-server.mjs', keys: ['PUBLISH_TOKEN'] }],
    requirements: {
      tools: ['node', 'ffmpeg'],
      gpu: 'none',
      notes: 'FFmpeg makes the WebP versions of the header images.',
      files: ['bhived-context.md', 'templates/guide.md', 'helpers/ai-fanout.mjs', 'skills/graphic-chart/SKILL.md', 'skills/frontend-design/SKILL.md'],
      mcp: needsOf(needs),
    },
    files: files([
      ['suite.yaml', 'suite', 2840],
      ['AGENTS.md', 'suite', 1920],
      ...agents.map((agent, i): [string, ReviewFile['kind'], number] => [`agents/${agent}.md`, 'agent', 1600 + i * 240]),
      ['bhived-context.md', 'copied', 6210],
      ['publishing-api.md', 'copied', 3180],
      ['article-queue-2026-11-11.md', 'copied', 1420],
      ['prompts/01-research.md', 'copied', 2310],
      ['prompts/02-outline.md', 'copied', 1880],
      ['templates/guide.md', 'copied', 2960],
      ['templates/listicle.md', 'copied', 2440],
      ['posts/cold-brew-ratios/published.md', 'copied', 9120],
      ['mcp/blog-server.mjs', 'copied', 4410],
      ['.mcp.json', 'suite', 212],
      ['CLAUDE.md', 'generated', 24],
      ...agentFiles(agents),
    ]),
    outside: [
      outside('../helpers/ai-fanout.mjs', 'helpers/ai-fanout.mjs', 'file', 18_420, ['prompts/01-research.md', 'agents/research.md'],
        'Builds paths from its own folder (import.meta.url and ..). Agents pass it full post paths, so it works from the suite folder; check it if an agent can’t find a post.'),
      outside('../helpers/blog-check.mjs', 'helpers/blog-check.mjs', 'file', 7_904, ['agents/check.md']),
      outside('../helpers/lib/words.mjs', 'helpers/lib/words.mjs', 'file', 2_116, ['helpers/ai-fanout.mjs']),
      outside('../helpers/package.json', 'helpers/package.json', 'package', 412, []),
      outside('../helpers/package-lock.json', 'helpers/package-lock.json', 'package', 38_960, []),
      outside('../.agents/skills/graphic-chart/', 'skills/graphic-chart/', 'skill', 41_280, ['agents/draft.md']),
      outside('../.agents/skills/frontend-design/', 'skills/frontend-design/', 'skill', 23_660, ['agents/draft.md', 'agents/publish.md']),
    ],
    mcpNeeds: needs,
    skipped: [
      { path: '.env', reason: 'An .env file. Secrets are never copied; its variable names were read for keys.' },
      { path: 'node_modules/', reason: 'Ignored by .gitignore' },
      { path: 'drafts/wip-ai-agents.md', reason: 'Ignored by .gitignore' },
      { path: 'drafts/notes.md', reason: 'Ignored by .gitignore' },
      { path: 'suite.yaml', reason: 'Replaced by the suite’s own file' },
      { path: '.claude/settings.json', reason: 'Agent config: read, then made again for each agent' },
      { path: '.claude/agents/research.md', reason: 'Agent config: read, then made again for each agent' },
      { path: 'assets/hero-original.psd', reason: 'Over 5 MB (88.1 MB).' },
    ],
    secretsRemoved: [{ path: 'publishing-api.md', name: 'PUBLISH_TOKEN' }],
    notes: ['The helpers said “run from the repo root (the folder above blog)”. The instructions now run them from the suite folder.'],
  });
}

/** The blog at its extremes, for the break-ui pass: 30 needs, a 120-character title, long paths, every kind of row. */
function worstBlogReview(): ImportReview {
  const base = blogReview();
  const longTitle = 'Northwind Industries Holdings enterprise analytics warehouse read replica, Frankfurt region, rotated quarterly by the pl';
  const needs: ReviewMcpNeed[] = Array.from({ length: 30 }, (_, i) =>
    need(
      i === 0 ? 'northwind-enterprise-analytics-warehouse-read-replica-eu-central' : i === 1 ? 'j' : `server-${String(i).padStart(2, '0')}`,
      i === 0 ? longTitle : i === 1 ? 'J' : i === 2 ? '四半期レポート' : i === 3 ? 'خادم التقارير' : i % 4 === 0 ? null : `Server ${i}`,
      i === 0 ? `${'Reads the ledger for every reconciliation, '.repeat(4)}and nothing else.` : i % 3 === 0 ? null : 'Used by two agents.',
      i === 0 ? Array.from({ length: 14 }, (_, t) => `query_reporting_warehouse_tool_${t}`) : i % 2 ? ['search'] : [],
      {
        required: i % 5 !== 4,
        declared: i % 3 !== 0,
        metBy: (['shared', 'source', 'none', 'bundled'] as const)[i % 4],
        sharedServerId: i % 4 === 0 ? `srv_worst_${i}` : null,
        sourceEntry:
          i % 4 === 1 || i % 6 === 2
            ? {
                file: '../../../.mcp.json',
                type: i % 2 ? 'stdio' : 'http',
                target:
                  i % 2
                    ? `C:\\Program Files\\Northwind Industries\\Connectors\\server-${i}\\bin\\connector.exe --region eu-central-1 --read-only --schema reporting_v12_final --max-rows 100000`
                    : `https://mcp-${i}.northwind-industries-holdings.example.com/tenants/9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f/mcp?…`,
                slots: i === 1 ? Array.from({ length: 8 }, (_, k) => `NORTHWIND_WAREHOUSE_SLOT_${k}_READ_ONLY_TOKEN`) : [`SERVER_${i}_TOKEN`],
              }
            : null,
      },
    ),
  );
  return {
    ...base,
    name: 'Wiśniewska-Kowalczyk blog studio — 四半期レポート — مدونة (board-approved posts, final v12)',
    mcpNeeds: needs,
    mcpServers: needs.filter((item) => item.metBy === 'bundled').map((item) => ({ name: item.name, type: 'stdio' as const, target: `node mcp/${item.name}.mjs`, keys: [] })),
    requirements: { ...base.requirements, tools: ['node', 'ffmpeg', 'pandoc-with-a-very-long-name'], mcp: needsOf(needs) },
    outside: Array.from({ length: 24 }, (_, i) =>
      outside(
        i === 0 ? `../../../shared/${'very-long-folder-name-without-spaces-'.repeat(3)}helpers/ai-fanout.mjs` : `../helpers/helper-${i}.mjs`,
        i === 0 ? `helpers/${'very-long-folder-name-without-spaces-'.repeat(3)}ai-fanout.mjs` : i === 5 ? 'skills/グラフ作成/' : `helpers/helper-${i}.mjs`,
        i === 5 ? 'skill' : i % 7 === 6 ? 'package' : 'file',
        i === 0 ? 4_812_331 : 900 + i * 37,
        i % 7 === 6 ? [] : i === 0 ? Array.from({ length: 12 }, (_, k) => `agents/agent-${k}-with-a-long-name.md`) : ['agents/draft.md'],
        i % 3 === 0 ? `${'Builds paths from its own folder (import.meta.url and ..); check it. '.repeat(i === 0 ? 3 : 1)}` : null,
      ),
    ),
    skipped: [
      ...base.skipped,
      ...Array.from({ length: 180 }, (_, i) => ({ path: `drafts/2026/${String(i).padStart(3, '0')}-${'long-draft-name-'.repeat(i % 3)}.md`, reason: 'Ignored by .gitignore' })),
      { path: `.claude/${'agents/'.repeat(6)}deep.md`, reason: `${'Agent config: read, then made again for each agent. '.repeat(3)}` },
    ],
  };
}


// ---- Files for the viewer ----

function fileText(review: ImportReview, file: ReviewFile, worst: boolean): { path: string; text: string; truncated: boolean } {
  if (worst && file.bytes > 1_000_000) {
    return { path: file.path, text: `${'# '.padEnd(400, '=')}\n${Array.from({ length: 2000 }, (_, i) => `line ${i}: ${'lorem ipsum '.repeat(i % 20)}`).join('\n')}`, truncated: true };
  }
  if (file.path === 'suite.yaml') {
    const named = review.workflows.filter((w) => w.id !== 'default');
    const lines = [
      `name: ${review.name}`,
      review.description ? `description: ${review.description}` : null,
      review.author ? `author: ${review.author}` : null,
      review.license ? `license: ${review.license}` : null,
      review.minTier ? `minTier: ${review.minTier}` : null,
      review.keys.length ? 'keys:' : null,
      ...review.keys.map((k) => `  ${k.name}: { title: ${k.title}, required: ${k.required} }`),
      review.domains.length ? 'domains:' : null,
      ...review.domains.map((d) => `  - { host: ${d.host}${d.why ? `, why: ${d.why}` : ''} }`),
      named.length ? 'workflows:' : null,
      ...named.flatMap((w) => [
        `  ${w.id}:`,
        `    title: ${w.title}`,
        ...(w.agents.length ? [`    agents: [${w.agents.join(', ')}]`] : []),
        `    maxTurns: ${w.maxTurns}`,
      ]),
      review.actions.length ? 'actions:' : null,
      ...review.actions.map(
        (a) =>
          `  ${a.name}: { title: ${a.title}${a.gate ? `, gate: { kind: ${a.gate.kind}${a.gate.cost ? `, cost: { amount: ${a.gate.cost.amount}, currency: ${a.gate.cost.currency} }` : ''} }` : ''} }`,
      ),
    ];
    return { path: file.path, text: lines.filter((line) => line !== null).join('\n'), truncated: false };
  }
  if (file.path.endsWith('.toml')) {
    const name = file.path.split('/').at(-1)!.replace(/\.toml$/, '');
    return { path: file.path, text: `name = "${name}"\nmodel_reasoning_effort = "medium"\ndeveloper_instructions = """\nFollow agents/${name}.md.\n"""\n`, truncated: false };
  }
  if (file.path.endsWith('.json')) {
    return { path: file.path, text: JSON.stringify({ mcpServers: Object.fromEntries(review.mcpServers.map((s) => [s.name, s.type === 'http' ? { url: s.target } : { command: s.target }])) }, null, 2), truncated: false };
  }
  if (file.path.endsWith('.md')) {
    const name = file.path.split('/').at(-1)!.replace(/\.md$/, '');
    return {
      path: file.path,
      text: `---\nname: ${name}\ndescription: ${review.description ?? name}\n---\n\nYou are the ${name} subagent of ${review.name}.\n\nRead the inputs under "Inputs" and the setup under "Setup". Write only what the orchestrator asks of you.\n`,
      truncated: false,
    };
  }
  return { path: file.path, text: `#!/usr/bin/env bash\nset -euo pipefail\n# ${file.path}, copied from the source as it is. It never ran during the import.\n`, truncated: false };
}
