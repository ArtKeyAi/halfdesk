import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser } from './browser';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

/** A browser whose own process has ended with `exitCode`; `started` runs with its profile folder, as the real one would go on. */
function endedBrowser(exitCode: number, started: (profile: string) => void = () => {}) {
  const child = Object.assign(new EventEmitter(), { exitCode, signalCode: null, kill: vi.fn() });
  const seen = { child, profile: '' };
  spawn.mockImplementation((_executable: string, args: string[]) => {
    seen.profile = args.find((arg) => arg.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length);
    started(seen.profile);
    return child as unknown as ChildProcess;
  });
  return seen;
}

/** The browser's DevTools socket: opens, and answers every command with an empty result. */
class FakeSocket extends EventTarget {
  static opened: string[] = [];
  static sent: string[] = [];
  constructor(url: string) {
    super();
    FakeSocket.opened.push(url);
    setTimeout(() => this.dispatchEvent(new Event('open')));
  }
  send(text: string) {
    const { id, method } = JSON.parse(text) as { id: number; method: string };
    FakeSocket.sent.push(method);
    setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result: {} }) })));
  }
  close() {}
}

describe('launching the browser', () => {
  beforeEach(() => {
    FakeSocket.opened = [];
    FakeSocket.sent = [];
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('waits for the real browser when the one it started hands over and ends with code 0, and closes it over DevTools', async () => {
    const seen = endedBrowser(0, (profile) => setTimeout(() => writeFileSync(join(profile, 'DevToolsActivePort'), '9222\n/devtools/browser/abc'), 150));
    const browser = await launchBrowser('msedge.exe');
    expect(FakeSocket.opened).toEqual(['ws://127.0.0.1:9222/devtools/browser/abc']);

    await browser.close();
    expect(FakeSocket.sent).toEqual(['Browser.close']);
    expect(seen.child.kill).not.toHaveBeenCalled();
    expect(existsSync(seen.profile)).toBe(false);
  });

  it('gives up at once when the browser ends with an error code, and removes its profile', async () => {
    const seen = endedBrowser(21);
    await expect(launchBrowser('msedge.exe')).rejects.toThrow('The browser stopped as it started (exit code 21).');
    expect(existsSync(seen.profile)).toBe(false);
  });
});
