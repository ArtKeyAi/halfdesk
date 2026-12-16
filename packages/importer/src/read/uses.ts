import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { listFiles, looksLikeText } from '../files';
import type { McpUse, OutsideFiles } from '../summary';
import { addKey, addScript, runsFor, type Bag } from './collect';
import { keptTarget } from './keep';
import { cliCommandsIn } from './cli-uses';
import { newUses } from './mcp-needs';
import { CODE_EXT } from './scan';
import { isSuiteOwn, scriptKeyNames } from './script-keys';

/**
 * What the kept files and the outside files use, once the keep plan is known: every code file is listed as a script,
 * the suite's own scripts' reads of a key become optional keys, `mcp__<server>__…` names in the instructions
 * become MCP uses, and the catalog's command-line tools they run (`gh pr create`) become CLI uses. Docs, changelogs, tests, data and code never make an MCP use.
 */

const TEXT_EXT = /\.(md|markdown|mdx|txt|ya?ml|toml|jsonc?)$/i;
const PROSE_EXT = /\.(md|markdown|mdx|txt)$/i;
/** Markdown that documents the source or keeps its data, not what its agents follow. */
const NOT_INSTRUCTIONS =
  /(?:^|\/)(?:README|CHANGELOG|CHANGES|HISTORY|CONTRIBUTING|CONTRIBUTORS|CODE_OF_CONDUCT|SECURITY|LICENSE|NOTICE|AUTHORS|CITATION)[^/]*$|(?:^|\/)(?:changelog\.d|data|outputs?|reports?|logs?|runs|results)\//i;
const SCAN_LIMIT = 1024 * 1024;

/** Every file under the outside copy that belongs to a candidate, as suite paths. */
export async function outsideCopied(outside: OutsideFiles): Promise<string[]> {
  const files = await listFiles(outside.dir);
  return files.filter((path) => outside.files.some((file) => path === file.to || path.startsWith(`${file.to}/`)));
}

/** `texts`: rules and written instructions, which aren't kept files but still say what the steps use. */
export async function scanUses(
  bag: Bag,
  outside: { dir: string; copied: string[] } | null,
  texts: Array<{ text: string; foundIn: string }>,
): Promise<{ mcp: McpUse[]; clis: string[] }> {
  const uses = newUses();
  const clis = new Set<string>();
  const add = (text: string, foundIn: string) => {
    uses.add(text, foundIn);
    for (const command of cliCommandsIn(text)) clis.add(command);
  };
  for (const { text, foundIn } of texts) add(text, foundIn);
  for (const agent of bag.agents) {
    add([agent.body, ...(agent.tools ?? [])].join('\n'), agent.file);
  }
  const listed = new Set(bag.scripts.map((script) => script.path));
  const files = [
    ...[...bag.files].sort().filter((path) => keptTarget(bag.keep, path) !== null).map((path) => ({ path, full: join(bag.root, ...path.split('/')), outside: false })),
    ...(outside?.copied ?? []).map((path) => ({ path, full: join(outside!.dir, ...path.split('/')), outside: true })),
  ];
  for (const file of files) {
    const code = CODE_EXT.test(file.path);
    if (!code && !TEXT_EXT.test(file.path)) continue;
    if (code && !listed.has(file.path)) {
      addScript(bag, { path: file.path, kind: 'script', runs: runsFor(file.path), when: null, detail: file.outside ? 'outside script' : 'script' });
      listed.add(file.path);
    }
    const instructions = PROSE_EXT.test(file.path) && isSuiteOwn(file.path) && !NOT_INSTRUCTIONS.test(file.path);
    if (!instructions && !(code && isSuiteOwn(file.path))) continue;
    if ((await stat(file.full)).size > SCAN_LIMIT) continue;
    const data = await readFile(file.full);
    if (!looksLikeText(data)) continue;
    const text = data.toString('utf8');
    if (instructions) add(text, file.path);
    else for (const name of scriptKeyNames(text)) addKey(bag, name, file.path, { required: false });
  }
  return { mcp: uses.list(), clis: [...clis] };
}
