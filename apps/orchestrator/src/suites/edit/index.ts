import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathProblem } from '@halfdesk/dashboard/check';
import { applyOps, loadSuite, MANIFEST_FILE, pathsToRead, type TaskSource } from '@halfdesk/suite';
import type { EditOp, EditResult, PendingReview, Schedule } from '@halfdesk/types';
import { changeDiff } from '../../changes';
import type { CallOrigin, ServiceContext } from '../../context';
import { fileBytes } from '../../dashboards/edits/staging';
import type { HandlerGroup } from '../../handlers';
import { openCheckpoints } from '../checkpoints';
import { pinSafety } from '../safety';
import { applyWrites, checkWrites, confirmList, EDIT_JOB_BUSY, editJobRunning, oneAtATime, safetyNote } from './apply';
import { suiteDefinition } from './definition';
import { agentDetail, editableFiles, readEditableFile } from './files';
import { createReview, decideReview, findReview, listReviews, reviewDiff, reviewFiles } from './reviews';

/**
 * Editing without the chat, and chat reviews (M6 task 5). `suites.edit` applies typed ops (`@halfdesk/suite`'s
 * `applyOps`) to a staged copy that must load, then by who asked:
 * - the app: saved as one change you can undo; a change to safety settings or to a pre-approved schedule's target first
 *   returns `needsConfirm`, and the confirmed save re-pins the safety settings (the app's click is D10's confirm);
 * - the chat: never applied, parked as a review for Keep or Discard (Keep never re-pins);
 * - a dashboard: refused.
 */
export type EditingMethods =
  | 'suites.edit'
  | 'suites.files'
  | 'suites.readFile'
  | 'suites.agent'
  | 'suites.definition'
  | 'suites.changeDiff'
  | 'suites.reviews'
  | 'suites.reviewDiff'
  | 'suites.review';

