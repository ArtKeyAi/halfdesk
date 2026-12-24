import { statSync } from 'node:fs';
import { join } from 'node:path';
import { watchFolder } from '@halfdesk/host';
import { ignoredOnDisk, skipReason } from '@halfdesk/importer';

/**
 * M8b: a suite's source folder, watched for developer mode with the suite folders' own watcher (recursive, 300 ms
 * quiet period). A save counts only when the import would copy the file: `.git`, `node_modules`, `.halfdesk`,
 * `.halfdesk-dev`, secrets and `.gitignore`d paths (from `root`, the repo root, down) never trigger a pull.
 */
export function watchSource(folder: string, root: string, saved: (paths: string[]) => void, gone: () => void): { close(): void } | null {
  let closed = false;
  const watched = watchFolder(
    folder,
    (paths, lost) => {
      void kept(folder, root, paths).then((files) => {
        // With names lost, the pull finds what changed itself, if anything did.
        if (!closed && (files.length > 0 || lost)) saved(files);
      });
    },
    gone,
  );
  if (!watched) return null;
  return {
    close() {
      closed = true;
      watched.close();
    },
  };
}

async function kept(folder: string, root: string, paths: string[]): Promise<string[]> {
  const cache = new Map<string, string | null>();
  const files: string[] = [];
  for (const path of paths) {
    const full = join(folder, ...path.split('/'));
    const isDir = statSync(full, { throwIfNoEntry: false })?.isDirectory() === true;
    if (skipReason(path, isDir) !== null) continue;
    if (await ignoredOnDisk(root, full, isDir, cache).catch(() => false)) continue;
    files.push(path);
  }
  return files.sort();
}
