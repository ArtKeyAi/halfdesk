import { readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { MarketSlug } from '@halfdesk/types';

/**
 * The suite a new Halfdesk was downloaded for. halfdesk.io/add/<slug> names the download after it, such as
 * `Halfdesk-Setup-0.1.5-x64+seo-studio.exe`, so nothing inside the signed file changes. Anyone can rename a file, so a
 * name only ever opens that suite's Marketplace page, as `halfdesk://suite/<slug>` does. It never installs anything.
 */

/** Windows: the installer leaves its own file name here, beside Halfdesk.exe (build/installer.nsh). */
export const NAME_FILE = 'downloaded-as.txt';

/** Older than this, the person has moved on. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The suite in a download's file name, or null. Browsers and people change names after the suite (`… (1).exe`,
 * `…(1).exe`, `… - Copy.exe`), never before the `+`, which no version, architecture or slug has.
 */
export function suiteFromFileName(name: string): MarketSlug | null {
  const found = /^Halfdesk[^+]*\+([a-z0-9-]+)(?:[ (].*)?\.(?:exe|AppImage)$/.exec(name.trim());
  const slug = MarketSlug.safeParse(found?.[1]);
  return slug.success ? slug.data : null;
}

/**
 * Reads the suite once and forgets it: on Windows the installer's note is deleted before it counts, and on Linux an
 * AppImage's name, which can stay for good, counts on the very first start only. A name over a day old is ignored.
 */
export function takeDownloadedSuite(start: { platform: NodeJS.Platform; program: string; firstStart: boolean; now?: number }): MarketSlug | null {
  const now = start.now ?? Date.now();
  const fresh = (path: string) => Math.abs(now - statSync(path).mtimeMs) < DAY_MS;
  try {
    if (start.platform === 'win32') {
      const note = join(dirname(start.program), NAME_FILE);
      const recent = fresh(note);
      const name = readFileSync(note, 'latin1');
      rmSync(note);
      return recent ? suiteFromFileName(name) : null;
    }
    if (start.platform !== 'linux' || !start.firstStart) return null;
    const slug = suiteFromFileName(basename(start.program));
    return slug && fresh(start.program) ? slug : null;
  } catch {
    // No note (nearly every start), or one that can't be deleted, which would come back at each start.
    return null;
  }
}