const SUMMARY_LIMIT = 300;
const summaryOf = (lines: string[]) => {
  const text = lines.join('; ');
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT - 1)}…` : text;
};

const NOTHING = { status: 'refused', problems: [{ file: '.', line: null, message: 'This edit changes nothing.' }] } as const satisfies EditResult;

/** A review that deletes files: another agent can't keep it (2026-12-10). */
export const KEEP_DELETES_IN_HALFDESK = 'This change deletes files, so it waits for your Keep in Halfdesk.';

export function createEditingService(context: ServiceContext): HandlerGroup<EditingMethods> & { closeAll(): Promise<void> } {
  const { dataDir } = context;
  // Staged copies left by an orchestrator that stopped mid-edit. Edits wait for this.
  const cleared = rm(join(dataDir, 'staging'), { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  const detail = (suiteId: string) => context.call('suites.get', { suiteId });
  const collectionsOf = (declares: { collections?: Array<{ name: string }> }) => (declares.collections ?? []).map((collection) => collection.name);

  /** The app reads the suite again (and dashboards in use rebuild) after an applied write. */
  function emitSuites(): void {
    context
      .call('suites.list', {})
      .then((suites) => context.emit({ name: 'suites.changed', payload: suites }))
      .catch((error: unknown) => console.error(`[orchestrator] Couldn't list the suites: ${(error as Error).message}`));
  }

  /** Schedules whose Skip approval is on and in force. The schedules service may not be there yet: then none. */
  async function preApproved(suiteId: string): Promise<Schedule[]> {
    try {
      return (await context.call('schedules.list', { suiteId })).filter((schedule) => schedule.preApproved && !schedule.preApprovalPaused);
    } catch {
      return [];
    }
  }

  /** `workflow.fromTask`'s runs: tasks of this suite only. */
  async function tasksOf(suiteId: string, ops: EditOp[]): Promise<Map<string, TaskSource>> {
    const tasks = new Map<string, TaskSource>();
    for (const op of ops) {
      if (op.op !== 'workflow.fromTask') continue;
      const run = await context.call('runs.get', { runId: op.runId }).catch(() => null);
      if (run?.suiteId !== suiteId || !run.task) continue;
      const { title, instruction, agents, tier, maxTurns } = run.task;
      tasks.set(op.runId, { title, instruction, agents, tier, maxTurns, inputs: run.inputs });
    }
    return tasks;
  }

  async function edit(
    { suiteId, ops, confirmSafety, summary }: { suiteId: string; ops: EditOp[]; confirmSafety?: boolean; summary?: string },
    origin?: CallOrigin,
  ): Promise<EditResult> {
    if (origin && origin.by !== 'host' && origin.by !== 'chat' && origin.by !== 'agent') throw new Error("A dashboard can't edit the suite. Use the editor, or ask in the chat.");
    // Another agent's edit is parked for Keep or Discard, like the chat's.
    const fromChat = origin?.by === 'chat' || origin?.by === 'agent';
    const suite = await detail(suiteId);
    const folder = suite.folder;
    const tasks = await tasksOf(suiteId, ops);
    await cleared;
    return oneAtATime(suiteId, async () => {
      if (!fromChat && editJobRunning(dataDir, suiteId)) throw new Error(EDIT_JOB_BUSY);
      const text = (path: string) => fileBytes(folder, path)?.toString('utf8') ?? null;
      const manifestText = text(MANIFEST_FILE);
      const outcome = applyOps(
        { manifestText, files: new Map(pathsToRead(ops).map((path) => [path, text(path)])), tasks },
        ops,
        { pathProblem: (path) => pathProblem(path, 'write') },
      );
      if (!outcome.ok) return { status: 'refused', problems: outcome.problems };
      const writes = new Map<string, Buffer | null>();
      if (outcome.manifestText !== manifestText) writes.set(MANIFEST_FILE, outcome.manifestText === null ? null : Buffer.from(outcome.manifestText, 'utf8'));
      for (const [path, written] of outcome.writes) writes.set(path, written === null ? null : Buffer.from(written, 'utf8'));
      // A renamed file moves byte for byte: its text was read as UTF-8, which would rewrite a binary or Latin-1 file.
      for (const op of ops) {
        if (op.op !== 'file.rename') continue;
        const [from, to] = [op.from, op.to].map((path) => path.replaceAll('\\', '/')) as [string, string];
        const bytes = fileBytes(folder, from);
        if (bytes && outcome.writes.get(to) === bytes.toString('utf8')) writes.set(to, bytes);
      }
      const checked = await checkWrites(dataDir, suiteId, folder, writes, fromChat ? [] : await preApproved(suiteId), true);
      if (checked.problems.length > 0) return { status: 'refused', problems: checked.problems };
      if (checked.files.length === 0) return NOTHING;
      const said = summary?.trim() || summaryOf(outcome.lines);

      if (fromChat) {
        return { status: 'review', review: createReview(context, { suiteId, source: 'edit', summary: said, safety: checked.safety, files: checked.files }) };
      }
      // An edit that only puts the settings back as pinned has nothing to confirm.
      const toConfirm = confirmList(dataDir, suiteId, checked);
      if ((toConfirm.length > 0 || checked.schedules.length > 0) && !confirmSafety) {
        return { status: 'needsConfirm', safety: toConfirm, schedules: checked.schedules };
      }
      const kind = ops.every((op) => op.op === 'rules.set') ? 'rules' : 'edit';
      const change = await applyWrites(context, suiteId, folder, checked.files, { kind, by: 'you', summary: said });
      if (!change) return NOTHING;
      // The app's save confirm is the user's click on the new settings (D10). Only this edit's own change re-pins.
      if (confirmSafety && checked.safety.length > 0) {
        const loaded = await loadSuite(folder);
        if (loaded.ok) await pinSafety(dataDir, suiteId, loaded.suite);
      }
      emitSuites();
      return { status: 'applied', change };
    });
  }

  async function review({ reviewId, keep }: { reviewId: string; keep: boolean }, origin?: CallOrigin): Promise<PendingReview> {
    if (origin && origin.by !== 'host' && origin.by !== 'chat' && origin.by !== 'agent') throw new Error("A dashboard can't keep or discard a chat edit.");
    const found = findReview(dataDir, reviewId);
    if (!found) throw new Error(`There is no review ${reviewId}.`);
    const { suiteId } = found;
    await cleared;
    return oneAtATime(suiteId, async () => {
      const current = findReview(dataDir, reviewId)!;
      if (current.state !== 'pending') throw new Error(`This edit was ${current.state} already.`);
      if (!keep) return decideReview(context, current, 'discarded', null);
      if (editJobRunning(dataDir, suiteId)) throw new Error(EDIT_JOB_BUSY);
      const { folder } = await detail(suiteId);
      const files = reviewFiles(dataDir, current);
      // Another agent keeps what it changed, but a review that deletes a file waits for your Keep in Halfdesk.
      if (origin?.by === 'agent' && files.some((file) => file.after === null)) throw new Error(KEEP_DELETES_IN_HALFDESK);
      const moved = files.filter((file) => {
        const now = fileBytes(folder, file.path);
        return now === null ? file.before !== null : file.before === null || !now.equals(file.before);
      });
      if (moved.length > 0) {
        throw new Error(`${moved.map((file) => file.path).join(', ')} changed since this edit was made, so it can't be kept as it is. Discard it, and ask for it again.`);
      }
      const checked = await checkWrites(dataDir, suiteId, folder, new Map(files.map((file) => [file.path, file.after])));
      if (checked.problems.length > 0) {
        const lines = checked.problems.map((problem) => `${problem.file}${problem.line ? `:${problem.line}` : ''}: ${problem.message}`);
        throw new Error(`With this edit the suite doesn't load, so nothing was kept: ${lines.join(' ')}`);
      }
      // Never re-pins: a safety change still waits for "Safety settings changed" in the app.
      const change = await applyWrites(context, suiteId, folder, checked.files, { kind: 'chat', by: origin?.by === 'agent' ? 'agent' : 'chat', summary: `${current.summary}${safetyNote(checked.safety)}` });
      emitSuites();
      return decideReview(context, current, 'kept', change?.id ?? null);
    });
  }

  return {
    'suites.edit': edit,
    async 'suites.files'({ suiteId }) {
      const suite = await detail(suiteId);
      return editableFiles(suite.folder, collectionsOf(suite.declares));
    },
    async 'suites.readFile'({ suiteId, path }) {
      const suite = await detail(suiteId);
      return readEditableFile(suite.folder, path, collectionsOf(suite.declares));
    },
    async 'suites.agent'({ suiteId, name }) {
      return agentDetail((await detail(suiteId)).folder, name);
    },
    async 'suites.definition'({ suiteId }) {
      return suiteDefinition((await detail(suiteId)).folder);
    },
    async 'suites.changeDiff'({ suiteId, changeId }) {
      const { folder } = await detail(suiteId);
      return changeDiff(context.dataDir, suiteId, changeId, openCheckpoints({ dataDir: context.dataDir, suiteId, folder }));
    },
    async 'suites.reviews'({ suiteId }) {
      await detail(suiteId);
      return listReviews(dataDir, suiteId);
    },
    async 'suites.reviewDiff'({ reviewId }) {
      const found = findReview(dataDir, reviewId);
      if (!found) throw new Error(`There is no review ${reviewId}.`);
      return reviewDiff(dataDir, found);
    },
    'suites.review': review,
    closeAll: async () => {},
  };
}
