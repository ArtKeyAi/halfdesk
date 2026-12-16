import { BUNDLED_CATALOG, type CliStatus, type EventOf, type OrchestratorEvents } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import type { HiddenRun, RunHidden } from '../agents/install';
import { createClis, type Exec } from '.';

/**
 * A fake machine: `gh` is installed once its installer ran, and signed in once its sign-in ended well. Scripts run by
 * the fake runner print what the test says and end when it says.
 */
function fakeMachine() {
  const machine = { installed: false, signedIn: false };
  const exec: Exec = async (script) => {
    if (!machine.installed) return { code: 127, output: "The term 'gh' is not recognized" };
    if (script.includes("'--version'")) return { code: 0, output: 'gh version 2.107.0 (2026-11-14)' };
    return machine.signedIn ? { code: 0, output: '✓ Logged in to github.com account octocat (keyring)' } : { code: 1, output: 'You are not logged into any GitHub hosts.' };
  };
  const runs: Array<{ script: string; print(text: string): void; end(code: number): void; written: string[]; killed: boolean }> = [];
  const run: RunHidden = (script, onOutput) => {
    let finish!: (end: { code: number | null; spawnError: string | null }) => void;
    const done = new Promise<{ code: number | null; spawnError: string | null }>((resolve) => (finish = resolve));
    const entry = { script, print: onOutput, end: (code: number) => finish({ code, spawnError: null }), written: [] as string[], killed: false };
    runs.push(entry);
    const hidden: HiddenRun = {
      done,
      kill: async () => {
        entry.killed = true;
        finish({ code: null, spawnError: null });
      },
      write: (text) => entry.written.push(text),
    };
    return hidden;
  };
  const events: CliStatus[] = [];
  const clis = createClis({
    emit: (event: EventOf<OrchestratorEvents>) => event.name === 'clis.changed' && events.push(event.payload),
    catalog: () => BUNDLED_CATALOG,
    launchTerminal: async (script) => ({ started: true, command: script, error: null }),
    run,
    exec,
    platform: 'darwin',
    env: {},
  });
  return { machine, clis, runs, events };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("a service's command-line tool", () => {
  it('installs with its official installer, then is checked: installed, not signed in yet', async () => {
    const { machine, clis, runs } = fakeMachine();
    expect(await clis['clis.check']({ command: 'gh' })).toMatchObject({ installed: false, signedIn: false, installer: 'brew install gh' });
    expect(await clis['clis.install']({ command: 'gh' })).toEqual({ started: true, command: 'brew install gh', error: null });
    expect(runs[0]!.script).toBe('brew install gh');
    // A second click joins the install going.
    await clis['clis.install']({ command: 'gh' });
    expect(runs).toHaveLength(1);
    runs[0]!.print('==> Pouring gh--2.107.0.arm64_sequoia.bottle.tar.gz\n');
    machine.installed = true;
    runs[0]!.end(0);
    await settle();
    const status = await clis['clis.status']({ command: 'gh' });
    expect(status).toMatchObject({ installed: true, version: '2.107.0', signedIn: false, run: { kind: 'install', state: 'done', reason: null } });
    expect(status.run!.output).toContain('Pouring gh');
  });

  it("starts its own sign-in, shows the page and code it prints, and is signed in once it ends and its status says so", async () => {
    const { machine, clis, runs } = fakeMachine();
    machine.installed = true;
    await clis['clis.signIn']({ command: 'gh' });
    expect(runs[0]!.script).toBe("'gh' 'auth' 'login' '--web' '--git-protocol' 'https' '--hostname' 'github.com'");
    runs[0]!.print('! First copy your one-time code: 1A2B-3C4D\nOpen this URL to continue in your web browser: https://github.com/login/device\n');
    await settle();
    expect((await clis['clis.status']({ command: 'gh' })).run).toMatchObject({ state: 'running', url: 'https://github.com/login/device', code: '1A2B-3C4D' });
    expect(clis.signedIn('gh')).toBe(false);
    machine.signedIn = true;
    runs[0]!.end(0);
    await settle();
    expect(await clis['clis.status']({ command: 'gh' })).toMatchObject({ signedIn: true, account: 'octocat', run: { state: 'done' } });
    expect(clis.signedIn('gh')).toBe(true);
  });

  it('presses Enter once when asked, stops at a question only a terminal can answer, and fails a sign-in that left it signed out', async () => {
    const { machine, clis, runs } = fakeMachine();
    machine.installed = true;
    await clis['clis.signIn']({ command: 'gh' });
    runs[0]!.print('Press Enter to open github.com in your browser...\n');
    await settle();
    runs[0]!.print('Press Enter to open github.com in your browser...\nOpening github.com\n');
    await settle();
    expect(runs[0]!.written).toEqual(['\n']);
    runs[0]!.end(0);
    await settle();
    expect((await clis['clis.status']({ command: 'gh' })).run).toMatchObject({ state: 'failed', reason: 'notSignedIn' });

    await clis['clis.signIn']({ command: 'gh' });
    runs[1]!.print('? What account do you want to log into?\n');
    await settle();
    expect(runs[1]!.killed).toBe(true);
    await settle();
    expect((await clis['clis.status']({ command: 'gh' })).run).toMatchObject({ state: 'failed', reason: 'needsInput' });
  });

  it('opens a terminal for a tool that signs in only there, and for the fallback; never before it is installed', async () => {
    const { machine, clis, runs } = fakeMachine();
    expect(await clis['clis.signIn']({ command: 'gh' })).toMatchObject({ started: false });
    machine.installed = true;
    expect(await clis['clis.signIn']({ command: 'gh', terminal: true })).toEqual({ started: true, command: 'gh auth login --web --git-protocol https --hostname github.com', error: null });
    expect(await clis['clis.install']({ command: 'gh', terminal: true })).toEqual({ started: true, command: 'brew install gh', error: null });
    // Supabase signs in only in a terminal (it asks for a code typed back).
    expect(await clis['clis.signIn']({ command: 'supabase' })).toEqual({ started: true, command: 'supabase login', error: null });
    expect(runs).toHaveLength(0);
    await expect(clis['clis.check']({ command: 'not-a-tool' })).rejects.toThrow("doesn't know");
  });
});
