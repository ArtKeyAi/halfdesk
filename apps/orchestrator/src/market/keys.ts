import { keyIdOf, type TrustedKeys } from '@halfdesk/importer';
import { z } from 'zod';

/**
 * The public keys whose packages this app installs, by key id. Only keys built into the app are trusted, so a
 * broken-into server can't make a package the app installs.
 *
 * The server signs what the owner approves (2026-12-06); the app holds no private key. To add a key: copy its key id
 * and public key into this record as `'<keyId>': '<publicKey>'`, and ship a build. Keep an old key here while packages
 * it signed are still listed. The server's `SIGNING_KEYS` lists the same keys.
 */
export const OFFICIAL_KEYS: TrustedKeys = {
  // The official key (2026-12-03). Its private half is the server's, never the app's.
  '7f7dc3a669b6e0ba': 'xTQFbT76a5INaszu6odcQ5Lcy7Z73L6Vs9rZI9UYSvQ=',
};

const TestKeys = z.record(z.string().regex(/^[0-9a-f]{16}$/), z.string().max(100));

/**
 * The official keys, plus `HALFDESK_MARKET_TEST_KEYS` (JSON `{keyId: publicKey}`) in a test instance
 * (`HALFDESK_TEST_INSTANCE=1`) only. A test key whose id isn't its own is ignored.
 */
export function trustedKeys(env: NodeJS.ProcessEnv): TrustedKeys {
  const raw = env['HALFDESK_MARKET_TEST_KEYS'];
  if (env['HALFDESK_TEST_INSTANCE'] !== '1' || !raw) return OFFICIAL_KEYS;
  let parsed: Record<string, string>;
  try {
    parsed = TestKeys.parse(JSON.parse(raw));
  } catch {
    console.error('[orchestrator] HALFDESK_MARKET_TEST_KEYS is not {keyId: publicKey} JSON; ignored.');
    return OFFICIAL_KEYS;
  }
  const test = Object.fromEntries(Object.entries(parsed).filter(([keyId, publicKey]) => keyIdOf(publicKey) === keyId));
  return { ...test, ...OFFICIAL_KEYS };
}
