import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';
import {
  archonChoices,
  detectSource,
  Draft,
  draftFromSuite,
  fileHashes,
  finishImport,
  IMPORTER_VERSION,
  readMarketplace,
  readSource,
  regenerateNativeFiles,
  resolveChoice,
  setSuiteName,
  treeHash,
  type CopyReport,
  type Detection,
  type FinishResult,
  type ReadOptions,
  type SourceSummary,
} from '@halfdesk/importer';
import {
  addedSuite,
  ImportInfo,
  ImportSource,
  type ImportIntent,
  MarketOrigin,
  McpTransport,
  type AgentId,
  type AskLevel,
  type ImportReview,
  type MarketInstall,
  type PermissionMode,
  type SuiteDetail,
  type Tier,
} from '@halfdesk/types';
import { actionInfo, loadSuite, parseManifest, setTopLevelBlock } from '@halfdesk/suite';
import { z } from 'zod';
import { appLevel } from '../ask';
import { readRefusal } from '../paths';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { UPSTREAM_REF, UndoConflictError, openCheckpoints } from '../suites/checkpoints';
import type { SuiteInternals } from '../suites';
import type { SuiteEntry } from '../suites/store';
import { holdReason } from '../devmode/hold';
import { noteAppWrite } from '../suites/edit/app-writes';
import { pinSafety } from '../suites/safety';
import { boundKey, linkedServer, readSetup } from '../suites/setup';
import { OutsideRecord, type SourceRecord } from '../suites/source';
import { isInside, projectMcpPath, readProjectMcp } from '../env/source-values';
import { folderSlug, shortId } from '../suites/store';
import { writeJsonAtomic } from '../runs/files';
import { detectionOf } from '../runs/kit';
import type { Work } from '../routing';
import { linkAndClear } from './connect';
import { fetchSource, localSourceProblem, scrubbedSource, sourceLabel, type FetchDeps } from './fetch';
import { gatherOutside, sameOutside, type Origin, type Outside } from './outside';
import { projectEntries, runImportSession, type ProjectMcp } from './session';
import { applyUpdate, planUpdate } from './update';
import { kindWords } from './words';
import { removeTree } from '../remove-tree';

/**
 * Imports (M4 task 8): fetch a source into a safe copy, read it, find the outside files its texts use, run the import
 * agent (unless it already is a Halfdesk suite), build and review; then accept it as a suite, or apply it as an
 * update from source. Each import lives in `<data>/imports/<id>/` (`info.json`, the safe copy `src`, the outside files
 * `outside`, the agent's empty folder `w`, the build `stage`, and `built.json`, what a rebuild at accept needs); a clone
 * lives in `c` only until its outside files are copied.
 */

export type ImportMethods =
  | 'imports.start'
  | 'imports.update'
  | 'imports.convert'
  | 'imports.choose'
  | 'imports.get'
  | 'imports.list'
  | 'imports.file'
  | 'imports.accept'
  | 'imports.discard'
  | 'suites.undoUpdate';

/**
 * The tier imports run on unless the user picks one. Picked by the M4 comparison (three public samples on each tier,
 * Claude Code): only the strong tier found every sample's keys, gates and paid actions, each on its first submit. An
 * import runs once per suite and decides its gates, so accuracy beats cost here ($0.18–0.59 on Opus).
 */
export const DEFAULT_IMPORT_TIER: Tier = 'strong';
const IMPORT_TIMEOUT_MS = 10 * 60_000;
/** Finished imports stay listed (and on disk) this long. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const FILE_LIMIT = 100_000;
const UNFINISHED = new Set(['fetching', 'reading', 'needsAgent', 'choosing', 'importing', 'building']);

/** What an import keeps beside its info, for accept and update. */
const JobData = z.object({
  /** How to fetch the source again (pasted config scrubbed). */
  location: ImportSource,
  /** The folder the summary was read from, relative to the import's folder. */
  root: z.string().nullable(),
  hash: z.string().nullable(),
  ref: z.string().nullable(),
  plugin: z.string().nullable(),
  /** Import gaps (absent in older imports): the source folder on this computer and its repo root, or null. */
  sourceDir: z.string().nullable().optional(),
  repoRoot: z.string().nullable().optional(),
  /** Every outside file offered, with its hash. */
  outside: z.array(OutsideRecord).optional(),
  /** The project `.mcp.json` entries the steps use, as `projectMcpEntries` reads them: every value is a key slot. */
  sourceMcp: z
    .array(
      z.object({
        name: z.string(),
        file: z.string(),
        type: z.enum(['stdio', 'http']),
        target: z.string(),
        slots: z.array(z.string()),
        transport: McpTransport.nullable(),
        reason: z.string().nullable(),
      }),
    )
    .optional(),
  /** M8: an install or update from the marketplace (the package was checked before the import started). */
  market: MarketOrigin.optional(),
  /** M8b: developer mode pulling a save in: a suite folder only, never an agent. */
  dev: z.boolean().optional(),
});
type JobData = z.infer<typeof JobData>;

/**
 * What a rebuild at accept needs (`built.json`, beside `info.json`): the summary, the draft as submitted, and the copy
 * report. Read from the safe copy, so it holds no value; gone once the import is accepted.
 */
interface Built {
  summary: SourceSummary;
  submitted: unknown;
  copy: CopyReport;
  /** The draft the build used (with what code added), for the source record. */
  draft: Draft;
}

/** The stage as accepted: the review, its generated files and the draft it was built from. */
interface Prepared {
  review: ImportReview;
  generated: string[];
  draft: Draft | null;
}
const JobFile = z.object({ version: z.literal(1), info: ImportInfo, data: JobData });

/** The agent and model an import was asked to use, if any. */
type Want = Pick<Work, 'wanted' | 'wantedBy' | 'model' | 'effort' | 'suiteId'>;

interface Job {
  info: ImportInfo;
  data: JobData;
  abort: AbortController;
  choose: ((plugin: string) => void) | null;
  /** Set while it waits in `needsAgent`. */
  convert: (() => void) | null;
  running: Promise<void>;
  accepting: boolean;
  /**
   * M8b: a developer-mode pull, which the app hears of only once it waits in the review for a click. Every other
   * outcome (applied, unchanged, failed) is gone at once, so the imports list doesn't fill up with saves.
   */
  quiet: boolean;
}

/** M8b: how developer mode's pull of a save ended. */
export type PullOutcome =
  | { kind: 'unchanged' }
  /** `clashes`: files changed in the app's copy too, where the app's version was kept. */
  | { kind: 'applied'; files: string[]; clashes: string[] }
  | { kind: 'waiting'; importId: string; reason: string }
  | { kind: 'failed'; error: string }
  /** A run of the suite is going, or an update of it is open: pull again once it ends. */
  | { kind: 'busy'; why: 'run' | 'open' };

/** The update applied by itself would change what the user confirms: it waits in the review instead. */
class HeldError extends Error {}

