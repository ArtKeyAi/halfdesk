import { NO_SECRETS, type Secrets } from '@halfdesk/host';
import type { ServiceContext } from '../context';
import type { Keychain } from '../keychain';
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

/** Each key's value when it was last read: still hidden when the keychain can't be read now (a keyring locked mid-run). */
const lastRead = new WeakMap<Keychain, Map<string, string>>();

/**
 * The stored keys' values, cached for the whole app. Each suite's secrets name a value by the declared key it's bound
 * to (`[SEO_API_KEY]`), else by its stored name. Every stored key is scrubbed, not only the suite's own: an agent may
 * also hold its provider's key in its environment.
 */
export function createSecrets(context: ServiceContext, now: () => number = Date.now) {
  let cache: { at: number; ttl: number; keys: string; values: Promise<Map<string, string>> } | null = null;
  const plainCache = new Map<string, { at: number; names: Promise<Set<string>> }>();

  function stored(): Promise<Map<string, string>> {
    // A key stored, changed or deleted since the last read is read again at once, not after the TTL.
    const keys = context.settings.get().keys.map((key) => `${key.name}@${key.updatedAt}`).join('|');
    if (!cache || cache.keys !== keys || now() - cache.at > cache.ttl) {
      const reading = read();
      const next = { at: now(), ttl: TTL_MS, keys, values: reading.then(({ values }) => values) };
      void reading.then(({ failed }) => {
        if (failed) next.ttl = RETRY_MS;
      });
      cache = next;
    }
    return cache.values;
  }

  async function read(): Promise<{ values: Map<string, string>; failed: boolean }> {
    let failed = false;
    const names = context.settings.get().keys.map((key) => key.name);
    const known = lastRead.get(context.keychain) ?? new Map<string, string>();
    lastRead.set(context.keychain, known);
    for (const name of known.keys()) if (!names.includes(name)) known.delete(name);
    await Promise.all(
      names.map(async (name) => {
        try {
          const value = await context.keychain.get(name);
          if (value) known.set(name, value);
          else known.delete(name);
        } catch {
          failed = true;
        }
      }),
    );
    return { values: new Map([...known].filter(([, value]) => value.length >= MIN_LENGTH)), failed };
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

  return {
    async forSuite(suiteId: string): Promise<Secrets> {
      const values = await stored().catch(() => new Map<string, string>());
      if (values.size === 0) return NO_SECRETS;
      const plain = await plainKeys(suiteId);
      const declared = new Map<string, string>();
      // A stored key is left unmasked only when every declared key bound to it is non-secret.
      const unmasked = new Set<string>();
      const masked = new Set<string>();
      for (const [name, bound] of Object.entries(readSetup(context.dataDir, suiteId).keys)) {
        if (!bound) continue;
        declared.set(bound, name);
        (plain.has(name) ? unmasked : masked).add(bound);
      }
      return [...values]
        .filter(([name]) => !unmasked.has(name) || masked.has(name))
        .map(([name, value]) => ({ value, label: `[${declared.get(name) ?? name}]` }))
        .sort((a, b) => b.value.length - a.value.length);
    },
    /** Setup, keys or the suite may have changed: read them again next time. */
    invalidate(): void {
      cache = null;
      plainCache.clear();
    },
  };
}

export type SecretsCache = ReturnType<typeof createSecrets>;
