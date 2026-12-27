import type * as Keyring from '@napi-rs/keyring';
import { createKeychain } from '../keychain';

/**
 * A Secret Service as @napi-rs/keyring shows it (each answer below was seen on a real Linux): with nothing on the bus,
 * making the entry throws; a locked keyring puts its unlock prompt up on every read of a stored key, and fails when the
 * person closes it (`locked` closes it at once); one that was never set up answers reads and refuses saves. `asking` is
 * locked too, and each read returns once its prompt in `open` is answered: never, when the keyring restarts meanwhile.
 */
export function secretService(state: 'none' | 'locked' | 'asking' | 'new' | 'working', stored: Record<string, string> = {}) {
  const service = { state, prompts: 0, open: [] as Array<{ unlock(): void; close(): void }>, values: new Map(Object.entries(stored)), stores: new Set<unknown>() };
  const unlock = () => {
    if (service.state !== 'locked') return;
    service.prompts += 1;
    throw new Error("Couldn't access platform storage: Secret Service: unlock prompt was dismissed");
  };
  class AsyncEntry {
    constructor(_service: string, private readonly name: string, options?: { linux?: { store?: string } } | null) {
      service.stores.add(options?.linux?.store);
      if (service.state === 'none') throw new Error('Platform failure: DBus error: The name org.freedesktop.secrets was not provided by any .service files');
    }
    async getPassword() {
      if (service.values.has(this.name)) unlock();
      if (service.values.has(this.name) && service.state === 'asking') {
        service.prompts += 1;
        await new Promise<void>((resolve, reject) =>
          service.open.push({
            unlock: () => ((service.state = 'working'), resolve()),
            close: () => reject(new Error("Couldn't access platform storage: Secret Service: unlock prompt was dismissed")),
          }),
        );
      }
      return service.values.get(this.name) ?? null;
    }
    async setPassword(value: string) {
      unlock();
      if (service.state === 'new') throw new Error("Couldn't access platform storage: Secret Service: no result found");
      service.values.set(this.name, value);
    }
    async deletePassword() {
      return service.values.delete(this.name);
    }
  }
  const load = () => ({ AsyncEntry }) as unknown as Pick<typeof Keyring, 'AsyncEntry'>;
  return { service, load, keychain: createKeychain('Test', { load, linux: true }) };
}
