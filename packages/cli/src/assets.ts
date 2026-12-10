import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError, EXIT } from './output';

/**
 * Everything the CLI reads at run time is under `dist/`, written by `scripts/build.mjs`:
 * - `cli.mjs`, and `dev-page.js` (the page `halfdesk dev` serves around the frame);
 * - `runtime/`: the app's frame runtime (`runtime.js`, `kit.css`) and the kit's class list (`classes.json`);
 * - `sdk/`: the SDK's declarations and `tsconfig.check.json`, exactly as the app's type check uses them. A project's
 *   tsconfig extends `halfdesk/dist/sdk/tsconfig.check.json`, so the editor reads the same files;
 * - `suite.schema.json` (from `packages/suite`), for editors;
 * - `docs/`: one Markdown file per topic (`DOC_TOPICS`), and `llms.txt` / `llms-full.txt` beside them;
 * - `template/` (the project `new` writes), `skill/` (the skill), `examples/` (the five worked examples).
 * The type checker is TypeScript 7's native compiler, from the `typescript` dependency's per-platform package.
 */

const here = dirname(fileURLToPath(import.meta.url));
const bundled = existsSync(join(here, 'runtime'));
/** `dist/` when bundled; from `src/` (the repo's tests), the built `dist/` beside it. */
const dist = bundled ? here : join(here, '..', 'dist');
/** The template and the skill: from `src/`, the package's own folders, so the tests never read a stale copy. */
const own = bundled ? dist : join(here, '..');

export const assets = {
  dist,
  runtimeJs: join(dist, 'runtime', 'runtime.js'),
  kitCss: join(dist, 'runtime', 'kit.css'),
  classes: join(dist, 'runtime', 'classes.json'),
  sdk: join(dist, 'sdk'),
  devPage: join(dist, 'dev-page.js'),
  schema: join(dist, 'suite.schema.json'),
  docs: join(dist, 'docs'),
  llms: join(dist, 'llms.txt'),
  llmsFull: join(dist, 'llms-full.txt'),
  template: join(own, 'template'),
  skill: join(own, 'skill'),
  examples: join(dist, 'examples'),
};

/**
 * The docs, by topic: `halfdesk docs <topic>` prints `dist/docs/<file>`. Where each comes from in the repo (the build
 * copies or generates them):
 * - reference: `packages/suite/REFERENCE.md`, generated from the zod manifest;
 * - authoring: `packages/dashboard/AUTHORING.md`;
 * - guide, agents: `packages/cli/docs/first-suite.md`, `agents.md`, written by hand;
 * - cli, dev-log: `packages/cli/docs/cli.md`, `dev-log.md`, generated from the command table and `devlog.ts`;
 * - services: `packages/cli/docs/services.md`, generated from the service catalog and the connection helper's contract;
 * - examples: generated at build from the examples' `suite.yaml`.
 */
export const DOC_TOPICS = {
  reference: 'reference.md',
  authoring: 'authoring.md',
  guide: 'first-suite.md',
  services: 'services.md',
  agents: 'agents.md',
  cli: 'cli.md',
  'dev-log': 'dev-log.md',
  examples: 'examples.md',
} as const;
export type DocTopic = keyof typeof DOC_TOPICS;

/** The native TypeScript compiler, found as `packages/dashboard/scripts/check-types.mjs` finds it. */
export function findTsc(): string {
  const require = createRequire(import.meta.url);
  try {
    const typescript = require.resolve('typescript/package.json');
    const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
    const compiler = dirname(realpathSync(createRequire(typescript).resolve(`${platform}/package.json`)));
    const tsc = join(compiler, 'lib', process.platform === 'win32' ? 'tsc.exe' : 'tsc');
    if (existsSync(tsc)) return tsc;
  } catch {
    // Reported below.
  }
  throw new CliError(
    EXIT.environment,
    `The TypeScript compiler for ${process.platform}-${process.arch} isn't installed beside this CLI.`,
    'Reinstall the CLI (npm install) so npm adds the compiler for this system, or run validate with --no-dashboard.',
  );
}
