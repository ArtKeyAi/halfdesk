import type { AgentInstall } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { cleanOutput, createInstalls, readInstallResult, type InstallEnd, type RunHidden } from './install';

const end = (change: Partial<InstallEnd>): InstallEnd => ({ code: 0, spawnError: null, timedOut: false, stopped: false, output: '', ...change });

describe('reading how an install ended', () => {
  it('a clean exit worked; any other exit failed with its code', () => {
    expect(readInstallResult(end({}))).toBeNull();
    expect(readInstallResult(end({ code: 1, output: 'Failed to download binary' }))).toEqual({ reason: 'exit', error: 'The installer stopped with an error (exit code 1).' });
  });

  it('a script that wanted a password or an answer needs a terminal', () => {
    for (const output of [
      'sudo: a terminal is required to read the password; either use the -S option',
      'sudo: a password is required',
      'bash: /dev/tty: Device not configured',
      'Read-Host : PowerShell is in NonInteractive mode. Read and Prompt functionality is not available.',
      'Password:',
    ]) {
      expect(readInstallResult(end({ code: 1, output }))?.reason, output).toBe('needsInput');
    }
  });

  it('a timeout, a stop and a failed start say so, whatever the exit code', () => {
    expect(readInstallResult(end({ code: null, timedOut: true }), 600_000)).toEqual({ reason: 'timeout', error: 'The installer was still running after 10 minutes, so Halfdesk stopped it.' });
    expect(readInstallResult(end({ code: null, stopped: true }))?.reason).toBe('stopped');
    expect(readInstallResult(end({ code: null, spawnError: 'spawn bash ENOENT' }))?.reason).toBe('start');
  });

  it('reads output as a terminal shows it: no colour codes, redrawn lines keep their last text', () => {
    expect(cleanOutput('\x1b[32m✔\x1b[0m Done\r\nDownloading 10%\rDownloading 100%\r\nok\r')).toBe('✔ Done\nDownloading 100%\nok');
    // Windows PowerShell's piped errors.
    const clixml = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="Error">irm : The remote name could not be resolved: &apos;x.invalid&apos;_x000D__x000A_</S><S S="Error">At line:1 char:9_x000D__x000A_</S></Objs>';
    expect(cleanOutput(`Getting the latest version\r\n${clixml}`)).toBe("Getting the latest version\nirm : The remote name could not be resolved: 'x.invalid'\nAt line:1 char:9\n");
  });
});

/** A script that prints, then ends with `code` when `finish` is called, or when it's killed. */
function fakeRun() {
  const runs: Array<{ script: string; say(text: string): void; finish(code: number): void; killed: boolean }> = [];
  const run: RunHidden = (script, onOutput) => {
    let finish!: (code: number | null) => void;
    const done = new Promise<{ code: number | null; spawnError: string | null }>((resolve) => {
      finish = (code) => resolve({ code, spawnError: null });
    });
    const entry = { script, say: onOutput, finish, killed: false };
    runs.push(entry);
    return {
      done,
      kill: async () => {
        entry.killed = true;
        finish(null);
      },
    };
  };
  return { run, runs };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe('an install in the app', () => {
  it('streams the output, checks the agent once the script exits cleanly, and fails when the agent still isn\'t there', async () => {
    const events: AgentInstall[] = [];
    let found = true;
    const fake = fakeRun();
    const installs = createInstalls({
      emit: (event) => event.name === 'agents.installChanged' && events.push(event.payload),
      detect: async () => ({ installed: found }),
      run: fake.run,
    });

    const started = installs.start('claude', 'curl -fsSL https://claude.ai/install.sh | bash');
    expect(started.state).toBe('running');
    // A second click joins the install going now.
    expect(installs.start('claude', 'other')).toBe(started);
    expect(fake.runs).toHaveLength(1);

    fake.runs[0]!.say('Setting up Claude Code...\n');
    await settle();
    expect(installs.get('claude')?.output).toBe('Setting up Claude Code...\n');
    fake.runs[0]!.finish(0);
    await settle();
    expect(installs.get('claude')).toMatchObject({ state: 'done', reason: null, error: null });

    found = false;
    installs.start('claude', 'curl -fsSL https://claude.ai/install.sh | bash');
    fake.runs[1]!.finish(0);
    await settle();
    expect(installs.get('claude')).toMatchObject({ state: 'failed', reason: 'notFound' });
    expect(events.at(-1)?.state).toBe('failed');
  });

  it('ends a script that runs too long, and one the person stops', async () => {
    const fake = fakeRun();
    const installs = createInstalls({ emit: () => {}, detect: async () => ({ installed: true }), run: fake.run, timeoutMs: 50 });
    installs.start('codex', 'slow');
    await settle();
    expect(fake.runs[0]!.killed).toBe(true);
    expect(installs.get('codex')).toMatchObject({ state: 'failed', reason: 'timeout' });

    installs.start('codex', 'slow');
    installs.stop('codex');
    await settle();
    expect(installs.get('codex')).toMatchObject({ state: 'failed', reason: 'stopped' });
  });
});
