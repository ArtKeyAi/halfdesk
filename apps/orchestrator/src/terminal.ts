import { spawn } from 'node:child_process';
import type { TerminalLaunch } from '@halfdesk/types';
import { findOnPath } from '@halfdesk/agents';

/**
 * Opens a visible terminal window that runs one script: an agent's own sign-in, an official installer the in-app
 * install couldn't finish (Run it in Terminal), or a package-manager install the user clicked. The user sees everything
 * it does. Windows runs the script in PowerShell, macOS in Terminal, and Linux in the first terminal found.
 */
export type LaunchTerminal = (script: string, title: string) => Promise<TerminalLaunch>;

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

const LINUX_TERMINALS: Array<{ name: string; args: (script: string) => string[] }> = [
  { name: 'x-terminal-emulator', args: (script) => ['-e', 'sh', '-c', script] },
  { name: 'gnome-terminal', args: (script) => ['--', 'sh', '-c', script] },
  { name: 'konsole', args: (script) => ['-e', 'sh', '-c', script] },
  { name: 'xfce4-terminal', args: (script) => ['-x', 'sh', '-c', script] },
  { name: 'xterm', args: (script) => ['-e', 'sh', '-c', script] },
];

export const launchTerminal: LaunchTerminal = async (script, title) => {
  console.log(`[orchestrator] Opening a terminal: ${title}`);
  try {
    if (process.platform === 'win32') {
      await detachedSpawn(process.env['ComSpec'] ?? 'cmd.exe', windowsTerminalArgs(script, title));
      return { started: true, command: script, error: null };
    }
    if (process.platform === 'darwin') {
      // A new window opens, but Terminal isn't brought in front of Halfdesk: the app notices by itself when it's done.
      await detachedSpawn('osascript', ['-e', `tell application "Terminal" to do script ${appleScriptString(script)}`]);
      return { started: true, command: script, error: null };
    }
    const keepOpen = `${script}; echo; echo 'Press Enter to close.'; read _`;
    for (const terminal of LINUX_TERMINALS) {
      if (findOnPath(terminal.name).length === 0) continue;
      await detachedSpawn(terminal.name, terminal.args(keepOpen));
      return { started: true, command: script, error: null };
    }
    return { started: false, command: script, error: 'No terminal app was found. Run the command yourself.' };
  } catch (error) {
    return { started: false, command: script, error: (error as Error).message };
  }
};
