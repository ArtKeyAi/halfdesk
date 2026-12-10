import { readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { CODE_FILE } from '@halfdesk/host';
import { loadSuite, MANIFEST_FILE, parseManifest, readOptional, type Suite } from '@halfdesk/suite';
import { CHECKS, type Problem } from '../problems';
import { devPaths, type Project } from '../project';
import { actionProblems } from './actions';
import { dashboardProblems, hasDashboard } from './dashboard';
import { keyHeaderProblems } from './keys';
import { detectionProblems, loadProblems } from './manifest';
import { packageProblems } from './package';
import { setupProblems } from './setup';

/**
 * `halfdesk validate`: everything the app would refuse or warn about, each finding with its file, line and fix. The
 * checks that need no dashboard run first (they're quick); the dashboard's type check and build run last, unless
 * `dashboard: false`. Only `.halfdesk-dev/check` is written (the type check's config).
 */

export interface ValidateReport {
  suite: { name: string | null; version: string | null; folder: string };
  /** The loaded suite, when `suite.yaml` loads; pack and publish need it. */
  loaded: Suite | null;
  problems: Problem[];
}

export async function validateSuite(project: Project, { dashboard = true }: { dashboard?: boolean } = {}): Promise<ValidateReport> {
  const folder = project.suite;
  const text = await readOptional(join(folder, MANIFEST_FILE));
  const parsed = text === null ? null : parseManifest(text);
  const manifest = parsed?.ok ? parsed : null;
  const load = await loadSuite(folder);
  const loaded = load.ok ? load.suite : null;

  const problems: Problem[] = [...(await detectionProblems(folder)), ...(load.ok ? [] : loadProblems(load.problems, text))];
  if (manifest) {
    problems.push(...(await actionProblems(folder, manifest.manifest, manifest.lineOf)));
    problems.push(...setupProblems(manifest.manifest, manifest.lineOf));
    if (hasDashboard(folder)) problems.push(...keyHeaderProblems(dashboardCode(folder), manifest.manifest));
  }
  // A suite that doesn't load still gets its secrets and size checked, over every file but the usual skips.
  problems.push(...(await packageProblems(folder, loaded ?? { bundles: [], outputs: [], collections: [] })));
  if (dashboard) problems.push(...(await dashboardProblems(folder, devPaths(project).check)));

  return {
    suite: {
      name: loaded?.name ?? (manifest ? manifest.manifest.name : null),
      version: loaded ? loaded.version : (manifest?.manifest.version ?? null),
      folder,
    },
    loaded,
    problems: sorted(problems),
  };
}

/** Errors first, then by check in the documented order; within a check, as found. */
function sorted(problems: Problem[]): Problem[] {
  const rank = (problem: Problem) => (problem.severity === 'error' ? 0 : 1) * CHECKS.length + CHECKS.indexOf(problem.check);
  return problems.map((problem, index) => ({ problem, index })).sort((a, b) => rank(a.problem) - rank(b.problem) || a.index - b.index).map(({ problem }) => problem);
}

/** The dashboard's code files, for the key header check. */
function dashboardCode(folder: string): Array<{ path: string; text: string }> {
  const files: Array<{ path: string; text: string }> = [];
  const walk = (relative: string) => {
    for (const entry of readdirSorted(join(folder, relative))) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && CODE_FILE.test(path)) files.push({ path, text: readFileSync(join(folder, path), 'utf8') });
    }
  };
  walk('dashboard');
  return files;
}

const readdirSorted = (dir: string): Dirent[] => readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));

export const counts = (problems: Problem[]) => ({
  errors: problems.filter((problem) => problem.severity === 'error').length,
  warnings: problems.filter((problem) => problem.severity === 'warning').length,
});
