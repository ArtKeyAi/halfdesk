import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { buildDashboard, type Compiler, findTypeChecker, listFiles, readParameters, shown, typeCheckDashboard, type TypeChecker } from '@halfdesk/host';
import {
  APP_CONTEXT_DIR,
  checkInputs,
  contextSections,
  LEARNED_RULES_FILE,
  loadSuite,
  MANIFEST_FILE,
  PREFERENCES_FILE,
  readPromptContext,
  RULES_FILE,
  safetyChanges,
  splitFrontMatter,
  withManifestParameters,
  withParameterValues,
  writeGenerated,
  type SafetySettings,
  type Suite,
} from '@halfdesk/suite';
import { EditJob, type AgentId, type BuildProblem, type ChangeAuthor, type EditKind, type InputValues, type SuiteDetail, type RouteInfo, type Tier, type Usage } from '@halfdesk/types';
import type { ServiceContext } from '../../context';
import { noteAppWrite } from '../../suites/edit/app-writes';
import { createReview } from '../../suites/edit/reviews';
import { currentSafety } from '../../suites/safety';
import { shortId } from '../../suites/store';
import { plainWriteError } from '../../suites/write-error';
import { writeJsonAtomic } from '../../runs/files';
import { detectionOf, problemText } from '../../runs/kit';
import type { Work } from '../../routing';
import type { DashboardInternals } from '../index';
import { authoring, templateFiles } from '@halfdesk/dashboard/assets';
import { editPrompt, type EditFacts } from './prompt';
import { EditStopped, runEditSession, type EditSessionOptions, type SessionOutcome, type Submission } from './session';
import { staleLines, type StaleLine } from './stale';
import { applyChanges, changedSince, fileBytes, stagedChanges, stageSuite, type Snapshot } from './staging';
import { isTailored, skillsNamed, tailoringNudge } from './tailoring';
import { dashboardMetafile, dashboardSources, unusedFiles } from './unused';

/**
 * Edit jobs (M5 task 6): Create, a dashboard change and a parameter save run on one engine. The suite is copied to
 * `<data>/edits/<id>/suite/`, the agent edits the copy, and code checks it (it loads, its dashboard builds), copies
 * back exactly the files the job changed, commits those paths alone and records the change. One job per suite.
 * M6: a dashboard change the chat asked for isn't applied; its result waits in a review for Keep or Discard.
 */

export const EDIT_TIMEOUT_MS = 15 * 60_000;
/** Each kind's tier unless one is asked for. */
export const DEFAULT_TIERS: Record<EditKind, Tier> = { create: 'standard', dashboard: 'standard', parameters: 'fast' };
export const POINTER_LINE = 'Also follow rules.md and preferences.md in this folder.';
const RULES_TEXT = '# Rules\n\nRules learned from your feedback land here, one per line. Every step follows them.\n';
const PREFERENCES_TEXT = '# Your preferences\n\n';
const FALLBACK_PREFERENCES = '# Your preferences\n\nNone written yet. Say how you like things done, and every step will follow it.\n';
/** What a job left working shows after the app starts again (M5's finding: jobs lived in memory only). */
export const APP_CLOSED = 'The app closed while this was running.';

/** Each suite's current job, so a relaunch can show an interrupted one as stopped. */
export const jobFile = (dataDir: string, suiteId: string) => join(dataDir, 'suites', suiteId, 'job.json');

export interface EditsDeps {
  context: ServiceContext;
  internals: DashboardInternals;
  compiler?: Compiler;
  classes?: ReadonlySet<string> | null;
  timeoutMs?: number;
  now?: () => number;
  /** The dashboard type check; found anew for each job by default (null: none). */
  typeChecker?: TypeChecker | null;
}

/** A type problem without its column, which moves with any edit above it. */
export const problemKey = (problem: BuildProblem) => `${problem.file}|${problem.message.replace(/, column \d+\)/, ')')}`;

/** A job's type check: where its tsconfig goes (outside `suite/`), and the problems the dashboard had before it. */
export interface StageTypes {
  checker: TypeChecker | null;
  configDir: string;
  before: Set<string>;
}

export interface StageCheck {
  problems: BuildProblem[];
  warnings: BuildProblem[];
  note: string | null;
}

/**
 * The staged suite's problems (it must load; a dashboard must build and type-check) and warnings. Build problems
 * come first, then type problems. A type problem the dashboard already had before the job is only a warning, so a
 * change isn't blocked by someone else's old mistake. M6b: the suggestion job checks its drafts with it too.
 */
