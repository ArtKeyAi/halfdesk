import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ServiceContext } from '../context';
import { createSecrets } from './secrets';

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'dash-secrets-'));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

/** One stored key in a keyring that can lock. */
function setup() {
  const state = { locked: false, value: 'sk-fake-0123456789', keys: [{ name: 'CRM', updatedAt: '1' }] };
  const context = {
    dataDir,
    settings: { get: () => ({ keys: state.keys }) },
    keychain: {
      get: async () => {
        if (state.locked) throw new Error('locked');
        return state.value;
      },
    },
    call: async () => ({ declares: { keys: [] } }),
  } as unknown as ServiceContext;
  return { state, context };
}

it('still hides a key it has read when the keyring locks, in every cache, until the key is deleted', async () => {
  const { state, context } = setup();
  let now = 0;
  const secrets = createSecrets(context, () => now);
  const hidden = [{ value: state.value, label: '[CRM]' }];
  expect(await secrets.forSuite('s')).toEqual(hidden);

  state.locked = true;
  now += 60_000;
  expect(await secrets.forSuite('s')).toEqual(hidden);
  secrets.invalidate();
  expect(await secrets.forSuite('s')).toEqual(hidden);
  expect(await createSecrets(context).forSuite('s')).toEqual(hidden);

  state.keys = [];
  expect(await secrets.forSuite('s')).toEqual([]);
});

it('hides a key soon after a locked keyring is unlocked', async () => {
  const { state, context } = setup();
  let now = 0;
  state.locked = true;
  const secrets = createSecrets(context, () => now);
  expect(await secrets.forSuite('s')).toEqual([]);
  state.locked = false;
  now += 3_000;
  expect(await secrets.forSuite('s')).toEqual([{ value: state.value, label: '[CRM]' }]);
});
