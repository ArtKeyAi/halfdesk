/**
 * Gathers paths per suite and hands them over together once `delayMs` pass with no new one (M6 "Dashboard writes
 * become changes"), or at once on `flush`. A dashboard saving a file at every keystroke makes one change, not fifty.
 * Each path keeps what was last saved in it (null: deleted), so what a run writes there meanwhile isn't taken for yours;
 * a path with none (an imported file) is committed as it is.
 */

export type SavedPaths = ReadonlyMap<string, Buffer | null | undefined>;

export const DASHBOARD_WRITE_DELAY_MS = 60_000;

/** Every batch made, so a run can flush a suite's pending writes before its checkpoint (`flushPendingWrites`). */
const batches = new Set<{ flush(suiteId: string): Promise<void> }>();

/**
 * Commits a suite's pending dashboard writes as their own "Dashboard edits" change now. A run calls it before each of
 * its checkpoints, so those writes keep an undo of their own instead of joining the run's commit.
 */
export async function flushPendingWrites(suiteId: string): Promise<void> {
  await Promise.all([...batches].map((batch) => batch.flush(suiteId)));
}

export function createWriteBatch(commit: (suiteId: string, saved: SavedPaths) => Promise<void>, delayMs = DASHBOARD_WRITE_DELAY_MS) {
  const pending = new Map<string, { paths: Map<string, Buffer | null | undefined>; timer: ReturnType<typeof setTimeout> | null }>();

  async function flush(suiteId: string): Promise<void> {
    const batch = pending.get(suiteId);
    if (!batch) return;
    pending.delete(suiteId);
    if (batch.timer) clearTimeout(batch.timer);
    try {
      await commit(suiteId, new Map([...batch.paths].sort(([a], [b]) => (a < b ? -1 : 1))));
    } catch (error) {
      console.error(`[orchestrator] Couldn't record a dashboard's edits: ${(error as Error).message}`);
    }
  }

  const writeBatch = {
    add(suiteId: string, path: string, data?: Buffer | null): void {
      const batch = pending.get(suiteId) ?? { paths: new Map<string, Buffer | null | undefined>(), timer: null };
      batch.paths.set(path, data);
      if (batch.timer) clearTimeout(batch.timer);
      batch.timer = setTimeout(() => void flush(suiteId), delayMs);
      batch.timer.unref?.();
      pending.set(suiteId, batch);
    },
    flush,
    async flushAll(): Promise<void> {
      await Promise.all([...pending.keys()].map(flush));
    },
  };
  batches.add(writeBatch);
  return writeBatch;
}
