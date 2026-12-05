import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DsuiteError, packDsuite } from '@halfdesk/importer/dsuite';
import type { Command } from '../command';
import { CLI_NAME } from '../names';
import { EXIT } from '../output';
import { errors } from '../problems';
import { findProject } from '../project';
import { slugFrom } from '../slug';
import { validateSuite } from '../validate';
import { VERSION } from '../version';
import { problemsText } from './validate';

export const packCommand: Command = {
  name: 'pack',
  summary: 'Validate, then write the suite as one .dsuite file, the way the app sends it for review (no data, no context).',
  usage: 'halfdesk pack [folder] [--out <file-or-folder>]',
  details: "Uses the app's own packer: every file's hash, literal secrets refused, no data files, no .halfdesk/context and no rules.md or preferences.md (the app user's own learned rules and taste). Errors from validate stop it.",
  flags: { out: { type: 'string', value: '<path>', description: 'The file, or a folder for <name>-<version>.dsuite. Default: the project folder.' } },
  output: { file: 'The .dsuite written, absolute.', bytes: 'Its size.', files: 'How many files it holds.', problems: 'What stopped it, as in validate.' },
  exits: { [EXIT.ok]: 'Written.', [EXIT.problems]: 'Validate found errors, or the suite is too big; nothing written.' },
  async run({ positionals, flags, cwd }) {
    const project = findProject(cwd, positionals[0]);
    const report = await validateSuite(project);
    const stopped = (message: string | null) => ({
      code: EXIT.problems,
      data: { file: null, bytes: 0, files: 0, problems: report.problems, ...(message ? { error: { code: EXIT.problems, message, fix: null } } : {}) },
      text: [problemsText(report.suite, report.problems), message, 'Nothing was written.'].filter(Boolean).join('\n'),
    });
    if (errors(report.problems).length > 0 || !report.loaded) return stopped(null);
    const suite = report.loaded;

    const name = `${slugFrom(suite.name)}${suite.version ? `-${suite.version.replace(/[^A-Za-z0-9.-]+/g, '-')}` : ''}.dsuite`;
    // A single-level project's folder is the suite itself: the file goes beside it, never inside it.
    const base = project.root === project.suite ? dirname(project.suite) : project.root;
    const out = typeof flags['out'] === 'string' ? resolve(cwd, flags['out']) : base;
    const file = isFolder(out, flags['out']) ? join(out, name) : out;

    let packed: { zip: Uint8Array; files: number };
    try {
      packed = await packDsuite(suite.folder, suite, { includeData: false, personal: false, appVersion: `${CLI_NAME} ${VERSION}`, exportedAt: Date.now() });
    } catch (error) {
      if (error instanceof DsuiteError) return stopped(error.message);
      throw error;
    }
    writeAtomically(file, packed.zip);
    const warnings = report.problems.length;
    return {
      code: EXIT.ok,
      data: { file, bytes: packed.zip.length, files: packed.files, problems: report.problems },
      text: `Wrote ${file}: ${packed.files} files, ${kb(packed.zip.length)}.${warnings > 0 ? `\n${problemsText(report.suite, report.problems)}` : ''}`,
    };
  },
};

/** `--out` names a folder when it is one, or ends with a slash; otherwise it's the file. */
function isFolder(path: string, given: unknown): boolean {
  if (typeof given !== 'string') return true;
  if (/[\\/]$/.test(given)) return true;
  return existsSync(path) && statSync(path).isDirectory();
}

/** Written beside the target, then renamed over it, so a reader never sees half a file. */
function writeAtomically(file: string, data: Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, data);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

const kb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
