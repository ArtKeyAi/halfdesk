import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { resolvePath } from '@halfdesk/host';
import { loadSuite, RULES_FILE, safetyChanges, scheduleTargetHash, writeGenerated, type SafetySettings } from '@halfdesk/suite';
import type { AgentId, ChangeAuthor, ChangeKind, SuiteChange, SuiteProblem, SafetyChange, Schedule } from '@halfdesk/types';
import { CHANGE_KINDS, recordChange, type ChangeDeps } from '../../changes';
import { jobFile } from '../../dashboards/edits';
import { fileBytes, stageSuite, writeFiles } from '../../dashboards/edits/staging';
import { openCheckpoints } from '../checkpoints';
import { currentSafety, needLinks, readPinned } from '../safety';
import { shortId } from '../store';
import { noteAppWrite } from './app-writes';
import { changedFiles, type FileEdit } from './reviews';

/**
 * The one path every kept edit takes (M6): an editor save, a kept chat review (typed edit, change job or swept files).
 * The writes go to a staged copy in app data first, which must load; the safety settings and the targets of
 * pre-approved schedules are compared before and after. Then the files are written, committed alone, and recorded as
 * one change.
 */

export const EDIT_JOB_BUSY = 'An agent is editing this suite; wait or stop it.';

/** True while an edit job (Create, a dashboard change, parameters) works on the suite, as its `job.json` says. */
export function editJobRunning(dataDir: string, suiteId: string): boolean {
  try {
    return (JSON.parse(readFileSync(jobFile(dataDir, suiteId), 'utf8')) as { status?: unknown }).status === 'working';
  } catch {
    return false;
  }
}

// One edit at a time per suite (saves, Keep, the sweep), so two never interleave their stage and commit.
const queues = new Map<string, Promise<unknown>>();
export function oneAtATime<T>(suiteId: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(suiteId) ?? Promise.resolve()).then(task);
  queues.set(suiteId, run.catch(() => undefined));
  return run;
}

export interface Checked {
  /** The files that change, with their bytes now and after. */
  files: FileEdit[];
  /** Why the result doesn't load (file and line). Empty when it does. */
  problems: SuiteProblem[];
  /** The edit's own changes to the safety settings. */
  safety: SafetyChange[];
  /** The settings that would hold after it, to list against the pinned ones. */
  after: SafetySettings | null;
  /** Pre-approved schedules whose target it changes, by title. */
  schedules: string[];
}

const edited = (folder: string, path: string, after: Buffer | null): FileEdit => {
  const before = fileBytes(folder, path);
  return { path, change: before === null ? 'added' : after === null ? 'deleted' : 'modified', before, after };
};
const byPath = (a: FileEdit, b: FileEdit) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * Stages the folder in `<data>/staging/<id>/` (not `<data>/edits/`, which edit jobs clear at start-up), applies the
 * writes (null deletes) and loads the result. Before and after are measured on the same copy, so files the copy leaves
 * out (over 1 MB) can't look changed. A folder that doesn't load now is compared with its pinned settings instead.
 * `regenerate` (M6d, every typed edit): AGENTS.md's generated section is rewritten from the loaded result and joins the
 * writes when it changes, before the safety and schedule comparisons. A folder without AGENTS.md gets none, since that
 * file would give the suite a default workflow.
 */
