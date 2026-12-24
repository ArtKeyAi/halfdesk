import type { RecordAuthor } from '@halfdesk/types';
import { checkFields, rowId, type CollectionSpec } from './fields';
import { logLine } from './log';
import type { RecordChange } from './script-files';

/** Changes to rows, checked and written as log lines: one, or many at once (a script's), for the app and the dev kit alike. */

export type RecordWrite = { op: 'upsert'; id?: string; fields: Record<string, unknown> } | { op: 'delete'; id: string };

/**
 * One change as its log line. `ids` are the collection's rows; it follows the change, so later ones in a batch see it.
 * Throws why a change can't be made: an unknown field, a wrong value, a missing required one, a row that isn't there.
 */
export function changeLine(spec: CollectionSpec, ids: Set<string>, change: RecordWrite, by: RecordAuthor, at: number, makeId: () => string): { id: string; line: string } {
  if (change.op === 'delete') {
    if (!ids.delete(change.id)) throw new Error(`There is no row "${change.id}" in ${spec.name}.`);
    return { id: change.id, line: logLine('delete', change.id, undefined, by, at) };
  }
  const typed = checkFields(spec, change.fields, { creating: false });
  if (!typed.ok) throw new Error(typed.problems.join(' '));
  const named = rowId(spec, change.id, typed.fields, makeId);
  if (!named.ok) throw new Error(named.problem);
  // A new row gets the defaults and must have its required fields.
  const checked = ids.has(named.id) ? typed : checkFields(spec, change.fields, { creating: true });
  if (!checked.ok) throw new Error(checked.problems.join(' '));
  const line = logLine('upsert', named.id, checked.fields, by, at);
  ids.add(named.id);
  return { id: named.id, line };
}

export interface ChangeBatch {
  /** The text to append to each log, by its path. */
  logs: Map<string, { collection: string; text: string }>;
  applied: Array<{ collection: string; op: RecordChange['op']; id: string }>;
  /** Why the others were skipped. */
  skipped: string[];
}

/** Many changes, in order, each checked on its own: one that doesn't fit is skipped and said, the rest go in. */
export function changeBatch(
  changes: readonly RecordChange[],
  options: {
    /** A collection's spec; throws when the suite has none by that name, or it can't be changed here. */
    specOf: (collection: string) => CollectionSpec;
    rowIds: (spec: CollectionSpec) => Iterable<string>;
    logPath: (collection: string, at: number) => string;
    by: RecordAuthor;
    /** One time for the whole batch, so its rows list in a steady order (by id) however long the check takes. */
    at: number;
    makeId: () => string;
  },
): ChangeBatch {
  const batch: ChangeBatch = { logs: new Map(), applied: [], skipped: [] };
  const ids = new Map<string, Set<string>>();
  const lines = new Map<string, { collection: string; lines: string[] }>();
  for (const { collection, op, id, fields } of changes) {
    try {
      const spec = options.specOf(collection);
      const rows = ids.get(collection) ?? new Set(options.rowIds(spec));
      ids.set(collection, rows);
      const made = changeLine(spec, rows, op === 'delete' ? { op, id: id as string } : { op, id, fields: fields ?? {} }, options.by, options.at, options.makeId);
      const path = options.logPath(collection, options.at);
      const log = lines.get(path) ?? { collection, lines: [] };
      lines.set(path, log);
      log.lines.push(made.line);
      batch.applied.push({ collection, op, id: made.id });
    } catch (error) {
      batch.skipped.push(`${collection}${id ? ` ${id}` : ''}: ${(error as Error).message}`);
    }
  }
  for (const [path, log] of lines) batch.logs.set(path, { collection: log.collection, text: log.lines.join('') });
  return batch;
}

/** A field a script gave that its collection doesn't have, and how many of its rows it was left out of. */
export interface UnknownField {
  collection: string;
  field: string;
  rows: number;
}

/** The most reasons a note spells out. */
const REASONS_SHOWN = 5;

/** What a run or a quick action says about record changes that didn't go in as written, or null when all did. */
export function changesNote(unknown: readonly UnknownField[], skipped: readonly string[]): string | null {
  const shown = (reasons: string[]) => `${reasons.slice(0, REASONS_SHOWN).join('; ')}${reasons.length > REASONS_SHOWN ? `; and ${reasons.length - REASONS_SHOWN} more` : ''}`;
  const parts: string[] = [];
  if (unknown.length > 0) {
    parts.push(`left out, because suite.yaml doesn't declare ${unknown.length === 1 ? 'it' : 'them'}: ${shown(unknown.map(({ collection, field, rows }) => `the field "${field}" of ${collection} (${rows} ${rows === 1 ? 'row' : 'rows'})`))}`);
  }
  if (skipped.length > 0) parts.push(`${skipped.length} record ${skipped.length === 1 ? 'change' : 'changes'} skipped: ${shown([...skipped])}`);
  return parts.length > 0 ? parts.join('. ').replace(/^l/, 'L') : null;
}
