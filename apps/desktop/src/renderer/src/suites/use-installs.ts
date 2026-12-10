import type { ImportInfo, SuiteId, SuiteSummary } from '@halfdesk/types';
import { useEffect, useReducer } from 'react';

/** An install's tile shows Ready this long once added, so its ring completes before the suite's row takes its place. */
const HANDOVER_MS = 700;
/** Then the suite's row reads "Ready" until this long after it was added. */
const FRESH_MS = 3000;

export interface Installs {
  /** The tiles, oldest first (new suites join the list's end): one per suite, so Try again's job takes its place. */
  tiles: ImportInfo[];
  /** Suites a tile stands for: their rows wait until the tile hands over. */
  hidden: ReadonlySet<SuiteId>;
  /** Suites just added by an install: their rows read "Ready" for a moment. */
  fresh: ReadonlySet<SuiteId>;
}

/**
 * M11: the Marketplace installs shown on the AI Suites list, from every import the page follows. An install shows
 * while it works or failed, and once added until its suite's row takes over; one added over 3 s ago never shows.
 */
export function useInstalls(imports: ImportInfo[] | null, suites: SuiteSummary[] | null): Installs {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const now = Date.now();
  const listed = new Set(suites?.map((suite) => suite.id));

  const latest = new Map<string, ImportInfo>();
  for (const info of imports ?? []) {
    if (!info.install || !info.market || info.status === 'discarded') continue;
    const seen = latest.get(info.market.slug);
    if (!seen || info.startedAt > seen.startedAt) latest.set(info.market.slug, info);
  }
  const addedFor = (info: ImportInfo) => (info.status === 'accepted' && info.endedAt !== null ? now - info.endedAt : null);
  const tiles: ImportInfo[] = [];
  const fresh = new Set<SuiteId>();
  for (const info of latest.values()) {
    const added = addedFor(info);
    if (added === null) tiles.push(info);
    else if (added < FRESH_MS && info.suiteId) {
      if (added < HANDOVER_MS || !listed.has(info.suiteId)) tiles.push(info);
      else fresh.add(info.suiteId);
    }
  }
  tiles.sort((a, b) => a.startedAt - b.startedAt);
  const hidden = new Set(tiles.flatMap((info) => (info.status !== 'failed' && info.suiteId ? [info.suiteId] : [])));

  // The next moment a tile hands over or a "Ready" ends.
  const next = Math.min(
    ...[...latest.values()].flatMap((info) => {
      const added = addedFor(info);
      return added === null ? [] : [HANDOVER_MS - added, FRESH_MS - added].filter((wait) => wait > 0);
    }),
  );
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(rerender, next);
    return () => clearTimeout(timer);
  });

  return { tiles, hidden, fresh };
}
