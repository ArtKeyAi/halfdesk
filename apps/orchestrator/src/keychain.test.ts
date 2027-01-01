import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { secretService } from './fixtures/secret-service';
import { createKeychain, KeychainError, readKey, rememberKeys } from './keychain';

const STORED = { STORED: 'made-up', OTHER: 'made-up-too' };
const NO_KEYRING = 'This computer has no password store (keyring) running: install and unlock GNOME Keyring or KWallet, then try again.';
const LOCKED = "This computer's password store (keyring) is locked: unlock it, then try again.";

describe('the keychain on Linux', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('stores, reads and deletes in Secret Service, and only there', async () => {
    const { keychain, service } = secretService('working');
    await keychain.set('NEW', 'value');
    expect(await keychain.get('NEW')).toBe('value');
    await keychain.delete('NEW');
    expect(await keychain.get('NEW')).toBeNull();
    expect([...service.stores]).toEqual(['secret-service']);
  });

  it('with no keyring, rejects in plain words instead of throwing, and works once one runs', async () => {
    const { keychain, service } = secretService('none', STORED);
    // Callers catch the promise: a throw before it exists would get past them.
    expect(await keychain.get('STORED').catch((error: unknown) => error)).toBeInstanceOf(KeychainError);
    expect(await readKey(keychain, 'STORED')).toEqual({ value: null, problem: NO_KEYRING });
    await expect(keychain.set('NEW', 'value')).rejects.toThrow(NO_KEYRING);
    await expect(keychain.delete('STORED')).rejects.toThrow(NO_KEYRING);
    expect(service.values.has('NEW')).toBe(false);

    service.state = 'working';
    expect(await readKey(keychain, 'STORED')).toEqual({ value: 'made-up', problem: null });
  });

  it('asks to unlock a locked keyring once, not for every read, until Try again, a save or a minute later', async () => {
    const { keychain, service } = secretService('locked', STORED);
    const reads = await Promise.all(['STORED', 'OTHER', 'STORED'].map((name) => readKey(keychain, name)));
    expect(reads.map((read) => read.problem)).toEqual([LOCKED, LOCKED, LOCKED]);
    expect(service.prompts).toBe(1);

    await expect(keychain.tryAgain!()).rejects.toThrow(LOCKED);
    expect(service.prompts).toBe(2);
    await expect(keychain.set('NEW', 'value')).rejects.toThrow(LOCKED);
    expect(service.prompts).toBe(3);
    await readKey(keychain, 'STORED');
    expect(service.prompts).toBe(3);
    vi.setSystemTime(Date.now() + 61_000);
    await readKey(keychain, 'STORED');
    expect(service.prompts).toBe(4);

    service.state = 'working';
    await keychain.tryAgain!();
    expect(await keychain.get('OTHER')).toBe('made-up-too');
  });

  it("says what to do when the keyring was installed but isn't set up yet", async () => {
    await expect(secretService('new').keychain.set('NEW', 'value')).rejects.toThrow(/isn't set up yet: log out and in again/);
  });

  it("leaves another system's errors as they are", async () => {
    const { load } = secretService('none');
    await expect(createKeychain('Test', { load, linux: false }).get('STORED')).rejects.toThrow(/^Platform failure/);
  });
});

describe('an unlock prompt nobody answers', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** What reading a key came to so far. */
  function reading(read: Promise<unknown>) {
    const result: { value?: unknown; error?: string } = {};
    read.then(
      (value) => (result.value = value),
      (error: Error) => (result.error = error.message),
    );
    return result;
  }

  it('lost with its keyring: Try again works at once, and without it reads work again within a minute', async () => {
    const { keychain, service } = secretService('asking', STORED);
    const [first, second] = [reading(keychain.get('STORED')), reading(keychain.get('OTHER'))];
    await vi.advanceTimersByTimeAsync(5_000);
    // The keyring restarted, unlocked: the first read's answer never comes.
    service.state = 'working';
    await vi.advanceTimersByTimeAsync(56_000);
    expect(first.error).toBe(LOCKED);
    expect(second.value).toBe('made-up-too');

    service.state = 'asking';
    reading(keychain.get('STORED'));
    await vi.advanceTimersByTimeAsync(5_000);
    service.state = 'working';
    const again = reading(keychain.tryAgain!());
    const next = reading(keychain.get('OTHER'));
    await vi.advanceTimersByTimeAsync(10);
    expect(again).toEqual({ value: undefined });
    expect(next.value).toBe('made-up-too');
  });

  it('left open: brings up one more at most, none for a minute once it is closed, and an answer still counts', async () => {
    const { keychain, service } = secretService('asking', STORED);
    const readFor = async (seconds: number) => {
      for (let second = 0; second < seconds; second += 2) {
        reading(keychain.get('STORED'));
        await vi.advanceTimersByTimeAsync(2_000);
      }
    };
    await readFor(600);
    expect(service.prompts).toBe(2);
    service.open[0]!.close();
    await vi.advanceTimersByTimeAsync(10);
    await readFor(58);
    expect(service.prompts).toBe(2);
    service.open[1]!.unlock();
    await vi.advanceTimersByTimeAsync(10);
    expect(await keychain.get('OTHER')).toBe('made-up-too');
  });

  it('says the keyring is locked while the prompt is open and after it was closed, until it answers, and never asks for that', async () => {
    const { keychain, service } = secretService('asking', STORED);
    const check = async () => {
      const result = reading(keychain.check!());
      await vi.advanceTimersByTimeAsync(2_000);
      return result.error;
    };
    expect(await check()).toBeUndefined();
    reading(keychain.get('STORED'));
    expect(await check()).toBe(LOCKED);
    service.open[0]!.close();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await check()).toBe(LOCKED);
    expect(service.prompts).toBe(1);
    service.state = 'working';
    await keychain.get('STORED');
    expect(await check()).toBeUndefined();
  });
});

it('remembers every value read or saved until its key is deleted, and says when a key can be read again', async () => {
  const { keychain: system, service } = secretService('locked', STORED);
  const answers = vi.fn();
  const keychain = rememberKeys(system, answers);
  const values = () => Object.fromEntries([...keychain.seen.values].map(([name, known]) => [name, [...known]]));
  await readKey(keychain, 'STORED');
  expect(values()).toEqual({});
  service.state = 'working';
  await keychain.tryAgain!();
  await keychain.get('STORED');
  expect(answers).toHaveBeenCalledOnce();
  await keychain.set('STORED', 'made-up-newer');
  await keychain.get('MISSING');
  service.state = 'locked';
  await readKey(keychain, 'STORED');
  expect(values()).toEqual({ STORED: ['made-up', 'made-up-newer'], MISSING: [] });
  await keychain.delete('STORED');
  expect(values()).toEqual({ MISSING: [] });
});
