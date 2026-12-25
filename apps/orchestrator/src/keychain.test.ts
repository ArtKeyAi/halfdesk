import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { secretService } from './fixtures/secret-service';
import { createKeychain, KeychainError, readKey } from './keychain';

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
