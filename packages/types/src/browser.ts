import { z } from 'zod';
import type { Contract } from './rpc';
import { SuiteId } from './suites';

/**
 * M10, M12: suites that declare `browser:` drive the person's own browser, signed in as them, through Playwright
 * MCP and Halfdesk's browser extension (a fork of Playwright's). The extension pairs with the app by itself through
 * Chrome Native Messaging (`io.halfdesk.browser`): the person installs it and nothing is copied. A connection code from
 * the extension's own page stays as a hidden fallback for when native messaging is blocked by policy; it goes to the
 * keychain through the app's own field only.
 */

/**
 * The browser whose profile the agents use: Google Chrome, Microsoft Edge (Playwright's channel names) or Brave. Brave
 * is Chromium: Playwright opens it by its program, and it takes extensions from the Chrome Web Store.
 */
export const BrowserKind = z.enum(['chrome', 'msedge', 'brave']);
export type BrowserKind = z.infer<typeof BrowserKind>;

/** Each browser's name, as people know it. */
export const BROWSER_NAMES: Record<BrowserKind, string> = { chrome: 'Google Chrome', msedge: 'Microsoft Edge', brave: 'Brave' };

/**
 * The system's default browser: one Halfdesk supports (`kind`), or another one by its name (Firefox, Safari…) with
 * `kind` null; `name` is null when it isn't known.
 */
export const DefaultBrowser = z.object({ kind: BrowserKind.nullable(), name: z.string().nullable() });
export type DefaultBrowser = z.infer<typeof DefaultBrowser>;

/** A profile folder of the browser (`Default`, `Profile 1`…), and whether the store extension's folder is in it. */
export const BrowserProfile = z.object({ dir: z.string(), extension: z.boolean() });
export type BrowserProfile = z.infer<typeof BrowserProfile>;

/**
 * Where setup stands, as the stepper shows it: `no-browser` (no supported browser is on this computer), `install` (step 1:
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
  /** The browser in use: the person's pick, or automatic's (`pick` null). */
  browser: BrowserKind,
  /**
   * The browser the person picked; null: automatic, the system's default browser when Halfdesk supports it (else the
   * one the extension is in, else an installed one).
   */
  pick: BrowserKind.nullable(),
  /** The system's default browser, when it can be read. */
  systemDefault: DefaultBrowser.nullable(),
  /** The supported browsers on this computer. */
  installed: z.array(BrowserKind),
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
  /**
   * Linux with no keyring, or a locked one: the pairing is only in memory, so it lasts until Halfdesk closes, and the
   * extension pairs again by itself after the next start. The setup says so.
   */
  unsaved: z.boolean(),
  /** The last test, or the last time a run couldn't reach the extension. */
  lastTest: BrowserTest.nullable(),
  state: BrowserState,
  /**
   * How to install: the store page for the browser in use once the extension is live there; `storeWaiting` while it's
   * listed but waiting for the store's approval (the server's switch, `BrowserExtensionListing`), when the setup says
   * so in place of the button; else the unpacked extension's folder for "Load the Halfdesk extension" (the extensions
   * page → Developer mode → Load unpacked), and that page's address in this browser.
   */
  install: z.object({ storeUrl: z.string().nullable(), storeWaiting: z.boolean(), folder: z.string().nullable(), extensionsPage: z.string() }),
  /** The suites that declare `browser:`. */
  usedBy: z.array(z.object({ suiteId: SuiteId, name: z.string() })),
});
export type BrowserStatus = z.infer<typeof BrowserStatus>;

/** M12: the native messaging host's name, registered per user for each supported browser. */
export const BROWSER_HOST_NAME = 'io.halfdesk.browser';
/** M12: Halfdesk's extension id for development and unpacked loading, fixed by its manifest `key`. */
export const BROWSER_EXTENSION_DEV_ID = 'doipelipniampojfeofahkabhklhbfjh';

/**
 * Halfdesk's extension in the stores, once the owner publishes it (packages/browser-extension/PUBLISHING.md): the
 * Chrome Web Store's item id (Chrome, Brave, and Edge with "Allow extensions from other stores"), and the optional Edge
 * Add-ons listing's. Each is a one-line change; the native host's `allowed_origins`, "Add to …" and the store install
 * check all follow from them.
 */
export interface BrowserStoreIds {
  chrome: string | null;
  edge: string | null;
}
export const BROWSER_STORE_IDS: BrowserStoreIds = {
  chrome: 'bcildljmhkfiphacajmgpmkgbphfgcai',
  edge: null,
};

/** Every id of Halfdesk's extension: the native host's `allowed_origins`. */
export function browserExtensionIds(stores: BrowserStoreIds = BROWSER_STORE_IDS): string[] {
  return [BROWSER_EXTENSION_DEV_ID, ...[stores.chrome, stores.edge].filter((id): id is string => !!id)];
}
export const BROWSER_EXTENSION_IDS: readonly string[] = browserExtensionIds();

/** The ids a store install of this browser has: Edge's own listing as well as the Chrome Web Store's. */
export function storeIdsFor(browser: BrowserKind, stores: BrowserStoreIds = BROWSER_STORE_IDS): string[] {
  return [...(browser === 'msedge' && stores.edge ? [stores.edge] : []), ...(stores.chrome ? [stores.chrome] : [])];
}

/** The id a connection uses when no hello said which one is installed: the store's, else the dev id. */
export function defaultExtensionId(browser: BrowserKind, stores: BrowserStoreIds = BROWSER_STORE_IDS): string {
  return storeIdsFor(browser, stores)[0] ?? BROWSER_EXTENSION_DEV_ID;
}

/** The store page to add the extension from, in this browser: Edge's own listing in Edge when there is one. */
export function browserStoreUrl(browser: BrowserKind, stores: BrowserStoreIds = BROWSER_STORE_IDS): string | null {
  if (browser === 'msedge' && stores.edge) return `https://microsoftedge.microsoft.com/addons/detail/${stores.edge}`;
  return stores.chrome ? `https://chromewebstore.google.com/detail/${stores.chrome}` : null;
}

/**
 * The server's switch for the store listing (`GET /v1/browser-extension`, set on the admin page): off until Google
 * approves the extension, so the setup doesn't open a blank store page. A build without a server counts it as on.
 */
export const BrowserExtensionListing = z.object({ storeLive: z.boolean() });
export type BrowserExtensionListing = z.infer<typeof BrowserExtensionListing>;

/** The browser's extensions page, where an unpacked extension is loaded. */
export const extensionsPage = (browser: BrowserKind) => `${browser === 'msedge' ? 'edge' : browser === 'brave' ? 'brave' : 'chrome'}://extensions`;

export const browserApi = {
  /**
   * `checkStore`: the setup is being shown, so the orchestrator also asks the server whether the extension is live in
   * the store; a changed answer comes as `browser.changed`.
   */
  'browser.status': { params: z.object({ checkStore: z.boolean().optional() }), result: BrowserStatus },
  /** The browser's profile folders, by name only. */
  'browser.profiles': { params: z.object({ browser: BrowserKind }), result: z.object({ found: z.boolean(), profiles: z.array(BrowserProfile) }) },
  /**
   * Which browser and profile the agents use. Browser null: automatic (the system's default browser when Halfdesk
   * supports it); a profile belongs to one browser, so naming one keeps the browser in use. Profile null: automatic,
   * the one the person browses with.
   */
  'browser.setProfile': { params: z.object({ browser: BrowserKind.nullable(), profile: z.string().min(1).max(100).nullable() }), result: BrowserStatus },
  /** Step 1: opens the extension's store page in the browser in use (not the system's default when they differ). */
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
