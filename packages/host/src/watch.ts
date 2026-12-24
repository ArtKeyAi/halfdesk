import { statSync, watch, type FSWatcher } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/**
 * A suite folder, watched (recursive, debounced): the app's suites and developer mode, and `halfdesk dev`'s scratch copy.
 */

export const DEBOUNCE_MS = 300;
/** Folders whose changes nobody reads: big, generated or the app's own. */
const IGNORED = new Set(['.git', 'node_modules', '.halfdesk', '.halfdesk-dev']);
/** The most paths one event names; the hooks read everything again anyway. */
const MAX_PATHS = 200;

/**
 * What a watcher's filename means: a changed path (relative, forward slashes), null to ignore it, or `gone` when the
 * watched folder itself was moved or deleted. On Windows, Node then reports the folder's absolute path over and over,
 * with no error event, so the watcher has to stop itself.
 */
export function changedPath(filename: string): string | null | 'gone' {
  if (isAbsolute(filename) || filename.startsWith('\\\\?\\')) return 'gone';
  const path = filename.replaceAll('\\', '/');
  const first = path.split('/')[0]!.toLowerCase();
  return IGNORED.has(first) ? null : path;
}

/** Collects paths and hands them over once nothing changed for `ms`; `lost` when more changed than the paths say. */
export function createBatcher(flush: (paths: string[], lost: boolean) => void, ms = DEBOUNCE_MS) {
  const paths = new Set<string>();
  let lost = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    /** A changed path, or null when something changed and its name was lost. */
    add(path: string | null) {
      if (path === null) lost = true;
      else if (paths.size < MAX_PATHS) paths.add(path);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const batch = [...paths];
        const some = lost;
        paths.clear();
        lost = false;
        flush(batch, some);
      }, ms);
      timer.unref?.();
    },
    close() {
      if (timer) clearTimeout(timer);
      timer = null;
      paths.clear();
    },
  };
}

export interface Watched {
  folder: string;
  close(): void;
}

/**
 * A folder's own `change` says only that its metadata changed. On Windows, reading a folder can change its access
 * time, so counting it would make every refetch that lists a folder report a change, and the dashboards refetch again.
 * What changed inside a folder is reported on its files.
 */
const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * One folder's watcher, or null when it can't be watched (it's gone, say). `gone` runs once if it disappears. When many
 * files change at once, Windows drops their names and says only that something changed: that's `lost`, with the names
 * that came through (maybe none).
 */
export function watchFolder(folder: string, changed: (paths: string[], lost: boolean) => void, gone: () => void): Watched | null {
  const batch = createBatcher(changed);
  let watcher: FSWatcher;
  const close = () => {
    batch.close();
    watcher.close();
  };
  try {
    watcher = watch(folder, { recursive: true }, (event, filename) => {
      if (!filename) return batch.add(null);
      const path = changedPath(filename);
      if (path === 'gone') {
        close();
        gone();
      } else if (path && !(event === 'change' && isFolder(join(folder, path)))) {
        batch.add(path);
      }
    });
  } catch {
    return null;
  }
  watcher.on('error', () => {
    close();
    gone();
  });
  watcher.unref();
  return { folder, close };
}
