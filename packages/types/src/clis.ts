import { z } from 'zod';
import { InstallFailure } from './agents';
import { TerminalLaunch } from './environment';
import type { Contract } from './rpc';

/**
 * Command-line tools a suite's agents run (`gh`, `gcloud`), from the service catalog (`CatalogCli`): installed with
 * their official installer and signed in with their own sign-in, both run inside Halfdesk with no window. Halfdesk only
 * reads what each tool prints (its version, its status command, the page and code its sign-in asks for); it never
 * handles a token or reads the tool's files. The connect card shows them for services with `cli: official`.
 */

export const CliCommand = z.string().regex(/^[a-z][a-z0-9._-]{0,39}$/, 'Use the program name, such as gh.');
export type CliCommand = z.infer<typeof CliCommand>;

/**
 * Why a tool's sign-in failed, besides how an install can (`InstallFailure`): `notSignedIn`, it ended but the tool's
 * status still says signed out.
 */
export const CliFailure = z.union([InstallFailure, z.literal('notSignedIn')]);
export type CliFailure = z.infer<typeof CliFailure>;

/** A tool's in-app install or sign-in: what it runs, what it has said so far, and how it ended. */
export const CliRun = z.object({
  kind: z.enum(['install', 'signIn']),
  state: z.enum(['running', 'done', 'failed']),
  /** What it runs, as a person would type it in a terminal. */
  script: z.string(),
  output: z.string(),
  reason: CliFailure.nullable(),
  error: z.string().nullable(),
  /** A sign-in's page to finish it in the browser, as the tool printed it (https). */
  url: z.string().nullable(),
  /** The one-time code it printed to enter on that page, such as `ABCD-1234`. */
  code: z.string().nullable(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
});
export type CliRun = z.infer<typeof CliRun>;

/** A tool as last checked, with its latest install or sign-in. */
export const CliStatus = z.object({
  command: CliCommand,
  title: z.string(),
  /** Its version answered. */
  installed: z.boolean(),
  version: z.string().nullable(),
  /** Its own status command says it's signed in. */
  signedIn: z.boolean(),
  /** Who it's signed in as, from that status; null when it doesn't say. */
  account: z.string().nullable(),
  /** Its official install for this system, as it runs; null when there's none that runs without a window (`docs` then). */
  installer: z.string().nullable(),
  /** Its sign-in, as it runs. */
  signInCommand: z.string(),
  /** It signs in only in a terminal (it asks for a code typed back): Sign in opens one, and the card checks until it's signed in. */
  signInTerminal: z.boolean(),
  /** A line to show with Install, such as the systems it runs on. */
  note: z.string().nullable(),
  docs: z.string(),
  run: CliRun.nullable(),
  /** When it was last checked; null before the first check. */
  checkedAt: z.number().nullable(),
});
export type CliStatus = z.infer<typeof CliStatus>;

const command = z.object({ command: CliCommand });

export const clisApi = {
  /** The tool as last checked, with its install or sign-in going now (checked first when it wasn't lately). */
  'clis.status': { params: command, result: CliStatus },
  /** Checks the tool now: installed, its version, signed in and as whom. */
  'clis.check': { params: command, result: CliStatus },
  /**
   * Installs the tool with its official installer, with no window; follow it with `clis.changed` (it's checked once
   * it ends). `terminal`: the same install in a visible terminal instead, where it can ask for a password.
   */
  'clis.install': { params: command.extend({ terminal: z.boolean().optional() }), result: TerminalLaunch },
  /**
   * Starts the tool's own sign-in, with no window: it opens the browser, or prints a page and a code the card shows.
   * Halfdesk checks the tool's status once it ends. `terminal`: the same sign-in in a visible terminal instead.
   */
  'clis.signIn': { params: command.extend({ terminal: z.boolean().optional() }), result: TerminalLaunch },
  /** Stops the tool's install or sign-in that's running. */
  'clis.stop': { params: command, result: CliStatus },
} satisfies Contract;
export type ClisApi = typeof clisApi;

/**
 * What the connect card offers next for a tool: Install (or its page when there's no installer), Sign in, or nothing
 * (signed in); `installing` and `signingIn` while that runs.
 */
export type CliStep = 'install' | 'installPage' | 'installing' | 'signIn' | 'signingIn' | 'signedIn';

export function cliStep(status: Pick<CliStatus, 'installed' | 'signedIn' | 'installer' | 'run'>): CliStep {
  const running = status.run?.state === 'running' ? status.run.kind : null;
  if (running === 'install') return 'installing';
  if (!status.installed) return status.installer ? 'install' : 'installPage';
  if (running === 'signIn') return 'signingIn';
  return status.signedIn ? 'signedIn' : 'signIn';
}
