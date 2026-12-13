import { describe, expect, it } from 'vitest';
import { LINUX_TERMINALS, lookAtTerminal, pidStep, windowsTerminalArgs } from './terminal';

describe('windowsTerminalArgs', () => {
  it('opens PowerShell through cmd start with the title and script encoded', () => {
    const script = "Set-Location -LiteralPath 'C:\\Users\\O''Neil\\helpers'; if ($?) { npm install --ignore-scripts }";
    const args = windowsTerminalArgs(script, "Install dependencies in O'Neil");
    expect(args.slice(0, 8)).toEqual(['/d', '/c', 'start', '""', 'powershell.exe', '-NoExit', '-NoProfile', '-EncodedCommand']);
    expect(args).toHaveLength(9);
    expect(Buffer.from(args[8]!, 'base64').toString('utf16le')).toBe(`$Host.UI.RawUI.WindowTitle = 'Install dependencies in O''Neil'; ${script}`);
  });
});

describe('the Linux terminals', () => {
  it('pass the title where the terminal has an option for it, with the command last', () => {
    const args = Object.fromEntries(LINUX_TERMINALS.map((terminal) => [terminal.name, terminal.args('claude auth login', 'Sign in to Claude Code')]));
    expect(args).toEqual({
      'x-terminal-emulator': ['-T', 'Sign in to Claude Code', '-e', 'sh', '-c', 'claude auth login'],
      'gnome-terminal': ['--title=Sign in to Claude Code', '--', 'sh', '-c', 'claude auth login'],
      konsole: ['-e', 'sh', '-c', 'claude auth login'],
      'xfce4-terminal': ['--title=Sign in to Claude Code', '-x', 'sh', '-c', 'claude auth login'],
      xterm: ['-T', 'Sign in to Claude Code', '-e', 'sh', '-c', 'claude auth login'],
    });
  });
});

describe('a watched terminal window', () => {
  it("starts with a step that writes its shell's process id, in each platform's shell", () => {
    expect(pidStep('/tmp/halfdesk-1a2b.pid', 'linux')).toBe("echo $$ > '/tmp/halfdesk-1a2b.pid'; ");
    expect(pidStep('/var/folders/x/T/halfdesk-1a2b.pid', 'darwin')).toBe("/bin/sh -c 'echo $PPID' > '/var/folders/x/T/halfdesk-1a2b.pid'; ");
    expect(pidStep("C:\\Users\\O'Neil\\Temp\\halfdesk-1a2b.pid", 'win32')).toBe("Set-Content -LiteralPath 'C:\\Users\\O''Neil\\Temp\\halfdesk-1a2b.pid' -Value $PID; ");
  });

  it('is closed once its shell ends, and stops being watched when the id never comes or after ten minutes', () => {
    const alive = () => true;
    const gone = () => false;
    expect(lookAtTerminal(null, alive, 2_000)).toBe('watching');
    expect(lookAtTerminal(null, alive, 30_000)).toBe('stop');
    expect(lookAtTerminal(4242, alive, 60_000)).toBe('watching');
    expect(lookAtTerminal(4242, gone, 4_000)).toBe('closed');
    expect(lookAtTerminal(4242, alive, 10 * 60_000)).toBe('stop');
  });
});
