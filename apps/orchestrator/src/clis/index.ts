import { addAgentDirs } from '@halfdesk/agents';
import { type CatalogCli, type CliFailure, type CliRun, type CliStatus, type ServiceCatalog, type TerminalLaunch } from '@halfdesk/types';
import { INSTALL_TIMEOUT_MS, readInstallResult, runHidden, startScript, type InstallEnd, type RunHidden, type ScriptHandle } from '../agents/install';
import type { Emit, HandlerGroup } from '../handlers';
import type { LaunchTerminal } from '../terminal';
import { cliScript, installerFor, readSignIn, readStatus, readVersion, typed } from './read';

/**
 * The services' command-line tools (`cli: official`, from the catalog): checked with their own version and status
 * commands, installed with their official installer and signed in with their own sign-in, all with no window (the
 * terminal is the fallback). One install or sign-in per tool at a time. Halfdesk reads only what the tool prints: never
 * a token, never the tool's files. Each check, start, new output and end is a `clis.changed` event.
 */

export type ClisMethod = 'clis.status' | 'clis.check' | 'clis.install' | 'clis.signIn' | 'clis.stop';

/** A status read is reused this long: the connect card, setup and a run's wait all ask. */
const FRESH_MS = 30_000;
const CHECK_TIMEOUT_MS = 30_000;
/** A sign-in waits for the person in the browser. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/** Runs a short command and answers its exit code and what it printed. */
export type Exec = (script: string) => Promise<{ code: number | null; output: string }>;

