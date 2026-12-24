import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { appendBatch, appendLog, readCollectionFiles, runLogFiles } from '@halfdesk/host';
import {
  changeBatch,
  changeLine,
  editedRows,
  editsLogPath,
  foldLogs,
  historyOf,
  loadSuite,
  MANIFEST_FILE,
  OUTCOMES_COLLECTION,
  queryRows,
  recordsInText,
  runLogPath,
  undoneRunLog,
  type CollectionSpec,
  type LogFile,
  type RecordChange,
  type RecordWrite,
} from '@halfdesk/suite';
import {
  CollectionName,
  InputValue,
  RecordId,
  type CollectionInfo,
  type InputField,
  type RecordAuthor,
  type RecordFields,
  type RecordProblem,
  type RecordRow,
} from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import type { CallOrigin, ServiceContext } from '../context';
import type { SuiteEntry } from '../suites/store';

/**
 * The records service (M5b D7): `records.*` over the pure records module. A collection's rows are the fold of its logs
 * in the suite folder. Changes inside a run go to that run's log (so undoing the run removes them), and changes
 * outside runs go to the day's edits log. Every change sends `records.changed` and a `records` frame event.
 */

/** The run a change belongs to: its log is `data/<collection>/run-<number>-<id>.jsonl`. */
export interface RunRef {
  id: string;
  number: number;
}

/** How many rows a tool returns by default: big tool results break agents (M3). */
const TOOL_ROWS = 50;

interface Fold {
  signature: string;
  files: LogFile[];
  rows: RecordRow[];
  problems: RecordProblem[];
}

/**
 * The reserved `outcomes` collection (M6): one row per run (the row id is the run id), whose fields are the
 * suite's `outcomes:`, every one optional, plus the run's workflow and data row. Those two start with `_`, which
 * no declared field can, so they never clash. Only `runs.outcome` writes it (`writeOutcome`), so the rows always
 * match the outcomes kept on the runs.
 */
export const OUTCOME_WORKFLOW = '_workflow';
export const OUTCOME_RECORD = '_record';

const metaField = (id: string, title: string, description: string): InputField => ({
  id,
  type: 'text',
  title,
  description,
  required: false,
  default: null,
  options: [],
});

export function outcomesSpec(outcomes: readonly InputField[]): CollectionSpec {
  return {
    name: OUTCOMES_COLLECTION,
    title: 'Outcomes',
    key: null,
    fields: [
      ...outcomes.map((field) => ({ ...field, required: false, default: null })),
      metaField(OUTCOME_WORKFLOW, 'Workflow', "The run's workflow."),
      metaField(OUTCOME_RECORD, 'Data row', 'The data row the run came from, as collection/id.'),
    ],
  };
}

/** What a write to `outcomes` other than `runs.outcome` gets. */
export const OUTCOMES_READ_ONLY = 'Outcomes are recorded on a run: use runs.outcome (recordOutcome in a dashboard, runs_outcome in the chat).';

/** Another agent asked to delete a row: that always waits for a click in Halfdesk (2026-12-10). */
export const DELETE_IN_HALFDESK = 'Deleting always waits for a click in Halfdesk.';

/** Who wrote a change made through the API. */
export function authorOf(origin: CallOrigin | undefined): RecordAuthor {
  const kind = origin?.by === 'chat' ? 'chat' : origin?.by === 'dashboard' ? 'dashboard' : origin?.by === 'agent' ? 'agent' : 'user';
  return { kind, runId: null, stepId: null };
}

const makeId = () => randomUUID().replaceAll('-', '').slice(0, 12);

