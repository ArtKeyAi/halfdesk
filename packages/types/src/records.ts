import { z } from 'zod';
import { InputField, InputValue, SuiteId, RunId } from './suites';

/**
 * Record collections (M5b): rows that steps, scripts, the orchestrator, dashboards and the chat share, each with
 * its history. A collection is declared in `suite.yaml` under `collections:` and stored in the suite folder as
 * append-only JSONL logs under `data/<collection>/`: one log per run, plus one per day for edits made outside runs.
 * The current rows are the fold of every log; the history is the logs.
 */

export const CollectionName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use lowercase letters, digits and -, starting with a letter.');
export type CollectionName = z.infer<typeof CollectionName>;

/** A row's id: the key field's value when the collection has one, else made by the app. */
export const RecordId = z.string().min(1).max(500);
export type RecordId = z.infer<typeof RecordId>;

/** A collection as the app and dashboards see it. Fields use the input field types. */
export const CollectionInfo = z.object({
  name: CollectionName,
  title: z.string(),
  /** The field that names a row (its value is the row's id), or null when the app makes ids. */
  key: z.string().nullable(),
  fields: z.array(InputField),
  /** Rows now. */
  count: z.number().int().nonnegative(),
  updatedAt: z.number().nullable(),
});
export type CollectionInfo = z.infer<typeof CollectionInfo>;

/** A row's field values. A field that is absent was never set; null clears it. */
export const RecordFields = z.record(z.string(), InputValue.nullable());
export type RecordFields = z.infer<typeof RecordFields>;

export const RecordAuthorKind = z.enum(['step', 'script', 'orchestrator', 'dashboard', 'user', 'chat', 'agent']);
export type RecordAuthorKind = z.infer<typeof RecordAuthorKind>;

/** Who wrote a change. Inside a run, its run and step. */
export const RecordAuthor = z.object({
  kind: RecordAuthorKind,
  runId: RunId.nullable(),
  stepId: z.string().nullable(),
});
export type RecordAuthor = z.infer<typeof RecordAuthor>;

export const RecordRow = z.object({
  id: RecordId,
  fields: RecordFields,
  createdAt: z.number(),
  updatedAt: z.number(),
  /** Who last changed it. */
  by: RecordAuthor,
});
export type RecordRow = z.infer<typeof RecordRow>;

/** One line of a collection's log, as stored. `fields` holds only what the change set (an upsert merges). */
export const RecordLogLine = z.object({
  v: z.literal(1),
  at: z.number(),
  op: z.enum(['upsert', 'delete']),
  id: RecordId,
  fields: RecordFields.optional(),
  by: RecordAuthor,
});
export type RecordLogLine = z.infer<typeof RecordLogLine>;

/** One change in a row's history: what each field was and became. */
export const RecordHistoryEntry = z.object({
  at: z.number(),
  id: RecordId,
  op: z.enum(['create', 'update', 'delete']),
  changes: z.array(z.object({ field: z.string(), from: InputValue.nullable(), to: InputValue.nullable() })),
  by: RecordAuthor,
});
export type RecordHistoryEntry = z.infer<typeof RecordHistoryEntry>;

/** A line the app couldn't trust: skipped, never folded in. */
export const RecordProblem = z.object({
  /** Relative to the suite folder. */
  file: z.string(),
  line: z.number().int().nullable(),
  message: z.string(),
});
export type RecordProblem = z.infer<typeof RecordProblem>;

/** A simple filter: every listed field equals its value. */
export const RecordWhere = z.record(z.string(), InputValue.nullable());
export type RecordWhere = z.infer<typeof RecordWhere>;

const collection = z.object({ suiteId: SuiteId, collection: CollectionName });

/** The records methods. Shared by the app API, the chat's tools, the bridge's `records_*` tools and the dashboard SDK. */
export const recordsApi = {
  'records.collections': { params: z.object({ suiteId: SuiteId }), result: z.array(CollectionInfo) },
  /** Newest change first. `cursor` is the last row's id of the previous page. */
  'records.list': {
    params: collection.extend({
      where: RecordWhere.optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      cursor: RecordId.optional(),
    }),
    result: z.object({ rows: z.array(RecordRow), next: RecordId.nullable(), total: z.number().int().nonnegative() }),
  },
  'records.get': { params: collection.extend({ id: RecordId }), result: RecordRow },
  /** Creates or merges one row. Without `id`, a keyed collection takes it from the key field; otherwise the app makes one. */
  'records.upsert': {
    params: collection.extend({ id: RecordId.optional(), fields: RecordFields }),
    result: RecordRow,
  },
  'records.delete': { params: collection.extend({ id: RecordId }), result: z.object({}) },
  /** Oldest first. Narrow by row, by field (changes that touched it) and by time. */
  'records.history': {
    params: collection.extend({
      id: RecordId.optional(),
      field: z.string().optional(),
      since: z.number().optional(),
      limit: z.number().int().min(1).max(5000).optional(),
    }),
    result: z.array(RecordHistoryEntry),
  },
  /** Lines skipped while reading the logs. */
  'records.problems': { params: collection, result: z.array(RecordProblem) },
} as const;

export const RecordsChanged = z.object({ suiteId: SuiteId, collection: CollectionName });
export type RecordsChanged = z.infer<typeof RecordsChanged>;