export interface ClisDeps {
  emit: Emit;
  catalog: () => ServiceCatalog;
  launchTerminal: LaunchTerminal;
  run?: RunHidden;
  exec?: Exec;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

export interface Clis extends HandlerGroup<ClisMethod> {
  /** Checks the tools not checked lately (in parallel). */
  ensure(commands: string[]): Promise<void>;
  /** Installed and signed in, as last checked. */
  signedIn(command: string): boolean;
  /** The tool as last checked (checked now when it never was), or null when the catalog has no such tool. */
  status(command: string): Promise<CliStatus | null>;
  closeAll(): void;
}

/** The real short run: the hidden shell, no input, output collected, killed past its time. */
function execWith(run: RunHidden): Exec {
  return (script) =>
    new Promise((resolve) => {
      let output = '';
      startScript({
        script,
        run,
        timeoutMs: CHECK_TIMEOUT_MS,
        onOutput: (text) => (output = text),
        onEnd: (end) => resolve({ code: end.timedOut ? null : end.code, output: end.output || output }),
      });
    });
}

/** How a sign-in ended, before its status is read: null when it ended by itself without an error. */
export function signInFailure(end: InstallEnd, timeoutMs = SIGN_IN_TIMEOUT_MS): { reason: CliFailure; error: string } | null {
  if (readSignIn(end.output).asks) return { reason: 'needsInput', error: 'The sign-in asked a question it can only get in a terminal.' };
  if (end.spawnError) return { reason: 'start', error: `The sign-in couldn't start: ${end.spawnError}` };
  if (end.stopped) return { reason: 'stopped', error: 'You stopped the sign-in.' };
  if (end.timedOut) return { reason: 'timeout', error: `The sign-in wasn't finished after ${Math.round(timeoutMs / 60_000)} minutes, so Halfdesk stopped it.` };
  if (end.code === 0) return null;
  return { reason: 'exit', error: `The sign-in stopped with an error (exit code ${end.code ?? 'unknown'}).` };
}

export function createClis({ emit, catalog, launchTerminal, run = runHidden, exec, platform = process.platform, env = process.env, now = Date.now }: ClisDeps): Clis {
  const execute = exec ?? execWith(run);
  const statuses = new Map<string, CliStatus>();
  const checking = new Map<string, Promise<CliStatus>>();
  const handles = new Map<string, ScriptHandle>();

  const cliOf = (command: string): CatalogCli | null => catalog().services.find((service) => service.cli?.command === command)?.cli ?? null;
  const known = (command: string): CatalogCli => {
    const cli = cliOf(command);
    if (!cli) throw new Error(`Halfdesk doesn't know the command-line tool "${command}".`);
    return cli;
  };
  const installer = (cli: CatalogCli) => installerFor(cli, platform);

  /** The tool's status before any check, or with what's known kept (a run in progress, the last check). */
  const base = (cli: CatalogCli): CliStatus =>
    statuses.get(cli.command) ?? {
      command: cli.command,
      title: cli.title,
      installed: false,
      version: null,
      signedIn: false,
      account: null,
      installer: installer(cli),
      signInCommand: typed(cli.command, cli.signIn.args),
      signInTerminal: cli.signIn.terminal === true,
      note: cli.note ?? null,
      docs: cli.docs,
      run: null,
      checkedAt: null,
    };

  const publish = (status: CliStatus) => {
    statuses.set(status.command, status);
    emit({ name: 'clis.changed', payload: status });
    return status;
  };
  const updateRun = (command: string, change: Partial<CliRun>) => {
    const current = statuses.get(command);
    if (current?.run) publish({ ...current, run: { ...current.run, ...change } });
  };

  /** Its version, then (installed) its status. Only a change is published. */
  function check(cli: CatalogCli): Promise<CliStatus> {
    const going = checking.get(cli.command);
    if (going) return going;
    const promise = (async () => {
      // The folders installers use go on PATH first, so a tool installed a moment ago is found.
      addAgentDirs(platform, env);
      const version = await execute(cliScript(cli.command, cli.version, platform)).catch(() => ({ code: null, output: '' }));
      const installed = version.code === 0;
      const status = installed ? await execute(cliScript(cli.command, cli.status.args, platform)).catch(() => ({ code: null, output: '' })) : null;
      const read = status ? readStatus(cli, status) : { signedIn: false, account: null };
      const before = base(cli);
      const next: CliStatus = { ...before, installed, version: installed ? readVersion(version.output) : null, ...read, installer: installer(cli), checkedAt: now() };
      const changed = before.checkedAt === null || before.installed !== next.installed || before.signedIn !== next.signedIn || before.account !== next.account || before.version !== next.version;
      if (changed) return publish(next);
      statuses.set(cli.command, next);
      return next;
    })().finally(() => checking.delete(cli.command));
    checking.set(cli.command, promise);
    return promise;
  }

  /** Starts an install or a sign-in, or answers the one going for this tool. */
  function start(cli: CatalogCli, kind: CliRun['kind'], script: string): CliStatus {
    const current = base(cli);
    if (current.run?.state === 'running') return current;
    console.log(`[orchestrator] ${kind === 'install' ? 'Installing' : 'Signing in to'} ${cli.title} in the app.`);
    const shown = kind === 'install' ? script : current.signInCommand;
    const status = publish({ ...current, run: { kind, state: 'running', script: shown, output: '', reason: null, error: null, url: null, code: null, startedAt: now(), endedAt: null } });
    let pressed = false;
    const timeoutMs = kind === 'install' ? INSTALL_TIMEOUT_MS : SIGN_IN_TIMEOUT_MS;
    const handle = startScript({
      script,
      run,
      timeoutMs,
      input: kind === 'signIn',
      onOutput: (output) => {
        if (kind === 'install') return updateRun(cli.command, { output });
        const read = readSignIn(output);
        updateRun(cli.command, { output, url: read.url, code: read.code });
        if (read.asks) handles.get(cli.command)?.stop();
        else if (read.pressEnter && !pressed) {
          pressed = true;
          handles.get(cli.command)?.write('\n');
        }
      },
      onEnd: (end) => void finish(cli, kind, end, timeoutMs),
    });
    handles.set(cli.command, handle);
    return status;
  }

  async function finish(cli: CatalogCli, kind: CliRun['kind'], end: InstallEnd, timeoutMs: number) {
    handles.delete(cli.command);
    let failure = kind === 'install' ? readInstallResult(end, timeoutMs) : signInFailure(end, timeoutMs);
    // Checked either way: a sign-in that ended badly may still have signed in, and the card shows the tool as it is.
    const status = await check(cli);
    if (!failure && kind === 'install' && !status.installed) {
      failure = { reason: 'notFound', error: `The installer finished, but Halfdesk couldn't find ${cli.command} afterwards.` };
    }
    if (kind === 'signIn') {
      if (status.signedIn) failure = null;
      else failure ??= { reason: 'notSignedIn', error: `The sign-in ended, but ${cli.command} still says it isn't signed in.` };
    }
    console.log(`[orchestrator] ${kind === 'install' ? 'Installing' : 'Signing in to'} ${cli.title} ${failure ? `failed (${failure.reason})` : 'worked'}.`);
    const run = statuses.get(cli.command)?.run;
    if (run) publish({ ...status, run: { ...run, output: end.output, state: failure ? 'failed' : 'done', reason: failure?.reason ?? null, error: failure?.error ?? null, endedAt: now() } });
  }

  async function ensure(commands: string[]): Promise<void> {
    const stale = [...new Set(commands)].flatMap((command) => {
      const cli = cliOf(command);
      const last = statuses.get(command)?.checkedAt ?? null;
      return cli && (last === null || now() - last >= FRESH_MS) ? [cli] : [];
    });
    await Promise.all(stale.map((cli) => check(cli).catch(() => null)));
  }

  const inTerminal = (script: string, title: string): Promise<TerminalLaunch> => launchTerminal(script, title);

  return {
    'clis.status': async ({ command }) => {
      const cli = known(command);
      await ensure([command]);
      return base(cli);
    },
    'clis.check': async ({ command }) => check(known(command)),

    'clis.install': async ({ command, terminal = false }) => {
      const cli = known(command);
      const script = installer(cli);
      if (!script) return { started: false, command: '', error: `${cli.title} has no installer Halfdesk can run here. Install it from ${cli.docs}` };
      if (terminal) return inTerminal(script, `Install ${cli.title}`);
      start(cli, 'install', script);
      return { started: true, command: script, error: null };
    },

    'clis.signIn': async ({ command, terminal = false }) => {
      const cli = known(command);
      const status = await check(cli);
      if (!status.installed) return { started: false, command: '', error: `${cli.title} isn't installed yet: install it first.` };
      if (terminal || cli.signIn.terminal) return inTerminal(typed(cli.command, cli.signIn.args), `Sign in to ${cli.title}`);
      start(cli, 'signIn', cliScript(cli.command, cli.signIn.args, platform));
      return { started: true, command: status.signInCommand, error: null };
    },

    'clis.stop': async ({ command }) => {
      const cli = known(command);
      handles.get(cli.command)?.stop();
      return base(cli);
    },

    ensure,
    signedIn: (command) => {
      const status = statuses.get(command);
      return !!status?.installed && status.signedIn;
    },
    async status(command) {
      const cli = cliOf(command);
      if (!cli) return null;
      await ensure([command]);
      return base(cli);
    },
    closeAll: () => handles.forEach((handle) => handle.stop()),
  };
}
