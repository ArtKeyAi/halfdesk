import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as Keyring from '@napi-rs/keyring';

/**
 * Key values in the system keychain (Credential Manager, macOS Keychain, Secret Service),
 * through @napi-rs/keyring. Values never touch our files or logs.
 */
export interface Keychain {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  /** Linux: asks for a locked keyring again, after the person closed its unlock prompt (the app's Try again). */
  tryAgain?(): Promise<void>;
}

/**
 * Linux: no keyring to use now. `message` is one plain sentence, why and what to do; `detail` is the system's own words.
 */
export class KeychainError extends Error {
  constructor(
    message: string,
    readonly detail: string,
  ) {
    super(message);
    this.name = 'KeychainError';
  }
}

const NO_KEYRING = 'This computer has no password store (keyring) running: install and unlock GNOME Keyring or KWallet, then try again.';
const LOCKED = "This computer's password store (keyring) is locked: unlock it, then try again.";
/** GNOME Keyring was installed and started, but nobody has logged in with it yet, so there's no keyring to save in. */
const NOT_SET_UP = "This computer's password store (keyring) isn't set up yet: log out and in again, then try again.";

/** How long reads don't ask again after the person closed the unlock prompt. */
const CLOSED_MS = 60_000;

/** Secret Service's failure in plain words; any other error as it is. */
function plainError(error: Error): Error {
  const detail = error.message;
  if (/prompt was dismissed|is locked/i.test(detail)) return new KeychainError(LOCKED, detail);
  if (/Secret Service: no result found/i.test(detail)) return new KeychainError(NOT_SET_UP, detail);
  if (/DBus error/i.test(detail)) return new KeychainError(NO_KEYRING, detail);
  return error;
}

/**
 * A key's value for something that goes on without it: null when it isn't stored or the keychain can't be read now
 * (`problem` says why), so a missing keyring counts as not connected instead of failing a screen.
 */
export async function readKey(keychain: Keychain, name: string): Promise<{ value: string | null; problem: string | null }> {
  try {
    return { value: await keychain.get(name), problem: null };
  } catch (error) {
    return { value: null, problem: (error as Error).message };
  }
}

/** The native file's name for this platform, as @napi-rs/keyring publishes it. */
export function keyringBindingName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  if (platform === 'win32') return `keyring.win32-${arch}-msvc.node`;
  if (platform === 'darwin') return `keyring.darwin-${arch}.node`;
  if (platform === 'linux') return `keyring.linux-${arch}-gnu.node`;
  throw new Error(`The system keychain isn't supported on ${platform}.`);
}

/**
 * The bundle carries the native file next to itself (copied at build time), because the
 * installed app ships no node_modules.
 */
function loadBinding(): typeof Keyring {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = join(here, keyringBindingName());
  if (!existsSync(file)) throw new Error(`The keychain module is missing (${file}).`);
  return createRequire(import.meta.url)(file) as typeof Keyring;
}

export function createKeychain(
  service: string,
  { load = loadBinding, linux = process.platform === 'linux' }: { load?: () => Pick<typeof Keyring, 'AsyncEntry'>; linux?: boolean } = {},
): Keychain {
  let binding: ReturnType<typeof load> | undefined;
  /** Async, so a failure always rejects: without a keyring, making the entry itself throws. */
  async function use<T>(name: string, work: (entry: Keyring.AsyncEntry) => Promise<T>): Promise<T> {
    binding ??= load();
    try {
      // On Linux, insist on Secret Service so a missing keyring is reported, not silently swapped.
      return await work(new binding.AsyncEntry(service, name, { linux: { store: 'secret-service' } }));
    } catch (error) {
      throw linux ? plainError(error as Error) : error;
    }
  }
  const read = (name: string) => use(name, (entry) => entry.getPassword());
  if (!linux) {
    return {
      get: read,
      set: (name, value) => use(name, (entry) => entry.setPassword(value)),
      delete: async (name) => void (await use(name, (entry) => entry.deletePassword())),
    };
  }

  // Reading a locked keyring puts the system's unlock prompt up. Screens read keys often and side by side, so reads take
  // turns, and once the person closes the prompt none asks again for a minute, unless they save a key or press Try again.
  let closed: { name: string; error: KeychainError; at: number } | null = null;
  let turn: Promise<unknown> = Promise.resolve();
  const get = (name: string): Promise<string | null> => {
    const next = turn.then(async () => {
      if (closed && Date.now() - closed.at < CLOSED_MS) throw closed.error;
      try {
        return await read(name);
      } catch (error) {
        if (error instanceof KeychainError && error.message === LOCKED) closed = { name, error, at: Date.now() };
        throw error;
      }
    });
    turn = next.catch(() => {});
    return next;
  };
  return {
    get,
    async set(name, value) {
      await use(name, (entry) => entry.setPassword(value));
      closed = null;
    },
    delete: async (name) => void (await use(name, (entry) => entry.deletePassword())),
    async tryAgain() {
      const name = closed?.name;
      closed = null;
      if (name) await get(name);
    },
  };
}
