import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER_EXTENSION_DEV_ID, defaultExtensionId } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceContext } from '../context';
import type { Keychain } from '../keychain';
import { defaultSettings, Settings, type SettingsStore } from '../settings';
import { createBrowser, PAIRING_ENTRY, type BrowserService } from './index';
import type { LocateDeps } from './locate';

/**
 * The extension's hello, end to end: the host script runs as Chrome runs it (its origin as the first argument, native
 * messages on stdio), finds the orchestrator's pipe through `browser/host.json`, and passes the answer back.
 */

const HOST = fileURLToPath(new URL('./halfdesk-browser-host.mjs', import.meta.url));
const ORIGIN = `chrome-extension://${BROWSER_EXTENSION_DEV_ID}/`;

/** Runs the host once: one native message in, the answers out. */
function runHost(dataDir: string, origin: string, message: object, ids = BROWSER_EXTENSION_DEV_ID): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOST, origin], {
      env: { ...process.env, HALFDESK_USER_DATA: dataDir, HALFDESK_BROWSER_KIND: 'chrome', HALFDESK_BROWSER_IDS: ids },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.once('error', reject);
    child.once('exit', () => {
      let out = Buffer.concat(chunks);
      const answers: unknown[] = [];
      while (out.length >= 4) {
        const length = out.readUInt32LE(0);
        answers.push(JSON.parse(out.subarray(4, 4 + length).toString('utf8')));
        out = out.subarray(4 + length);
      }
      resolve(answers);
    });
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length, 0);
    child.stdin.end(Buffer.concat([head, body]));
  });
}

describe('M12: the extension pairs through the native messaging host', () => {
  let dataDir: string;
  let settings: Settings;
  let keys: Map<string, string>;
  let events: { name: string }[];
  let browser: BrowserService;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'hd-pair-'));
    settings = { ...defaultSettings(), browser: { browser: 'chrome', lastTest: { ok: false, at: 1, error: "The extension didn't connect." } } };
    keys = new Map();
    events = [];
    const store: SettingsStore = { get: () => settings, update: async (change) => (settings = Settings.parse(change(settings))) };
    const keychain: Keychain = { get: async (name) => keys.get(name) ?? null, set: async (name, value) => void keys.set(name, value), delete: async (name) => void keys.delete(name) };
    const context = {
      dataDir,
      settings: store,
      keychain,
      emit: (event: { name: string }) => events.push(event),
      on: () => () => {},
      call: async () => [],
    } as unknown as ServiceContext;
    // Chrome is "installed"; no test instance and not packaged, so nothing is registered anywhere.
    const locate: LocateDeps = { platform: 'linux', env: {}, home: '/home/me', exists: (path) => path === '/usr/bin/google-chrome', list: () => [] };
    browser = createBrowser(context, { locate, node: 'node', app: { exe: null, version: '9.9.9', packaged: false }, extensionFolder: () => null });
  });

  afterEach(async () => {
    await browser.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("answers Halfdesk's extension with the pairing secret, and records the hello", async () => {
    // Before the extension pairs, the proxy still gets a launch: it lists the tools, and calls wait for the browser.
    const unpaired = await browser.upstream({ suiteId: 's1', suiteName: 'Sales', vision: false });
    expect(unpaired?.env['PLAYWRIGHT_MCP_EXTENSION_ID']).toBe(defaultExtensionId('chrome'));
    expect((await browser.state()).state).toBe('install');
    await browser.start();

    const [answer] = await runHost(dataDir, ORIGIN, { type: 'hello', version: '0.7.0' });
    const secret = keys.get(PAIRING_ENTRY);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(unpaired?.env['PLAYWRIGHT_MCP_EXTENSION_TOKEN']).toBe(secret);
    expect(answer).toEqual({ ok: true, secret, app: '9.9.9' });
    expect(settings.browser?.paired?.chrome).toMatchObject({ extensionId: BROWSER_EXTENSION_DEV_ID, version: '0.7.0', browser: 'chrome' });
    // The failure recorded before the hello no longer stands: the setup is ready to test.
    expect(settings.browser?.lastTest).toBeUndefined();
    expect(settings.browser?.seen).toBe(true);
    await vi.waitFor(() => expect(events.some((event) => event.name === 'browser.changed')).toBe(true));
    const now = await browser.state();
    expect(now).toMatchObject({ state: 'test', extension: true, code: false, paired: { extensionId: BROWSER_EXTENSION_DEV_ID } });

    // A second hello gets the same secret: it's made once.
    const [again] = await runHost(dataDir, ORIGIN, { type: 'hello', version: '0.7.1' });
    expect(again).toEqual({ ok: true, secret, app: '9.9.9' });

    // browser-ready: Brave reads Chrome's place, so the extension's own brand names the browser; an unknown one doesn't.
    await runHost(dataDir, ORIGIN, { type: 'hello', version: '0.7.2', browser: 'brave' });
    await runHost(dataDir, ORIGIN, { type: 'hello', version: '0.7.3', browser: 'netscape' });
    expect(settings.browser?.paired?.brave).toMatchObject({ version: '0.7.2', browser: 'brave' });
    expect(settings.browser?.paired?.chrome).toMatchObject({ version: '0.7.3', browser: 'chrome' });
  });

  it("refuses an extension that isn't one of Halfdesk's, and says so when Halfdesk isn't running", async () => {
    await browser.start();
    const other = 'a'.repeat(32);
    // The host's own check, then the orchestrator's (a wrapper that allowed another id still gets nothing).
    expect(await runHost(dataDir, `chrome-extension://${other}/`, { type: 'hello', version: '1' })).toEqual([{ ok: false, error: 'refused' }]);
    expect(await runHost(dataDir, `chrome-extension://${other}/`, { type: 'hello', version: '1' }, other)).toEqual([{ ok: false, error: 'refused' }]);
    expect(keys.has(PAIRING_ENTRY)).toBe(false);
    expect(settings.browser?.paired).toBeUndefined();
    await browser.close();
    expect(await runHost(dataDir, ORIGIN, { type: 'hello', version: '1' })).toEqual([{ ok: false, error: 'not-running' }]);
  });

  it('launches with the pairing secret, or the saved connection code instead, on the paired extension', async () => {
    await browser.start();
    await runHost(dataDir, ORIGIN, { type: 'hello', version: '0.7.0' });
    const paired = await browser.upstream({ suiteId: 's1', suiteName: 'Sales', vision: false });
    expect(paired?.env).toMatchObject({
      PLAYWRIGHT_MCP_EXTENSION_TOKEN: keys.get(PAIRING_ENTRY),
      PLAYWRIGHT_MCP_EXTENSION_ID: BROWSER_EXTENSION_DEV_ID,
      PLAYWRIGHT_MCP_EXECUTABLE_PATH: '/usr/bin/google-chrome',
      PLAYWRIGHT_MCP_EXTENSION_ANY_PROFILE: '1',
    });
    await browser.handlers['browser.setToken']({ token: 'PLAYWRIGHT_MCP_EXTENSION_TOKEN=code-from-the-page-123' });
    const coded = await browser.upstream({ suiteId: 's1', suiteName: 'Sales', vision: false });
    expect(coded?.env['PLAYWRIGHT_MCP_EXTENSION_TOKEN']).toBe('code-from-the-page-123');
  });
});
