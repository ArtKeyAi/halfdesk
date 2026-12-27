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
  /** Linux: asks for a locked keyring again at once, whatever happened to its last unlock prompt (the app's Try again). */
  tryAgain?(): Promise<void>;
  /** Linux: rejects while stored keys can't be read, and never puts an unlock prompt up. */
  check?(): Promise<void>;
}

/**
 * Linux: no keyring to use now. `message` is one plain sentence, why and what to do; `detail` is the system's own words.
 */
export class KeychainError extends Error {
  constructor(
    message: string,
    readonly detail: string,
    /** Nobody answered its unlock prompt yet, so the value may still come. */
    readonly unanswered = false,
  ) {
    super(message);
    this.name = 'KeychainError';
  }
}

const NO_KEYRING = 'This computer has no password store (keyring) running: install and unlock GNOME Keyring or KWallet, then try again.';
const LOCKED = "This computer's password store (keyring) is locked: unlock it, then try again.";
/** GNOME Keyring was installed and started, but nobody has logged in with it yet, so there's no keyring to save in. */
const NOT_SET_UP = "This computer's password store (keyring) isn't set up yet: log out and in again, then try again.";

/** Read to check the keychain answers. Lowercase, so it can never be a stored key's name. */
export const KEYCHAIN_PROBE = 'halfdesk-keychain-check';

/** How long reads don't ask again after the person closed the unlock prompt. */
const CLOSED_MS = 60_000;
/** How long a read waits for its unlock prompt's answer. It never comes when the keyring restarts meanwhile. */
const ANSWER_MS = 60_000;
/** A read that takes longer than this waits for the person: an unlock prompt is up. */
export const SLOW_MS = 1_500;

const unanswered = () => new KeychainError(LOCKED, "The unlock prompt hasn't been answered yet.", true);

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

  // Reading a locked keyring puts the system's unlock prompt up, and returns only once the person answers it. Screens
  // read keys often and side by side, so reads take turns. One nobody answered gives its turn up after a minute, and only
  // one more prompt may come up beside it. Once the person closes a prompt none asks again for a minute. Saving a key,
  // a value that was read and Try again start over.
  let closed: { name: string; error: KeychainError; at: number } | null = null;
  let current: { name: string; over: Promise<unknown>; giveUp: () => void } | null = null;
  /** Reads that gave their turn up. Their prompt may still be open, and its answer still counts. */
  const ignored = new Set<{ name: string }>();
  const startOver = () => {
    closed = null;
    ignored.clear();
  };

  function ask(name: string): Promise<string | null> {
    const lost = Promise.withResolvers<never>();
    const mine: NonNullable<typeof current> = { name, over: lost.promise, giveUp: () => lost.reject(unanswered()) };
    const timer = setTimeout(() => {
      ignored.add(mine);
      mine.giveUp();
    }, ANSWER_MS);
    const answer = read(name)
      .then(
        (value) => {
          if (value !== null) startOver();
          return value;
        },
        (error: Error) => {
          // Not a prompt that Try again already replaced.
          if (error.message === LOCKED && (current === mine || ignored.has(mine))) closed = { name, error: error as KeychainError, at: Date.now() };
          throw error;
        },
      )
      .finally(() => ignored.delete(mine));
    const result = Promise.race([answer, lost.promise]).finally(() => {
      clearTimeout(timer);
      if (current === mine) current = null;
    });
    mine.over = result.catch(() => {});
    current = mine;
    return result;
  }

  return {
    async get(name) {
      while (current) await current.over;
      if (closed && Date.now() - closed.at < CLOSED_MS) throw closed.error;
      if (ignored.size > 1) throw unanswered();
      return ask(name);
    },
    async set(name, value) {
      await use(name, (entry) => entry.setPassword(value));
      startOver();
    },
    delete: async (name) => void (await use(name, (entry) => entry.deletePassword())),
    async tryAgain() {
      const name = (closed ?? current ?? [...ignored][0])?.name;
      startOver();
      current?.giveUp();
      if (name) await ask(name);
    },
    async check() {
      const reading = current;
      if (reading) await Promise.race([reading.over, new Promise((resolve) => setTimeout(resolve, SLOW_MS))]);
      if (closed) throw closed.error;
      if (ignored.size > 0 || (reading && reading === current)) throw unanswered();
      await read(KEYCHAIN_PROBE);
    },
  };
}

/** Each key's values read or saved since the start, by its stored name: none for a key that was read and has none. */
export interface SeenKeys {
  readonly values: ReadonlyMap<string, ReadonlySet<string>>;
  /** Counts the changes, so a list made from the values knows when it's out of date. */
  readonly changes: number;
}

export type SeenKeychain = Keychain & { readonly seen: SeenKeys };

/**
 * Remembers what's read from the keychain and saved to it, so a key's value stays hidden wherever it turns up (runs,
 * dashboards, logs), whoever read it and whether or not the keychain still answers. In memory only. `answers` hears
 * when a key can be read again after one couldn't: what reads as not connected can look again.
 */
export function rememberKeys(keychain: Keychain, answers: () => void = () => {}): SeenKeychain {
  const values = new Map<string, Set<string>>();
  const seen = { values, changes: 0 };
  let failed = false;
  const see = (name: string, value: string | null) => {
    const known = values.get(name) ?? new Set<string>();
    if (values.has(name) && (value === null || known.has(value))) return;
    if (value !== null) known.add(value);
    values.set(name, known);
    seen.changes += 1;
  };
  return {
    seen,
    async get(name) {
      const value = await keychain.get(name).catch((error: unknown) => {
        failed ||= error instanceof KeychainError;
        throw error;
      });
      see(name, value);
      if (failed && value !== null) {
        failed = false;
        answers();
      }
      return value;
    },
    async set(name, value) {
      await keychain.set(name, value);
      see(name, value);
    },
    async delete(name) {
      await keychain.delete(name);
      if (values.delete(name)) seen.changes += 1;
    },
    ...(keychain.tryAgain ? { tryAgain: () => keychain.tryAgain!() } : {}),
    ...(keychain.check ? { check: () => keychain.check!() } : {}),
  };
}
