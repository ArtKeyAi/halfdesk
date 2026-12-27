import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ServiceContext } from '../context';
import { secretService } from '../fixtures/secret-service';
import { rememberKeys } from '../keychain';
import { createSecrets } from './secrets';

let dataDir: string;
beforeEach(() => {
  vi.useFakeTimers();
  dataDir = mkdtempSync(join(tmpdir(), 'dash-secrets-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dataDir, { recursive: true, force: true });
});

const CRM = 'sk-fake-0123456789';
const HIDDEN = [{ value: CRM, label: '[CRM]' }];

/** One stored key in a keyring. */
function setup(state: Parameters<typeof secretService>[0]) {
  const { service, keychain } = secretService(state, { CRM });
  const stored = { keys: [{ name: 'CRM', updatedAt: '1' }] };
  const context = {
    dataDir,
    settings: { get: () => stored },
    keychain: rememberKeys(keychain),
    call: async () => ({ declares: { keys: [] } }),
  } as unknown as ServiceContext;
  return { service, stored, context };
}

/** What a list of secrets came to after `ms`: undefined while it's still waited for. */
async function within(ms: number, list: Promise<unknown>) {
  let result: unknown;
  void list.then((value) => (result = value));
  await vi.advanceTimersByTimeAsync(ms);
  return result;
}

it('still hides a key it has read when the keyring locks, in every cache, until the key is deleted', async () => {
  const { service, stored, context } = setup('working');
  const secrets = createSecrets(context);
  expect(await secrets.forSuite('s')).toEqual(HIDDEN);

  service.state = 'locked';
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await secrets.forSuite('s')).toEqual(HIDDEN);
  secrets.invalidate();
  expect(await secrets.forSuite('s')).toEqual(HIDDEN);
  expect(await createSecrets(context).forSuite('s')).toEqual(HIDDEN);

  stored.keys = [];
  expect(await secrets.forSuite('s')).toEqual([]);
});

it('hides a value at once when anything else read it, also in a list already in use', async () => {
  const { service, context } = setup('locked');
  const secrets = createSecrets(context);
  const live = await secrets.live('s');
  expect(live()).toEqual([]);
  // A run's Try again, then its read.
  service.state = 'working';
  await context.keychain.tryAgain!();
  await context.keychain.get('CRM');
  expect(await secrets.forSuite('s')).toEqual(HIDDEN);
  expect(live()).toEqual(HIDDEN);
});

it('goes on with the last values while an unlock prompt is open, and waits for it once only', async () => {
  const { service, context } = setup('working');
  const secrets = createSecrets(context);
  await secrets.forSuite('s');
  service.state = 'asking';
  await vi.advanceTimersByTimeAsync(31_000);
  expect(await within(2_000, secrets.forSuite('s'))).toEqual(HIDDEN);
  expect(await within(0, secrets.forSuite('s'))).toEqual(HIDDEN);
  expect(service.prompts).toBe(1);
});

it('waits for a key that was never read, says so, and goes on without it once the prompt is closed', async () => {
  const { service, context } = setup('asking');
  const waiting = vi.fn();
  const secrets = createSecrets(context, Date.now, waiting);
  // Also past the minute a read waits for its prompt.
  expect(await within(200_000, secrets.forSuite('s'))).toBeUndefined();
  expect(waiting.mock.calls).toEqual([[true]]);
  service.open.forEach((prompt) => prompt.close());
  expect(await within(3_000, secrets.forSuite('s'))).toEqual([]);
  expect(waiting.mock.calls).toEqual([[true], [false]]);
});
