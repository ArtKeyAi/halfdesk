import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AgentId,
  ChangeAuthor,
  ChangedPath,
  ChangeKind,
  ShortId,
  Tier,
  Usage,
  type FileDiff,
  type SuiteChange,
} from '@halfdesk/types';
import { LEARNED_RULES_FILE, parseRules, printRules, ruleKey } from '@halfdesk/suite';
import { z } from 'zod';
import type { Emit } from '../handlers';
import { UndoConflictError, type Checkpoints } from '../suites/checkpoints';
import { shortId } from '../suites/store';
import { writeJsonAtomic } from '../runs/files';
import { contextScopesOf, undoContext } from '../user-context/undo';

/**
 * A suite's version history (M5 "Change records", M6 "Change records and version history"): every edit the app
 * makes to the folder, each one commit of just its files (`Checkpoints.commitPaths`), whoever made it. Kept in
 * `<data>/suites/<id>/changes.json`, oldest first. Any change not undone can be undone: its commit is reverted,
 * and a clash with later edits is refused with the folder unchanged.
 */

/** Each kind's name, for commit messages. A `Record`, so a new kind can't be left out. */
export const CHANGE_KINDS: Record<ChangeKind, { title: string }> = {
  create: { title: 'Create' },
  dashboard: { title: 'Dashboard change' },
  parameters: { title: 'Parameters' },
  rule: { title: 'Learned rule' },
  consolidate: { title: 'Tidied rules' },
  rules: { title: 'Rules edit' },
  edit: { title: 'Edit' },
  chat: { title: 'Chat edit' },
  dashboardFiles: { title: 'Dashboard edits' },
  suggestion: { title: 'Suggested update' },
  retire: { title: 'Removed the old dashboard' },
  context: { title: 'Context' },
};

export const ChangeRecord = z.object({
  id: ShortId,
  kind: ChangeKind,
  /** M6. Absent in older records. */
  by: ChangeAuthor.optional(),
  summary: z.string(),
  request: z.string().nullable(),
  files: z.array(ChangedPath),
  at: z.number(),
  agentId: AgentId.nullable(),
  tier: Tier.nullable(),
  /** M6b: the model's name, for changes an agent made. Absent in older records. */
  modelLabel: z.string().nullable().optional(),
  /** The model's id, which names its provider on the model providers' engine ("ollama/qwen3:8b"). Absent in older records. */
  model: z.string().nullable().optional(),
  usage: Usage.nullable(),
  /** The change's commit in the checkpoint history. */
  commit: z.string(),
  undone: z.boolean(),
  /** The commit that reverted it. */
  undoCommit: z.string().nullable(),
});
export type ChangeRecord = z.infer<typeof ChangeRecord>;

const ChangesFile = z.object({ version: z.literal(1), changes: z.array(ChangeRecord) });

/** What a service passes once it has committed a change. `files` defaults to what the commit changed. */
export interface NewChange {
  kind: ChangeKind;
  by: ChangeAuthor;
  summary: string;
  request: string | null;
  commit: string;
  files?: ChangedPath[];
  /** The agent, tier, model and usage of the job that made it, when one did. */
  agentId?: AgentId | null;
  tier?: Tier | null;
  modelLabel?: string | null;
  /** The model's id: on the model providers' engine it names the provider the job ran on. */
  model?: string | null;
  usage?: Usage | null;
}

/** What recording and undoing need: where the history lives, and the app's events (`history.changed`). */
export interface ChangeDeps {
  dataDir: string;
  emit?: Emit;
  now?: () => number;
}

export const changesFile = (dataDir: string, suiteId: string) => join(dataDir, 'suites', suiteId, 'changes.json');

export function readChanges(dataDir: string, suiteId: string): ChangeRecord[] {
  const file = changesFile(dataDir, suiteId);
  if (!existsSync(file)) return [];
  try {
    return ChangesFile.parse(JSON.parse(readFileSync(file, 'utf8'))).changes;
  } catch (error) {
    // Kept aside, not deleted: the commits it names are still in the history.
    const aside = `${file.slice(0, -'.json'.length)}.invalid-${Date.now()}.json`;
    renameSync(file, aside);
    console.error(`[orchestrator] ${file} was invalid (${(error as Error).message.split('\n')[0]}); kept it as ${aside}.`);
    return [];
  }
}

