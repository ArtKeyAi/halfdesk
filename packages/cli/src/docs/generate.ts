import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { suiteJsonSchema, suiteReference } from '@halfdesk/suite/docs';
import { COMMANDS } from '../commands';
import { cliDoc } from './cli';
import { devLogDoc } from './devlog';
import { servicesDoc } from './services';

/**
 * The generated docs kept in git, by path from `packages/`. `pnpm --filter @halfdesk/cli run docs` writes them
 * (`scripts/docs.mjs`), and a test fails when a committed copy differs. `packages` is passed in because the script
 * runs this from a bundle somewhere else.
 */

/** The worked example REFERENCE.md shows whole, relative to `packages/suite`. */
const FULLER_EXAMPLE = 'examples/blog/suite.yaml';

export function generatedDocs(packages: string): Record<string, string> {
  return {
    'suite/suite.schema.json': `${JSON.stringify(suiteJsonSchema(), null, 2)}\n`,
    'suite/REFERENCE.md': suiteReference({ path: FULLER_EXAMPLE, text: readFileSync(join(packages, 'suite', FULLER_EXAMPLE), 'utf8') }),
    'cli/docs/cli.md': cliDoc(COMMANDS),
    'cli/docs/dev-log.md': devLogDoc(),
    'cli/docs/services.md': servicesDoc(),
  };
}

/** Writes them; returns their paths from `packages/`. */
export function writeGeneratedDocs(packages: string): string[] {
  const docs = generatedDocs(packages);
  for (const [path, text] of Object.entries(docs)) {
    mkdirSync(dirname(join(packages, path)), { recursive: true });
    writeFileSync(join(packages, path), text);
  }
  return Object.keys(docs);
}
