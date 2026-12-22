import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Schedule, ScheduleEvent } from '@halfdesk/types';
import { z } from 'zod';
import { writeJsonAtomic } from '../runs/files';

/**
 * Schedules on disk (M6), in app data, never the suite folder (a dashboard may write there, and a schedule can carry
 * your pre-approval): `<data>/suites/<id>/schedules.json`, and the app-wide pause in `<data>/schedules.json`.
 * Reads go to disk every time, so a proposal an agent's tool wrote is seen at once; writes are synchronous, so a
 * read-change-write never interleaves.
 *
 * A damaged file is never written over without a copy: `schedules.invalid-<time>.json` beside it, as `suites.json` does.
 * The schedules that can be read stay, and `damagedCopies` lists the copies until the user has seen them.
 */

/** What's kept besides the API's fields: `nextFireAt` is worked out on reading. */
export const StoredSchedule = Schedule.omit({ nextFireAt: true }).extend({
  /** The target's hash when you switched Skip approval on (`scheduleTargetHash`); null when it's off. */
  approvedHash: z.string().nullable(),
  /** Fires are counted from here (or the last fire): set when the schedule is made, switched on, accepted, changed or unpaused. */
  armedAt: z.number(),
});
export type StoredSchedule = z.infer<typeof StoredSchedule>;

const SuiteFile = z.object({ version: z.literal(1), schedules: z.array(StoredSchedule) });
/** A suite's file with its entries still to check, one by one. */
const SuiteEntries = SuiteFile.extend({ schedules: z.array(z.unknown()) });
const PausedFile = z.object({ version: z.literal(1), paused: z.boolean() });

const EVENTS_KEPT = 50;

const suiteFile = (dataDir: string, suiteId: string) => join(dataDir, 'suites', suiteId, 'schedules.json');
const pausedFile = (dataDir: string) => join(dataDir, 'schedules.json');

/** The text as JSON (an editor may have put a BOM in front), or undefined when it isn't. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

/** Keeps a damaged file's text beside it before the file is written again. */
function keepCopy(file: string, text: string): void {
  const copy = join(dirname(file), `schedules.invalid-${Date.now()}.json`);
  writeFileSync(copy, text, { encoding: 'utf8', flag: 'wx' });
  console.error(`[orchestrator] ${file} was damaged; kept it as ${copy}.`);
}

/** The entries of a suite's file, each a schedule or null when it can't be read; null when the file as a whole can't. */
function entriesOf(text: string): Array<StoredSchedule | null> | null {
  const file = SuiteEntries.safeParse(parseJson(text));
  return file.success ? file.data.schedules.map((entry) => StoredSchedule.safeParse(entry).data ?? null) : null;
}

/** The suite's schedules, the damaged ones left out after a copy of the file is kept. Throws when it can't be read now. */
function load(dataDir: string, suiteId: string): StoredSchedule[] {
  const file = suiteFile(dataDir, suiteId);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const entries = entriesOf(text);
  const schedules = (entries ?? []).filter((entry) => entry !== null);
  if (entries?.length === schedules.length) return schedules;
  keepCopy(file, text);
  save(dataDir, suiteId, schedules);
  return schedules;
}

const save = (dataDir: string, suiteId: string, schedules: StoredSchedule[]) =>
  writeJsonAtomic(suiteFile(dataDir, suiteId), { version: 1, schedules } satisfies z.infer<typeof SuiteFile>);

export function readSchedules(dataDir: string, suiteId: string): StoredSchedule[] {
  try {
    return load(dataDir, suiteId);
  } catch (error) {
    // In use by another program, say: nothing is changed, and the next read tries again.
    console.error(`[orchestrator] Couldn't read the schedules of ${suiteId}: ${(error as Error).message}`);
    return [];
  }
}

/** Changes one suite's schedules; returns them as saved. Throws, with nothing written, when they can't be read. */
export function updateSchedules(dataDir: string, suiteId: string, change: (schedules: StoredSchedule[]) => StoredSchedule[]): StoredSchedule[] {
  const next = change(load(dataDir, suiteId));
  save(dataDir, suiteId, next);
  return next;
}

