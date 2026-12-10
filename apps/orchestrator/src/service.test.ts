import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { version } from '../package.json';
import { createService, type ServiceOptions } from './service';
import { defaultSettings, type SettingsStore } from './settings';

afterEach(() => {
  vi.useRealTimers();
});

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return {
    get: () => current,
    update: async (change) => (current = change(current)),
  };
}

function options(overrides: Partial<ServiceOptions> = {}): ServiceOptions {
  return {
    onShutdown: () => {},
    emit: () => {},
    // A real folder: the browser's pairing pipe writes browser/host.json into it at start.
    dataDir: mkdtempSync(join(tmpdir(), 'hd-service-')),
    suitesDir: 'unused',
    settings: memorySettings(),
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
    launchTerminal: async (script) => ({ started: false, command: script, error: 'test' }),
    adapters: () => [],
    // No data folder here: the start-up pass over old dashboards would write its marker into ./unused.
    retireOnStart: false,
    ...overrides,
  };
}

describe('createService', () => {
  it('system.info reports the process and an uptime from the injected clock', async () => {
    const times = [1_000, 1_500];
    const { dispatch } = createService(options({ now: () => times.shift() ?? 0 }));

    const response = await dispatch({ type: 'request', id: 1, method: 'system.info', params: {} });
    expect(response).toMatchObject({
      id: 1,
      ok: true,
      result: { version, pid: process.pid, nodeVersion: process.versions.node, uptimeMs: 500 },
    });
  });

  it('system.shutdown answers before calling onShutdown', async () => {
    vi.useFakeTimers();
    const onShutdown = vi.fn();
    const { dispatch } = createService(options({ onShutdown }));

    const response = await dispatch({ type: 'request', id: 2, method: 'system.shutdown', params: {} });
    expect(response).toEqual({ type: 'response', id: 2, ok: true, result: {} });
    expect(onShutdown).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();
    expect(onShutdown).toHaveBeenCalledOnce();
  });
});