function saveChanges(dataDir: string, suiteId: string, changes: ChangeRecord[]): void {
  writeJsonAtomic(changesFile(dataDir, suiteId), { version: 1, changes } satisfies z.infer<typeof ChangesFile>);
}

// One write at a time per history file, whichever service writes it, so a record and an undo never race for it.
const queues = new Map<string, Promise<unknown>>();
function serialized<T>(file: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(file) ?? Promise.resolve()).then(task);
  queues.set(file, run.catch(() => undefined));
  return run;
}

function view({ commit: _commit, undoCommit: _undoCommit, ...change }: ChangeRecord): SuiteChange {
  return { ...change, canUndo: !change.undone };
}

/** Newest first, as the API shows them. Every change not undone can be undone. */
export function changeViews(changes: ChangeRecord[]): SuiteChange[] {
  return changes.map(view).reverse();
}

export function listChanges(dataDir: string, suiteId: string): SuiteChange[] {
  return changeViews(readChanges(dataDir, suiteId));
}

/** Records a change the caller has committed, and tells the app (`history.changed`). */
export function recordChange(deps: ChangeDeps, suiteId: string, change: NewChange, checkpoints: Checkpoints): Promise<SuiteChange> {
  const { dataDir, emit, now = Date.now } = deps;
  return serialized(changesFile(dataDir, suiteId), async () => {
    const files = change.files ?? (await checkpoints.changedFiles(`${change.commit}~1`, change.commit));
    const changes = readChanges(dataDir, suiteId);
    const record = ChangeRecord.parse({
      id: shortId((id) => changes.some((item) => item.id === id)),
      kind: change.kind,
      by: change.by,
      summary: change.summary,
      request: change.request,
      files,
      at: now(),
      agentId: change.agentId ?? null,
      tier: change.tier ?? null,
      ...(change.modelLabel ? { modelLabel: change.modelLabel } : {}),
      ...(change.model ? { model: change.model } : {}),
      usage: change.usage ?? null,
      commit: change.commit,
      undone: false,
      undoCommit: null,
    });
    saveChanges(dataDir, suiteId, [...changes, record]);
    emit?.({ name: 'history.changed', payload: { suiteId } });
    return view(record);
  });
}

/**
 * Reverts a change (by id; without one, the latest not undone) with a commit of just the revert. Later changes stay.
 * A clash with a later edit, committed or not, throws `UndoConflictError` with the folder unchanged.
 */
export function undoChange(
  deps: ChangeDeps,
  suiteId: string,
  checkpoints: Checkpoints,
  changeId?: string,
  folder?: string,
): Promise<SuiteChange> {
  const { dataDir, emit } = deps;
  return serialized(changesFile(dataDir, suiteId), async () => {
    const changes = readChanges(dataDir, suiteId);
    const change = changeId ? changes.find((item) => item.id === changeId) : changes.findLast((item) => !item.undone);
    if (!change) throw new Error(changeId ? `There is no change ${changeId} in this suite's history.` : 'There is no change to undo.');
    if (change.undone) throw new Error(`"${change.summary}" is undone already.`);
    let undoCommit: string | null;
    try {
      // A learned rule is undone by taking just that rule back out (and putting back what it merged away), so an
      // older rule undoes cleanly even though every later rule rewrote rules.md. A context change (M6c) likewise, item
      // by item, since every one rewrites items.json.
      const own =
        !folder ? undefined
        : change.kind === 'rule' ? await undoRule(change, checkpoints, folder)
        : change.kind === 'context' ? await undoContext(change, checkpoints, folder)
        : undefined;
      undoCommit =
        own !== undefined
          ? own
          : await checkpoints.undoChange(change.commit, `Undo ${CHANGE_KINDS[change.kind].title.toLowerCase()}: ${change.summary}`);
    } catch (error) {
      if (error instanceof UndoConflictError) {
        error.message = `Can't undo "${change.summary}": ${error.files.join(', ') || 'some files'} changed since, in ways that clash with it. Nothing was changed.`;
      }
      throw error;
    }
    Object.assign(change, { undone: true, undoCommit });
    saveChanges(dataDir, suiteId, changes);
    emit?.({ name: 'history.changed', payload: { suiteId } });
    for (const scope of contextScopesOf(suiteId, change.files.map((file) => file.path))) emit?.({ name: 'context.changed', payload: { scope } });
    return view(change);
  });
}