export async function checkStage(
  stage: string,
  needsBuild: boolean,
  types: StageTypes,
  { compiler, classes }: { compiler?: Compiler; classes?: ReadonlySet<string> | null } = {},
): Promise<StageCheck> {
  const loaded = await loadSuite(stage);
  const problems = loaded.ok ? [] : loaded.problems.map(prefixed);
  if (!needsBuild || !existsSync(join(stage, 'dashboard'))) return { problems, warnings: [], note: null };
  const built = await buildDashboard(stage, compiler, classes);
  const typed = await typeCheckDashboard(stage, types.configDir, { checker: types.checker });
  const old = typed.problems.filter((problem) => types.before.has(problemKey(problem)));
  const fresh = typed.problems.filter((problem) => !types.before.has(problemKey(problem)));
  return {
    problems: [...problems, ...built.problems.map(prefixed), ...shown(fresh).map(prefixed)],
    warnings: [
      ...built.warnings.map(prefixed),
      ...shown(old.map((problem) => ({ ...problem, message: `${problem.message} (there before this edit)` })), 10).map(prefixed),
    ],
    note: typed.unavailable ? `The type check is unavailable (${typed.unavailable}), so only the build was checked.` : null,
  };
}

/** The staged suite's safety settings, or null when it doesn't load. */
async function stageSafety(stage: string): Promise<SafetySettings | null> {
  const loaded = await loadSuite(stage);
  return loaded.ok ? currentSafety(loaded.suite) : null;
}

interface StartParams {
  suiteId: string;
  request?: string;
  agentId?: AgentId | null;
  tier?: Tier;
  /** M6b: a model you picked for this job, used as is. */
  model?: string;
  /** M6f: the thinking level picked with it; absent or null: Automatic. */
  effort?: string | null;
  values?: InputValues;
  /** Who asked, for the change record (M6). */
  by: ChangeAuthor;
}

const prefixed = (problem: BuildProblem): BuildProblem => ({ ...problem, file: `suite/${problem.file}` });

/** Folders emptied by removing unused files go too. True when `dir` itself is left empty. */
function removeEmptyDirs(dir: string): boolean {
  let empty = true;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && removeEmptyDirs(join(dir, entry.name))) rmSync(join(dir, entry.name), { recursive: true, force: true });
    else empty = false;
  }
  return empty;
}
const problemLine = (problem: BuildProblem) => `${problem.file}${problem.line ? `:${problem.line}` : ''}: ${problem.message}`;

/** What the setup chat says while a parameters save's agent rewords the lines that still state an old value. */
export function updatingLine(stale: StaleLine[]): string {
  const lines = stale.length === 1 ? '1 line' : `${stale.length} lines`;
  const old = new Set(stale.map((line) => line.parameter)).size === 1 ? 'the old value' : 'old values';
  return `Updating ${lines} in the suite that still ${stale.length === 1 ? 'says' : 'say'} ${old}.`;
}

