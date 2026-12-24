import { watchFolder, type Watched } from '@halfdesk/host';
import type { SuiteSummary } from '@halfdesk/types';
import type { ServiceContext } from '../context';

/**
 * M6d: each suite's folder, watched (recursive, debounced), so documents, bundles and file lists refresh while a run
 * writes: `files.changed { suiteId, paths }`, which the dashboard frames get as their `files` topic. The watchers
 * follow the suites list (`suites.changed`): a new suite is watched, a removed one isn't.
 */

/** Watches every suite's folder until `close`. Call once the handlers exist: it lists the suites. */
export function watchSuiteFolders(context: ServiceContext): { close(): void } {
  const watched = new Map<string, Watched>();
  let closed = false;

  const sync = (suites: Pick<SuiteSummary, 'id' | 'folder'>[]) => {
    if (closed) return;
    const folders = new Map(suites.map((suite) => [suite.id, suite.folder]));
    for (const [id, entry] of watched) {
      if (folders.get(id) === entry.folder) continue;
      entry.close();
      watched.delete(id);
    }
    for (const [suiteId, folder] of folders) {
      if (watched.has(suiteId)) continue;
      const entry = watchFolder(
        folder,
        (paths) => context.emit({ name: 'files.changed', payload: { suiteId, paths } }),
        () => {
          if (watched.get(suiteId) === entry) watched.delete(suiteId);
        },
      );
      if (entry) watched.set(suiteId, entry);
    }
  };

  const stop = context.on((event) => {
    if (event.name === 'suites.changed') sync(event.payload);
  });
  context
    .call('suites.list', {})
    .then(sync)
    .catch((error: unknown) => console.error(`[orchestrator] Couldn't watch the suite folders: ${(error as Error).message}`));

  return {
    close() {
      closed = true;
      stop();
      for (const entry of watched.values()) entry.close();
      watched.clear();
    },
  };
}
