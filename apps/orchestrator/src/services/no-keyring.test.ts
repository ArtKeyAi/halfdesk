import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActionResult, RequirementItem, RunInfo, SetupState, SuiteDetail, SuiteService } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { secretService } from '../fixtures/secret-service';
import { engineKeys } from '../providers/saved';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';

const SUITE = `name: Posts
description: Drafts posts.
features:
  - { id: posts, title: Draft posts, unlocks: Drafts posts., needs: [ghost] }
  - { id: pages, title: Read pages, unlocks: Reads pages., needs: [browser] }
services:
  ghost: { key: [GHOST_URL, GHOST_ADMIN_API_KEY] }
browser: { why: Reads the pages you name. }
setup:
  questions:
    - { ask: Who reads your posts?, choices: [customers, developers], default: customers, saves: audience }
parameters:
  audience: { type: choice, title: Readers, options: [customers, developers], default: customers }
actions:
  tidy: { title: Tidy, description: Needs no key., run: scripts/tidy.mjs }
workflows:
  draft: { title: Draft, description: Drafts a post., instructions: Follow AGENTS.md. }
`;
const NO_KEYRING = /^This computer has no password store \(keyring\) running/;

describe('a suite with a service and the browser, with no keyring (Linux)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hd-keyring-'));
    mkdirSync(join(root, 'source', 'scripts'), { recursive: true });
    writeFileSync(join(root, 'source', 'suite.yaml'), SUITE);
    writeFileSync(join(root, 'source', 'AGENTS.md'), '# Posts\n');
    writeFileSync(join(root, 'source', 'scripts', 'tidy.mjs'), 'console.log("tidy");\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

  it('opens setup, runs what needs no key, refuses a save in plain words, and goes on once a keyring runs', async () => {
    const { service: keyring, keychain } = secretService('working');
    let settings = defaultSettings();
    const store: SettingsStore = { get: () => settings, update: async (change) => (settings = change(settings)) };
    const events: string[] = [];
    const service = createService({
      onShutdown: () => {},
      emit: (event) => events.push(event.name),
      dataDir: join(root, 'data'),
      suitesDir: join(root, 'suites'),
      settings: store,
      keychain,
      launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
      adapters: () => [],
    });
    let id = 0;
    const call = async <T>(method: string, params: unknown): Promise<T> => {
      const response = await service.dispatch({ type: 'request', id: ++id, method, params });
      if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
      return response.result as T;
    };
    const { id: suiteId } = await call<SuiteDetail>('suites.add', { path: join(root, 'source') });
    const values = { GHOST_URL: 'https://blog.example.com', GHOST_ADMIN_API_KEY: 'made-up-value' };
    const via = async () => (await call<SuiteService[]>('services.list', { suiteId })).map((item) => item.via);
    const left = async () => (await call<SetupState>('setup.get', { suiteId })).left.map((item) => item.id);
    await call('services.saveKeys', { suiteId, service: 'ghost', values });
    expect(await via()).toEqual(['key']);

    keyring.state = 'none';
    // The service reads as not connected, and setup asks for it again beside the browser.
    expect(await via()).toEqual([null]);
    expect(await left()).toEqual(expect.arrayContaining(['service:ghost', 'browser', 'q:audience']));
    const items = await call<RequirementItem[]>('suites.requirements', { suiteId });
    expect(items.find((item) => item.id === 'key:GHOST_ADMIN_API_KEY')?.detail).toBe("GHOST_ADMIN_API_KEY can't be read from the keychain");
    await call('browser.status', {});

    const result = await call<ActionResult>('actions.run', { suiteId, name: 'tidy', inputs: {} });
    if (result.kind !== 'run') throw new Error('the action has no run');
    await vi.waitFor(async () => expect((await call<RunInfo>('runs.get', { runId: result.run.id })).status).toBe('completed'), { timeout: 10_000 });

    const before = JSON.stringify(settings.keys);
    await expect(call('services.saveKeys', { suiteId, service: 'ghost', values })).rejects.toThrow(NO_KEYRING);
    expect(JSON.stringify(settings.keys)).toBe(before);
    expect(JSON.stringify(settings)).not.toContain('made-up-value');

    keyring.state = 'working';
    events.length = 0;
    await call('keys.keychain', { tryAgain: true });
    expect(events).toContain('keys.changed');
    expect(await via()).toEqual(['key']);
    expect(await left()).not.toContain('service:ghost');
    await service.closeAll();
  });

  it('keeps a model provider that needs no key running, and says why when every one needs one', async () => {
    const { keychain } = secretService('none');
    const keyed = { id: 'openrouter', keyName: 'OPENROUTER_API_KEY' };
    expect(await engineKeys([keyed, { id: 'ollama', keyName: null, models: [] }], keychain)).toEqual({});
    await expect(engineKeys([keyed], keychain)).rejects.toThrow(NO_KEYRING);
  });
});
