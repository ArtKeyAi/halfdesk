import { RecordLogLine } from '@halfdesk/types';
import { textLines } from './lines';
import type { LogFile } from './log';
import { isEditsLog } from './paths';

interface Line {
  file: LogFile;
  line: number;
  text: string;
  log: RecordLogLine;
}

/** Every log line of the files, in the fold's order (`at`, then file, then line), without checking fields. */
function linesOf(files: readonly LogFile[]): Line[] {
  const lines = files.flatMap((file) =>
    textLines(file.text).flatMap(({ line, text }) => {
      try {
        const parsed = RecordLogLine.safeParse(JSON.parse(text));
        return parsed.success ? [{ file, line, text, log: parsed.data }] : [];
      } catch {
        return [];
      }
    }),
  );
  return lines.sort((a, b) => a.log.at - b.log.at || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.line - b.line));
}

/**
 * What undoing a run leaves of its log. Nothing, as a rule: without its lines, the rows fold to what everyone else
 * wrote. The exception is a row the run made that you changed since: your change alone would be half a row, so the row
 * stays as you left it, which takes the run's lines on it up to your last change. `others`: the collection's other
 * logs. `text` is null when nothing stays; `rows` names the rows that do.
 */
export function undoneRunLog(run: LogFile, others: readonly LogFile[]): { text: string | null; rows: string[] } {
  /** By row: whether it exists without the run's lines, and the run's lines your last change to it needs. */
  const rows = new Map<string, { exists: boolean; run: Line[]; needed: Line[] }>();
  for (const line of linesOf([run, ...others])) {
    const { id, op } = line.log;
    const row = rows.get(id) ?? { exists: false, run: [], needed: [] };
    rows.set(id, row);
    if (line.file === run) {
      row.run.push(line);
      continue;
    }
    if (op === 'delete') Object.assign(row, { exists: false, needed: [] });
    else if (row.exists || !isEditsLog(line.file.path)) row.exists = true;
    // Your change to a row that's only there because of the run. (One the run deleted is new again: yours.)
    else if (row.run.at(-1)?.log.op === 'upsert') row.needed = [...row.run];
    else row.exists = true;
  }
  const kept = [...rows].filter(([, row]) => row.needed.length > 0);
  const lines = kept.flatMap(([, row]) => row.needed).sort((a, b) => a.line - b.line);
  return { text: lines.length > 0 ? lines.map((line) => `${line.text}\n`).join('') : null, rows: kept.map(([id]) => id) };
}

/** The rows changed in the edits logs between two times, by collection: what you did while a run was going. */
export function editedRows(files: readonly LogFile[], from: number, to: number): string[] {
  return [...new Set(linesOf(files.filter((file) => isEditsLog(file.path))).flatMap(({ log }) => (log.at >= from && log.at <= to ? [log.id] : [])))];
}
