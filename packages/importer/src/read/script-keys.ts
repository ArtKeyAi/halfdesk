import { EnvName } from '@halfdesk/suite';
import { PLUGIN_VARS, RESERVED_ENV } from '../names';

/**
 * Keys a script reads by a literal name: `process.env.X`, `process.env['X']`, `os.environ['X']`,
 * `os.environ.get('X')`, `os.getenv('X')` and `$env:X`. Only the suite's own code counts (never tests, CI, docs or
 * examples), a commented-out read isn't a read, and only a name a secret or sign-in goes by is a key: settings
 * (`*_DEBUG`, `*_TIMEOUT`, `*_DIR`) and what the system or a CI sets aren't. A name built at run time can't be seen;
 * the import agent declares those.
 */

const READS = [
  /\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /\bprocess\.env\[\s*['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]\s*\]/g,
  /\bos\.environ\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /\bos\.environ\.get\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /\bos\.getenv\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /\$env:([A-Za-z_][A-Za-z0-9_]*)/gi,
];

/** Files that aren't the suite's own: tests, CI, docs, examples and benchmarks. */
const NOT_OWN =
  /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?|evals?|examples?|benchmarks?|docs|\.github|\.gitlab|\.circleci)\/|(?:^|\/)(?:test_[^/]*|conftest\.py|[^/]*[._-](?:tests?|spec)\.[^/]+)$/i;

export function isSuiteOwn(path: string): boolean {
  return !NOT_OWN.test(path);
}

/** What a secret or a sign-in is called: `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_LOGIN`, an account `*_ID`. */
const CREDENTIAL = /(?:^|_)(?:KEYS?|TOKENS?|SECRETS?|PASSWORD|PASSWD|PAT|CREDENTIALS?|COOKIES?|LOGIN|USERNAME|ID|DSN)$/;
/** What a CI sets (GitHub's own token aside). */
const CI = /^(?:GITHUB|RUNNER|ACTIONS|GITLAB|CI|CIRCLE|BUILDKITE)_/;
/** System names a credential's pattern would let through. */
const SYSTEM = new Set(['PROCESSOR_IDENTIFIER', 'SESSION_ID', 'TERM_SESSION_ID', 'WT_SESSION_ID', 'INVOCATION_ID', 'SSH_AUTH_SOCK']);

/** Whether an environment variable name is a key the suite needs, as opposed to a setting or the system's. */
export function isKeyName(name: string): boolean {
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name) || !EnvName.safeParse(name).success) return false;
  if (RESERVED_ENV.has(name) || PLUGIN_VARS.has(name) || SYSTEM.has(name) || name.startsWith('CLAUDE') || name.startsWith('HALFDESK_')) return false;
  if (CI.test(name) && !/^GITHUB_(?:TOKEN|PAT)$/.test(name)) return false;
  // `MAX_TOKENS` counts a model's tokens.
  return CREDENTIAL.test(name) && !/(?:^|_)(?:MAX|MIN|NUM|TOTAL)_TOKENS$/.test(name);
}

/** Whole-line comments (`#`, `//`, `/*`, ` * `, `--`, `REM`) and Python docstrings that start a line. */
function withoutComments(text: string): string {
  return text
    .replace(/^[ \t]*[rRbBuU]?("""|''')[\s\S]*?\1/gm, '')
    .split('\n')
    .filter((line) => !/^\s*(?:#|\/\/|\/\*|\*|--|rem\s)/i.test(line))
    .join('\n');
}

/** Key names a script's text reads. */
export function scriptKeyNames(text: string): string[] {
  const code = withoutComments(text);
  const names = new Set<string>();
  for (const pattern of READS) {
    for (const match of code.matchAll(pattern)) if (isKeyName(match[1]!)) names.add(match[1]!);
  }
  return [...names].sort();
}
