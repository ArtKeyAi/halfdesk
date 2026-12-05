import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { COPY_LIMITS, dsuiteCandidates, safeBytes } from '@halfdesk/importer/dsuite';
import type { Suite } from '@halfdesk/suite';
import type { Problem } from '../problems';
import { problem } from './problem';

/**
 * The package checks, over exactly the files `pack`, `publish` and the app's Send for review put in the `.dsuite` (no
 * data, no context, no `rules.md` or `preferences.md`): a literal secret in any of them (the scan the app's copy,
 * Export and Send for review use), with its line, and the size limits pack would refuse.
 */

const MB = 1024 * 1024;

export async function packageProblems(folder: string, suite: Pick<Suite, 'bundles' | 'outputs' | 'collections'>): Promise<Problem[]> {
  const problems: Problem[] = [];
  const { files, big } = await dsuiteCandidates(folder, suite, false, false);
  for (const file of big) {
    problems.push(
      problem(
        'error',
        'package',
        file.path,
        null,
        `${file.path} is ${(file.bytes / MB).toFixed(1)} MB; a suite file can be 5 MB at most, so pack refuses the suite and the app's import leaves the file out.`,
        'Make it smaller, or keep it out of the suite folder (files under data/ and declared outputs are never packed).',
      ),
    );
  }
  let bytes = 0;
  for (const path of files) {
    const original = new Uint8Array(await readFile(join(folder, ...path.split('/'))));
    const safe = safeBytes(path, original);
    bytes += safe.data.length;
    if (safe.secrets.length === 0) continue;
    const before = new TextDecoder().decode(original);
    const after = new TextDecoder().decode(safe.data);
    for (const hit of safe.secrets) {
      const at = /^line (\d+)$/.exec(hit.where);
      problems.push(
        problem(
          'error',
          'secrets',
          path,
          at ? Number(at[1]) : secretLine(before, after, hit.name),
          `A literal secret (${hit.pattern})${at ? '' : ` at ${hit.where}`} is in this file. Publish refuses it, and the app's import replaces it with \${${hit.name}}.`,
          `Declare a key under keys: in suite.yaml (for example ${hit.name}) and read it from the environment (process.env.${hit.name}); never write a key's value in a file.`,
        ),
      );
    }
  }
  if (files.length > COPY_LIMITS.maxFiles) {
    problems.push(
      problem(
        'error',
        'package',
        '.',
        null,
        `The suite has ${files.length.toLocaleString('en-US')} files; a package holds up to 5,000.`,
        "Remove files the suite doesn't need (build output, caches, downloads), or keep them out of the suite folder.",
      ),
    );
  }
  if (bytes > COPY_LIMITS.maxBytes) {
    problems.push(
      problem('error', 'package', '.', null, `The suite is ${Math.round(bytes / MB)} MB; a package holds up to 200 MB.`, "Remove large files the suite doesn't need, or keep them out of the suite folder."),
    );
  }
  return problems;
}

/**
 * The line of a secret found in a JSON or YAML file (where the scan gives a key path, not a line): the first line the
 * scan changed to `${NAME}`. The value itself is never read back or shown.
 */
function secretLine(before: string, after: string, name: string): number | null {
  const was = before.split('\n');
  const now = after.split('\n');
  const reference = `\${${name}}`;
  const index = now.findIndex((line, at) => line !== was[at] && line.includes(reference));
  return index === -1 ? null : index + 1;
}
