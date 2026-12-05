import { existsSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { packDsuite } from '@halfdesk/importer';
import { loadSuite } from '@halfdesk/suite';
import type { ExportResult } from '@halfdesk/types';
import { appVersion } from '../../app-version';
import type { ServiceContext } from '../../context';
import { typedPath } from '../../paths';
import { folderSlug } from '../store';

/**
 * M6d: writes one `<name>.dsuite` file (a zip made with fflate): the suite's definition, `.halfdesk/context`, its data
 * when asked, and `halfdesk-suite.json` with every file's sha256. Never keys, sign-ins, run history, `.git` or the
 * agents' native copies (`packDsuite` picks the files). `path` is the file, or a folder to write it in.
 *
 * It keeps the user's own `rules.md` and `preferences.md`, with or without data, as it keeps the suite's context: an
 * Export is the user's suite as they made it, for another computer of theirs or someone they hand it to. Send for review
 * passes `personal: false`, so the context, the learned rules and the taste settings stay here (decision, 2026-12-06).
 */
export async function exportSuite(ctx: ServiceContext, suiteId: string, includeData: boolean, path: string, personal = true): Promise<ExportResult> {
  const { folder } = await ctx.call('suites.get', { suiteId });
  const loaded = await loadSuite(folder);
  if (!loaded.ok) throw new Error(`The suite doesn't load, so it can't be exported: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  const { zip, files } = await packDsuite(folder, loaded.suite, { includeData, personal, appVersion: appVersion(), exportedAt: Date.now() });

  const target = typedPath(path);
  const file =
    existsSync(target) && statSync(target).isDirectory()
      ? join(target, `${folderSlug(loaded.suite.name, () => false)}.dsuite`)
      : /\.dsuite$/i.test(target)
        ? target
        : `${target}.dsuite`;
  // Written beside the target, then renamed: a failed export never leaves half a file.
  const partial = `${file}.partial`;
  try {
    writeFileSync(partial, zip);
    renameSync(partial, file);
  } catch (error) {
    rmSync(partial, { force: true });
    throw new Error(`Couldn't write ${file}: ${(error as Error).message}`);
  }
  return { path: file, bytes: zip.length, files };
}
