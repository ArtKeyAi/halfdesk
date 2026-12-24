import {
  RecordLogLine,
  type RecordAuthor,
  type RecordFields,
  type RecordHistoryEntry,
  type RecordProblem,
  type RecordRow,
} from '@halfdesk/types';
import { checkFields, fieldValue, knownFields, type CollectionSpec } from './fields';
import { issueText, textLines } from './lines';

/**
 * A collection's rows are the fold of its logs, and its history is their replay. Every line is checked on its own
 * (fields with `creating: false`: the writer filled defaults when it wrote the line), so removing one run's log never
 * invalidates another's lines. A line that fails is skipped and reported, never folded in; that includes old lines
 * that set a field since retyped, or cleared one since made required. A field the collection doesn't have (any more)
 * is left out and reported, and the rest of its line stays: removing a field never hides the rows that had it.
 */

export interface LogFile {
  /** Relative to the suite folder. */
  path: string;
  text: string;
}

interface LogEntry {
  path: string;
  line: number;
  log: RecordLogLine;
}

/** The JSONL text of one log line, ending in `\n`. Throws on values that don't make a valid line. */
export function logLine(
  op: RecordLogLine['op'],
  id: string,
  fields: RecordFields | undefined,
  by: RecordAuthor,
  at: number,
): string {
  return `${JSON.stringify(RecordLogLine.parse({ v: 1, at, op, id, fields, by }))}\n`;
}

/** The current rows, newest change first, and the lines skipped and fields left out. */
export function foldLogs(spec: CollectionSpec, files: LogFile[]): { rows: RecordRow[]; problems: RecordProblem[] } {
  const { entries, problems } = readLogs(spec, files);
  const rows = [...replay(entries).rows.values()].sort(
    (a, b) => b.updatedAt - a.updatedAt || compareText(a.id, b.id),
  );
  return { rows, problems };
}

export interface HistoryFilter {
  id?: string;
  /** Keep only changes to this field. */
  field?: string;
  /** Changes at or after this time. */
  since?: number;
  /** Keep the newest this many, still oldest first. */
  limit?: number;
}

/** The changes to rows, oldest first. An upsert that changes no value is not a change. */
export function historyOf(spec: CollectionSpec, files: LogFile[], filter: HistoryFilter = {}): RecordHistoryEntry[] {
  const picked: RecordHistoryEntry[] = [];
  for (const entry of replay(readLogs(spec, files).entries).history) {
    if (filter.id !== undefined && entry.id !== filter.id) continue;
    if (filter.since !== undefined && entry.at < filter.since) continue;
    if (filter.field === undefined) {
      picked.push(entry);
      continue;
    }
    const changes = entry.changes.filter((change) => change.field === filter.field);
    if (changes.length > 0) picked.push({ ...entry, changes });
  }
  return filter.limit === undefined ? picked : picked.slice(Math.max(0, picked.length - filter.limit));
}

/** Every valid line of every file, in order of `at`, then file path, then line number. */
function readLogs(spec: CollectionSpec, files: LogFile[]): { entries: LogEntry[]; problems: RecordProblem[] } {
  const entries: LogEntry[] = [];
  const problems: RecordProblem[] = [];

  for (const file of files) {
    /** Each field left out of this file: its first line, and how many. */
    const left = new Map<string, { line: number; count: number }>();
    for (const { line, text } of textLines(file.text)) {
      const skip = (message: string) => problems.push({ file: file.path, line, message });
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        skip('Not JSON.');
        continue;
      }
      const parsed = RecordLogLine.safeParse(json);
      if (!parsed.success) {
        skip(`Not a log line: ${issueText(parsed.error)}`);
        continue;
      }
      const log = parsed.data;
      if (log.op === 'upsert') {
        const { known, unknown } = knownFields(spec, log.fields ?? {});
        const check = checkFields(spec, known, { creating: false });
        if (!check.ok) {
          skip(check.problems.join(' '));
          continue;
        }
        for (const field of unknown) left.set(field, { line: left.get(field)?.line ?? line, count: (left.get(field)?.count ?? 0) + 1 });
        log.fields = check.fields;
      }
      entries.push({ path: file.path, line, log });
    }
    // Once per field, not per line: a field removed from the suite may be on thousands.
    for (const [field, { line, count }] of left) {
      problems.push({ file: file.path, line, message: `"${field}" isn't a field of ${spec.title}, so it was left out${count > 1 ? ` of this line and ${count - 1} more` : ''}. The rest of the row is kept.` });
    }
  }

  entries.sort((a, b) => a.log.at - b.log.at || compareText(a.path, b.path) || a.line - b.line);
  return { entries, problems };
}

/** Applies the lines in order: the rows they leave, and each change they made. */
function replay(entries: LogEntry[]): { rows: Map<string, RecordRow>; history: RecordHistoryEntry[] } {
  const rows = new Map<string, RecordRow>();
  const history: RecordHistoryEntry[] = [];

  for (const { log } of entries) {
    const { at, id, by } = log;
    const row = rows.get(id);

    if (log.op === 'delete') {
      if (!row) continue;
      rows.delete(id);
      history.push({ at, id, op: 'delete', changes: changesBetween(row.fields, {}), by });
      continue;
    }

    const fields = log.fields ?? {};
    if (!row) {
      rows.set(id, { id, fields: { ...fields }, createdAt: at, updatedAt: at, by });
      history.push({ at, id, op: 'create', changes: changesBetween({}, fields), by });
      continue;
    }

    const merged = { ...row.fields, ...fields };
    const changes = changesBetween(row.fields, merged);
    if (changes.length === 0) continue;
    rows.set(id, { ...row, fields: merged, updatedAt: at, by });
    history.push({ at, id, op: 'update', changes, by });
  }

  return { rows, history };
}

/** Each field whose value differs. An absent field counts as null. */
function changesBetween(before: RecordFields, after: RecordFields): RecordHistoryEntry['changes'] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes: RecordHistoryEntry['changes'] = [];
  for (const field of names) {
    const from = fieldValue(before, field);
    const to = fieldValue(after, field);
    if (from !== to) changes.push({ field, from, to });
  }
  return changes;
}

/** Plain code-unit order, the same on every machine and locale. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