export async function checkWrites(
  dataDir: string,
  suiteId: string,
  folder: string,
  writes: Map<string, Buffer | null>,
  schedules: Schedule[] = [],
  regenerate = false,
): Promise<Checked> {
  const files = changedFiles([...writes].map(([path, after]) => edited(folder, path, after))).sort(byPath);
  const dir = join(dataDir, 'staging', shortId());
  const stage = join(dir, 'suite');
  try {
    stageSuite(folder, stage);
    const loadedBefore = await loadSuite(stage);
    let before: SafetySettings | null = loadedBefore.ok ? await currentSafety(loadedBefore.suite, needLinks(dataDir, suiteId, loadedBefore.suite)) : null;
    if (!before) {
      try {
        before = readPinned(dataDir, suiteId)?.settings ?? null;
      } catch {
        before = null;
      }
    }
    const hashesBefore = schedules.map((schedule) =>
      loadedBefore.ok && before ? scheduleTargetHash(loadedBefore.suite, schedule.target, before) : null,
    );
    writeFiles(
      stage,
      files.map((file) => ({ path: file.path, data: file.after })),
    );
    let loaded = await loadSuite(stage);
    if (!loaded.ok) return { files, problems: loaded.problems, safety: [], after: null, schedules: [] };
    // An edit that changes nothing stays nothing, even when the section is stale.
    const sop = regenerate && files.length > 0 ? fileBytes(stage, RULES_FILE) : null;
    if (sop) {
      const text = sop.toString('utf8');
      const next = writeGenerated(text, loaded.suite);
      if (next !== text) {
        const data = Buffer.from(next, 'utf8');
        writeFiles(stage, [{ path: RULES_FILE, data }]);
        const others = files.filter((file) => file.path !== RULES_FILE);
        files.splice(0, files.length, ...changedFiles([...others, edited(folder, RULES_FILE, data)]).sort(byPath));
        loaded = await loadSuite(stage);
        if (!loaded.ok) return { files, problems: loaded.problems, safety: [], after: null, schedules: [] };
      }
    }
    const after = await currentSafety(loaded.suite, needLinks(dataDir, suiteId, loaded.suite));
    return {
      files,
      problems: [],
      safety: before ? safetyChanges(before, after) : [],
      after,
      schedules: schedules.filter((schedule, i) => scheduleTargetHash(loaded.suite, schedule.target, after) !== hashesBefore[i]).map((schedule) => schedule.title),
    };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}

/** Everything the pinned settings would change to on a confirm: what the save confirm lists. */
export function confirmList(dataDir: string, suiteId: string, checked: Checked): SafetyChange[] {
  if (checked.safety.length === 0 || !checked.after) return checked.safety;
  try {
    const pinned = readPinned(dataDir, suiteId)?.settings;
    return pinned ? safetyChanges(pinned, checked.after) : checked.safety;
  } catch {
    return checked.safety;
  }
}

export interface ChangeFields {
  kind: ChangeKind;
  by: ChangeAuthor;
  summary: string;
  request?: string | null;
  /** M6b: the agent and model that made it, when one did (an accepted suggestion). */
  agentId?: AgentId | null;
  modelLabel?: string | null;
  model?: string | null;
}

/**
 * Writes the files into the folder and records them as one change. Edits not yet in a checkpoint (yours by hand, a
 * run's) are committed first, so undoing this change keeps them. Every path is noted as the app's own write, so the
 * chat's sweep leaves it alone. Null when nothing needed committing.
 */
export async function applyWrites(deps: ChangeDeps, suiteId: string, folder: string, files: FileEdit[], fields: ChangeFields): Promise<SuiteChange | null> {
  // Every path is checked before the first write, so a refused one leaves the folder as it was.
  for (const file of files) resolvePath(folder, file.path, 'write');
  const checkpoints = openCheckpoints({ dataDir: deps.dataDir, suiteId, folder });
  await checkpoints.ensureRepo();
  const paths = files.map((file) => file.path);
  await checkpoints.commitPaths(
    files.filter((file) => file.change !== 'added').map((file) => file.path),
    'Changes before the edit',
  );
  noteAppWrite(suiteId, paths);
  writeFiles(
    folder,
    files.map((file) => ({ path: file.path, data: file.after })),
  );
  const commit = await checkpoints.commitPaths(paths, `${CHANGE_KINDS[fields.kind].title}: ${fields.summary}`);
  if (!commit) return null;
  return recordChange(
    deps,
    suiteId,
    {
      kind: fields.kind,
      by: fields.by,
      summary: fields.summary,
      request: fields.request ?? null,
      commit,
      files: files.map(({ path, change }) => ({ path, change })),
      agentId: fields.agentId ?? null,
      modelLabel: fields.modelLabel ?? null,
      model: fields.model ?? null,
    },
    checkpoints,
  );
}

/** A note for a change record whose safety changes wait for the app's "Safety settings changed" card. */
export function safetyNote(safety: SafetyChange[]): string {
  if (safety.length === 0) return '';
  return ` Waiting for your confirmation in the app: ${safety.map((item) => `${item.what}: ${item.before ?? 'none'} → ${item.after ?? 'none'}`).join('; ')}.`;
}
