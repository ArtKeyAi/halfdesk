/**
 * Where a collection's logs live, relative to the suite folder: one per run, and one per UTC day for edits made
 * outside runs. Paths use `/`; the checks also accept Windows `\`.
 */

const LOG_PATH = /^data\/([a-z][a-z0-9-]{0,39})\/(?:run-\d+-[a-z0-9]{8}|edits-\d{4}-\d{2}-\d{2})\.jsonl$/;

export function runLogPath(collection: string, runNumber: number, runId: string): string {
  return `data/${collection}/run-${runNumber}-${runId}.jsonl`;
}

/** `at` is a time in milliseconds; the file is named by its UTC date. */
export function editsLogPath(collection: string, at: number): string {
  return `data/${collection}/edits-${new Date(at).toISOString().slice(0, 10)}.jsonl`;
}

export function isLogPath(path: string): boolean {
  return LOG_PATH.test(path.replaceAll('\\', '/'));
}

/** A log of edits made outside runs: yours, never a run's. */
export function isEditsLog(path: string): boolean {
  return isLogPath(path) && path.replaceAll('\\', '/').split('/').at(-1)!.startsWith('edits-');
}

/** The collection a log belongs to, or null when the path isn't a log. */
export function collectionOfPath(path: string): string | null {
  return LOG_PATH.exec(path.replaceAll('\\', '/'))?.[1] ?? null;
}
