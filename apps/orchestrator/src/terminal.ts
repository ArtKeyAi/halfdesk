import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TerminalLaunch } from '@halfdesk/types';
import { findOnPath } from '@halfdesk/agents';

/**
 * Opens a visible terminal window that runs one script: an agent's own sign-in, an official installer the in-app
 * install couldn't finish (Run it in Terminal), or a package-manager install the user clicked. The user sees everything
 * it does. Windows runs the script in PowerShell, macOS in Terminal, and Linux in the first terminal found.
 * `onClosed` watches the window: it's called with the launch's `id` once the person closes it.
 */
export type LaunchTerminal = (script: string, title: string, onClosed?: (id: string) => void) => Promise<TerminalLaunch>;

/**
 * A detached child of the console-less orchestrator gets no console on Windows, so PowerShell would never run.
 * `cmd /c start` always opens a new console window, and `-EncodedCommand` (UTF-16LE base64) means no quoting can
 * break the script. Every argument is a plain token, so they reach cmd verbatim (`start ""` keeps an empty title).
 */
export function windowsTerminalArgs(script: string, title: string): string[] {
  const command = `$Host.UI.RawUI.WindowTitle = '${title.replace(/'/g, "''")}'; ${script}`;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  return ['/d', '/c', 'start', '""', 'powershell.exe', '-NoExit', '-NoProfile', '-EncodedCommand', encoded];
}

/** `windowsHide` hides only the short-lived cmd; both Windows options are ignored elsewhere. */
function detachedSpawn(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, shell: false });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Each terminal's title and command options. `x-terminal-emulator` takes `-T` and `-e` (Debian policy 11.8.3), xterm
 * the same, with `-e` last. Konsole documents no title option, so its window keeps its own.
 */
export const LINUX_TERMINALS: Array<{ name: string; args: (script: string, title: string) => string[] }> = [
  { name: 'x-terminal-emulator', args: (script, title) => ['-T', title, '-e', 'sh', '-c', script] },
  { name: 'gnome-terminal', args: (script, title) => [`--title=${title}`, '--', 'sh', '-c', script] },
  { name: 'konsole', args: (script) => ['-e', 'sh', '-c', script] },
  { name: 'xfce4-terminal', args: (script, title) => [`--title=${title}`, '-x', 'sh', '-c', script] },
  { name: 'xterm', args: (script, title) => ['-T', title, '-e', 'sh', '-c', script] },
];

/**
 * The script's first step: it writes its shell's process id to `file`, so the window can be watched. Linux runs it in
 * `sh`. macOS Terminal types it into the person's own shell, which may be fish (no `$$`), so a child `sh` writes its
 * parent's id. Windows writes PowerShell's own.
 */
export function pidStep(file: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `Set-Content -LiteralPath '${file.replace(/'/g, "''")}' -Value $PID; `;
  const quoted = `'${file.replace(/'/g, `'\\''`)}'`;
  return platform === 'darwin' ? `/bin/sh -c 'echo $PPID' > ${quoted}; ` : `echo $$ > ${quoted}; `;
}

export const WATCH_EVERY_MS = 2_000;
/** A script that hasn't written its id by then never will (its shell couldn't write the file). */
const PID_WAIT_MS = 30_000;
/** As long as the Agents row waits for a terminal by itself. */
const WATCH_FOR_MS = 10 * 60_000;

/** One look at a watched window: `closed` once its shell has ended; `stop` when watching it can't tell anything more. */
export function lookAtTerminal(pid: number | null, isAlive: (pid: number) => boolean, elapsed: number): 'watching' | 'closed' | 'stop' {
  if (pid === null) return elapsed >= PID_WAIT_MS ? 'stop' : 'watching';
  if (!isAlive(pid)) return 'closed';
  return elapsed >= WATCH_FOR_MS ? 'stop' : 'watching';
}

/** Signal 0 only asks whether the process exists, on Windows too. EPERM means it does, under another user. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function readPid(file: string): Promise<number | null> {
  const pid = Number.parseInt((await readFile(file, 'utf8').catch(() => '')).trim(), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function watchWindow(file: string, onClosed: () => void): void {
  const since = Date.now();
  let pid: number | null = null;
  const look = async () => {
    pid ??= await readPid(file);
    const next = lookAtTerminal(pid, isAlive, Date.now() - since);
    if (next === 'watching') {
      setTimeout(() => void look(), WATCH_EVERY_MS).unref();
      return;
    }
    await rm(file, { force: true }).catch(() => {});
    if (next === 'closed') onClosed();
  };
  setTimeout(() => void look(), WATCH_EVERY_MS).unref();
}

export const launchTerminal: LaunchTerminal = async (script, title, onClosed) => {
  console.log(`[orchestrator] Opening a terminal: ${title}`);
  const id = onClosed ? randomBytes(4).toString('hex') : null;
  const pidFile = id ? join(tmpdir(), `halfdesk-${id}.pid`) : null;
  const run = pidFile ? `${pidStep(pidFile, process.platform)}${script}` : script;
  const started = (): TerminalLaunch => {
    if (id && pidFile && onClosed) watchWindow(pidFile, () => onClosed(id));
    return { started: true, command: script, error: null, ...(id ? { id } : {}) };
  };
  try {
    if (process.platform === 'win32') {
      await detachedSpawn(process.env['ComSpec'] ?? 'cmd.exe', windowsTerminalArgs(run, title));
      return started();
    }
    if (process.platform === 'darwin') {
      // A new window opens, but Terminal isn't brought in front of Halfdesk: the app notices by itself when it's done.
      await detachedSpawn('osascript', ['-e', `tell application "Terminal" to do script ${appleScriptString(run)}`]);
      return started();
    }
    const keepOpen = `${run}; echo; echo 'Press Enter to close.'; read _`;
    for (const terminal of LINUX_TERMINALS) {
      if (findOnPath(terminal.name).length === 0) continue;
      await detachedSpawn(terminal.name, terminal.args(keepOpen, title));
      return started();
    }
    return { started: false, command: script, error: 'No terminal app was found. Run the command yourself.' };
  } catch (error) {
    return { started: false, command: script, error: (error as Error).message };
  }
};