export function createRecords({ context, entry, now = Date.now }: { context: ServiceContext; entry: (suiteId: string) => SuiteEntry; now?: () => number }) {
  const folds = new Map<string, Fold>();
  /** Each suite folder's collections, until its suite.yaml changes: every records call needs them, and loading a suite reads all of it. */
  const declared = new Map<string, { signature: string; specs: CollectionSpec[] }>();
  const queues = new Map<string, Promise<unknown>>();

  /** One write at a time per suite: an upsert reads the rows to know whether it creates one. */
  function serialized<T>(suiteId: string, task: () => Promise<T>): Promise<T> {
    const run = (queues.get(suiteId) ?? Promise.resolve()).then(task);
    queues.set(suiteId, run.catch(() => undefined));
    return run;
  }

  async function collectionsOf(suiteId: string): Promise<{ folder: string; specs: CollectionSpec[] }> {
    const { folder } = entry(suiteId);
    const manifest = statSync(join(folder, MANIFEST_FILE), { throwIfNoEntry: false });
    const signature = manifest ? `${manifest.mtimeMs}:${manifest.size}` : 'none';
    const known = declared.get(folder);
    if (known?.signature === signature) return { folder, specs: known.specs };
    const loaded = await loadSuite(folder);
    if (!loaded.ok) throw new Error(`This suite doesn't load: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
    const outcomes = loaded.suite.declares.outcomes ?? [];
    const specs = outcomes.length > 0 ? [...loaded.suite.collections, outcomesSpec(outcomes)] : loaded.suite.collections;
    declared.set(folder, { signature, specs });
    return { folder, specs };
  }

  async function collectionOf(suiteId: string, collection: string): Promise<{ folder: string; spec: CollectionSpec }> {
    const { folder, specs } = await collectionsOf(suiteId);
    return { folder, spec: specNamed(specs, collection) };
  }

  function specNamed(specs: CollectionSpec[], collection: string): CollectionSpec {
    const spec = specs.find((candidate) => candidate.name === collection);
    if (!spec) throw new Error(`This suite has no collection "${collection}".`);
    return spec;
  }

  /** The fold, cached until a file or the collection's fields change. */
  function read(folder: string, spec: CollectionSpec): Fold {
    const found = readCollectionFiles(folder, spec);
    const signature = `${found.signature}#${JSON.stringify(spec.fields)}#${spec.key ?? ''}`;
    const key = `${folder}\u0000${spec.name}`;
    const cached = folds.get(key);
    if (cached && cached.signature === signature) return cached;
    const fold = foldLogs(spec, found.files);
    const value: Fold = { signature, files: found.files, rows: fold.rows, problems: [...found.problems, ...fold.problems] };
    folds.set(key, value);
    return value;
  }

  function emitChanged(suiteId: string, collection: string): void {
    context.emit({ name: 'records.changed', payload: { suiteId, collection } });
    context.emit({ name: 'dashboards.frame', payload: { suiteId, event: { type: 'records', collection } } });
  }

  /**
   * One change, checked against the collection's fields. Returns the row after an upsert. `outcome` is set only by
   * `writeOutcome`: every other writer (the API, agents' tools, scripts) is refused the `outcomes` collection.
   */
  function write(suiteId: string, collection: string, change: RecordWrite, by: RecordAuthor, run: RunRef | null, outcome = false): Promise<RecordRow | null> {
    if (collection === OUTCOMES_COLLECTION && !outcome) return Promise.reject(new Error(OUTCOMES_READ_ONLY));
    return serialized(suiteId, async () => {
      const { folder, spec } = await collectionOf(suiteId, collection);
      const ids = new Set(read(folder, spec).rows.map((row) => row.id));
      const at = now();
      const { id, line } = changeLine(spec, ids, change, by, at, makeId);
      appendLog(folder, collection, run ? runLogPath(collection, run.number, run.id) : editsLogPath(collection, at), line);
      emitChanged(suiteId, collection);
      return change.op === 'delete' ? null : (read(folder, spec).rows.find((row) => row.id === id) ?? null);
    });
  }

  /**
   * A script's changes (`HALFDESK_RECORDS_OUT`), each checked again: one write per log and one event per collection,
   * however many rows. Returns how many went in and why the others were skipped.
   */
  function applyChanges(suiteId: string, changes: RecordChange[], by: RecordAuthor, run: RunRef | null): Promise<{ applied: number; skipped: string[] }> {
    return serialized(suiteId, async () => {
      if (changes.length === 0) return { applied: 0, skipped: [] };
      const { folder, specs } = await collectionsOf(suiteId);
      const batch = changeBatch(changes, {
        specOf(collection) {
          if (collection === OUTCOMES_COLLECTION) throw new Error(OUTCOMES_READ_ONLY);
          return specNamed(specs, collection);
        },
        rowIds: (spec) => read(folder, spec).rows.map((row) => row.id),
        logPath: (collection, at) => (run ? runLogPath(collection, run.number, run.id) : editsLogPath(collection, at)),
        by,
        at: now(),
        makeId,
      });
      const { applied, skipped } = appendBatch(folder, batch);
      for (const collection of new Set(applied.map((change) => change.collection))) emitChanged(suiteId, collection);
      return { applied: applied.length, skipped };
    });
  }

  /** A quick action's changes: the caller's own edits, so another agent's deletes wait for the user's click here too. */
  async function applyEdits(suiteId: string, changes: RecordChange[], origin: CallOrigin): Promise<{ applied: number; skipped: string[] }> {
    const refused = origin.by === 'agent' ? changes.filter((change) => change.op === 'delete') : [];
    const { applied, skipped } = await applyChanges(suiteId, changes.filter((change) => !refused.includes(change)), authorOf(origin), null);
    return { applied, skipped: [...skipped, ...refused.map((change) => `${change.collection} ${change.id}: ${DELETE_IN_HALFDESK}`)] };
  }

  async function collections(suiteId: string): Promise<CollectionInfo[]> {
    const { folder, specs } = await collectionsOf(suiteId);
    return specs.map((spec) => {
      const { rows } = read(folder, spec);
      return {
        name: spec.name,
        title: spec.title,
        key: spec.key,
        fields: spec.fields,
        count: rows.length,
        updatedAt: rows.length > 0 ? Math.max(...rows.map((row) => row.updatedAt)) : null,
      };
    });
  }

  async function list(params: { suiteId: string; collection: string; where?: RecordFields; limit?: number; cursor?: string }) {
    const { folder, spec } = await collectionOf(params.suiteId, params.collection);
    return queryRows(read(folder, spec).rows, { where: params.where, limit: params.limit, cursor: params.cursor });
  }

  async function get({ suiteId, collection, id }: { suiteId: string; collection: string; id: string }): Promise<RecordRow> {
    const { folder, spec } = await collectionOf(suiteId, collection);
    const row = read(folder, spec).rows.find((candidate) => candidate.id === id);
    if (!row) throw new Error(`There is no row "${id}" in ${collection}.`);
    return row;
  }

  async function history(params: { suiteId: string; collection: string; id?: string; field?: string; since?: number; limit?: number }) {
    const { folder, spec } = await collectionOf(params.suiteId, params.collection);
    return historyOf(spec, read(folder, spec).files, { id: params.id, field: params.field, since: params.since, limit: params.limit });
  }

  /** The row a run was started from, or null fields when it's gone. */
  async function rowOf(suiteId: string, link: { collection: string; id: string }): Promise<RecordFields | null> {
    try {
      return (await get({ suiteId, collection: link.collection, id: link.id })).fields;
    } catch {
      return null;
    }
  }

  /** `HALFDESK_RECORDS_IN`: every collection's rows, or null when the suite has none. */
  async function scriptInput(suiteId: string): Promise<{ text: string; specs: CollectionSpec[] } | null> {
    const { folder, specs } = await collectionsOf(suiteId);
    if (specs.length === 0) return null;
    return { text: recordsInText(specs.map((spec) => ({ name: spec.name, rows: read(folder, spec).rows }))), specs };
  }

  /** The `records_*` bridge tools for an agent session in a run: changes go to the run's log, by that author. */
  function tools(suiteId: string, by: RecordAuthor, run: RunRef): BridgeTool[] {
    const Collection = z.object({ collection: CollectionName.describe("The collection's name.") });
    const Fields = z.record(z.string(), InputValue.nullable());
    const ListArgs = Collection.extend({
      where: Fields.optional().describe('Only rows whose fields equal these values.'),
      limit: z.number().int().min(1).max(200).optional().describe(`Rows to return; ${TOOL_ROWS} by default.`),
      cursor: RecordId.optional().describe("The last row's id of the previous page."),
    });
    const GetArgs = Collection.extend({ id: RecordId });
    const UpsertArgs = Collection.extend({
      id: RecordId.optional().describe("The row's id. A collection with a key field takes it from that field."),
      fields: Fields.describe('The fields to set; null clears one.'),
    });
    const HistoryArgs = Collection.extend({
      id: RecordId.optional(),
      field: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional().describe(`Changes to return, newest kept; ${TOOL_ROWS} by default.`),
    });
    return [
      {
        name: 'records_list',
        description: "Lists a collection's rows, newest change first.",
        inputSchema: inputSchema(ListArgs),
        run: async (args) => {
          const { collection, where, limit, cursor } = ListArgs.parse(args);
          return list({ suiteId, collection, where, limit: limit ?? TOOL_ROWS, cursor });
        },
      },
      {
        name: 'records_get',
        description: 'Reads one row.',
        inputSchema: inputSchema(GetArgs),
        run: async (args) => get({ suiteId, ...GetArgs.parse(args) }),
      },
      {
        name: 'records_upsert',
        description: 'Creates a row or changes some of its fields. Returns the row.',
        inputSchema: inputSchema(UpsertArgs),
        run: async (args) => {
          const { collection, id, fields } = UpsertArgs.parse(args);
          return write(suiteId, collection, { op: 'upsert', id, fields }, by, run);
        },
      },
      {
        name: 'records_history',
        description: "A collection's changes, oldest first: by row, by field, or all.",
        inputSchema: inputSchema(HistoryArgs),
        run: async (args) => {
          const { collection, id, field, limit } = HistoryArgs.parse(args);
          return history({ suiteId, collection, id, field, limit: limit ?? TOOL_ROWS });
        },
      },
    ];
  }

  /**
   * What undoing a run does to its own logs (D7: undo removes a run's log, so its record changes fold away): each path
   * with the text that stays in it, null for none (`undoneRunLog`: a row it made that you changed since stays as you
   * left it). `yours`: the rows you changed between `from` and `to`, and the ones that stay, by collection title.
   * A suite that doesn't load keeps nothing.
   */
  async function undoPlan(suiteId: string, run: RunRef, from: number, to: number): Promise<{ logs: Map<string, string | null>; yours: Array<{ title: string; rows: string[] }> }> {
    const { folder } = entry(suiteId);
    const logs = new Map<string, string | null>(runLogFiles(folder, run.number, run.id).map((path) => [path, null]));
    const { specs } = await collectionsOf(suiteId).catch(() => ({ specs: [] as CollectionSpec[] }));
    const yours = specs.flatMap((spec) => {
      const files = readCollectionFiles(folder, spec).files;
      const log = files.find((file) => logs.has(file.path));
      const kept = log ? undoneRunLog(log, files.filter((file) => file !== log)) : { text: null, rows: [] };
      if (log) logs.set(log.path, kept.text);
      const rows = [...new Set([...editedRows(files, from, to), ...kept.rows])];
      return rows.length > 0 ? [{ title: spec.title, rows }] : [];
    });
    return { logs, yours };
  }

  return {
    write,
    /** `runs.outcome`'s write (the outcomes service checks the values first): the run's row in the day's edits log. */
    writeOutcome: (suiteId: string, runId: string, fields: RecordFields, by: RecordAuthor) =>
      write(suiteId, OUTCOMES_COLLECTION, { op: 'upsert', id: runId, fields }, by, null, true),
    applyChanges,
    applyEdits,
    undoPlan,
    /** Runs `task` with no record write in between, so none lands halfway through an undo. */
    hold: serialized,
    rowOf,
    scriptInput,
    tools,
    /** Logs may have changed without a write (an undo): every collection is read again. */
    async changedAll(suiteId: string): Promise<void> {
      const { specs } = await collectionsOf(suiteId).catch(() => ({ specs: [] as CollectionSpec[] }));
      for (const spec of specs) emitChanged(suiteId, spec.name);
    },
    handlers: {
      'records.collections': ({ suiteId }: { suiteId: string }) => collections(suiteId),
      'records.list': list,
      'records.get': get,
      'records.upsert': async (params: { suiteId: string; collection: string; id?: string; fields: RecordFields }, origin?: CallOrigin) =>
        (await write(params.suiteId, params.collection, { op: 'upsert', id: params.id, fields: params.fields }, authorOf(origin), null)) as RecordRow,
      'records.delete': async (params: { suiteId: string; collection: string; id: string }, origin?: CallOrigin) => {
        // Another agent's delete waits for your click in Halfdesk (`agentAccess.decide` runs it as yours).
        if (origin?.by === 'agent') throw new Error(DELETE_IN_HALFDESK);
        await write(params.suiteId, params.collection, { op: 'delete', id: params.id }, authorOf(origin), null);
        return {};
      },
      'records.history': history,
      'records.problems': async ({ suiteId, collection }: { suiteId: string; collection: string }) => {
        const { folder, spec } = await collectionOf(suiteId, collection);
        return read(folder, spec).problems;
      },
    },
  };
}

export type Records = ReturnType<typeof createRecords>;
