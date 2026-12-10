import { z } from 'zod';
import type { Contract } from './rpc';
import { SuiteId } from './suites';

/**
 * M10, M12: suites that declare `browser:` drive the person's own Chrome or Edge, signed in as them, through Playwright
 * MCP and Halfdesk's browser extension (a fork of Playwright's). The extension pairs with the app by itself through
 * Chrome Native Messaging (`io.halfdesk.browser`): the person installs it and nothing is copied. A connection code from
 * the extension's own page stays as a hidden fallback for when native messaging is blocked by policy; it goes to the
 * keychain through the app's own field only.
 */

/** The browser whose profile the agents use: Google Chrome or Microsoft Edge (Playwright's channel names). */
export const BrowserKind = z.enum(['chrome', 'msedge']);
export type BrowserKind = z.infer<typeof BrowserKind>;

/** A profile folder of the browser (`Default`, `Profile 1`…), and whether the store extension's folder is in it. */
export const BrowserProfile = z.object({ dir: z.string(), extension: z.boolean() });
export type BrowserProfile = z.infer<typeof BrowserProfile>;

/**
 * Where setup stands, as the stepper shows it: `no-browser` (Chrome or Edge isn't on this computer), `install` (step 1:
 * add the extension; it pairs by itself), `test` (step 2: paired or a code saved, not tried yet), `ready` (the last test
 * or connection worked), `failed` (the last test or a run couldn't reach the extension).
 */
export const BrowserState = z.enum(['no-browser', 'install', 'test', 'ready', 'failed']);
export type BrowserState = z.infer<typeof BrowserState>;

export const BrowserTest = z.object({ ok: z.boolean(), at: z.number(), error: z.string().nullable() });
export type BrowserTest = z.infer<typeof BrowserTest>;

/** M12: the extension's last hello through native messaging: which extension id and version, and when. */
export const BrowserPairing = z.object({ extensionId: z.string(), version: z.string(), browser: BrowserKind, at: z.number() });
export type BrowserPairing = z.infer<typeof BrowserPairing>;

export const BrowserStatus = z.object({
  browser: BrowserKind,
  /** The profile folder the person picked; null: automatic, the profile they browse with (where they add the extension). */
  profile: z.string().nullable(),
  /**
   * The profile a connection opens in now: the picked one, or automatic's one profile with the store extension's folder;
   * null: the browser's last used profile (the window the person is in).
   */
  profileInUse: z.string().nullable(),
  /** The browser's program is on this computer. */
  found: z.boolean(),
  /** The extension is there: it said hello, its folder is in the profile, or a test connected through it. */
  extension: z.boolean(),
  /** M12: the extension paired through native messaging (its last hello); null until it has. */
  paired: BrowserPairing.nullable(),
  /** The fallback: a connection code from the extension's page is saved in the keychain. */
  code: z.boolean(),
  /** The last test, or the last time a run couldn't reach the extension. */
  lastTest: BrowserTest.nullable(),
  state: BrowserState,
  /**
   * How to install: the store page once the extension is published, else the unpacked extension's folder for
   * "Load the Halfdesk extension" (chrome://extensions → Developer mode → Load unpacked).
   */
  install: z.object({ storeUrl: z.string().nullable(), folder: z.string().nullable() }),
  /** The suites that declare `browser:`. */
  usedBy: z.array(z.object({ suiteId: SuiteId, name: z.string() })),
});
export type BrowserStatus = z.infer<typeof BrowserStatus>;

/** M12: the native messaging host's name, registered per user for Chrome and Edge. */
export const BROWSER_HOST_NAME = 'io.halfdesk.browser';
/** M12: Halfdesk's extension id for development and unpacked loading, fixed by its manifest `key`. */
export const BROWSER_EXTENSION_DEV_ID = 'doipelipniampojfeofahkabhklhbfjh';
/** M12: the Chrome Web Store's id once the extension is published (see packages/browser-extension/PUBLISHING.md). */
export const BROWSER_EXTENSION_STORE_ID: string | null = null;
/** Every id of Halfdesk's extension: the native host's `allowed_origins`. */
export const BROWSER_EXTENSION_IDS: readonly string[] = [BROWSER_EXTENSION_DEV_ID, ...(BROWSER_EXTENSION_STORE_ID ? [BROWSER_EXTENSION_STORE_ID] : [])];
/** The id a connection uses when no hello said which one is installed: the store's, else the dev id. */
export const BROWSER_EXTENSION_ID = BROWSER_EXTENSION_STORE_ID ?? BROWSER_EXTENSION_DEV_ID;
/** The store page, once published. */
export const BROWSER_STORE_URL: string | null = BROWSER_EXTENSION_STORE_ID ? `https://chromewebstore.google.com/detail/${BROWSER_EXTENSION_STORE_ID}` : null;

export const browserApi = {
  'browser.status': { params: z.object({}), result: BrowserStatus },
  /** The browser's profile folders, by name only. */
  'browser.profiles': { params: z.object({ browser: BrowserKind }), result: z.object({ found: z.boolean(), profiles: z.array(BrowserProfile) }) },
  /** Which browser and profile the agents use; profile null: automatic, the one the person browses with. */
  'browser.setProfile': { params: z.object({ browser: BrowserKind, profile: z.string().min(1).max(100).nullable() }), result: BrowserStatus },
  /** Step 1: opens the extension's store page in that browser, or chrome://extensions to load it unpacked. */
  'browser.openStore': { params: z.object({}), result: BrowserStatus },
  /** The fallback: opens the extension's own page, which shows its connection code. */
  'browser.openManage': { params: z.object({}), result: BrowserStatus },
  /**
   * The fallback: saves the extension's connection code in the keychain, for this browser and profile. The whole
   * `PLAYWRIGHT_MCP_EXTENSION_TOKEN=…` line works too. From the app's own field only: never the chat, a dashboard or
   * another agent.
   */
  'browser.setToken': { params: z.object({ token: z.string().min(1).max(4000) }), result: BrowserStatus },
  /** Removes the saved connection code from the keychain. */
  'browser.forget': { params: z.object({}), result: BrowserStatus },
  /** Step 2: connects and opens one tab in a group named after the suite (or "Halfdesk"). */
  'browser.test': { params: z.object({ suiteId: SuiteId.optional() }), result: BrowserStatus },
} satisfies Contract;
export type BrowserApi = typeof browserApi;
