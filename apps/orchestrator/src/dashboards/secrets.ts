import { NO_SECRETS, type Secrets } from '@halfdesk/host';
import type { ServiceContext } from '../context';
import { KeychainError, SLOW_MS } from '../keychain';
import { readPinned } from '../suites/safety';
import { readSetup } from '../suites/setup';

/**
 * Keeps key values out of everything a dashboard frame receives (M5 review). Steps, tasks and scripts get the
 * suite's keys as environment variables, and a dashboard may write and run any script, so a value can reach a step's
 * summary, its stream, a file or the chat. Every `dashboards.call` result and every frame event is scrubbed
 * (`scrub` in `@halfdesk/host`): each stored key's value (8 characters or more) becomes `[NAME]`. An encoded or split
 * copy still gets through (an accepted risk). A value the suite declares `secret: false` (an address) is left as it is.
 */

const MIN_LENGTH = 8;
/** Key changes send no event, so the values are read again after this long. */
const TTL_MS = 30_000;
/** A key that couldn't be read is tried again sooner: a run may get its value as soon as the keyring is unlocked. */
const RETRY_MS = 2_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One read of every stored key. */
interface Reading {
  keys: string;
  /** Every key was read, or can't be now. */
  done: Promise<void>;
  /** `done`, or already slow: an unlock prompt is up, and the last values read do meanwhile. */
  soon: Promise<unknown>;
  /** Too old to use after this; `Infinity` while it's going on. */
  until: number;
}

/**
 * The stored keys' values, cached for the whole app. Each suite's secrets name a value by the declared key it's bound
 * to (`[SEO_API_KEY]`), else by its stored name. Every stored key is scrubbed, not only the suite's own: an agent may
 * also hold its provider's key in its environment. The values are the ones the keychain remembers (`rememberKeys`), so
 * one that a run or a connection read is hidden at once. `onWaiting` hears when a key that was never read keeps
 * everything waiting for its unlock prompt, and when that's over.
 */
export function createSecrets(context: ServiceContext, now: () => number = Date.now, onWaiting: (waiting: boolean) => void = () => {}) {
  let reading: Reading | null = null;
  let waiting = false;
  const plainCache = new Map<string, { at: number; names: Promise<Set<string>> }>();
  const { seen } = context.keychain;
  const stored = () => context.settings.get().keys;
  // A key stored, changed or deleted since the last read is read again at once, not after the TTL.
  const stamp = () => stored().map((key) => `${key.name}@${key.updatedAt}`).join('|');
  const unread = () => stored().some((key) => !seen.values.has(key.name));
  const setWaiting = (value: boolean) => {
    if (waiting !== value) onWaiting((waiting = value));
  };

  /** Reads one key; false when it can't be read now. While nobody answered its unlock prompt, it asks again. */
  async function read(name: string, wanted: () => boolean): Promise<boolean> {
    for (;;) {
      try {
        await context.keychain.get(name);
        return true;
      } catch (error) {
        if (!(error instanceof KeychainError && error.unanswered)) return false;
        await sleep(RETRY_MS);
        if (!wanted()) return false;
      }
    }
  }

  function readAll(): Reading {
    const names = stored().map((key) => key.name);
    const next: Reading = { keys: stamp(), done: Promise.resolve(), soon: Promise.resolve(), until: Infinity };
    const current = () => reading === next;
    next.done = Promise.all(names.map((name) => read(name, current))).then((read) => {
      next.until = now() + (read.every(Boolean) ? TTL_MS : RETRY_MS);
      if (current()) setWaiting(false);
    });
    const slow = sleep(SLOW_MS).then(() => {
      if (current() && next.until === Infinity && unread()) setWaiting(true);
    });
    next.soon = Promise.race([next.done, slow]);
    return next;
  }

  /** Waits until the values can be used: all of them read just now, or at least once since the start. */
  async function ready(): Promise<void> {
    if (!reading || reading.keys !== stamp() || now() > reading.until) reading = readAll();
    await reading.soon;
    // Nothing goes on with a value nobody knows: it might show. Closing the prompt does go on.
    if (unread()) await reading.done;
  }

  /** The suite's declared keys marked `secret: false`, but none a pinned reservation still holds. */
  function plainKeys(suiteId: string): Promise<Set<string>> {
    const hit = plainCache.get(suiteId);
    if (hit && now() - hit.at <= TTL_MS) return hit.names;
    const names = context
      .call('suites.get', { suiteId })
      .then(({ declares }) => {
        const reserved = readPinned(context.dataDir, suiteId)?.settings.reservedKeys ?? {};
        return new Set(declares.keys.filter((key) => key.secret === false && !(key.name in reserved)).map((key) => key.name));
      })
      .catch(() => new Set<string>());
    plainCache.set(suiteId, { at: now(), names });
    return names;
  }

  /** The suite's secrets from the values read so far. */
  function list(suiteId: string, plain: ReadonlySet<string>): Secrets {
    const declared = new Map<string, string>();
    // A stored key is left unmasked only when every declared key bound to it is non-secret.
    const unmasked = new Set<string>();
    const masked = new Set<string>();
    for (const [name, bound] of Object.entries(readSetup(context.dataDir, suiteId).keys)) {
      if (!bound) continue;
      declared.set(bound, name);
      (plain.has(name) ? unmasked : masked).add(bound);
    }
    return stored()
      .filter(({ name }) => !unmasked.has(name) || masked.has(name))
      .flatMap(({ name }) => [...(seen.values.get(name) ?? [])].map((value) => ({ value, label: `[${declared.get(name) ?? name}]` })))
      .filter(({ value }) => value.length >= MIN_LENGTH)
      .sort((a, b) => b.value.length - a.value.length);
  }

  /**
   * The values read since the start, looked up at each call: one read a moment ago (a service connected during a run) is
   * hidden too. For what must not wait for the keychain; `live` reads every stored key first.
   */
  async function known(suiteId: string): Promise<() => Secrets> {
    // With no key stored there's none to leave as it is; one saved later is hidden like any other.
    const plain = stored().length > 0 ? await plainKeys(suiteId) : new Set<string>();
    let made = { of: '', secrets: NO_SECRETS };
    return () => {
      const of = `${seen.changes}|${stamp()}`;
      if (made.of !== of) made = { of, secrets: list(suiteId, plain) };
      return made.secrets;
    };
  }

  return {
    known,
    async live(suiteId: string): Promise<() => Secrets> {
      await ready();
      return known(suiteId);
    },
    async forSuite(suiteId: string): Promise<Secrets> {
      await ready();
      if (!stored().some(({ name }) => seen.values.get(name)?.size)) return NO_SECRETS;
      return (await known(suiteId))();
    },
    /** Setup, keys or the suite may have changed: read them again next time. */
    invalidate(): void {
      if (reading && reading.until !== Infinity) reading.until = -Infinity;
      plainCache.clear();
    },
  };
}

export type SecretsCache = ReturnType<typeof createSecrets>;