export function createEdits({ context, internals, compiler, classes, timeoutMs = EDIT_TIMEOUT_MS, now = Date.now, typeChecker }: EditsDeps) {
  const { dataDir, registry } = context;
  const running = new Map<string, { abort: AbortController; done: Promise<unknown> }>();
  let closing = false;
  // Copies left by an orchestrator that stopped mid-job. No job runs yet, so all of them are stale; jobs wait for this.
  const cleared = rm(join(dataDir, 'edits'), { recursive: true, force: true, maxRetries: 3 }).catch(() => {});

  function saveJob(job: EditJob): void {
    try {
      writeJsonAtomic(jobFile(dataDir, job.suiteId), job);
    } catch (error) {
      console.error(`[orchestrator] Couldn't save an edit job: ${(error as Error).message}`);
    }
  }

  /** A job left working by an app that closed (or crashed) shows as stopped, with Try again. Finished ones stay put. */
  function restoreJobs(): void {
    let ids: string[];
    try {
      ids = readdirSync(join(dataDir, 'suites'));
    } catch {
      return;
    }
    for (const suiteId of ids) {
      const file = jobFile(dataDir, suiteId);
      if (!existsSync(file)) continue;
      try {
        const saved = EditJob.safeParse(JSON.parse(readFileSync(file, 'utf8')));
        if (!saved.success || saved.data.status !== 'working' || saved.data.suiteId !== suiteId) continue;
        const job: EditJob = { ...saved.data, status: 'stopped', error: APP_CLOSED, endedAt: now(), progress: [...saved.data.progress, APP_CLOSED].slice(-50) };
        internals.jobs.set(suiteId, job);
        saveJob(job);
      } catch (error) {
        console.error(`[orchestrator] Couldn't read ${file}: ${(error as Error).message}`);
      }
    }
  }
  restoreJobs();

  type Types = StageTypes;
  const checkJob = (stage: string, needsBuild: boolean, types: Types) => checkStage(stage, needsBuild, types, { compiler, classes });

  function writeTemplate(stage: string): void {
    rmSync(join(stage, 'dashboard'), { recursive: true, force: true });
    for (const [path, text] of Object.entries(templateFiles)) {
      const file = join(stage, 'dashboard', ...path.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }

  /** Create's parameters go into `suite.yaml` and their defaults into `preferences.md`'s front matter. */
  function writeParameters(stage: string, parameters: Record<string, unknown>): string[] {
    const manifest = join(stage, MANIFEST_FILE);
    if (existsSync(manifest)) {
      writeFileSync(manifest, withManifestParameters(readFileSync(manifest, 'utf8'), parameters));
    } else if (Object.keys(parameters).length > 0) {
      return ['This suite has no suite.yaml, so it has no parameters. Call edit_submit again without parameters.'];
    }
    const preferences = join(stage, PREFERENCES_FILE);
    const body = splitFrontMatter(existsSync(preferences) ? readFileSync(preferences, 'utf8') : PREFERENCES_TEXT).body;
    const defaults = Object.fromEntries(
      Object.entries(parameters).flatMap(([id, field]) => {
        const value = (field as { default?: unknown }).default;
        return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? [[id, value]] : [];
      }),
    );
    writeFileSync(preferences, withParameterValues(body, defaults));
    return [];
  }

  /** What code adds at Create: `rules.md` and the pointer line in `AGENTS.md`. */
  function finishCreate(stage: string): void {
    if (!existsSync(join(stage, LEARNED_RULES_FILE))) writeFileSync(join(stage, LEARNED_RULES_FILE), RULES_TEXT);
    if (!existsSync(join(stage, PREFERENCES_FILE))) writeFileSync(join(stage, PREFERENCES_FILE), withParameterValues(FALLBACK_PREFERENCES, {}));
    const agents = join(stage, RULES_FILE);
    const text = existsSync(agents) ? readFileSync(agents, 'utf8') : '';
    if (!text.includes(POINTER_LINE)) writeFileSync(agents, text.trim() ? `${text.replace(/\s*$/, '')}\n\n${POINTER_LINE}\n` : `${POINTER_LINE}\n`);
  }

  /** The prompt's facts: the suite as the app lists it, plus what only its manifest says (M6d: bundles, outputs, actions). */
  function facts(detail: SuiteDetail, folder: string, values: InputValues, suite: Suite | null): EditFacts {
    let data: string[] = [];
    try {
      data = listFiles(folder, 'data/**').map((file) => file.path).slice(0, 50);
    } catch {
      data = [];
    }
    const declares = detail.declares;
    return {
      name: detail.name,
      description: detail.description,
      inputs: detail.inputs,
      setup: declares.setup.map((field) => field.id),
      parameters: declares.parameters,
      values,
      // M6b: the skills say what field the suite works in (a skills-only plugin has no collections to go by). M6d: whole
      // descriptions, since Create gives each one a home.
      skills: declares.skills.map(({ name, description }) => ({ name, description })),
      data,
      hasManifest: detail.hasManifest,
      workflows: detail.workflows.map((workflow) => ({
        id: workflow.id,
        title: workflow.title,
        description: workflow.description,
        inputs: workflow.inputs,
        agents: workflow.agents,
        skills: skillsNamed(`${workflow.instructions ?? ''}\n${workflow.description ?? ''}`, declares.skills.map((skill) => skill.name)),
      })),
      subagents: detail.agents.map((agent) => agent.name),
      collections: declares.collections ?? [],
      actions: (suite?.actions ?? []).map((action) => ({
        name: action.name,
        title: action.title,
        description: action.description,
        inputs: action.inputs,
        quick: action.quick,
        gate: action.gate?.kind ?? null,
        keys: action.keys,
      })),
      bundles: (suite?.bundles ?? []).map((bundle) => ({ name: bundle.name, title: bundle.title, path: bundle.path, primary: bundle.primary, collection: bundle.collection })),
      outputs: suite?.outputs ?? [],
      policies: (declares.agentPolicies ?? []).map((policy) => ({ agent: policy.agent, gate: policy.gate?.kind ?? null, keys: policy.keys, mcp: policy.mcp })),
      domains: declares.domains.map((domain) => domain.host),
    };
  }

  /**
   * What a parameters save changed, by the fields' titles ("your site, tone"): not the values it kept, defaults
   * included (the Linux re-test: questions left for Later read as saved, by their ids).
   */
  function savedTitles(fields: SuiteDetail['declares']['parameters'], saved: InputValues, values: InputValues): string {
    const titles = fields.filter((field) => values[field.id] !== saved[field.id]).map((field) => field.title.replace(/^[A-Z](?![A-Z])/, (first) => first.toLowerCase()));
    return titles.length > 0 ? titles.join(', ') : 'your values';
  }

  /** A code-only save in History: "Posts a week: 3; Tone: plain-spoken". */
  function savedValues(fields: SuiteDetail['declares']['parameters'], saved: InputValues, values: InputValues): string {
    const shown = (value: InputValues[string] | undefined) => {
      const text = typeof value === 'boolean' ? (value ? 'on' : 'off') : value === undefined || value === '' ? 'not set' : String(value).replace(/\s+/g, ' ');
      return text.length > 80 ? `${text.slice(0, 79)}…` : text;
    };
    return fields
      .filter((field) => values[field.id] !== saved[field.id])
      .map((field) => `${field.title}: ${shown(values[field.id])}`)
      .join('; ');
  }

  /** Checks parameter values like a run's inputs; unknown ones are refused. Returns the merged values. */
  function checkValues(detail: SuiteDetail, saved: InputValues, given: InputValues): InputValues {
    const fields = detail.declares.parameters;
    if (fields.length === 0) throw new Error('This suite has no parameters.');
    const unknown = Object.keys(given).filter((id) => !fields.some((field) => field.id === id));
    if (unknown.length > 0) throw new Error(`This suite has no parameter ${unknown.join(', ')}.`);
    const values: InputValues = { ...saved };
    const problems: string[] = [];
    for (const field of fields) {
      if (!Object.hasOwn(given, field.id)) continue;
      const checked = checkInputs([{ ...field, required: false, default: null }], { [field.id]: given[field.id]! });
      if (checked.ok) Object.assign(values, checked.values);
      else problems.push(...checked.problems.map((problem) => problem.message));
    }
    if (problems.length > 0) throw new Error(problems.join(' '));
    return values;
  }

  async function start(kind: EditKind, params: StartParams): Promise<EditJob> {
    const { suiteId } = params;
    if (internals.editing.has(suiteId)) throw new Error('An edit is already being made to this suite. Wait for it to finish, or stop it.');
    const detail = await internals.detail(suiteId);
    if (detail.problems.length > 0) throw new Error(`This suite doesn't load: ${problemText(detail.problems)}`);
    if (kind === 'create' && detail.declares.hasDashboard) {
      throw new Error('This suite already has a dashboard. Ask for a change to it, or undo its Create first.');
    }

    let request = params.request?.trim() || null;
    const saved = readParameters(detail.folder, detail.declares.parameters).values;
    let values = saved;
    // A parameters save is code's alone unless some file still states an old value: only then does an agent reword it.
    let stale: StaleLine[] = [];
    if (kind === 'parameters') {
      values = checkValues(detail, saved, params.values ?? {});
      const changed = detail.declares.parameters.filter((field) => values[field.id] !== saved[field.id]);
      if (changed.length === 0) throw new Error('Those are the saved values already.');
      request = changed.map((field) => `${field.title}: ${String(saved[field.id] ?? 'not set')} → ${String(values[field.id])}`).join('; ');
      stale = staleLines(detail.folder, changed, saved, values);
    }
    const agentPart = kind !== 'parameters' || stale.length > 0;
    const tier = params.tier ?? DEFAULT_TIERS[kind];
    const routed: Work = {
      kind,
      tier,
      suiteId,
      wanted: params.agentId ?? detail.settings.agentId,
      wantedBy: params.agentId ? 'request' : 'suite',
      model: params.model ?? null,
      effort: params.effort ?? null,
    };
    // A parameters save whose agent can't start (none ready) still saves the values (below).
    let noAgent: string | null = null;
    const route = agentPart
      ? await context.routing.pick(routed).catch((error: unknown) => {
          if (kind !== 'parameters') throw error;
          noAgent = (error as Error).message;
          return null;
        })
      : null;
    // Checked again after the awaits, so two starts can't both pass.
    if (internals.editing.has(suiteId)) throw new Error('An edit is already being made to this suite. Wait for it to finish, or stop it.');

    const job: EditJob = {
      id: shortId(),
      suiteId,
      kind,
      status: 'working',
      request,
      // A save code makes alone names the agent an edit would use; its record names none.
      agentId: route?.agentId ?? params.agentId ?? detail.settings.agentId ?? registry.defaultAgent() ?? 'claude',
      tier,
      route,
      ...(kind === 'parameters' ? { updating: stale.length > 0 ? updatingLine(stale) : null } : {}),
      progress: [],
      startedAt: now(),
      endedAt: null,
      error: null,
      changeId: null,
      fellBack: false,
      usage: null,
    };
    internals.editing.add(suiteId);
    internals.jobs.set(suiteId, job);
    internals.jobChanged(suiteId);
    saveJob(job);
    // The setup chat says when an agent updates the suite (`updating`).
    if (job.updating) context.emit({ name: 'services.changed', payload: { suiteId } });
    const abort = new AbortController();
    const dir = join(dataDir, 'edits', job.id);
    // Never rejects: the job's end is always recorded and sent, and a staging folder Windows still holds only logs.
    const finish = async () => {
      try {
        await work(job, detail, { saved, values, by: params.by, routed, route, stale, noAgent }, dir, abort.signal);
        job.status = 'done';
      } catch (error) {
        const stopped = error instanceof EditStopped || abort.signal.aborted;
        // A system error from writing the suite's folder reads in plain words; its own text stays for Details.
        const raw = (error as Error).message;
        const plain = plainWriteError(raw);
        Object.assign(job, stopped ? { status: 'stopped', error: closing ? APP_CLOSED : null } : { status: 'failed', error: plain ?? raw, errorDetail: plain ? raw : null });
      }
      job.endedAt = now();
      // Stopped by the app closing: the file keeps "working", so the next start shows it as stopped, once.
      if (!(closing && job.status === 'stopped')) saveJob(job);
      internals.editing.delete(suiteId);
      running.delete(suiteId);
      // Setup's state says how the last parameters save went (`applyError`): a setup chat open now shows it at once.
      if (kind === 'parameters') context.emit({ name: 'services.changed', payload: { suiteId } });
      try {
        internals.jobChanged(suiteId);
      } catch (error) {
        console.error(`[orchestrator] Couldn't send an edit job: ${(error as Error).message}`);
      }
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) =>
        console.error(`[orchestrator] Couldn't remove ${dir}: ${(error as Error).message}`),
      );
    };
    const done = finish();
    running.set(suiteId, { abort, done });
    return { ...job };
  }

  /**
   * M6d: after a Create builds, the files under its new `dashboard/` that the build never read go, so no unused
   * template page stays. Only files the job added; if the dashboard doesn't check without them, they come back.
   */
  async function removeUnused(stage: string, snapshot: Snapshot, types: Types, say: (line: string) => void): Promise<void> {
    const sources = dashboardSources(stage);
    const metafile = sources ? await dashboardMetafile(stage) : null;
    if (!sources || !metafile) return;
    const unused = unusedFiles(metafile, sources).filter((path) => !snapshot.has(path));
    if (unused.length === 0) return;
    const texts = new Map(sources.map((file) => [file.path, file.text]));
    for (const path of unused) rmSync(join(stage, ...path.split('/')), { force: true });
    if ((await checkJob(stage, true, types)).problems.length > 0) {
      for (const path of unused) writeFileSync(join(stage, ...path.split('/')), texts.get(path) ?? '');
      return;
    }
    removeEmptyDirs(join(stage, 'dashboard'));
    say(`Removed ${unused.length === 1 ? 'a file' : `${unused.length} files`} the dashboard doesn't use: ${unused.map((path) => path.replace(/^dashboard\//, '')).join(', ')}.`);
  }

  /**
   * Rewrites AGENTS.md's generated section from the staged suite.yaml (M6d), leaving the prose around it as it is. A
   * suite without suite.yaml has nothing to list; only Create writes AGENTS.md where there is none.
   */
  async function writeGeneratedSection(stage: string, create: boolean): Promise<void> {
    const loaded = await loadSuite(stage);
    if (!loaded.ok || !loaded.suite.hasManifest) return;
    const file = join(stage, RULES_FILE);
    const exists = existsSync(file);
    if (!exists && !create) return;
    const text = exists ? readFileSync(file, 'utf8') : '';
    const next = writeGenerated(text, loaded.suite);
    if (next !== text) writeFileSync(file, next);
  }

  async function work(
    job: EditJob,
    detail: SuiteDetail,
    {
      saved,
      values,
      by,
      routed,
      route,
      stale,
      noAgent,
    }: { saved: InputValues; values: InputValues; by: ChangeAuthor; routed: Work; route: RouteInfo | null; stale: StaleLine[]; noAgent: string | null },
    dir: string,
    signal: AbortSignal,
  ) {
    const say = (line: string) => {
      job.progress = [...job.progress, line].slice(-50);
      internals.jobChanged(job.suiteId);
    };
    const stage = join(dir, 'suite');
    await cleared;
    // A parameters save is code's alone unless a file still states an old value: then no agent, no tokens.
    const agentPart = job.kind !== 'parameters' || stale.length > 0;
    if (job.updating) say(job.updating);
    say(agentPart ? 'Copying the suite for the agent.' : 'Saving the values.');
    let snapshot: Snapshot = stageSuite(detail.folder, stage);
    // Compared with the copy at the end: a change to gates, reservations, gated scripts or domains is listed in the
    // change record. It waits for the user's click in the app, because the job never re-pins the settings (D10).
    const safetyBefore = agentPart ? await stageSafety(stage) : null;
    // Create and a dashboard change work from the dashboard guide and the suite's facts; a parameters agent only rewords lines.
    const loadedBefore = job.kind === 'parameters' ? null : await loadSuite(stage);
    if (job.kind !== 'parameters') writeFileSync(join(dir, 'AUTHORING.md'), authoring);
    if (job.kind === 'create') {
      writeTemplate(stage);
      if (!existsSync(join(stage, PREFERENCES_FILE))) writeFileSync(join(stage, PREFERENCES_FILE), withParameterValues(PREFERENCES_TEXT, {}));
    }
    if (job.kind === 'parameters') {
      const file = join(stage, PREFERENCES_FILE);
      writeFileSync(file, withParameterValues(existsSync(file) ? readFileSync(file, 'utf8') : PREFERENCES_TEXT, values));
    }
    // The build must pass for Create, and for any job that touched the dashboard.
    const needsBuild = () => job.kind === 'create' || stagedChanges(stage, snapshot).some((change) => change.path.startsWith('dashboard/'));
    const checker = typeChecker === undefined ? findTypeChecker() : typeChecker;
    const types: Types = { checker, configDir: join(dir, 'check'), before: new Set() };
    if (job.kind !== 'parameters' && existsSync(join(stage, 'dashboard'))) {
      const before = await typeCheckDashboard(stage, types.configDir, { checker });
      for (const problem of before.problems) types.before.add(problemKey(problem));
      // Said where the user (and the done-check) can see it, not only to the agent.
      if (before.unavailable) say(`The type check is unavailable (${before.unavailable}); the build alone checks the dashboard.`);
    }

    let outcome: SessionOutcome = { accepted: null, problems: [] };
    if (agentPart) {
      // Checked before the session: a missing agent fails the job, Create's too, instead of leaving the template. A
      // parameters job still saves the values themselves (below), which need no agent.
      const missing = route
        ? await detectionOf(registry, route.agentId).then(
            () => null,
            (error: unknown) => {
              if (job.kind !== 'parameters') throw error;
              return (error as Error).message;
            },
          )
        : (noAgent ?? 'No agent is ready.');
      const options: Omit<EditSessionOptions, 'agentId' | 'detection' | 'model'> = {
        context,
        kind: job.kind,
        label: `${detail.name} · ${job.kind === 'create' ? 'Create' : job.kind === 'dashboard' ? 'change' : 'parameters'}`,
        suiteId: job.suiteId,
        cwd: dir,
        prompt: editPrompt({
          kind: job.kind,
          request: job.request,
          facts: facts(detail, detail.folder, values, loadedBefore?.ok ? loadedBefore.suite : null),
          oldValues: saved,
          stale,
          // M6c: the user's app-wide and suite context, from the suite's own folder (the agent works on a copy). A
          // parameters agent only rewords lines, without it.
          context: job.kind === 'parameters' ? [] : contextSections(readPromptContext({ appDir: join(dataDir, APP_CONTEXT_DIR), folder: detail.folder }), null),
        }),
        check: () => checkJob(stage, true, types),
        async submit(submission: Submission) {
          const refused = job.kind === 'create' ? writeParameters(stage, submission.parameters ?? {}) : [];
          if (refused.length > 0) return refused;
          return (await checkJob(stage, needsBuild(), types)).problems.map(problemLine);
        },
        ...(job.kind === 'create'
          ? {
              async nudge(submission: Submission) {
                const loaded = await loadSuite(stage);
                const safetyNow = safetyBefore && loaded.ok ? await currentSafety(loaded.suite) : null;
                return tailoringNudge(stage, {
                  parameters: submission.parameters,
                  canHaveParameters: detail.hasManifest,
                  suite: loaded.ok ? loaded.suite : null,
                  safety: safetyBefore && safetyNow ? safetyChanges(safetyBefore, safetyNow) : [],
                });
              },
            }
          : {}),
        signal,
        timeoutMs,
        say,
        onUsage: (usage: Usage) => {
          job.usage = usage;
        },
      };
      // runEditSession throws on the agent's error, which routing.session reads: a usage limit moves the job once.
      const session =
        missing !== null || !route
          ? Promise.reject<never>(new Error(missing ?? 'No agent is ready.'))
          : context.routing.session(
              routed,
              route,
              async (used) => {
                // The route that really runs (a retry may move it), for the job and its change record.
                Object.assign(job, { agentId: used.agentId, route: used });
                internals.jobChanged(job.suiteId);
                return runEditSession({
                  ...options,
                  agentId: used.agentId,
                  detection: await detectionOf(registry, used.agentId),
                  model: used.model,
                  effort: used.effort ?? null,
                  modelLabel: used.modelLabel,
                });
              },
              () => null,
            );
      // Create always ends with a dashboard: an agent that fails or times out leaves the template (decision 2).
      outcome =
        job.kind === 'create' || job.kind === 'parameters'
          ? await session.catch((error: unknown) => {
              if (error instanceof EditStopped || signal.aborted) throw error;
              say(`The agent stopped: ${(error as Error).message}`);
              return { accepted: null, problems: [(error as Error).message] };
            })
          : await session;
    }

    // A parameters job saves its values even when the agent's part fails or there's no agent (the Linux re-test: a
    // failed edit left "Add your site" for good): the agent's half-made edit goes, the folder's copy comes back, and
    // only the values are written. The rest of the suite keeps its old words until a later edit.
    const valuesOnly = job.kind === 'parameters' && !outcome.accepted;
    if (valuesOnly && agentPart) {
      say(`Saved the values only. The agent couldn't update the rest of the suite: ${outcome.problems.join(' ')}`);
      snapshot = stageSuite(detail.folder, stage);
    }
    if (job.kind === 'parameters') {
      // The values are code's to write, whatever the agent did to the front matter.
      const file = join(stage, PREFERENCES_FILE);
      writeFileSync(file, withParameterValues(existsSync(file) ? readFileSync(file, 'utf8') : PREFERENCES_TEXT, values));
    }
    let summary = !agentPart
      ? `Saved ${savedValues(detail.declares.parameters, saved, values)}.`
      : valuesOnly
        ? `Saved ${savedTitles(detail.declares.parameters, saved, values)}. The rest of the suite wasn't updated to match.`
        : (outcome.accepted?.summary ?? null);
    // The agent may have kept editing after its submit: the final state is checked again.
    // A save code made alone changed only preferences.md, which loading the suite never reads: nothing to check.
    let problems = outcome.accepted
      ? (await checkJob(stage, needsBuild(), types)).problems
      : valuesOnly && agentPart && !(await loadSuite(stage)).ok
        ? [{ file: PREFERENCES_FILE, line: null, message: "The suite doesn't load with these values." }]
        : [];
    if (job.kind === 'create') {
      if (!outcome.accepted || problems.length > 0) {
        // Decision 2: the template stays. First only the dashboard goes back; if the suite still doesn't load,
        // the whole copy starts over from the folder, with the template and no parameters.
        say("The agent's dashboard didn't pass the checks, so the template stays.");
        job.fellBack = true;
        writeTemplate(stage);
        if (!(await loadSuite(stage)).ok) {
          snapshot = stageSuite(detail.folder, stage);
          writeTemplate(stage);
          writeFileSync(join(stage, PREFERENCES_FILE), withParameterValues(FALLBACK_PREFERENCES, {}));
        }
        summary = 'Added the dashboard template, rules.md and preferences.md.';
      }
      job.tailored = !job.fellBack && isTailored(stage);
      if (!job.fellBack) await removeUnused(stage, snapshot, types, say);
      // Written before the pointer line, which stays AGENTS.md's last line.
      await writeGeneratedSection(stage, true);
      finishCreate(stage);
      problems = (await loadSuite(stage)).ok ? [] : [{ file: MANIFEST_FILE, line: null, message: "The suite doesn't load after Create." }];
    } else if (!outcome.accepted && !valuesOnly) {
      throw new Error(`The agent's edit didn't pass the checks after its tries: ${outcome.problems.join(' ')}`);
    }
    if (problems.length > 0) throw new Error(`The edit didn't pass the final checks: ${problems.map(problemLine).join(' ')}`);
    if (signal.aborted) throw new EditStopped('The edit was stopped.');
    // M6d: a job that changed suite.yaml keeps AGENTS.md's generated section current, so every agent reads the change.
    let changes = stagedChanges(stage, snapshot);
    if (job.kind !== 'create' && changes.some((change) => change.path === MANIFEST_FILE)) {
      await writeGeneratedSection(stage, false);
      changes = stagedChanges(stage, snapshot);
    }
    if (changes.length === 0) {
      say('Nothing needed changing.');
      return;
    }
    const moved = changedSince(detail.folder, snapshot, changes);
    if (moved.length > 0) throw new Error(`${moved.join(', ')} changed in the folder while the edit was made. Nothing was applied; try again.`);
    const safetyAfter = safetyBefore ? await stageSafety(stage) : null;
    const safety = safetyBefore && safetyAfter ? safetyChanges(safetyBefore, safetyAfter) : [];
    if (job.kind === 'dashboard' && (by === 'chat' || by === 'agent')) {
      // From the chat (or another agent): parked for Keep or Discard (copied out now: the stage goes when the job ends). No change yet.
      const review = createReview(context, {
        suiteId: job.suiteId,
        source: 'job',
        summary: summary ?? job.request ?? 'A change from the chat',
        safety,
        files: changes.map(({ path, change }) => ({
          path,
          change,
          before: fileBytes(detail.folder, path),
          after: change === 'deleted' ? null : readFileSync(join(stage, path)),
        })),
      });
      job.reviewId = review.id;
      say(`Waiting for your review (Keep or Discard): ${review.summary}`);
      return;
    }
    if (safety.length > 0) say('It changes safety settings: they wait for your confirmation in the app.');
    // From here the job finishes: a stop no longer applies, so the folder never gets half an edit.
    const checkpoints = await internals.checkpoints(job.suiteId);
    // Edits not yet in a checkpoint (yours, by hand) are committed first, so undoing this change keeps them.
    await checkpoints.commitPaths(
      changes.filter((change) => change.change !== 'added').map((change) => change.path),
      'Changes before the edit',
    );
    // The app's own write: the chat's after-turn sweep leaves these paths alone.
    noteAppWrite(
      job.suiteId,
      changes.map((change) => change.path),
    );
    applyChanges(stage, detail.folder, changes);
    const message = job.kind === 'create' ? 'Create dashboard' : job.kind === 'dashboard' ? `Change: ${summary}` : `Parameters: ${job.request}`;
    const commit = await checkpoints.commitPaths(
      changes.map((change) => change.path),
      message,
    );
    if (!commit) return;
    const safetyNote =
      safety.length > 0
        ? ` Waiting for your confirmation in the app: ${safety.map((item) => `${item.what}: ${item.before ?? 'none'} → ${item.after ?? 'none'}`).join('; ')}.`
        : '';
    const change = await internals.recordChange(job.suiteId, {
      kind: job.kind,
      by,
      summary: `${summary ?? message}${safetyNote}`,
      request: job.request,
      commit,
      // A save code made alone names no agent, model or tokens.
      agentId: agentPart ? job.agentId : null,
      tier: job.tier,
      modelLabel: job.route?.modelLabel ?? null,
      model: job.route?.model ?? null,
      usage: job.usage,
      files: changes,
    });
    job.changeId = change.id;
    say(`Done: ${change.summary}`);
  }

  return {
    start,
    /** Stops the suite's running job; nothing it did is kept. */
    async stop(suiteId: string): Promise<void> {
      const job = running.get(suiteId);
      if (!job) return;
      job.abort.abort();
      await job.done;
    },
    async closeAll(): Promise<void> {
      closing = true;
      const jobs = [...running.values()];
      for (const job of jobs) job.abort.abort();
      await Promise.allSettled(jobs.map((job) => job.done));
    },
  };
}

export type Edits = ReturnType<typeof createEdits>;
