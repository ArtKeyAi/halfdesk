import { z } from 'zod';
import type { Contract } from './rpc';
import { SuiteId } from './suites';

/**
 * M10: suites that declare `browser:` drive the person's own Chrome or Edge, signed in as them, through Playwright MCP
 * and its browser extension. Halfdesk runs the server itself; the person installs the extension and connects it once
 * with the token its Manage clients page shows. The token goes to the keychain through the app's own field only.
 */

/** The browser whose profile the agents use: Google Chrome or Microsoft Edge (Playwright's channel names). */
export const BrowserKind = z.enum(['chrome', 'msedge']);
export type BrowserKind = z.infer<typeof BrowserKind>;

/** A profile folder of the browser (`Default`, `Profile 1`…), and whether the extension's folder is in it. */
export const BrowserProfile = z.object({ dir: z.string(), extension: z.boolean() });
export type BrowserProfile = z.infer<typeof BrowserProfile>;

/**
 * Where setup stands, as the stepper shows it:
 * `no-browser` (the browser isn't on this computer), `install` (step 1: add the extension), `connect` (step 2: paste its
 * token), `test` (step 3: try it), `ready` (the last test worked), `failed` (the last test didn't).
 */
export const BrowserState = z.enum(['no-browser', 'install', 'connect', 'test', 'ready', 'failed']);
export type BrowserState = z.infer<typeof BrowserState>;

export const BrowserTest = z.object({ ok: z.boolean(), at: z.number(), error: z.string().nullable() });
export type BrowserTest = z.infer<typeof BrowserTest>;

export const BrowserStatus = z.object({
  browser: BrowserKind,
  /** The profile folder the person picked; null: automatic, the profile they browse with (where they add the extension). */
  profile: z.string().nullable(),
  /** The profile a connection uses now: the picked one, or automatic's one profile with the extension; null: Playwright takes the last used one. */
  profileInUse: z.string().nullable(),
  /** The browser's program is on this computer. */
  found: z.boolean(),
  /** The extension's folder is in the profile, or a test connected through it. */
  extension: z.boolean(),
  /** A token for this browser and profile is in the keychain. */
  token: z.boolean(),
  /** The last test with this token. */
  lastTest: BrowserTest.nullable(),
  state: BrowserState,
  /** The suites that declare `browser:`. */
  usedBy: z.array(z.object({ suiteId: SuiteId, name: z.string() })),
});
export type BrowserStatus = z.infer<typeof BrowserStatus>;

/** The extension's Chrome Web Store id, which is also its `chrome-extension://` host. */
export const BROWSER_EXTENSION_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';
export const BROWSER_STORE_URL = `https://chromewebstore.google.com/detail/playwright-extension/${BROWSER_EXTENSION_ID}`;

export const browserApi = {
  'browser.status': { params: z.object({}), result: BrowserStatus },
  /** The browser's profile folders, by name only. */
  'browser.profiles': { params: z.object({ browser: BrowserKind }), result: z.object({ found: z.boolean(), profiles: z.array(BrowserProfile) }) },
  /** Which browser and profile the agents use; profile null: automatic, the one the person browses with. */
  'browser.setProfile': { params: z.object({ browser: BrowserKind, profile: z.string().min(1).max(100).nullable() }), result: BrowserStatus },
  /** Step 1: opens the extension's Chrome Web Store page in that browser and profile. */
  'browser.openStore': { params: z.object({}), result: BrowserStatus },
  /** Step 2: opens the extension's Manage clients page, which shows the token. */
  'browser.openManage': { params: z.object({}), result: BrowserStatus },
  /**
   * Step 2: saves the token in the keychain, for this browser and profile. The whole `PLAYWRIGHT_MCP_EXTENSION_TOKEN=…`
   * line works too. From the app's own field only: never the chat, a dashboard or another agent.
   */
  'browser.setToken': { params: z.object({ token: z.string().min(1).max(4000) }), result: BrowserStatus },
  /** Removes the token from the keychain. */
  'browser.forget': { params: z.object({}), result: BrowserStatus },
  /** Step 3: connects with the token and opens one tab in a group named after the suite (or "Halfdesk"). */
  'browser.test': { params: z.object({ suiteId: SuiteId.optional() }), result: BrowserStatus },
} satisfies Contract;
export type BrowserApi = typeof browserApi;