/** M11: how an install gets its package: downloaded to `file` and checked, reporting the percent, then Checking. */
export type InstallDownload = (hooks: { file: string; signal: AbortSignal; onPercent: (percent: number) => void; onChecking: () => void }) => Promise<void>;

/** Folders a scratch merge leaves out: dependencies and caches never change what the suite declares. */
const SCRATCH_SKIPPED = new Set(['node_modules', '.venv', '__pycache__']);

export interface ImportServiceOptions {
  context: ServiceContext;
  suites: SuiteInternals;
  now?: () => number;
  /** Tests: local repos instead of github.com, a fake registry. */
  fetch?: Omit<FetchDeps, 'dataDir'>;
  timeoutMs?: number;
}

export function createImportService({ context, suites, now = Date.now, fetch: fetchDeps = {}, timeoutMs = IMPORT_TIMEOUT_MS }: ImportServiceOptions) {
  const { dataDir, suitesDir, registry } = context;
  const importsDir = join(dataDir, 'imports');
  const jobs = new Map<string, Job>();
  const dirOf = (id: string) => join(importsDir, id);
  const folders = (id: string) => ({
    copy: join(dirOf(id), 'src'),
    clone: join(dirOf(id), 'c'),
    plugin: join(dirOf(id), 'p'),
    work: join(dirOf(id), 'w'),
    stage: join(dirOf(id), 'stage'),
    scratch: join(dirOf(id), 'm'),
    outside: join(dirOf(id), 'outside'),
    rebuild: join(dirOf(id), 'r'),
  });
  const builtFile = (id: string) => join(dirOf(id), 'built.json');
  const sharedServers = () => context.settings.get().mcpServers.map(({ id, name }) => ({ id, name }));
  const storedKeys = () => context.settings.get().keys.map((key) => key.name);

  function save(job: Job): void {
    if (job.info.status === 'discarded') return;
    writeJsonAtomic(join(dirOf(job.info.id), 'info.json'), { version: 1, info: job.info, data: job.data } satisfies z.infer<typeof JobFile>);
  }
  function set(job: Job, change: Partial<ImportInfo>): void {
    job.info = withInstallPhase({ ...job.info, ...change });
    save(job);
    if (!job.quiet) context.emit({ name: 'imports.changed', payload: job.info });
  }
  const say = (job: Job, line: string) => set(job, { progress: [...job.info.progress, line].slice(-200) });
  const fail = (job: Job, error: string) => set(job, { status: 'failed', error, endedAt: now() });

  // Imports from an earlier start: unfinished ones failed with the app; old finished ones are cleaned up.
  if (existsSync(importsDir)) {
    for (const id of readdirSync(importsDir)) {
      const file = join(dirOf(id), 'info.json');
      let parsed: z.infer<typeof JobFile> | null = null;
      try {
        parsed = existsSync(file) ? JobFile.parse(JSON.parse(readFileSync(file, 'utf8'))) : null;
      } catch {
        parsed = null;
      }
      // A developer-mode pull is kept only while it waits for a click.
      const stale = parsed?.data.dev === true && parsed.info.status !== 'ready';
      if (!parsed || stale || (parsed.info.endedAt !== null && now() - parsed.info.endedAt > KEEP_MS)) {
        removeTree(dirOf(id));
        continue;
      }
      const job: Job = { info: parsed.info, data: parsed.data, abort: new AbortController(), choose: null, convert: null, running: Promise.resolve(), accepting: false, quiet: false };
      // An install that was ready had begun adding itself: it has no review to wait in.
      if (UNFINISHED.has(job.info.status) || (job.info.install && job.info.status === 'ready')) {
        const error = job.info.install ? 'The app restarted during the install.' : 'The app restarted during the import.';
        job.info = { ...job.info, status: 'failed', error, endedAt: now() };
        save(job);
      }
      jobs.set(id, job);
    }
  }

  const newJobId = () => shortId((candidate) => jobs.has(candidate) || existsSync(dirOf(candidate)));

  function jobOf(importId: string): Job {
    const job = jobs.get(importId);
    if (!job || job.info.status === 'discarded') throw new Error('That import is no longer in the app.');
    return job;
  }

  function newJob(
    source: ImportSource,
    extra: { id?: string; updateOf: string | null; intent: ImportIntent; label: string; tier: Tier; plugin: string | null; market?: MarketOrigin; install?: MarketInstall; dev?: boolean },
  ): Job {
    const id = extra.id ?? newJobId();
    const location = scrubbedSource(source);
    const info: ImportInfo = {
      id,
      source: location,
      intent: extra.intent,
      label: extra.label,
      kind: null,
      status: 'fetching',
      updateOf: extra.updateOf,
      agentId: null,
      tier: extra.tier,
      startedAt: now(),
      endedAt: null,
      progress: [],
      choices: [],
      error: null,
      review: null,
      usage: null,
      suiteId: null,
      ...(extra.market ? { market: extra.market } : {}),
      ...(extra.install ? { install: extra.install } : {}),
    };
    const job: Job = {
      info,
      data: { location, root: null, hash: null, ref: null, plugin: extra.plugin, ...(extra.market ? { market: extra.market } : {}), ...(extra.dev ? { dev: true } : {}) },
      abort: new AbortController(),
      choose: null,
      convert: null,
      running: Promise.resolve(),
      accepting: false,
      quiet: extra.dev === true,
    };
    jobs.set(id, job);
    mkdirSync(dirOf(id), { recursive: true });
    set(job, {});
    return job;
  }

  /** Import found a source only an agent can turn into a suite: nothing more happens until `imports.convert`. */
  function askToConvert(job: Job, kind: Detection['kind']): Promise<void> {
    say(job, `It's ${kindWords(kind)}, not a ready suite. No agent has read it.`);
    set(job, { status: 'needsAgent', kind });
    return new Promise<void>((resolve, reject) => {
      job.convert = resolve;
      job.abort.signal.addEventListener('abort', () => reject(new Error('The import was stopped.')), { once: true });
    });
  }

  /** Waits for `imports.choose`, unless an update already knows the plugin. */
  function choice(job: Job, choices: ImportInfo['choices']): Promise<string> {
    if (job.data.plugin) {
      const known = choices.find((item) => item.name === job.data.plugin);
      if (!known) throw new Error(`The source no longer lists ${job.data.plugin}.`);
      return Promise.resolve(known.name);
    }
    // One plugin it can import (last30days-skill's marketplace): nothing to choose.
    const only = choices.length === 1 && choices[0]!.supported ? choices[0]! : null;
    if (only) return Promise.resolve(only.name);
    set(job, { status: 'choosing', choices });
    return new Promise<string>((resolve, reject) => {
      job.choose = resolve;
      job.abort.signal.addEventListener('abort', () => reject(new Error('The import was stopped.')), { once: true });
    });
  }

  /**
   * `want` is the agent and model asked for, if any. `original` is the source as given (pasted text unscrubbed, so the
   * copy reports what it replaced); records keep the scrubbed one.
   */
  async function drive(job: Job, want: Want, original: ImportSource = job.data.location): Promise<void> {
    const { signal } = job.abort;
    const dirs = folders(job.info.id);
    const fetched = await fetchSource({ dataDir, ...fetchDeps }, original, dirs, (line) => say(job, line), signal, true);
    job.data.ref = fetched.ref;
    let origin: Origin | null = fetched.origin;
    set(job, { status: 'reading' });
    if (fetched.copy.suiteDir) set(job, { label: `${job.info.label} · ${fetched.copy.suiteDir}/` });
    const detected = await detectSource(dirs.copy, fetched.copy.entry, fetched.copy.suiteDir);
    if (!detected.ok) {
      const problems = detected.problems.map((problem) => `${problem.file}${problem.line ? `:${problem.line}` : ''}: ${problem.message}`);
      throw new Error([detected.message, ...problems].join('\n'));
    }
    let detection: Detection = detected.detection;
    // A `.dsuite` holds an exported suite and nothing else: it never goes to an import agent.
    if (fetched.dsuite && detection.kind !== 'suite') throw new Error("This .dsuite file doesn't hold a Halfdesk suite that loads.");
    // M8b: nor does a developer-mode save. A suite.yaml caught mid-save (empty, missing, unparseable) would read as an
    // agent project; it waits for the next save instead.
    if (job.data.dev && detection.kind !== 'suite') {
      const notes = detection.notes.length > 0 ? ` ${detection.notes.join(' ')}` : '';
      throw new Error(`suite.yaml doesn't load as a Halfdesk suite, so the save wasn't pulled in and no agent was started.${notes}`);
    }
    if (job.info.intent === 'import' && detection.kind !== 'suite') await askToConvert(job, detection.kind);
    let root = dirs.copy;
    let market: ReadOptions['market'];
    let copy: CopyReport = fetched.copy;

    if (detection.kind === 'claudeMarketplace' || detection.kind === 'codexMarketplace') {
      const list = await readMarketplace(dirs.copy);
      say(job, `Found a marketplace with ${list.choices.length} plugin${list.choices.length === 1 ? '' : 's'}.`);
      const plugin = await choice(job, list.choices);
      job.choose = null;
      const resolved = resolveChoice(list, plugin);
      if (resolved.type === 'refused') throw new Error(`${plugin} can't be imported: ${resolved.reason}`);
      job.data.plugin = plugin;
      set(job, { status: 'reading', label: `${job.info.label} · ${plugin}` });
      if (resolved.type === 'local') {
        const parts = resolved.folder.split('/').filter(Boolean);
        root = join(dirs.copy, ...parts);
        if (origin) origin = { ...origin, dir: join(origin.dir, ...parts) };
      } else {
        const url = `https://github.com/${resolved.repo}${resolved.ref || resolved.subdir ? `/tree/${resolved.ref ?? 'HEAD'}${resolved.subdir ? `/${resolved.subdir}` : ''}` : ''}`;
        // The plugin's own clone goes where the marketplace's was.
        removeTree(dirs.clone);
        const second = await fetchSource({ dataDir, ...fetchDeps }, { type: 'github', url }, { copy: dirs.plugin, clone: dirs.clone }, (line) => say(job, line), signal, true);
        root = dirs.plugin;
        copy = second.copy;
        origin = second.origin;
        job.data.ref = second.ref;
      }
      market = { kind: detection.kind, entry: resolved.entry };
      const inner = await detectSource(root, null, copy.suiteDir);
      if (!inner.ok) throw new Error(`${plugin}: ${inner.message}`);
      detection = inner.detection;
    } else if (detection.kind === 'archonWorkflow' && detection.workflows.length > 1) {
      const choices = await archonChoices(dirs.copy);
      const picked = await choice(job, choices);
      job.choose = null;
      job.data.plugin = picked;
      set(job, { status: 'reading', label: `${job.info.label} · ${picked}` });
      detection = { ...detection, entry: choices.find((item) => item.name === picked)?.where ?? null };
    }

    let summary = await readSource(root, detection, { name: fetched.name, copy, market, sourceDir: origin?.dir ?? null });
    job.data.root = root.slice(dirOf(job.info.id).length + 1).replaceAll('\\', '/');
    job.data.hash = treeHash(await fileHashes(root));

    // Outside files the texts use, copied through the same filter, then the source read again with them.
    let outside: Outside = { files: [], records: [] };
    let projectMcp: ProjectMcp | null = null;
    // A clone lives in the import's folder and goes now; a folder on this computer is where values are read later.
    const temporary = origin !== null && isInside(origin.dir, dirOf(job.info.id));
    if (origin) {
      outside = await gatherOutside({ dataDir, summary, origin, root, dest: dirs.outside, homeDir: homedir(), signal });
      if (outside.files.length > 0) {
        summary = await readSource(root, detection, { name: fetched.name, copy, market, sourceDir: origin.dir, outside: { dir: dirs.outside, files: outside.files } });
        say(job, `Found ${outside.files.length} file${outside.files.length === 1 ? '' : 's'} outside the folder that its steps use.`);
      }
      projectMcp = projectMcpOf(origin, temporary);
    }
    removeTree(dirs.clone);
    job.data.sourceDir = origin && !temporary ? origin.dir : null;
    job.data.repoRoot = origin && !temporary ? origin.repoRoot : null;
    job.data.outside = outside.records;
    set(job, { kind: summary.kind });
    say(job, `Read it as ${kindWords(summary.kind)}${summary.detectedBy ? ` (${summary.detectedBy})` : ''}.`);

    const update = job.info.updateOf ? suites.entry(job.info.updateOf) : null;
    const record = update?.source;
    // Up to date only when nothing the import reads changed: the folder, the outside files and the importer itself.
    if (record && record.hash === job.data.hash && record.importer === IMPORTER_VERSION && sameOutside(record.outside ?? [], outside.records)) {
      // A marketplace version with the same files: the folder holds it already.
      if (update && job.data.market && record.market?.version !== job.data.market.version) suites.setSource(update.id, { ...record, market: job.data.market });
      say(job, 'The source is unchanged since the last import.');
      set(job, { status: 'upToDate', endedAt: now() });
      return;
    }

    let result: Extract<FinishResult, { ok: true }>;
    let submitted: unknown;
    let previous: Draft | undefined;
    if (summary.kind === 'suite') {
      say(job, 'It already holds a Halfdesk suite, so no agent is needed.');
      set(job, { status: 'building' });
      submitted = summary.baseline;
      const built = await finishImport({
        summary,
        draft: summary.baseline,
        copy,
        source: root,
        stage: dirs.stage,
        storedKeys: storedKeys(),
        sharedServers: sharedServers(),
        sourceMcp: projectEntries(projectMcp, summary, summary.baseline),
      });
      if (!built.ok) throw new Error(`The suite couldn't be built: ${built.problems.join(' ')}`);
      result = built;
    } else {
      previous = record && update ? await previousDraft(record, update.folder) : undefined;
      const routed: Work = { kind: 'import', tier: job.info.tier, ...want };
      const route = await context.routing.pick(routed);
      set(job, { status: 'importing', agentId: route.agentId, route });
      mkdirSync(dirs.work, { recursive: true });
      const accepted = await context.routing.session(
        routed,
        route,
        async (used) => {
          // M6b: the route the session runs on, as the import shows it.
          set(job, { agentId: used.agentId, route: used });
          return runImportSession({
            context,
            label: job.info.id,
            activityLabel: activityLabel(job.info),
            agentId: used.agentId,
            detection: await detectionOf(registry, used.agentId),
            model: used.model,
            effort: used.effort ?? null,
            modelLabel: used.modelLabel,
            cwd: realpathSync.native(dirs.work),
            root,
            summary,
            copy,
            stage: dirs.stage,
            storedKeys: storedKeys(),
            sharedServers: sharedServers(),
            projectMcp,
            ...(previous ? { previous } : {}),
            signal,
            timeoutMs,
            say: (line) => say(job, line),
            onUsage: (usage) => set(job, { usage }),
          });
        },
        // A session ends in a thrown error, never a failed result; an import stays on the agent you chose.
        () => null,
      );
      result = accepted;
      submitted = accepted.submitted;
      set(job, { status: 'building' });
    }
    job.data.sourceMcp = projectEntries(projectMcp, summary, result.draft);
    writeJsonAtomic(builtFile(job.info.id), { summary, submitted, copy, draft: result.draft } satisfies Built);

    let review: ImportReview = result.review;
    if (previous) review = { ...review, notes: [...review.notes, ...renamedNotes(previous, review)] };
    if (update?.source) {
      const plan = await planUpdate({
        dataDir,
        checkpoints: openCheckpoints({ dataDir, suiteId: update.id, folder: update.folder }),
        folder: update.folder,
        stage: dirs.stage,
        upstream: update.source.upstream,
        isGenerated: generatedCheck(update.source.generated, review),
        scratch: dirs.scratch,
      });
      review = { ...review, merge: plan.summary };
      say(job, `Compared with your copy: ${plan.summary.updated.length} updated, ${plan.summary.added.length} added, ${plan.summary.removed.length} removed, ${plan.summary.clashes.length} clash${plan.summary.clashes.length === 1 ? '' : 'es'}.`);
    }
    set(job, { status: 'ready', review, endedAt: now() });
  }

  function launch(job: Job, want: Want, original?: ImportSource): void {
    job.running = drive(job, want, original)
      .catch((error: unknown) => {
        if (job.info.status === 'discarded') return;
        fail(job, job.abort.signal.aborted ? 'The import was stopped.' : (readRefusal(error) ?? (error as Error).message));
      })
      .finally(() => {
        job.choose = null;
        job.convert = null;
        removeTree(folders(job.info.id).clone);
      });
  }

  async function start(params: { source: ImportSource; intent?: ImportIntent; agentId?: AgentId | null; tier?: Tier; model?: string; effort?: string | null }): Promise<ImportInfo> {
    // A mistyped path is said at once, where it was typed, and leaves no failed import behind.
    const problem = localSourceProblem(params.source);
    if (problem) throw new Error(problem);
    const job = newJob(params.source, { updateOf: null, intent: params.intent ?? 'import', label: sourceLabel(params.source), tier: params.tier ?? DEFAULT_IMPORT_TIER, plugin: null });
    launch(job, { wanted: params.agentId, model: params.model, effort: params.effort ?? null }, params.source);
    return job.info;
  }

  async function update(params: { suiteId: string; agentId?: AgentId | null; tier?: Tier; model?: string; effort?: string | null }, origin?: CallOrigin): Promise<ImportInfo> {
    const item = suites.entry(params.suiteId);
    if (!item.source) throw new Error("This suite wasn't imported, so there's no source to update it from.");
    // M8: a marketplace suite's source is the marketplace: its newer version is downloaded and checked there.
    if (item.source.market) return context.call('market.update', { suiteId: item.id }, origin);
    checkNoUpdateOpen(item.id);
    // A suite that was ready stays an import: if its source stops being one, no agent reads it unasked.
    const intent = item.source.kind === 'suite' ? 'import' : 'convert';
    const job = newJob(item.source.location, { updateOf: item.id, intent, label: sourceLabel(item.source.location), tier: params.tier ?? DEFAULT_IMPORT_TIER, plugin: item.source.plugin });
    launch(job, {
      wanted: params.agentId ?? item.settings.agentId,
      wantedBy: params.agentId ? 'request' : 'suite',
      model: params.model,
      effort: params.effort ?? null,
      suiteId: item.id,
    });
    return job.info;
  }

  const openUpdate = (suiteId: string) =>
    [...jobs.values()].find((job) => job.info.updateOf === suiteId && (UNFINISHED.has(job.info.status) || job.info.status === 'ready'));

  function checkNoUpdateOpen(suiteId: string): void {
    if (openUpdate(suiteId)) throw new Error('An update of this suite is already open. Accept or discard it first.');
  }

  /**
   * M8b: developer mode pulls a save of a suite's source folder in: the update job with no agent (a folder holding a
   * suite only). With nothing that needs the user's click (`holdReason`, on a scratch merge), it applies by itself in the
   * suite's own mode; otherwise it waits in the import review, as any update does. Unchanged and failed pulls leave nothing.
   */
  async function pullIn(suiteId: string): Promise<PullOutcome> {
    const item = suites.entry(suiteId);
    const record = item.source;
    if (!record?.sourceDir || record.market) return { kind: 'failed', error: "This suite wasn't imported from a folder on this computer." };
    if (suites.isActive(item.id)) return { kind: 'busy', why: 'run' };
    if (openUpdate(item.id)) return { kind: 'busy', why: 'open' };
    const job = newJob(record.location, { updateOf: item.id, intent: 'import', label: sourceLabel(record.location), tier: DEFAULT_IMPORT_TIER, plugin: record.plugin, dev: true });
    launch(job, { wanted: null, suiteId: item.id });
    await job.running;
    const forget = async () => {
      if (jobs.has(job.info.id)) await discard({ importId: job.info.id }).catch(() => {});
    };
    if (job.info.status !== 'ready') {
      const { status, error } = job.info;
      await forget();
      return status === 'upToDate' ? { kind: 'unchanged' } : { kind: 'failed', error: error ?? 'The save could not be pulled in.' };
    }
    const merge = job.info.review?.merge;
    const files = merge ? [...merge.updated, ...merge.added, ...merge.removed].sort() : [];
    let reason: string | null;
    try {
      reason = await mergedHold(job, item);
      if (!reason) {
        await settle(job, () => acceptUpdate(job, { mode: item.settings.mode }, true));
        jobs.delete(job.info.id);
        removeTree(dirOf(job.info.id));
        return { kind: 'applied', files, clashes: merge?.clashes ?? [] };
      }
    } catch (error) {
      if (!(error instanceof HeldError)) {
        await forget();
        return { kind: 'failed', error: (error as Error).message };
      }
      reason = error.message;
    }
    // It waits for the user's click: from now on the app lists it like any update.
    job.quiet = false;
    set(job, {});
    return { kind: 'waiting', importId: job.info.id, reason };
  }

  /** Why the update would wait for a click, judged on the suite as the merge would leave it (in a scratch copy). */
  async function mergedHold(job: Job, item: SuiteEntry): Promise<string | null> {
    const record = item.source!;
    const dirs = folders(job.info.id);
    const merged = join(dirOf(job.info.id), 'dm');
    const scratch = `${dirs.scratch}-dm`;
    removeTree(merged);
    cpSync(item.folder, merged, { recursive: true, filter: (from) => !SCRATCH_SKIPPED.has(basename(from)) });
    try {
      const checkpoints = openCheckpoints({ dataDir, suiteId: item.id, folder: item.folder });
      const isGenerated = generatedCheck(record.generated, job.info.review!);
      const options = { dataDir, checkpoints, folder: merged, stage: dirs.stage, upstream: record.upstream, isGenerated, scratch };
      await applyUpdate({ ...options, plan: await planUpdate(options), previousGenerated: record.generated });
      const after = await loadSuite(merged);
      if (!after.ok) throw new Error(`The merged suite doesn't load: ${after.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
      const before = await loadSuite(item.folder);
      return await holdReason(dataDir, item.id, before.ok ? before.suite : null, after.suite);
    } finally {
      for (const dir of [merged, scratch, `${scratch}-rs`]) removeTree(dir);
    }
  }

  /**
   * M8: a `.dsuite` the marketplace module downloaded and checked (hash and signature), imported as an update of
   * `updateOf`: merged with the user's changes (the last import's snapshot as the base) and shown in the update review.
   * `done` settles when the import stops reading the file, so the caller can delete it.
   */
  function startMarket(params: { file: string; market: MarketOrigin; label: string; updateOf: string }): { info: ImportInfo; done: Promise<void> } {
    const source: ImportSource = { type: 'file', path: params.file };
    const problem = localSourceProblem(source);
    if (problem) throw new Error(problem);
    const item = suites.entry(params.updateOf);
    if (!item.source) throw new Error("This suite wasn't imported, so it can't be updated.");
    checkNoUpdateOpen(item.id);
    const job = newJob(source, { updateOf: params.updateOf, intent: 'import', label: params.label, tier: DEFAULT_IMPORT_TIER, plugin: null, market: params.market });
    launch(job, { wanted: null });
    return { info: job.info, done: job.running };
  }

  /** M11: the installs of `slug` not added yet: working (or adding itself), or failed. */
  const installsOf = (slug: string): Job[] =>
    [...jobs.values()].filter((job) => job.info.install && job.info.market?.slug === slug && job.info.status !== 'accepted' && job.info.status !== 'discarded');

  /** M11: the install of `slug` that is working now, if any. */
  const openInstall = (slug: string): ImportInfo | null => installsOf(slug).find((job) => job.info.status !== 'failed')?.info ?? null;

  /**
   * M11: a one-click Marketplace install, with no review: the Suites page shows it as a tile from the start. The job
   * is listed before the download: `download` fetches the package into the job's folder and checks its hash and
   * signature (the percent, then Checking); the job reads and builds it as any `.dsuite` (Setting up), then accepts
   * itself in the mode the user picked (`addedSuite`). A slug already installing answers with that job; a failed install
   * of it goes once the new one is listed, so its tile turns into the new one (Try again).
   */
  async function startInstall(params: { market: MarketOrigin; label: string; name: string; icon: MarketInstall['icon']; mode: PermissionMode; download: InstallDownload }): Promise<ImportInfo> {
    const working = openInstall(params.market.slug);
    if (working) return working;
    const failed = installsOf(params.market.slug);
    const id = newJobId();
    const file = join(dirOf(id), 'pkg.dsuite');
    const install: MarketInstall = { name: params.name, icon: params.icon, phase: 'downloading', percent: 0, mode: params.mode };
    const job = newJob({ type: 'file', path: file }, { id, updateOf: null, intent: 'import', label: params.label, tier: DEFAULT_IMPORT_TIER, plugin: null, market: params.market, install });
    job.running = installJob(job, file, params.download).catch((error: unknown) => {
      // Cancel: `discard` marks it.
      if (!job.abort.signal.aborted) fail(job, (error as Error).message);
    });
    for (const old of failed) await discard({ importId: old.info.id }).catch(() => {});
    return job.info;
  }

  async function installJob(job: Job, file: string, download: InstallDownload): Promise<void> {
    try {
      await download({
        file,
        signal: job.abort.signal,
        onPercent: (percent) => set(job, { install: { ...job.info.install!, percent } }),
        onChecking: () => set(job, { install: { ...job.info.install!, phase: 'checking', percent: null } }),
      });
      await drive(job, { wanted: null });
    } finally {
      rmSync(file, { force: true });
    }
    if (job.info.status !== 'ready') return;
    await settle(job, () => acceptNew(job, addedSuite(job.info.install!.mode, appLevel(context))));
  }

  /** M8: the marketplace origin of each suite installed from it. */
  function marketOrigin(suiteId: string): MarketOrigin | null {
    try {
      return suites.entry(suiteId).source?.market ?? null;
    } catch {
      return null;
    }
  }

  function convert({ importId }: { importId: string }): ImportInfo {
    const job = jobOf(importId);
    if (job.info.status !== 'needsAgent' || !job.convert) throw new Error("This import isn't waiting to be turned into a suite any more.");
    set(job, { status: 'reading', intent: 'convert' });
    job.convert();
    job.convert = null;
    return job.info;
  }

  function choose({ importId, plugin }: { importId: string; plugin: string }): ImportInfo {
    const job = jobOf(importId);
    if (job.info.status !== 'choosing' || !job.choose) throw new Error("This import isn't waiting for a choice any more.");
    const option = job.info.choices.find((item) => item.name === plugin);
    if (!option) throw new Error(`There is no ${plugin} to choose.`);
    if (!option.supported) throw new Error(`${plugin} can't be imported: ${option.reason ?? 'its source type is not supported.'}`);
    job.choose(plugin);
    job.choose = null;
    return job.info;
  }

  function file({ importId, path }: { importId: string; path: string }) {
    const job = jobOf(importId);
    if (job.info.status !== 'ready' || !job.info.review?.files.some((item) => item.path === path)) throw new Error(`${path} isn't part of this import.`);
    const full = join(folders(importId).stage, ...path.split('/'));
    const data = readFileSync(full);
    if (data.subarray(0, 8192).includes(0)) return { path, text: '(A binary file.)', truncated: false };
    const text = data.toString('utf8');
    return { path, text: text.slice(0, FILE_LIMIT), truncated: text.length > FILE_LIMIT };
  }

  async function accept(params: { importId: string; mode: PermissionMode; name?: string; include?: string[]; leaveOut?: string[]; makeActions?: string[] }): Promise<SuiteDetail> {
    const job = jobOf(params.importId);
    // M11: a Marketplace install has no review: it adds itself, in the mode picked with Install.
    if (job.info.install) throw new Error('A Marketplace install adds itself once it’s set up: there’s nothing to accept.');
    if (job.info.status !== 'ready' || !job.info.review) throw new Error('Only a ready import can be accepted.');
    if (job.accepting) throw new Error('This import is already being accepted.');
    // A new suite gets the app's "Never" rule as every add does (`addedSuite`); an update keeps its suite's settings.
    const suiteId = await settle(job, () => (job.info.updateOf ? acceptUpdate(job, params) : acceptNew(job, { ...params, ...addedSuite(params.mode, appLevel(context)) })));
    return suites.detail(suiteId);
  }

  /** Accepts a ready job with `apply`, then marks it accepted and clears its working folders. */
  async function settle(job: Job, apply: () => Promise<string>): Promise<string> {
    job.accepting = true;
    try {
      const suiteId = await apply();
      set(job, { status: 'accepted', suiteId, endedAt: now() });
      for (const dir of ['src', 'p', 'w', 'stage', 'm', 'outside', 'r']) removeTree(join(dirOf(job.info.id), dir));
      rmSync(builtFile(job.info.id), { force: true });
      return suiteId;
    } finally {
      job.accepting = false;
    }
  }

  /** What `built.json` holds, or null when it's missing or unreadable (an import from before it was kept). */
  function readBuilt(job: Job): Built | null {
    try {
      return JSON.parse(readFileSync(builtFile(job.info.id), 'utf8')) as Built;
    } catch {
      return null;
    }
  }

  /**
   * The stage as the user accepts it. Outside files switched off: a rebuild without them (a file the steps need stays in
   * `requirements.files`). Bundled servers left out: dropped from `.mcp.json`, and each agent's files made again. Both
   * happen in a copy that replaces the stage only when it loads, so a failed accept can be tried again.
   */
  async function prepareStage(job: Job, params: { include?: string[]; leaveOut?: string[]; makeActions?: string[] }): Promise<Prepared> {
    const dirs = folders(job.info.id);
    const shown = job.info.review!;
    const built = readBuilt(job);
    const offered = shown.outside ?? [];
    const wanted = params.include;
    const include = wanted === undefined ? undefined : offered.filter((file) => wanted.includes(file.to) || wanted.includes(file.from)).map((file) => file.to);
    const switchedOff = include !== undefined && include.length < offered.length;
    const leaveOut = [...new Set(params.leaveOut ?? [])].filter((name) => shown.mcpServers.some((server) => server.name === name));
    const making = shown.scripts.filter((script) => script.newAction && (params.makeActions ?? []).includes(script.path));
    if (!switchedOff && leaveOut.length === 0 && making.length === 0) return { review: shown, generated: generatedOf(shown), draft: built?.draft ?? null };

    let review = shown;
    let draft = built?.draft ?? null;
    removeTree(dirs.rebuild);
    if (switchedOff) {
      if (!built || job.data.root === null) throw new Error("This import can't leave out files any more: import it again, or accept it with every file.");
      const rebuilt = await finishImport({
        summary: built.summary,
        draft: built.submitted,
        copy: built.copy,
        source: join(dirOf(job.info.id), ...job.data.root.split('/')),
        stage: dirs.rebuild,
        storedKeys: storedKeys(),
        include,
        sharedServers: sharedServers(),
        sourceMcp: job.data.sourceMcp ?? [],
      });
      if (!rebuilt.ok) {
        removeTree(dirs.rebuild);
        throw new Error(`The suite couldn't be built without those files: ${rebuilt.problems.join(' ')}`);
      }
      review = { ...rebuilt.review, notes: [...new Set([...rebuilt.review.notes, ...shown.notes])], merge: shown.merge };
      draft = rebuilt.draft;
    } else {
      cpSync(dirs.stage, dirs.rebuild, { recursive: true });
    }
    let generated = generatedOf(review);
    if (leaveOut.length > 0) {
      try {
        generated = await leaveOutServers(dirs.rebuild, leaveOut, generated, `${dirs.scratch}-lo`);
      } catch (error) {
        removeTree(dirs.rebuild);
        throw error;
      }
      review = {
        ...review,
        mcpServers: review.mcpServers.filter((server) => !leaveOut.includes(server.name)),
        mcpNeeds: review.mcpNeeds?.map((need) => (need.metBy === 'bundled' && leaveOut.includes(need.name) ? { ...need, metBy: 'none' as const } : need)),
      };
    }
    if (making.length > 0) {
      let added: Record<string, unknown>;
      try {
        added = await addActions(dirs.rebuild, making);
      } catch (error) {
        removeTree(dirs.rebuild);
        throw error;
      }
      const loaded = await loadSuite(dirs.rebuild);
      if (loaded.ok) review = { ...review, actions: loaded.suite.actions.map(actionInfo) };
      review = {
        ...review,
        scripts: review.scripts.map((script) => (making.some((item) => item.path === script.path) && script.newAction ? { ...script, action: script.newAction.name, newAction: null } : script)),
      };
      if (draft) draft = { ...draft, actions: { ...(draft.actions ?? {}), ...(added as NonNullable<Draft['actions']>) } };
    }
    removeTree(dirs.stage);
    renameSync(dirs.rebuild, dirs.stage);
    set(job, { review });
    return { review, generated, draft };
  }

  /**
   * Links what the accepted review offers to link: a declared key to a stored key of the same name, and an MCP need met
   * by a project `.mcp.json` entry to that entry, added to the app as a shared server (with key slots, never values).
   * Same-named shared servers aren't linked here: onboarding offers them. Runs before the safety pin, which reads links.
   */
  async function linkAccepted(job: Job, suiteId: string, review: ImportReview, leaveOut: readonly string[], addServers = true): Promise<void> {
    const setup = readSetup(dataDir, suiteId);
    const stored = storedKeys();
    const keys = Object.fromEntries(review.keys.filter((key) => stored.includes(key.name) && boundKey(setup, key.name) === null).map((key) => [key.name, key.name]));
    const mcp: Record<string, string> = {};
    for (const need of addServers ? (review.mcpNeeds ?? []) : []) {
      if (need.metBy !== 'source' || leaveOut.includes(need.name)) continue;
      const servers = context.settings.get().mcpServers;
      const linked = linkedServer(setup, need.name);
      if (linked && servers.some((server) => server.id === linked)) continue;
      const entry = job.data.sourceMcp?.find((item) => item.name === need.name);
      if (!entry?.transport) continue;
      try {
        const existing = servers.find((server) => server.name === need.name);
        const server = existing ?? (await context.call('mcp.add', { name: need.name, title: need.title, registryName: null, transport: entry.transport }));
        mcp[need.name] = server.id;
        if (!existing) say(job, `Added the MCP server ${need.name} to Halfdesk, from ${entry.file}.`);
      } catch (error) {
        say(job, `Couldn't add the MCP server ${need.name}: ${(error as Error).message}`);
      }
    }
    linkAndClear(dataDir, suiteId, { keys, mcp });
  }

  async function acceptNew(job: Job, params: { mode: PermissionMode; ask?: AskLevel; name?: string; include?: string[]; leaveOut?: string[] }): Promise<string> {
    const prepared = await prepareStage(job, params);
    const { review } = prepared;
    const stage = folders(job.info.id).stage;
    mkdirSync(suitesDir, { recursive: true });
    const parent = realpathSync.native(suitesDir);
    const folder = join(parent, folderSlug(params.name ?? review.name, (slug) => existsSync(join(parent, slug))));
    move(stage, folder);
    let registered: string | null = null;
    try {
      const item = await suites.register({
        folder,
        mode: params.mode,
        ask: params.ask,
        source: async (_id, checkpoints) => {
          // The snapshot is the build as the source made it; a rename is the user's own edit after it, so an update keeps it.
          const head = (await checkpoints.head()) as string;
          await checkpoints.setRef(UPSTREAM_REF, head);
          return sourceRecord(job, head, prepared.generated, prepared.draft);
        },
      });
      registered = item.id;
      // An install's tile hands over to the suite's row: it hears the id before the suites list does.
      if (job.info.install) set(job, { suiteId: item.id });
      if (params.name && params.name !== review.name) {
        await setSuiteName(folder, params.name);
        await openCheckpoints({ dataDir, suiteId: item.id, folder }).checkpoint('Rename');
      }
      // Links first: the pin records which shared server each need is linked to.
      await linkAccepted(job, item.id, review, params.leaveOut ?? []);
      // The accepted review is what the user saw: its gates and reservations are pinned (M5b D10).
      const accepted = await loadSuite(folder);
      if (accepted.ok) await pinSafety(dataDir, item.id, accepted.suite, now());
      return item.id;
    } catch (error) {
      // Before the suite joined the app, the build goes back to the stage, so the import can be accepted again.
      if (!registered) move(folder, stage);
      throw error;
    }
  }

  /**
   * `auto` (M8b, developer mode): applied without the user's click, so it pins nothing and adds no MCP server. If the
   * merged folder would need a click after all (the folder changed since the scratch merge), the update is taken back.
   */
  async function acceptUpdate(job: Job, params: { mode: PermissionMode; include?: string[]; leaveOut?: string[] }, auto = false): Promise<string> {
    const item = suites.entry(job.info.updateOf!);
    const record = item.source;
    if (!record) throw new Error("This suite wasn't imported, so it can't be updated.");
    if (suites.isActive(item.id)) throw new Error('A run of this suite is still going. Stop it first.');
    const before = auto ? await loadSuite(item.folder) : null;
    const prepared = await prepareStage(job, params);
    const dirs = folders(job.info.id);
    const checkpoints = openCheckpoints({ dataDir, suiteId: item.id, folder: item.folder });
    await checkpoints.ensureRepo();
    // Local edits get their own commit, so the update is exactly one commit that undo can revert.
    await checkpoints.checkpoint('Changes before update from source');
    const isGenerated = generatedCheck(record.generated, prepared.review);
    const options = { dataDir, checkpoints, folder: item.folder, stage: dirs.stage, upstream: record.upstream, isGenerated, scratch: dirs.scratch };
    const plan = await planUpdate(options);
    const applied = await applyUpdate({ ...options, plan, previousGenerated: record.generated });
    const commit = await checkpoints.checkpoint('Update from source');
    // The update is the app's own write: a chat turn going on now doesn't sweep it into a review (M6).
    if (commit) noteAppWrite(item.id, (await checkpoints.changedFiles(`${commit}~1`, commit)).map((file) => file.path));
    // The merged folder must still load; if it doesn't, the update is taken back at once.
    const merged = await loadSuite(item.folder);
    if (!merged.ok) {
      if (commit) await checkpoints.undo(commit, 'Undo update from source (the merge did not load)');
      throw new Error(`The merged suite doesn't load, so the update was undone: ${merged.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
    }
    if (auto) {
      const reason = await holdReason(dataDir, item.id, before?.ok ? before.suite : null, merged.suite);
      if (reason) {
        if (commit) await checkpoints.undo(commit, 'Undo update from source (it waits for your review)');
        throw new HeldError(reason);
      }
    }
    await linkAccepted(job, item.id, prepared.review, params.leaveOut ?? [], !auto);
    // The accepted update review is what the user saw: its gates and reservations are pinned (M5b D10). An automatic
    // update changed none of them, so there is nothing to pin.
    if (!auto) await pinSafety(dataDir, item.id, merged.suite, now());
    const upstream = await checkpoints.snapshot(dirs.stage, record.upstream, 'Import snapshot');
    await checkpoints.setRef(UPSTREAM_REF, upstream);
    suites.setSource(item.id, {
      ...sourceRecord(job, upstream, applied.generated, prepared.draft),
      importedAt: record.importedAt,
      updatedAt: now(),
      update: {
        commit,
        previousUpstream: record.upstream,
        previousHash: record.hash,
        previousRef: record.ref,
        previousUpdatedAt: record.updatedAt,
        previousGenerated: record.generated,
        previousImporter: record.importer ?? null,
        previousOutside: record.outside ?? null,
        previousDraft: record.draft,
        previousMarket: record.market ?? null,
      },
    });
    if (params.mode !== item.settings.mode) suites.setMode(item.id, params.mode);
    if (applied.clashes.length > 0) say(job, `Kept your version of ${applied.clashes.join(', ')}.`);
    return item.id;
  }

  function sourceRecord(job: Job, upstream: string, generated: string[], draft: Draft | null): SourceRecord {
    return {
      kind: job.info.kind ?? 'agentProject',
      label: job.info.label,
      location: job.data.location,
      ref: job.data.ref,
      plugin: job.data.plugin,
      hash: job.data.hash ?? '',
      importedAt: now(),
      updatedAt: null,
      upstream,
      generated,
      update: null,
      importer: IMPORTER_VERSION,
      outside: job.data.outside ?? [],
      ...(draft ? { draft } : {}),
      sourceDir: job.data.sourceDir ?? null,
      repoRoot: job.data.repoRoot ?? null,
      ...(job.data.market ? { market: job.data.market } : {}),
    };
  }

  async function undoUpdate({ suiteId }: { suiteId: string }): Promise<SuiteDetail> {
    const item = suites.entry(suiteId);
    const record = item.source;
    if (!record?.update) throw new Error('There is no update from source to undo.');
    if (suites.isActive(suiteId)) throw new Error('A run of this suite is still going. Stop it first.');
    const checkpoints = openCheckpoints({ dataDir, suiteId, folder: item.folder });
    const { update: last } = record;
    if (last.commit) {
      try {
        await checkpoints.undo(last.commit, 'Undo update from source');
        noteAppWrite(suiteId, (await checkpoints.changedFiles(`${last.commit}~1`, last.commit)).map((file) => file.path));
      } catch (error) {
        if (error instanceof UndoConflictError) throw new Error(`Can't undo the update: ${error.files.join(', ') || 'some files'} changed since.`);
        throw error;
      }
    }
    await checkpoints.setRef(UPSTREAM_REF, last.previousUpstream);
    // What the folder holds again is the previous import, so "up to date" compares with that one.
    suites.setSource(suiteId, {
      ...record,
      upstream: last.previousUpstream,
      hash: last.previousHash,
      ref: last.previousRef,
      updatedAt: last.previousUpdatedAt,
      generated: last.previousGenerated,
      importer: last.previousImporter ?? undefined,
      outside: last.previousOutside ?? undefined,
      draft: last.previousDraft,
      market: last.previousMarket ?? undefined,
      update: null,
    });
    return suites.detail(suiteId);
  }

  async function discard({ importId }: { importId: string }): Promise<Record<string, never>> {
    const job = jobOf(importId);
    if (job.info.status === 'accepted') throw new Error('This import was already accepted. Remove the suite instead.');
    if (job.accepting) throw new Error('This import is being accepted.');
    job.abort.abort();
    // The session closes (its process tree ends) before its folder goes, or Windows keeps it busy.
    await job.running;
    job.info = { ...job.info, status: 'discarded', endedAt: job.info.endedAt ?? now() };
    if (!job.quiet) context.emit({ name: 'imports.changed', payload: job.info });
    jobs.delete(importId);
    removeTree(dirOf(importId));
    return {};
  }

  const handlers: HandlerGroup<ImportMethods> = {
    'imports.start': start,
    'imports.update': update,
    'imports.convert': convert,
    'imports.choose': choose,
    'imports.get': ({ importId }) => jobOf(importId).info,
    'imports.list': () =>
      [...jobs.values()]
        .filter((job) => !job.quiet)
        .map((job) => job.info)
        .filter((info) => info.status !== 'discarded')
        .sort((a, b) => b.startedAt - a.startedAt),
    'imports.file': file,
    'imports.accept': accept,
    'imports.discard': discard,
    'suites.undoUpdate': undoUpdate,
  };

  return {
    handlers,
    startMarket,
    startInstall,
    openInstall,
    marketOrigin,
    pullIn,
    async closeAll(): Promise<void> {
      for (const job of jobs.values()) job.abort.abort();
      await Promise.allSettled([...jobs.values()].map((job) => job.running));
    },
  };
}

/** Moves the stage into the suites folder; across volumes, a copy then a delete. */
function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw new Error(`Couldn't write the suite folder: ${(error as Error).message}`);
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    removeTree(from);
  }
  if (!statSync(to).isDirectory()) throw new Error("Couldn't write the suite folder.");
}

