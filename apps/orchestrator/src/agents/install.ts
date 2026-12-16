import { homedir } from 'node:os';
import { childEnv, killTree, spawnAgent } from '@halfdesk/agents';
import { AGENT_PROGRAMS, AgentId, type AgentInstall, type InstallFailure } from '@halfdesk/types';
import { z } from 'zod';
import type { Emit } from '../handlers';

/**
 * An agent's official install script, run inside Halfdesk with no window: PowerShell on Windows, a login bash
 * elsewhere. It gets no input, so a script that asks for a password or an answer fails at once instead of waiting.
 * Its output streams to the Agents page (Show details); when it ends, the agent is checked at once.
 */

export const INSTALL_TIMEOUT_MS = 10 * 60_000;
const OUTPUT_LIMIT = 64 * 1024;
const EMIT_EVERY_MS = 200;

/** The hidden process for a script. Windows: UTF-8 output, and no progress bars (they slow PowerShell 5's downloads). */
export function installCommand(script: string, platform: NodeJS.Platform): { file: string; args: string[] } {
  if (platform === 'win32') {
    const command = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ProgressPreference = 'SilentlyContinue'; ${script}`;
    return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')] };
  }
  return { file: 'bash', args: ['-lc', script] };
}

/**
 * Windows PowerShell writes errors to a piped stderr as CLIXML (`#< CLIXML <Objs><S S="Error">…</S></Objs>`), even
 * with `-OutputFormat Text`: this turns them back into the text a console shows. An unfinished block is dropped until
 * the rest arrives.
 */
function decodeClixml(raw: string): string {
  const text = (value: string) =>
    value
      .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  return raw
    .replace(/#< CLIXML\r?\n?/g, '')
    .replace(/<Objs\b[^>]*>([\s\S]*?)(?:<\/Objs>|$)/g, (_, body: string) => [...body.matchAll(/<S S="[^"]*">([\s\S]*?)<\/S>/g)].map((match) => text(match[1] ?? '')).join(''));
}

/** Output as a terminal would show it: no colour or cursor codes, and a line redrawn with `\r` keeps its last text. */
export function cleanOutput(raw: string): string {
  return decodeClixml(raw)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/\r+$/, '');
      return trimmed.slice(trimmed.lastIndexOf('\r') + 1);
    })
    .join('\n');
}

/** What a script prints when it wanted a password or an answer it can't get here (sudo, a prompt, PowerShell's Read-Host). */
const ASKED = [
  /sudo: .*(?:password|terminal) is required/i,
  /sudo: no tty present/i,
  /\/dev\/tty: (?:No such device|Device not configured)/i,
  /NonInteractive mode/i,
  /^\s*password\s*:/im,
];

export interface InstallEnd {
  /** The exit code; null when it was killed or never started. */
  code: number | null;
  spawnError: string | null;
  timedOut: boolean;
  stopped: boolean;
  output: string;
}

/** How an install ended: null when it worked, else why it failed, in words for the row. */
export function readInstallResult(end: InstallEnd, timeoutMs = INSTALL_TIMEOUT_MS): { reason: InstallFailure; error: string } | null {
  if (end.spawnError) return { reason: 'start', error: `The installer couldn't start: ${end.spawnError}` };
  if (end.stopped) return { reason: 'stopped', error: 'You stopped the install.' };
  if (end.timedOut) return { reason: 'timeout', error: `The installer was still running after ${Math.round(timeoutMs / 60_000)} minutes, so Halfdesk stopped it.` };
  if (end.code === 0) return null;
  if (ASKED.some((pattern) => pattern.test(end.output))) {
    return { reason: 'needsInput', error: 'The installer asked for a password or an answer, which it can only get in a terminal.' };
  }
  return { reason: 'exit', error: `The installer stopped with an error (exit code ${end.code ?? 'unknown'}).` };
}

/** A started script: its output as it comes, its end, and a way to end it early. */
export interface HiddenRun {
  done: Promise<{ code: number | null; spawnError: string | null }>;
  kill(): Promise<void>;
  /** Writes to its input: only a run started with `input` has one (a CLI's sign-in answering "Press Enter"). */
  write?(text: string): void;
}
export type RunHidden = (script: string, onOutput: (text: string) => void, options?: { input?: boolean }) => HiddenRun;

/**
 * The real runner: no window, no input (unless `input`), its own process group (so no terminal to ask on), killed
 * with everything it started.
 */
export const runHidden: RunHidden = (script, onOutput, { input = false } = {}) => {
  const { file, args } = installCommand(script, process.platform);
  let child: ReturnType<typeof spawnAgent>;
  try {
    child = spawnAgent(file, args, { cwd: homedir(), env: childEnv() });
  } catch (error) {
    return { done: Promise.resolve({ code: null, spawnError: (error as Error).message }), kill: async () => {} };
  }
  if (!input) child.stdin.end();
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8').on('data', onOutput);
  child.stderr.setEncoding('utf8').on('data', onOutput);
  const done = new Promise<{ code: number | null; spawnError: string | null }>((resolve) => {
    child.once('error', (error) => resolve({ code: null, spawnError: error.message }));
    child.once('close', (code) => resolve({ code, spawnError: null }));
  });
  return {
    done,
    kill: () => (child.pid === undefined ? Promise.resolve() : killTree(child.pid)),
    write: (text) => {
      if (input && child.stdin.writable) child.stdin.write(text);
    },
  };
};

/** A test instance's stand-in scripts (`HALFDESK_TEST_INSTALL`: `{ "<agentId>": "<script>" }`), so a live check installs nothing real. */
export function testInstallScript(agentId: AgentId, env: NodeJS.ProcessEnv): string | null {
  const raw = env['HALFDESK_TEST_INSTALL'];
  if (env['HALFDESK_TEST_INSTANCE'] !== '1' || !raw) return null;
  try {
    return z.partialRecord(AgentId, z.string()).parse(JSON.parse(raw))[agentId] ?? null;
  } catch {
    console.error('[orchestrator] Ignored HALFDESK_TEST_INSTALL: it must be a JSON object of scripts per agent.');
    return null;
  }
}

export interface InstallsDeps {
  emit: Emit;
  /** Checks the agent once its script exited cleanly: is it there now? */
  detect: (agentId: AgentId) => Promise<{ installed: boolean }>;
  run?: RunHidden;
  timeoutMs?: number;
  now?: () => number;
}

/** A started hidden script: stop it early, or write to its input (when started with `input`). */
export interface ScriptHandle {
  stop(): void;
  write(text: string): void;
}

/**
 * Runs a script with no window and streams its cleaned output (at most every 200 ms) until it ends once: by itself,
 * past its time limit, or stopped. Agents' and command-line tools' installs, and tools' sign-ins, run this way.
 */
export function startScript({
  script,
  run,
  timeoutMs,
  input = false,
  onOutput,
  onEnd,
}: {
  script: string;
  run: RunHidden;
  timeoutMs: number;
  input?: boolean;
  onOutput: (output: string) => void;
  onEnd: (end: InstallEnd) => void;
}): ScriptHandle {
  let raw = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    onOutput(cleanOutput(raw).slice(-OUTPUT_LIMIT));
  };
  const hidden = run(
    script,
    (text) => {
      raw = (raw + text).slice(-OUTPUT_LIMIT * 2);
      timer ??= setTimeout(flush, EMIT_EVERY_MS);
    },
    input ? { input } : undefined,
  );
  let stopped = false;
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    void hidden.kill();
  }, timeoutMs);
  void hidden.done.then(({ code, spawnError }) => {
    clearTimeout(deadline);
    if (timer) clearTimeout(timer);
    onEnd({ code, spawnError, timedOut, stopped, output: cleanOutput(raw).slice(-OUTPUT_LIMIT) });
  });
  return {
    stop: () => {
      stopped = true;
      void hidden.kill();
    },
    write: (text) => hidden.write?.(text),
  };
}

