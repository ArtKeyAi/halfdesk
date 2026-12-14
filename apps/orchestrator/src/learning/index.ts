import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanRules, LEARNED_RULES_FILE, parseRules, printRules, ruleKey, ruleProblems, rulesWords, StepAnswer } from '@halfdesk/suite';
import {
  CONSOLIDATE_WORDS,
  type LearningJob,
  type LearningJobKind,
  type LearningSource,
  type SuiteDetail,
  type RouteInfo,
  type RunInfo,
  type Tier,
  type Usage,
} from '@halfdesk/types';
import { z } from 'zod';
import { recordChange } from '../changes';
import { HOST_ORIGIN, type CallOrigin, type ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { openCheckpoints } from '../suites/checkpoints';
import { noteAppWrite } from '../suites/edit/app-writes';
import { shortId } from '../suites/store';
import { runDir } from '../runs/files';
import { detectionOf } from '../runs/kit';
import type { Work } from '../routing';
import { wordsInRun, type Words } from './capture';
import { consolidatePrompt, rulePrompt } from './prompt';
import { LearningStopped, runRulesSession, type RulesSubmission } from './session';
import { ENDED_KEPT, readLearning, saveLearning, type LearningState } from './store';

/**
 * The learning loop (M6, decisions 6–8). Your words (feedback comments, the reasons you give when you reject a gate or
 * deny a step's card, and the chat's "from now on…") become one rule each, through a rule job on the fast tier that
 * checks the list for duplicates and contradictions. Once the rules pass `CONSOLIDATE_WORDS`, a consolidation on the
 * strong tier makes them shorter. Each applied job is one change (`rule` or `consolidate`, by `learned`) with undo.
 * One job at a time per suite, in its own queue, separate from edit jobs. Every status change is sent as
 * `learning.changed`, so a run started meanwhile waits for it (`runs/learning-wait.ts`).
 */

export type LearningMethods = 'rules.list' | 'rules.learn' | 'rules.tidy';

const TIMEOUT_MS: Record<LearningJobKind, number> = { rule: 5 * 60_000, consolidate: 10 * 60_000 };
const TIERS: Record<LearningJobKind, Tier> = { rule: 'fast', consolidate: 'strong' };
/** A rule job may reword or drop this many of the current rules (a merge or a replace), no more. */
const MAX_DROPPED = 2;
export const APP_CLOSED = 'The app closed while this was running.';
export const NOT_YOUR_WORDS = "Only your own words become rules: this text came from a dashboard, not from you.";
const MOVED_TWICE = 'rules.md changed again while the rule was being learned, so nothing was applied.';

const pending = (job: LearningJob) => job.status === 'queued' || job.status === 'working';
const hashRules = (rules: readonly string[]) => createHash('sha256').update(rules.join('\n')).digest('hex');
const readText = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const addUsage = (total: Usage | null, more: Usage | null): Usage | null =>
  !more
    ? total
    : !total
      ? more
      : {
          inputTokens: sum(total.inputTokens, more.inputTokens),
          outputTokens: sum(total.outputTokens, more.outputTokens),
          costUsd: sum(total.costUsd, more.costUsd),
          durationMs: total.durationMs + more.durationMs,
        };
const sum = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** M6b: a rule job that merged your words into a rule: the rule it wrote and the rules it replaced. */
export interface RuleMerged {
  suiteId: string;
  rule: string;
  merged: string[];
  at: number;
}

const mergeListeners = new WeakMap<ServiceContext, Set<(merge: RuleMerged) => void>>();

/** M6b: hears every merge the learning loop applies (the suggestions' repeated-feedback signal), until called back. */
export function onRuleMerged(context: ServiceContext, listener: (merge: RuleMerged) => void): () => void {
  const listeners = mergeListeners.get(context) ?? new Set();
  mergeListeners.set(context, listeners.add(listener));
  return () => listeners.delete(listener);
}

function ruleMerged(context: ServiceContext, suiteId: string, before: readonly string[], after: readonly string[], at: number): void {
  const [old, kept] = [new Set(before.map(ruleKey)), new Set(after.map(ruleKey))];
  const rule = after.find((item) => !old.has(ruleKey(item)));
  if (!rule) return;
  const merge = { suiteId, rule, merged: before.filter((item) => !kept.has(ruleKey(item))), at };
  for (const listener of mergeListeners.get(context) ?? []) listener(merge);
}

/** Code's checks of what the agent hands in. The rules come back cleaned (bullets, blanks and exact repeats removed). */
function checkSubmission(kind: LearningJobKind, current: readonly string[], given: RulesSubmission): { problems: string[]; submission: RulesSubmission } {
  const submission = { ...given, rules: cleanRules(given.rules) };
  if (given.change === 'none') return { problems: [], submission };
  const problems = ruleProblems(submission.rules);
  if (submission.rules.length === 0 && current.length > 0) problems.push('The list is empty. Hand in the whole list, with every rule you keep.');
  if (kind === 'rule') {
    const kept = new Set(submission.rules.map(ruleKey));
    const dropped = current.filter((rule) => !kept.has(ruleKey(rule)));
    if (dropped.length > MAX_DROPPED) {
      problems.push(
        `You left out or reworded ${dropped.length} of the current rules (${dropped.slice(0, 3).map((rule) => `"${clip(rule, 60)}"`).join(', ')}…). Hand in the WHOLE list: every current rule you keep, word for word, with your one change.`,
      );
    }
  }
  return { problems, submission };
}

/** The notice's line: "New rule: …" for a rule, the sizes for a consolidation. */
function summaryOf(kind: LearningJobKind, submission: RulesSubmission, before: readonly string[], after: readonly string[]): string {
  if (kind === 'consolidate') {
    return `Tidied the rules: ${rulesWords(before)} → ${rulesWords(after)} words, ${before.length} → ${after.length} rules.`;
  }
  const old = new Set(before.map(ruleKey));
  const fresh = after.find((rule) => !old.has(ruleKey(rule)));
  const label = { added: 'New rule', merged: 'Merged rule', replaced: 'Changed rule', none: 'Rule' }[submission.change];
  return clip(fresh ? `${label}: ${fresh}` : submission.summary, 400);
}

export function createLearningService(context: ServiceContext, { now = Date.now }: { now?: () => number } = {}): HandlerGroup<LearningMethods> & {
  closeAll(): Promise<void>;
} {
  const { dataDir, registry } = context;
  const startedAt = now();
  const states = new Map<string, LearningState>();
  /** A rule job's words and their context, while it is queued or working. */
  const wordsOf = new Map<string, Words>();
  const active = new Map<string, Promise<void>>();
  const aborts = new Map<string, AbortController>();
  let closing = false;
  // Staging folders left by an orchestrator that stopped mid-job. No job runs yet, so all of them are stale.
  const cleared = rm(join(dataDir, 'learning'), { recursive: true, force: true, maxRetries: 3 }).catch(() => {});

  function stateOf(suiteId: string): LearningState {
    const known = states.get(suiteId);
    if (known) return known;
    const state = readLearning(dataDir, suiteId, startedAt);
    // Jobs a closed (or crashed) app left queued or working end as failed; their words stay picked up.
    const stale = state.jobs.filter(pending);
    for (const job of stale) Object.assign(job, { status: 'failed', error: APP_CLOSED, endedAt: now() });
    states.set(suiteId, state);
    if (stale.length > 0) saveLearning(dataDir, suiteId, state);
    return state;
  }

  function changed(job: LearningJob): void {
    saveLearning(dataDir, job.suiteId, stateOf(job.suiteId));
    context.emit({ name: 'learning.changed', payload: { ...job } });
  }

  function enqueue(suiteId: string, kind: LearningJobKind, source: LearningSource, words: Words | null): LearningJob {
    if (closing) throw new Error('The app is closing.');
    const state = stateOf(suiteId);
    const job: LearningJob = {
      id: shortId((id) => state.jobs.some((other) => other.id === id)),
      suiteId,
      kind,
      status: 'queued',
      source,
      runId: words?.runId ?? null,
      text: words?.text ?? null,
      change: null,
      summary: null,
      changeId: null,
      error: null,
      queuedAt: now(),
      endedAt: null,
    };
    if (words) wordsOf.set(job.id, words);
    state.jobs.push(job);
    changed(job);
    const queued = { ...job };
    pump(suiteId);
    return queued;
  }

  function pump(suiteId: string): void {
    if (closing || active.has(suiteId)) return;
    const job = stateOf(suiteId).jobs.find((item) => item.status === 'queued');
    if (!job) return;
    const done = runJob(job).finally(() => {
      active.delete(suiteId);
      pump(suiteId);
    });
    active.set(suiteId, done);
  }

  /** Never rejects: the job's end is always saved and sent, or a run would wait on it for nothing. */
  async function runJob(job: LearningJob): Promise<void> {
    const abort = new AbortController();
    aborts.set(job.id, abort);
    job.status = 'working';
    changed(job);
    try {
      await work(job, abort.signal);
      job.status = 'done';
    } catch (error) {
      const stopped = error instanceof LearningStopped || abort.signal.aborted;
      Object.assign(job, { status: 'failed', error: stopped ? (closing ? APP_CLOSED : 'The job was stopped.') : (error as Error).message });
    }
    job.endedAt = now();
    aborts.delete(job.id);
    wordsOf.delete(job.id);
    try {
      changed(job);
    } catch (error) {
      console.error(`[orchestrator] Couldn't send a learning job: ${(error as Error).message}`);
    }
    if (!closing) void checkSize(job.suiteId);
  }

  function promptFor(job: LearningJob, detail: SuiteDetail, rules: string[]): string {
    if (job.kind === 'consolidate') return consolidatePrompt({ suite: detail.name, rules, words: rulesWords(rules) });
    const words = wordsOf.get(job.id);
    if (!words) throw new Error('The words to learn from are gone.');
    const workflowTitle = words.context.workflow ? ((detail.workflows ?? []).find((workflow) => workflow.id === words.context.workflow)?.title ?? null) : null;
    return rulePrompt({ suite: detail.name, rules, text: words.text, context: words.context, workflowTitle });
  }

  async function work(job: LearningJob, signal: AbortSignal): Promise<void> {
    await cleared;
    const { suiteId } = job;
    const detail = await context.call('suites.get', { suiteId });
    const file = join(detail.folder, LEARNED_RULES_FILE);
    const state = stateOf(suiteId);
    const tier = TIERS[job.kind];
    const end = (summary: string) => Object.assign(job, { change: 'none', summary: clip(summary, 400) });
    const routed: Work = { kind: job.kind, tier, suiteId, wanted: detail.settings.agentId, wantedBy: 'suite' };
    let route: RouteInfo | null = null;
    let usage: Usage | null = null;
    // A second pass only when rules.md changed on disk while the agent worked (decision: rerun once on the new text).
    for (let pass = 0; ; pass++) {
      const before = readText(file);
      const current = parseRules(before);
      if (job.kind === 'consolidate') {
        // Not started on this list again by the size trigger, whatever comes of it (a failure, an undo).
        state.tried.push(hashRules(current.rules));
        if (current.rules.length === 0) return void end('There are no rules to tidy.');
        if (job.source === 'size' && rulesWords(current.rules) <= CONSOLIDATE_WORDS) return void end('The rules are short enough already.');
      }
      if (!route) {
        route = await context.routing.pick(routed);
        job.route = route;
      }
      const dir = join(dataDir, 'learning', job.id);
      mkdirSync(dir, { recursive: true });
      let spent: Usage | null = null;
      let submission: RulesSubmission;
      try {
        submission = await context.routing.session(
          routed,
          route,
          async (used) => {
            // M6b: the route the session runs on (a fallback's after a usage limit), for the job and its change.
            route = job.route = used;
            return runRulesSession({
              context,
              suiteId,
              label: `${detail.name} · ${job.kind === 'rule' ? 'learning a rule' : 'tidying the rules'}`,
              agentId: used.agentId,
              detection: await detectionOf(registry, used.agentId),
              model: used.model,
              effort: used.effort ?? null,
              modelLabel: used.modelLabel,
              cwd: dir,
              prompt: promptFor(job, detail, current.rules),
              check: (given) => checkSubmission(job.kind, current.rules, given),
              signal,
              timeoutMs: TIMEOUT_MS[job.kind],
              onUsage: (latest) => (spent = latest),
            });
          },
          // A rules session ends in a thrown error, never a failed result.
          () => null,
        );
      } finally {
        usage = addUsage(usage, spent);
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) =>
          console.error(`[orchestrator] Couldn't remove ${dir}: ${(error as Error).message}`),
        );
      }

      const next = submission.rules;
      const same = next.length === current.rules.length && next.every((rule, index) => rule === current.rules[index]);
      if (submission.change === 'none' || same) return void end(submission.summary);
      if (job.kind === 'consolidate' && rulesWords(next) >= rulesWords(current.rules)) {
        return void end(`The tidied list wasn't shorter (${rulesWords(next)} words, was ${rulesWords(current.rules)}), so the rules stay as they are.`);
      }
      if (signal.aborted) throw new LearningStopped('The job was stopped.');

      const checkpoints = openCheckpoints({ dataDir, suiteId, folder: detail.folder });
      await checkpoints.ensureRepo();
      // Your own edits to rules.md that no checkpoint has yet are committed first, so undoing this change keeps them.
      await checkpoints.commitPaths([LEARNED_RULES_FILE], 'Changes before the rule');
      // Checked after the last await, right before the write: someone else's edit is never written over.
      if (readText(file) !== before) {
        if (pass === 0) continue;
        throw new Error(MOVED_TWICE);
      }
      writeFileSync(file, printRules({ rules: next, notes: current.notes }));
      noteAppWrite(suiteId, [LEARNED_RULES_FILE]);
      const summary = summaryOf(job.kind, submission, current.rules, next);
      const commit = await checkpoints.commitPaths([LEARNED_RULES_FILE], `${job.kind === 'rule' ? 'Learned rule' : 'Tidied rules'}: ${summary}`);
      if (!commit) return void end(submission.summary);
      if (job.kind === 'consolidate') state.tried.push(hashRules(next));
      const change = await recordChange(
        { dataDir, emit: context.emit, now },
        suiteId,
        { kind: job.kind, by: 'learned', summary, request: job.text, commit, agentId: route.agentId, tier, modelLabel: route.modelLabel, model: route.model, usage },
        checkpoints,
      );
      Object.assign(job, { change: job.kind === 'rule' ? submission.change : 'merged', summary, changeId: change.id });
      if (job.kind === 'rule' && submission.change === 'merged') ruleMerged(context, suiteId, current.rules, next, now());
      return;
    }
  }

  /** After any change to rules.md: a consolidation once the rules pass `CONSOLIDATE_WORDS`, unless one is due already. */
  async function checkSize(suiteId: string): Promise<void> {
    const due = () => stateOf(suiteId).jobs.some((job) => job.kind === 'consolidate' && pending(job));
    try {
      if (closing || due()) return;
      const { folder } = await context.call('suites.get', { suiteId });
      const { rules } = parseRules(readText(join(folder, LEARNED_RULES_FILE)));
      if (rulesWords(rules) <= CONSOLIDATE_WORDS || stateOf(suiteId).tried.includes(hashRules(rules))) return;
      if (closing || due()) return;
      enqueue(suiteId, 'consolidate', 'size', null);
    } catch {
      // The suite is gone, or doesn't load: nothing to consolidate.
    }
  }

  function readAnswers(suiteId: string, runId: string): StepAnswer[] {
    try {
      const record = JSON.parse(readFileSync(join(runDir(dataDir, suiteId, runId), 'run.json'), 'utf8')) as { answers?: unknown };
      return z.array(StepAnswer).catch([]).parse(record.answers ?? []);
    } catch {
      return [];
    }
  }

  /**
   * Picks up the run's new words, once each. Synchronous, so a job is `queued` before anything else can start a run.
   * The card answers are read from the record on every run event. An event reads the run's open cards only when it is
   * built, after the events queued before it, so a card answered quickly may never show in one.
   */
  function capture(run: RunInfo): void {
    const state = stateOf(run.suiteId);
    for (const words of wordsInRun(run, readAnswers(run.suiteId, run.id))) {
      if (words.at < state.since || Object.hasOwn(state.seen, words.key)) continue;
      state.seen[words.key] = words.at;
      enqueue(run.suiteId, 'rule', words.source, words);
    }
  }

  const off = context.on((event) => {
    if (closing) return;
    try {
      if (event.name === 'runs.event' && event.payload.event.type === 'run') capture(event.payload.event.run);
      if (event.name === 'history.changed') void checkSize(event.payload.suiteId);
    } catch (error) {
      console.error(`[orchestrator] The learning loop couldn't read an event: ${(error as Error).message}`);
    }
  });

  return {
    async 'rules.list'({ suiteId }) {
      const { folder } = await context.call('suites.get', { suiteId });
      const { rules, notes } = parseRules(readText(join(folder, LEARNED_RULES_FILE)));
      const jobs = stateOf(suiteId).jobs;
      const ended = jobs.filter((job) => !pending(job)).slice(-ENDED_KEPT);
      return {
        suiteId,
        rules,
        notes,
        words: rulesWords(rules),
        consolidateAt: CONSOLIDATE_WORDS,
        jobs: [...jobs.filter(pending).reverse(), ...ended.reverse()].map((job) => ({ ...job })),
      };
    },
    async 'rules.learn'({ suiteId, text }, origin: CallOrigin = HOST_ORIGIN) {
      // Decision 6: your words only. A chat turn a dashboard's message started (or a dashboard) isn't you.
      if (origin.fromDashboard || origin.by === 'dashboard' || origin.by === 'schedule') throw new Error(NOT_YOUR_WORDS);
      const words = text.trim();
      if (!words) throw new Error('Say what the rule should be.');
      await context.call('suites.get', { suiteId });
      const where = { task: null, workflow: null, step: null, agent: null, verdict: null, from: origin.by === 'chat' ? 'the chat' : 'the app' };
      return enqueue(suiteId, 'rule', 'chat', { key: `chat/${now()}`, at: now(), source: 'chat', runId: null, text: words, context: where });
    },
    async 'rules.tidy'({ suiteId }) {
      const { folder } = await context.call('suites.get', { suiteId });
      const due = stateOf(suiteId).jobs.find((job) => job.kind === 'consolidate' && pending(job));
      if (due) return { ...due };
      if (parseRules(readText(join(folder, LEARNED_RULES_FILE))).rules.length === 0) throw new Error('There are no rules to tidy yet.');
      return enqueue(suiteId, 'consolidate', 'tidy', null);
    },
    async closeAll() {
      closing = true;
      off();
      for (const controller of aborts.values()) controller.abort();
      for (const state of states.values()) {
        for (const job of state.jobs.filter((item) => item.status === 'queued')) {
          Object.assign(job, { status: 'failed', error: APP_CLOSED, endedAt: now() });
          changed(job);
        }
      }
      await Promise.allSettled(active.values());
    },
  };
}
