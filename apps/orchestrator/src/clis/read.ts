import type { CatalogCli } from '@halfdesk/types';

/**
 * Reading what a command-line tool prints: its version, its own status command, and what its sign-in asks for (a page,
 * a one-time code, "Press Enter"). Pure, for tests. Halfdesk reads only this output, never the tool's files or tokens.
 */

/**
 * The tool's command as the hidden shell runs it (PowerShell on Windows, bash elsewhere). Each part is single-quoted:
 * the catalog's arguments hold no quotes (`CatalogCli`). On Windows, PATH also gets the system's and the user's saved
 * PATH after the app's own, so a tool an installer just added is found without restarting Halfdesk.
 */
export function cliScript(command: string, args: string[], platform: NodeJS.Platform): string {
  const quoted = [command, ...args].map((part) => `'${part}'`).join(' ');
  if (platform !== 'win32') return quoted;
  const saved = "[Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')";
  // A missing program throws instead of setting an exit code: 127, as bash says.
  return `$env:Path = $env:Path + ';' + ${saved}; try { & ${quoted} } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 127 }; exit $LASTEXITCODE`;
}

/** The command as a person would type it: `gh auth login --web`. */
export const typed = (command: string, args: string[]): string => [command, ...args].join(' ');

/** The catalog's install script for this system, or null when it has none. */
export function installerFor(cli: CatalogCli, platform: NodeJS.Platform): string | null {
  return platform === 'win32' || platform === 'darwin' || platform === 'linux' ? cli.install[platform] : null;
}

/** The first version number it printed (`gh version 2.62.0 (2026-11-14)` → 2.62.0). */
export function readVersion(output: string): string | null {
  return /(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/.exec(output)?.[1] ?? null;
}

/**
 * Its status command's answer: signed in when it exited with 0 and printed something (some tools exit 0 either way and
 * print the account only when there is one: `gcloud auth list --format=value(account)`). The catalog's `account`
 * pattern, when it matches, gives the account shown.
 */
export function readStatus(cli: Pick<CatalogCli, 'status'>, result: { code: number | null; output: string }): { signedIn: boolean; account: string | null } {
  if (result.code !== 0 || result.output.trim() === '') return { signedIn: false, account: null };
  const match = cli.status.account ? new RegExp(cli.status.account, 'm').exec(result.output) : null;
  return { signedIn: true, account: match?.[1]?.trim() || null };
}

/** A code it asks to enter on the page: `one-time code: ABCD-1234`, `code is: enjoy-enough-outwit-win`. */
const CODE = /\bcode\b(?:\s+is)?\s*[:=]?\s*\(?([A-Za-z0-9]{3,}(?:-[A-Za-z0-9]{2,}){1,5})\b/i;
/** It waits for Enter before it opens the browser itself. */
const PRESS_ENTER = /press\s+(?:enter|return)\b/i;
/**
 * It asks for an answer only a terminal can give: a question (gh's and Vercel's `? Choose…`), a code or password typed
 * back, or a yes/no. Halfdesk doesn't answer those: the card offers the sign-in in a terminal instead.
 */
const QUESTION = [/^\?\s+\S/m, /\benter (?:your |the )?(?:verification |one-time |authentication |authorization )?(?:code|token|password)\b[^\n]*:\s*$/im, /\(y\/n\)\s*$/im, /^\s*password\s*:/im];

export interface SignInRead {
  /** The page to finish it on (https). */
  url: string | null;
  code: string | null;
  /** It says "Press Enter" (to open the browser): Halfdesk presses it once. */
  pressEnter: boolean;
  /** It asked something only a terminal can answer. */
  asks: boolean;
}

/** What a sign-in has printed so far asks for. */
export function readSignIn(output: string): SignInRead {
  const url = /https:\/\/[^\s"'<>]+/.exec(output)?.[0]?.replace(/[).,;:!?\]]+$/, '') ?? null;
  return {
    url,
    code: CODE.exec(output)?.[1] ?? null,
    pressEnter: PRESS_ENTER.test(output),
    asks: QUESTION.some((pattern) => pattern.test(output)),
  };
}
