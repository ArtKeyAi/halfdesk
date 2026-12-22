import { isEditsLog, SUITE_CONTEXT_DIR } from '@halfdesk/suite';

/** What the user changes themself while a run goes: never the run's, so its undo leaves it and its files leave it out. */

/** Whether only the user writes this file: the day's edits logs (a run's record changes have a log of their own) and the context folder. */
export const isYours = (path: string): boolean => isEditsLog(path) || path.startsWith(`${SUITE_CONTEXT_DIR}/`);

/** Names shown before "and 4 more". */
const SHOWN = 3;

/** One sentence on what an undo left as the user left it; null when there's nothing to say. */
export function staysText(rows: ReadonlyArray<{ title: string; rows: readonly string[] }>, files: readonly string[]): string | null {
  const names = [...rows.map((item) => `${item.rows.length === 1 ? '1 row' : `${item.rows.length} rows`} in ${item.title}`), ...files];
  if (names.length === 0) return null;
  const shown = names.length > SHOWN + 1 ? [...names.slice(0, SHOWN), `${names.length - SHOWN} more`] : names;
  const list = shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
  return `What you changed yourself stays as you left it: ${list}.`;
}