/** Changes one schedule; returns it as saved, or throws when it's gone. */
export function updateSchedule(dataDir: string, found: StoredSchedule, change: (schedule: StoredSchedule) => StoredSchedule): StoredSchedule {
  let saved: StoredSchedule | null = null;
  updateSchedules(dataDir, found.suiteId, (list) =>
    list.map((item) => {
      if (item.id !== found.id) return item;
      saved = change(item);
      return saved;
    }),
  );
  if (!saved) throw new Error('That schedule is no longer in the app.');
  return saved;
}

/** Adds an event, keeping the latest 50. */
export const withEvent = (schedule: StoredSchedule, event: ScheduleEvent): StoredSchedule => ({
  ...schedule,
  events: [...schedule.events, event].slice(-EVENTS_KEPT),
});

/** The suites that have a schedules file. */
export function scheduleSuites(dataDir: string): string[] {
  const dir = join(dataDir, 'suites');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(suiteFile(dataDir, entry.name)))
    .map((entry) => entry.name);
}

export function findSchedule(dataDir: string, scheduleId: string): StoredSchedule {
  for (const suiteId of scheduleSuites(dataDir)) {
    const found = readSchedules(dataDir, suiteId).find((item) => item.id === scheduleId);
    if (found) return found;
  }
  throw new Error('That schedule is no longer in the app.');
}

export const allScheduleIds = (dataDir: string) => new Set(scheduleSuites(dataDir).flatMap((suiteId) => readSchedules(dataDir, suiteId).map((item) => item.id)));

/** Whether every schedule is paused. When the file can't say, they are: nothing you paused starts by itself. */
export function readPaused(dataDir: string): boolean {
  const file = pausedFile(dataDir);
  if (!existsSync(file)) return false;
  try {
    const text = readFileSync(file, 'utf8');
    const read = PausedFile.safeParse(parseJson(text));
    if (read.success) return read.data.paused;
    keepCopy(file, text);
    writePaused(dataDir, true);
  } catch (error) {
    console.error(`[orchestrator] Couldn't read ${file}: ${(error as Error).message}`);
  }
  return true;
}
export const writePaused = (dataDir: string, paused: boolean) => writeJsonAtomic(pausedFile(dataDir), { version: 1, paused } satisfies z.infer<typeof PausedFile>);

/** A copy of a damaged file the user hasn't seen yet. */
export interface DamagedCopy {
  id: string;
  /** Null: the app-wide pause. */
  suiteId: string | null;
  path: string;
  /** The schedules that couldn't be read, by title (null when that can't be read either); null: none of them could. */
  lost: Array<string | null> | null;
}

const COPY = /^schedules\.(invalid-\d+)\.json$/;
const Titled = z.object({ title: z.string().min(1) });

function copiesIn(dir: string, suiteId: string | null): DamagedCopy[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const stamp = COPY.exec(name)?.[1];
      if (!stamp) return [];
      const path = join(dir, name);
      const text = readFileSync(path, 'utf8');
      const raw = SuiteEntries.safeParse(parseJson(text)).data?.schedules;
      const lost = raw && entriesOf(text)!.flatMap((entry, i) => (entry ? [] : [Titled.safeParse(raw[i]).data?.title.slice(0, 200) ?? null]));
      return [{ id: `${suiteId ?? 'app'}.${stamp}`, suiteId, path, lost: lost ?? null }];
    });
}

/** The copies of these suites' damaged files, and of the app-wide pause file, that the user hasn't seen. */
export const damagedCopies = (dataDir: string, suiteIds: Iterable<string>): DamagedCopy[] => [
  ...copiesIn(dataDir, null),
  ...[...suiteIds].flatMap((suiteId) => copiesIn(join(dataDir, 'suites', suiteId), suiteId)),
];

/** Marks a copy as seen. The copy stays, as `schedules.invalid-<time>.seen.json`. */
export const markSeen = (copy: DamagedCopy): void => renameSync(copy.path, copy.path.replace(/\.json$/, '.seen.json'));