/** One install per agent at a time; the last one stays readable until the next (`agents.installs`). */
export function createInstalls({ emit, detect, run = runHidden, timeoutMs = INSTALL_TIMEOUT_MS, now = Date.now }: InstallsDeps) {
  const installs = new Map<AgentId, AgentInstall>();
  const stops = new Map<AgentId, () => void>();
  const publish = (install: AgentInstall) => {
    installs.set(install.agentId, install);
    emit({ name: 'agents.installChanged', payload: install });
  };

  /** Starts the script, or returns the install already going for this agent. */
  function start(agentId: AgentId, script: string): AgentInstall {
    const going = installs.get(agentId);
    if (going?.state === 'running') return going;
    console.log(`[orchestrator] Installing ${AGENT_PROGRAMS[agentId]} in the app.`);
    let install: AgentInstall = { agentId, state: 'running', script, output: '', reason: null, error: null, startedAt: now(), endedAt: null };
    publish(install);
    const handle = startScript({
      script,
      run,
      timeoutMs,
      onOutput: (output) => {
        install = { ...install, output };
        publish(install);
      },
      onEnd: (end) =>
        void (async () => {
          stops.delete(agentId);
          let failure = readInstallResult(end, timeoutMs);
          if (!failure) {
            const found = await detect(agentId).catch(() => ({ installed: false }));
            if (!found.installed) {
              failure = { reason: 'notFound', error: `The installer finished, but Halfdesk couldn't find ${AGENT_PROGRAMS[agentId]} afterwards.` };
            }
          }
          console.log(`[orchestrator] Installing ${AGENT_PROGRAMS[agentId]} ${failure ? `failed (${failure.reason})` : 'worked'}.`);
          publish({ ...install, output: end.output, state: failure ? 'failed' : 'done', reason: failure?.reason ?? null, error: failure?.error ?? null, endedAt: now() });
        })(),
    });
    stops.set(agentId, handle.stop);
    return install;
  }

  return {
    start,
    stop: (agentId: AgentId) => stops.get(agentId)?.(),
    list: () => [...installs.values()],
    get: (agentId: AgentId) => installs.get(agentId) ?? null,
  };
}

export type Installs = ReturnType<typeof createInstalls>;
