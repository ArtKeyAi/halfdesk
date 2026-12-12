import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openStoreSwitch } from './store-switch';

const SERVER = 'http://127.0.0.1:1';
const dirs: string[] = [];
const dataDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'halfdesk-store-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const answers = (storeLive: boolean) => async () => ({ storeLive });
const noAnswer = async (): Promise<never> => {
  throw new Error("Couldn't reach the marketplace.");
};

describe("the browser extension's store switch", () => {
  it("on: Add to Chrome; off: waiting, and the change is news once", async () => {
    const dir = dataDir();
    const on = openStoreSwitch({ dataDir: dir, serverUrl: SERVER, ask: answers(true) });
    expect(on.live()).toBe(false);
    expect(await on.refresh()).toBe(true);
    expect(on.live()).toBe(true);
    expect(await on.refresh()).toBe(false);

    const off = openStoreSwitch({ dataDir: dir, serverUrl: SERVER, ask: answers(false) });
    expect(off.live()).toBe(true);
    expect(await off.refresh()).toBe(true);
    expect(off.live()).toBe(false);
  });

  it('no answer: the last one kept, across a restart; none kept: waiting', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = dataDir();
    await openStoreSwitch({ dataDir: dir, serverUrl: SERVER, ask: answers(true) }).refresh();
    const restarted = openStoreSwitch({ dataDir: dir, serverUrl: SERVER, ask: noAnswer });
    expect(await restarted.refresh()).toBe(false);
    expect(restarted.live()).toBe(true);

    const fresh = openStoreSwitch({ dataDir: dataDir(), serverUrl: SERVER, ask: noAnswer });
    expect(await fresh.refresh()).toBe(false);
    expect(fresh.live()).toBe(false);
  });

  it('no server in this build: live, and nothing is asked', async () => {
    const ask = vi.fn(answers(false));
    const store = openStoreSwitch({ dataDir: dataDir(), serverUrl: null, ask });
    expect(store.live()).toBe(true);
    expect(await store.refresh()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});
