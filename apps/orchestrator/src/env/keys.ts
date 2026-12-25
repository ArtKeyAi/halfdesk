import type { KeyUse } from '@halfdesk/types';
import type { HandlerGroup } from '../handlers';
import { KeychainError, type Keychain } from '../keychain';
import type { SettingsStore } from '../settings';

/** Read to check the keychain answers. Lowercase, so it can never be a stored key's name. */
const KEYCHAIN_PROBE = 'halfdesk-keychain-check';

/** Which suites link each stored key, by key name. */
export type KeyUses = () => Promise<Map<string, KeyUse[]>>;

/**
 * Stored keys. The settings file keeps only names and labels; values go straight to the
 * keychain and never come back out through the API. `keys.list` adds the suites that link each key (never saved).
 */
export function createKeys(
  settings: SettingsStore,
  keychain: Keychain,
  keyUses: KeyUses = async () => new Map(),
  now: () => number = Date.now,
  /** M11: after a save, a delete or a Try again that worked, so a run waiting for the key looks again (`keys.changed`). */
  changed: () => void = () => {},
): HandlerGroup<'keys.list' | 'keys.set' | 'keys.delete' | 'keys.keychain'> {
  return {
    'keys.list': async () => {
      const uses = await keyUses();
      return settings.get().keys.map((key) => ({ ...key, usedBy: uses.get(key.name) ?? [] }));
    },
    'keys.set': async ({ name, value, label }) => {
      await keychain.set(name, value);
      const info = { name, label, updatedAt: now() };
      await settings.update((current) => ({
        ...current,
        keys: [...current.keys.filter((key) => key.name !== name), info].sort((a, b) => a.name.localeCompare(b.name)),
      }));
      changed();
      return info;
    },
    'keys.delete': async ({ name }) => {
      await keychain.delete(name);
      await settings.update((current) => ({ ...current, keys: current.keys.filter((key) => key.name !== name) }));
      changed();
      return {};
    },
    'keys.keychain': async ({ tryAgain }) => {
      try {
        if (tryAgain) await keychain.tryAgain?.();
        await keychain.get(KEYCHAIN_PROBE);
      } catch (error) {
        return { problem: (error as Error).message, detail: error instanceof KeychainError ? error.detail : null };
      }
      // It answers again: what read as not connected is read again (setup, a waiting run).
      if (tryAgain) changed();
      return { problem: null, detail: null };
    },
  };
}
