import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { appendBatch, appendLog, readCollectionFiles, runLogFiles } from '@halfdesk/host';
import {
  changeBatch,
  changeLine,
  editsLogPath,
  foldLogs,
  historyOf,
  OUTCOMES_COLLECTION,
  queryRows,
  recordsInText,
  runLogPath,
  type ChangeBatch,
  type CollectionSpec,
  type LogFile,
  type RecordChange,
  type RecordWrite,
} from '@halfdesk/suite';
import type { CollectionInfo, InputField, RecordAuthor, RecordFields, RecordProblem, RecordRow } from '@halfdesk/types';

/**
 * Records on the scratch copy, as the app's records service keeps them (`apps/orchestrator/src/records`): a
 * collection's rows are the fold of its logs; changes in a run go to that run's log, others to the day's edits log.
 * Every change tells the frame (`records`).
 */

export interface RunRef {
  id: string;
  number: number;
}

/** The reserved `outcomes` collection (M6), as the app declares it: the outcome fields, all optional, and two meta fields. */
export function outcomesSpec(outcomes: readonly InputField[]): CollectionSpec {
  const meta = (id: string, title: string): InputField => ({ id, type: 'text', title, description: null, required: false, default: null, options: [] });
  return {
    name: OUTCOMES_COLLECTION,
    title: 'Outcomes',
    key: null,
    fields: [...outcomes.map((field) => ({ ...field, required: false, default: null })), meta('_workflow', 'Workflow'), meta('_record', 'Data row')],
  };
}

export const OUTCOMES_READ_ONLY = 'Outcomes are recorded on a run: use recordOutcome.';

interface Fold {
  signature: string;
  files: LogFile[];
  rows: RecordRow[];
  problems: RecordProblem[];
}

export interface DevRecords {
  collections(): CollectionInfo[];
  rows(collection: string): RecordRow[];
  list(params: { collection: string; where?: RecordFields; limit?: number; cursor?: string }): ReturnType<typeof queryRows>;
  get(collection: string, id: string): RecordRow;
  history(params: { collection: string; id?: string; field?: string; since?: number; limit?: number }): ReturnType<typeof historyOf>;
  write(collection: string, change: RecordWrite, by: RecordAuthor, run: RunRef | null, outcome?: boolean): Promise<RecordRow | null>;
  /** A script's changes: one write per log and one event per collection. What went in, and why the rest didn't. */
  apply(changes: RecordChange[], by: RecordAuthor, run: RunRef | null): Promise<Pick<ChangeBatch, 'applied' | 'skipped'>>;
  /** `HALFDESK_RECORDS_IN`, or null when the suite has no collections. */
  scriptInput(): { text: string; specs: CollectionSpec[] } | null;
  /** Removes a run's own logs (its undo); returns the collections they belonged to. */
  removeRunLogs(run: RunRef): string[];
}

const makeId = () => randomUUID().replaceAll('-', '').slice(0, 12);
const logPathFor = (run: RunRef | null) => (collection: string, at: number) => (run ? runLogPath(collection, run.number, run.id) : editsLogPath(collection, at));

export function createDevRecords({
  folder,
  specs,
  changed,
  now = Date.now,
}: {
  folder: string;
  /** The collections now, `outcomes` included when the suite records outcomes. Read for every call. */
  specs: () => CollectionSpec[];
  changed: (collection: string) => void;
  now?: () => number;
}): DevRecords {
  const folds = new Map<string, Fold>();
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };

  const specOf = (collection: string): CollectionSpec => {
    const spec = specs().find((candidate) => candidate.name === collection);
    if (!spec) throw new Error(`This suite has no collection "${collection}".`);
    return spec;
  };

  const read = (spec: CollectionSpec): Fold => {
    const found = readCollectionFiles(folder, spec);
    const signature = `${found.signature}#${JSON.stringify(spec.fields)}#${spec.key ?? ''}`;
    const cached = folds.get(spec.name);
    if (cached && cached.signature === signature) return cached;
    const fold = foldLogs(spec, found.files);
    const value: Fold = { signature, files: found.files, rows: fold.rows, problems: [...found.problems, ...fold.problems] };
    folds.set(spec.name, value);
    return value;
  };

  const write: DevRecords['write'] = (collection, change, by, run, outcome = false) => {
    if (collection === OUTCOMES_COLLECTION && !outcome) return Promise.reject(new Error(OUTCOMES_READ_ONLY));
    return serialized(async () => {
      const spec = specOf(collection);
      const at = now();
      const { id, line } = changeLine(spec, new Set(read(spec).rows.map((row) => row.id)), change, by, at, makeId);
      appendLog(folder, collection, logPathFor(run)(collection, at), line);
      changed(collection);
      return change.op === 'delete' ? null : (read(spec).rows.find((row) => row.id === id) ?? null);
    });
  };

  const apply: DevRecords['apply'] = (changes, by, run) =>
    serialized(async () => {
      const batch = changeBatch(changes, {
        specOf(collection) {
          if (collection === OUTCOMES_COLLECTION) throw new Error(OUTCOMES_READ_ONLY);
          return specOf(collection);
        },
        rowIds: (spec) => read(spec).rows.map((row) => row.id),
        logPath: logPathFor(run),
        by,
        at: now(),
        makeId,
      });
      const { applied, skipped } = appendBatch(folder, batch);
      for (const collection of new Set(applied.map((change) => change.collection))) changed(collection);
      return { applied, skipped };
    });

  return {
    collections: () =>
      specs().map((spec) => {
        const { rows } = read(spec);
        return { name: spec.name, title: spec.title, key: spec.key, fields: spec.fields, count: rows.length, updatedAt: rows.length > 0 ? Math.max(...rows.map((row) => row.updatedAt)) : null };
      }),
    rows: (collection) => read(specOf(collection)).rows,
    list: ({ collection, where, limit, cursor }) => queryRows(read(specOf(collection)).rows, { where, limit, cursor }),
    get(collection, id) {
      const row = read(specOf(collection)).rows.find((candidate) => candidate.id === id);
      if (!row) throw new Error(`There is no row "${id}" in ${collection}.`);
      return row;
    },
    history: ({ collection, id, field, since, limit }) => {
      const spec = specOf(collection);
      return historyOf(spec, read(spec).files, { id, field, since, limit });
    },
    write,
    apply,
    scriptInput() {
      const all = specs();
      if (all.length === 0) return null;
      return { text: recordsInText(all.map((spec) => ({ name: spec.name, rows: read(spec).rows }))), specs: all };
    },
    removeRunLogs(run) {
      const paths = runLogFiles(folder, run.number, run.id);
      for (const path of paths) rmSync(join(folder, ...path.split('/')), { force: true });
      const collections = [...new Set(paths.map((path) => path.split('/')[1] as string))];
      for (const collection of collections) changed(collection);
      return collections;
    },
  };
}