/**
 * Undoes one learned rule (M6): the rules it added come out of `rules.md` as it is now, and the rules it merged or
 * replaced come back, unless they're already there. Committed alone. Undefined when the change isn't a plain
 * `rules.md` edit, so the caller falls back to reverting the commit.
 */
async function undoRule(change: ChangeRecord, checkpoints: Checkpoints, folder: string): Promise<string | null | undefined> {
  if (change.files.length !== 1 || change.files[0]!.path !== LEARNED_RULES_FILE) return undefined;
  const read = async (commit: string) => (await checkpoints.blob(commit, LEARNED_RULES_FILE).catch(() => Buffer.from(''))).toString('utf8');
  const before = parseRules(await read(`${change.commit}~1`)).rules;
  const after = parseRules(await read(change.commit)).rules;
  const keys = (rules: string[]) => new Set(rules.map(ruleKey));
  const [beforeKeys, afterKeys] = [keys(before), keys(after)];
  const file = join(folder, LEARNED_RULES_FILE);
  const now = parseRules(existsSync(file) ? readFileSync(file, 'utf8') : '');
  const kept = now.rules.filter((rule) => beforeKeys.has(ruleKey(rule)) || !afterKeys.has(ruleKey(rule)));
  const keptKeys = keys(kept);
  const restored = before.filter((rule) => !afterKeys.has(ruleKey(rule)) && !keptKeys.has(ruleKey(rule)));
  writeFileSync(file, printRules({ rules: [...kept, ...restored], notes: now.notes }));
  return checkpoints.commitPaths([LEARNED_RULES_FILE], `Undo new rule: ${change.summary}`);
}

/** Each side of a file diff is cut here. */
export const DIFF_CAP_BYTES = 200 * 1024;
/** A NUL byte in this many first bytes marks a file as binary (as git does). */
const BINARY_SNIFF_BYTES = 8 * 1024;

const isBinary = (bytes: Buffer) => bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0);

/** A file's diff from its bytes before and after (null where it didn't exist). */
export function fileDiff(path: string, change: FileDiff['change'], before: Buffer | null, after: Buffer | null): FileDiff {
  const sides = [before, after].filter((side): side is Buffer => side !== null);
  if (sides.some(isBinary)) return { path, change, before: null, after: null, binary: true, truncated: false };
  const text = (side: Buffer | null) => (side === null ? null : side.subarray(0, DIFF_CAP_BYTES).toString('utf8'));
  return { path, change, before: text(before), after: text(after), binary: false, truncated: sides.some((side) => side.length > DIFF_CAP_BYTES) };
}

/** Each file a change touched, before and after, read from its commit and the one before. */
export async function changeDiff(dataDir: string, suiteId: string, changeId: string, checkpoints: Checkpoints): Promise<FileDiff[]> {
  const change = readChanges(dataDir, suiteId).find((item) => item.id === changeId);
  if (!change) throw new Error(`There is no change ${changeId} in this suite's history.`);
  const parent = `${change.commit}~1`;
  // From the commit itself: what a record lists can include paths the commit left out (links, unchanged files).
  const files = await checkpoints.changedFiles(parent, change.commit);
  return Promise.all(
    files.map(async ({ path, change: kind }) =>
      fileDiff(
        path,
        kind,
        kind === 'added' ? null : await checkpoints.blob(parent, path),
        kind === 'deleted' ? null : await checkpoints.blob(change.commit, path),
      ),
    ),
  );
}
