import { cliStep, type CliStatus } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { cliScript, readSignIn, readStatus, readVersion } from './read';

describe("reading a command-line tool's output", () => {
  it('quotes each argument for the shell, and on Windows finds a tool an installer just added to PATH', () => {
    expect(cliScript('gcloud', ['auth', 'list', '--format=value(account)'], 'linux')).toBe("'gcloud' 'auth' 'list' '--format=value(account)'");
    const windows = cliScript('gh', ['auth', 'status'], 'win32');
    expect(windows).toContain("& 'gh' 'auth' 'status'");
    expect(windows).toMatch(/^\$env:Path = \$env:Path \+ ';' \+ \[Environment\]::GetEnvironmentVariable\('Path', 'Machine'\)/);
    // A missing program throws in PowerShell instead of setting an exit code.
    expect(windows).toContain('catch {');
    expect(windows).toContain('exit 127');
  });

  it('reads the version, and signed in from the status command: exit 0 and something printed, with the account when the pattern finds it', () => {
    expect(readVersion('gh version 2.107.0 (2026-11-14)\nhttps://github.com/cli/cli/releases/tag/v2.107.0')).toBe('2.107.0');
    expect(readVersion('Google Cloud SDK 551.0.0\nbq 2.1.20')).toBe('551.0.0');
    const gh = { status: { args: ['auth', 'status'], account: 'account (\\S+)' } };
    expect(readStatus(gh, { code: 0, output: 'github.com\n  ✓ Logged in to github.com account octocat (keyring)\n' })).toEqual({ signedIn: true, account: 'octocat' });
    expect(readStatus(gh, { code: 1, output: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' })).toEqual({ signedIn: false, account: null });
    // gcloud exits 0 either way: nothing printed means signed out.
    const gcloud = { status: { args: ['auth', 'list'], account: '^\\s*(\\S+)' } };
    expect(readStatus(gcloud, { code: 0, output: '\n' })).toEqual({ signedIn: false, account: null });
    expect(readStatus(gcloud, { code: 0, output: 'bola@altostrat.com\n' })).toEqual({ signedIn: true, account: 'bola@altostrat.com' });
    // No pattern, or one that doesn't match: signed in, account unknown.
    expect(readStatus({ status: { args: ['sessions'] } }, { code: 0, output: 'No sessions.' })).toEqual({ signedIn: true, account: null });
  });

  it("reads what a sign-in asks for: its page and code, Press Enter, or a question only a terminal can answer", () => {
    const gh = readSignIn('! First copy your one-time code: 1A2B-3C4D\nOpen this URL to continue in your web browser: https://github.com/login/device\n');
    expect(gh).toEqual({ url: 'https://github.com/login/device', code: '1A2B-3C4D', pressEnter: false, asks: false });
    const stripe = readSignIn('Your pairing code is: enjoy-enough-outwit-win\nPress Enter to open the browser or visit https://dashboard.stripe.com/stripecli/confirm_auth?t=abc (^C to quit)');
    expect(stripe.code).toBe('enjoy-enough-outwit-win');
    expect(stripe.url).toBe('https://dashboard.stripe.com/stripecli/confirm_auth?t=abc');
    expect(stripe.pressEnter).toBe(true);
    expect(readSignIn('To authorize colab-cli, visit this URL in any browser:\nhttps://accounts.google.com/o/oauth2/auth?x=1\nEnter the authorization code: ').asks).toBe(true);
    expect(readSignIn('? What account do you want to log into?  [Use arrows to move]').asks).toBe(true);
    expect(readSignIn('Visit https://vercel.com/oauth/device to continue. Waiting for authentication...').asks).toBe(false);
  });

  it('offers Install (or its page), then Sign in, then nothing', () => {
    const status = (change: Partial<CliStatus>) => ({ installed: false, signedIn: false, installer: 'brew install gh', run: null, ...change });
    const run = (kind: 'install' | 'signIn', state: 'running' | 'done' | 'failed') =>
      ({ kind, state, script: '', output: '', reason: null, error: null, url: null, code: null, startedAt: 0, endedAt: null }) as const;
    expect(cliStep(status({}))).toBe('install');
    expect(cliStep(status({ installer: null }))).toBe('installPage');
    expect(cliStep(status({ run: run('install', 'running') }))).toBe('installing');
    expect(cliStep(status({ installed: true, run: run('install', 'done') }))).toBe('signIn');
    expect(cliStep(status({ installed: true, run: run('signIn', 'running') }))).toBe('signingIn');
    expect(cliStep(status({ installed: true, signedIn: true }))).toBe('signedIn');
  });
});
