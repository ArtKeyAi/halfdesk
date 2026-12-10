import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MANIFEST_FILE, SUITE_CONTEXT_DIR, RULES_FILE, LEARNED_RULES_FILE, PREFERENCES_FILE } from '@halfdesk/suite';
import type { PendingReview, SuiteChange } from '@halfdesk/types';
import type { ServiceContext } from '../../context';
import { STAGE_FILE_LIMIT, writeFiles } from '../../dashboards/edits/staging';
import { gitBlobId } from '../checkpoints';
import { appWritesSince } from './app-writes';
import { applyWrites, checkWrites, oneAtATime, type Checked } from './apply';
import { changedFiles, createReview, type FileEdit } from './reviews';

/**
 * The chat's after-turn sweep (M6 "Editing by chat", M9 "kept as a change"). The chat agent works in the suite folder,
 * so it can write the definition files directly. At the start of each suite-chat turn the chat takes a snapshot; after
 * the turn, the definition files the agent changed are kept and recorded as one "Chat edit" change the user can undo.
 * They go back as they were and wait in a review (Keep or Discard) instead when the suite asks before everything, when
 * the suite doesn't load with them, or when they touch safety (gates, keys, domains, MCP servers, hooks). The app's own
 * writes during the turn (noted in `app-writes.ts`) are left alone.
 *
 * The chat calls `snapshotTurn` when a turn starts, and `keepTurn` (or `sweepTurn` when the suite asks before
 * everything) when it ends.
 */

/** The files that define what a suite does: anything a run would use. Outputs and records aren't among them. */
const DEFINITION_FILES = [MANIFEST_FILE, RULES_FILE, LEARNED_RULES_FILE, PREFERENCES_FILE, '.mcp.json'];
// M6c: the suite's and its steps' context too, so the chat agent's own file writes there wait for Keep, like its tools' confirm cards.
const DEFINITION_DIRS = ['agents', 'skills', 'scripts', 'bin', 'dashboard', 'hooks', SUITE_CONTEXT_DIR];
const SKIPPED = new Set(['.git', 'node_modules', '.venv', '__pycache__']);

export interface TurnSnapshot {
  suiteId: string;
  folder: string;
  /** When the turn started: app writes from then on aren't swept. */
  at: number;
  /** Each definition file's blob id and bytes at the start. Files over 1 MB aren't kept, and aren't swept. */
  files: Map<string, { blob: string; data: Buffer }>;
}

/** The definition files now, by path (forward slashes). Links aren't followed; files over 1 MB are left out. */
function definitionFiles(folder: string): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  const add = (path: string) => {
    const full = join(folder, ...path.split('/'));
    const stats = lstatSync(full, { throwIfNoEntry: false });
    if (stats?.isFile() && stats.size <= STAGE_FILE_LIMIT) found.set(path, readFileSync(full));
  };
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(join(folder, ...dir.split('/')), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory() && !SKIPPED.has(entry.name.toLowerCase())) walk(path);
      else if (entry.isFile()) add(path);
    }
  };
  DEFINITION_FILES.forEach(add);
  DEFINITION_DIRS.forEach(walk);
  return found;
}

/** Records the definition files as a turn starts. */
export function snapshotTurn(suiteId: string, folder: string, now = Date.now()): TurnSnapshot {
  const files = new Map<string, { blob: string; data: Buffer }>();
  for (const [path, data] of definitionFiles(folder)) files.set(path, { blob: gitBlobId(data), data });
  return { suiteId, folder, at: now, files };
}

/** Files whose change waits for a review whatever the level: MCP servers and hooks run programs. */
const SAFETY_FILES = /^(\.mcp\.json$|hooks\/)/;

/** Whether the agent's edits can be kept at once: they load, and touch no safety setting. */
const keepable = (checked: Checked | null): checked is Checked =>
  checked !== null && checked.problems.length === 0 && checked.safety.length === 0 && !checked.files.some((file) => SAFETY_FILES.test(file.path));

export type Swept = { change: SuiteChange; files: string[] } | { review: PendingReview; files: string[] } | null;
type SweepDeps = Pick<ServiceContext, 'dataDir' | 'emit'>;

/**
 * After the turn: the definition files the agent changed since the snapshot (not those the app wrote meanwhile) are
 * kept as one "Chat edit" change when they load and touch no safety setting; otherwise they wait in a review, as
 * `sweepTurn` parks them. Null when the agent changed none.
 */
export const keepTurn = (context: SweepDeps, snapshot: TurnSnapshot): Promise<Swept> => settle(context, snapshot, true);

/**
 * After the turn: the definition files that changed since the snapshot, except those the app wrote meanwhile, go back
 * to their bytes at the start (files the agent created are deleted), and the agent's versions wait in a review with
 * source `sweep`. Null when the agent changed none.
 */
export const sweepTurn = (context: SweepDeps, snapshot: TurnSnapshot): Promise<PendingReview | null> =>
  settle(context, snapshot, false).then((swept) => (swept && 'review' in swept ? swept.review : null));

function settle(context: SweepDeps, snapshot: TurnSnapshot, keep: boolean): Promise<Swept> {
  const { suiteId, folder } = snapshot;
  return oneAtATime(suiteId, async () => {
    const now = definitionFiles(folder);
    const app = appWritesSince(suiteId, snapshot.at);
    const paths = [...new Set([...snapshot.files.keys(), ...now.keys()])].filter((path) => !app.has(path)).sort();
    const files: FileEdit[] = changedFiles(
      paths.map((path) => {
        const before = snapshot.files.get(path)?.data ?? null;
        const after = now.get(path) ?? null;
        return { path, change: before === null ? 'added' : after === null ? 'deleted' : 'modified', before, after };
      }),
    );
    if (files.length === 0) return null;
    const names = files.map((file) => file.path);
    // Put back first, so no run uses the agent's version even for the time the check takes. A kept change is written
    // again by `applyWrites`, which commits what's on disk first: the agent's bytes must not be there then.
    writeFiles(
      folder,
      files.map((file) => ({ path: file.path, data: file.before })),
    );
    const putBack = () =>
      writeFiles(
        folder,
        files.map((file) => ({ path: file.path, data: file.after })),
      );
    const checked = await checkWrites(
      context.dataDir,
      suiteId,
      folder,
      new Map(files.map((file) => [file.path, file.after])),
    ).catch((error: unknown) => {
      console.error(`[orchestrator] Couldn't check the chat agent's edits: ${(error as Error).message}`);
      return null;
    });
    const listed = `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
    if (keep && keepable(checked)) {
      try {
        const change = await applyWrites(context, suiteId, folder, checked.files, { kind: 'chat', by: 'chat', summary: `Changed ${listed}` });
        // Null: the files already matched the last checkpoint, so there's nothing to record.
        return change ? { change, files: names } : null;
      } catch (error) {
        // Nothing recorded: the agent's versions go back rather than being lost.
        putBack();
        throw error;
      }
    }
    const broken = checked && checked.problems.length > 0 ? " (as it is, the suite doesn't load)" : '';
    const summary = `The chat agent changed ${listed}${broken}`;
    try {
      return { review: createReview(context, { suiteId, source: 'sweep', summary, safety: checked?.safety ?? [], files }), files: names };
    } catch (error) {
      // Nothing parked: the agent's versions go back rather than being lost.
      putBack();
      throw error;
    }
  });
}
