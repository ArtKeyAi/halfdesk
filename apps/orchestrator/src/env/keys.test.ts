import { describe, expect, it, vi } from 'vitest';
import { secretService } from '../fixtures/secret-service';
import type { Keychain } from '../keychain';
import type { SettingsStore } from '../settings';
import { createKeys } from './keys';

const settings = {} as SettingsStore;

describe('keys.keychain', () => {
  it('passes when the keychain answers, even with nothing stored', async () => {
    const keychain: Keychain = { get: async () => null, set: async () => {}, delete: async () => {} };
    expect(await createKeys(settings, keychain)['keys.keychain']({})).toEqual({ problem: null, detail: null });
  });

  it("says why when it doesn't (no keyring on Linux)", async () => {
    const missing = new Error('The name org.freedesktop.secrets was not provided by any .service files');
    const keychain: Keychain = { get: async () => Promise.reject(missing), set: async () => {}, delete: async () => {} };
    expect(await createKeys(settings, keychain)['keys.keychain']({})).toEqual({ problem: missing.message, detail: null });
  });

  it('tells the app when Try again works, so what read as not connected is read again', async () => {
    const { service, keychain } = secretService('none');
    const changed = vi.fn();
    const keys = createKeys(settings, keychain, undefined, undefined, changed);
    expect(await keys['keys.keychain']({ tryAgain: true })).toEqual({
      problem: expect.stringMatching(/^This computer has no password store \(keyring\) running/),
      detail: expect.stringMatching(/org\.freedesktop\.secrets/),
    });
    service.state = 'working';
    await keys['keys.keychain']({});
    expect(changed).not.toHaveBeenCalled();
    expect(await keys['keys.keychain']({ tryAgain: true })).toEqual({ problem: null, detail: null });
    expect(changed).toHaveBeenCalledOnce();
  });
});