/** M11: once its package is in, an install's phase follows the job: reading and building set it up; accepted, it's ready. */
function withInstallPhase(info: ImportInfo): ImportInfo {
  if (!info.install) return info;
  const settingUp = info.status === 'reading' || info.status === 'building' || info.status === 'ready';
  const phase = info.status === 'accepted' ? 'ready' : settingUp ? 'settingUp' : info.install.phase;
  return phase === info.install.phase ? info : { ...info, install: { ...info.install, phase, percent: null } };
}

const generatedOf = (review: ImportReview) => review.files.filter((file) => file.kind === 'generated').map((file) => file.path);

/** One predicate for base, ours and theirs: the last import's generated files and the new build's. */
function generatedCheck(previous: readonly string[], review: ImportReview): (path: string) => boolean {
  const all = new Set([...previous, ...generatedOf(review)]);
  return (path) => all.has(path);
}

/** The import as the Agents panel names it: a folder's or file's own name ("seo"), or a link without https://. */
function activityLabel(info: ImportInfo): string {
  if (info.source.type !== 'folder' && info.source.type !== 'file') return info.label.replace(/^https?:\/\//, '');
  return info.label.split(/[\\/]/).filter(Boolean).pop() ?? info.label;
}

/**
 * The project `.mcp.json` above the source, named relative to it (`../.mcp.json`). A folder's is read at each submit;
 * a clone's is read now, before the clone goes, and kept in memory only.
 */
function projectMcpOf(origin: Origin, temporary: boolean): ProjectMcp | null {
  const path = projectMcpPath({ sourceDir: origin.dir, repoRoot: origin.repoRoot }, homedir());
  if (!path) return null;
  const file = relative(origin.dir, path).replaceAll('\\', '/');
  if (!temporary) return { file, read: () => readProjectMcp(path) };
  const text = readProjectMcp(path);
  return { file, read: () => text };
}

/** An update's baseline: the draft the last import accepted, or, for an import from before drafts were kept, the folder's. */
async function previousDraft(record: SourceRecord, folder: string): Promise<Draft | undefined> {
  const stored = Draft.safeParse(record.draft);
  if (stored.success) return stored.data;
  return draftFromSuite(folder).catch(() => undefined);
}

/** An agent name the last import had and this one doesn't: the review's risk notes. */
function renamedNotes(previous: Draft, review: ImportReview): string[] {
  const agents = new Set(review.agents.map((agent) => agent.name));
  const notes: string[] = [];
  for (const agent of previous.agents) {
    if (!agents.has(agent.name)) notes.push(`The agent "${agent.name}" from the last import isn't in this one: it was renamed or removed.`);
  }
  return notes;
}

/**
 * Adds an action for each script the user chose in the review ("Make an action"), named and gated as the review showed
 * it, and checks the suite still loads. Returns what it added, for the draft.
 */
async function addActions(folder: string, scripts: ImportReview['scripts']): Promise<Record<string, unknown>> {
  const file = join(folder, 'suite.yaml');
  const text = readFileSync(file, 'utf8');
  const parsed = parseManifest(text);
  if (!parsed.ok) throw new Error(`suite.yaml doesn't load: ${parsed.problems.map((problem) => problem.message).join(' ')}`);
  const current: Record<string, unknown> = { ...(parsed.manifest.actions ?? {}) };
  const added: Record<string, unknown> = {};
  for (const script of scripts) {
    const made = script.newAction;
    if (!made || made.name in current || made.name in added) continue;
    added[made.name] = {
      title: made.title,
      run: script.path,
      ...(made.quick ? { quick: true } : made.gate ? { gate: { kind: made.gate, label: made.title } } : {}),
    };
  }
  writeFileSync(file, setTopLevelBlock(text, 'actions', { ...current, ...added }));
  const loaded = await loadSuite(folder);
  if (!loaded.ok) {
    throw new Error(`The suite doesn't load with those actions: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  }
  return added;
}

/** Drops bundled servers from a built folder's `.mcp.json`, makes each agent's files again, and checks it still loads. */
async function leaveOutServers(folder: string, names: string[], previous: string[], work: string): Promise<string[]> {
  const file = join(folder, '.mcp.json');
  if (existsSync(file)) {
    const config = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> };
    const servers = { ...(config.mcpServers ?? {}) };
    for (const name of names) delete servers[name];
    if (Object.keys(servers).length === 0) rmSync(file);
    else writeFileSync(file, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`);
  }
  const generated = await regenerateNativeFiles(folder, work, previous.filter((path) => existsSync(join(folder, ...path.split('/')))));
  const loaded = await loadSuite(folder);
  if (!loaded.ok) {
    throw new Error(`The suite doesn't load without ${names.join(', ')}: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  }
  return generated;
}
