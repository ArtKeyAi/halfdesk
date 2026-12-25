import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RpcError,
  BROWSER_NAMES,
  browserStoreUrl,
  defaultExtensionId,
  extensionsPage,
  type BrowserKind,
  type BrowserPairing,
  type BrowserProfile,
  type BrowserStatus,
  type BrowserTest,
  type DefaultBrowser,
} from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { KeychainError } from '../keychain';
import type { Settings } from '../settings';
import { connectUpstream } from '../mcp-proxy/upstream';
import { readDefaultBrowser } from './default-browser';
import { registerHost } from './host';
import { browserLaunch, browserState, playwrightCli, sessionColor, tokenEntry, tokenOf } from './launch';
import { findBrowser, installedBrowsers, listProfiles, realLocate, testBrowser, type LocateDeps } from './locate';
import { openPairing, type Pairing } from './pairing';
import type { StoreSwitch } from './store-switch';

/**
 * M10, M12: the person's own browser for suites that declare `browser:`. One browser and profile for the app (Settings →
 * Browser; Automatic by default: the system's default browser when Halfdesk supports it), and two setup steps: install Halfdesk's extension, which pairs by itself through native messaging (its
 * hello gets the pairing secret, see `pairing.ts`), and test a connection. A connection code from the extension's page
 * stays as a fallback (the app's own field only). `upstream` gives the MCP proxy the server to start.
 */

type BrowserSetting = NonNullable<Settings['browser']>;
type Paired = NonNullable<BrowserSetting['paired']>;

/**
 * The browser the person picked, null for automatic. M10–M12 saved the browser in use, Chrome unless they chose, so
 * only Edge or a named profile was a choice there.
 */
export function pickOf(saved: BrowserSetting | undefined): BrowserKind | null {
  if (!saved) return null;
  if (saved.pick) return saved.pick;
  return saved.browser && (saved.browser !== 'chrome' || saved.profile) ? saved.browser : null;
}

/**
 * Automatic: the system's default browser when Halfdesk supports it and it's here, unless the extension has paired
 * only in other browsers (the person added it there); then the one it said hello from last; else the first installed.
 */
export function automaticBrowser(systemDefault: DefaultBrowser | null, installed: readonly BrowserKind[], paired: Paired): BrowserKind {
  const helloes = installed.filter((kind) => paired[kind]).sort((a, b) => paired[b]!.at - paired[a]!.at);
  const main = systemDefault?.kind && installed.includes(systemDefault.kind) ? systemDefault.kind : null;
  if (main && (paired[main] || helloes.length === 0)) return main;
  return helloes[0] ?? main ?? installed[0] ?? systemDefault?.kind ?? 'chrome';
}

/** How long the system's default browser is remembered (it's read with a small program). */
const DEFAULT_TTL_MS = 30_000;
/** The keychain's name for the connection code of the automatic profile. */
const AUTO = 'auto';
/** The keychain entry of the pairing secret: one per install, the same for every browser and profile. */
export const PAIRING_ENTRY = 'browser-pairing';
/**
 * The setup test's page: a blank tab with a few words written into it, nothing loaded from anywhere. (Chrome aborts a
 * `data:` URL opened through the extension, so the words are written after `about:blank` loads.)
 */
const TEST_WORDS = `() => {
  document.title = 'Halfdesk is connected';
  document.body.style.cssText = 'font: 16px system-ui, sans-serif; margin: 48px; color: #171717';
  document.body.innerHTML = '<h1 style="font-size:20px;font-weight:600;margin:0 0 8px">Halfdesk is connected to this browser</h1><p style="margin:0">Suites that use your browser work in their own tab group, like this one. You can close this tab.</p>';
  return true;
}`;

type Handlers = HandlerGroup<
  'browser.status' | 'browser.profiles' | 'browser.setProfile' | 'browser.openStore' | 'browser.openManage' | 'browser.setToken' | 'browser.forget' | 'browser.test'
>;

export interface BrowserService {
  handlers: Handlers;
  /**
   * The Playwright MCP server for a suite's session, set up or not: it lists its tools without the browser, and the
   * proxy calls none until the browser is connected. Null only when the pairing secret can't be read. The secret rides
   * in its environment; the proxy holds it, and agents only ever see the proxy's URL.
   */
  upstream(options: { suiteId: string; suiteName: string; vision: boolean }): Promise<ReturnType<typeof browserLaunch> | null>;
  /** Where setup stands, without which suites use it (requirements read this: it never calls back into the suites). */
  state(): Promise<Omit<BrowserStatus, 'usedBy'>>;
  status(): Promise<BrowserStatus>;
  /** A browser tool said the extension didn't connect: the setup shows it failed until a test, a hello or a new code. */
  noteFailure(error: string): Promise<void>;
  /** Listens for the extension's hello and registers the native messaging host (once, at start). */
  start(): Promise<void>;
  close(): Promise<void>;
}

/** The app the orchestrator runs in, as main tells it. */
export interface BrowserApp {
  /** The app's binary, which runs the native messaging host as Node. */
  exe: string | null;
  version: string;
  /** The installed app (not a development run): only it registers the host for every supported browser. */
  packaged: boolean;
}

export interface BrowserDeps {
  locate?: LocateDeps;
  /** Opens a URL in the browser: its program, the profile, and the URL (tests replace it). */
  open?: (executable: string, args: string[]) => void;
  /** The program that runs Playwright MCP's `cli.js` as Node. */
  node?: string;
  app?: BrowserApp;
  /** The unpacked extension's folder (tests); by default the app's copy, or the repo's build in development. */
  extensionFolder?: () => string | null;
  /** The system's default browser (tests); by default read from the system. */
  systemDefault?: () => Promise<DefaultBrowser | null>;
  /** Whether the extension is live in the store (the server's switch); by default it is. */
  store?: StoreSwitch;
}

/** The chat's answer while the store listing waits for approval (the setup card says it in its own words). */
const STORE_WAITING = "Halfdesk's browser extension is waiting for Chrome Web Store approval, so there's nothing to add yet. Suites work without the browser until then.";

function openDetached(executable: string, args: string[]): void {
  const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: false, shell: false });
  child.on('error', (error) => console.error(`[orchestrator] Browser: couldn't open the browser (${error.message}).`));
  child.unref();
}

/**
 * The unpacked extension for "Load the Halfdesk extension": `resources/browser-extension` in the installed app (next to
 * the orchestrator's folder), else `packages/browser-extension/dist` in the repo (from the bundle, or from the sources
 * under vitest). Null until it's built.
 */
function shippedExtension(packaged: boolean): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const repo = (up: number) => join(here, ...Array<string>(up).fill('..'), 'packages', 'browser-extension', 'dist');
  const candidates = packaged ? [join(here, '..', 'browser-extension')] : [repo(3), repo(4)];
  return candidates.find((folder) => existsSync(join(folder, 'manifest.json'))) ?? null;
}

/** Automatic: the one profile with the store extension's folder; with none or several, none is named. */
const onlyOne = (profiles: BrowserProfile[]): string | null => {
  const withExtension = profiles.filter((item) => item.extension);
  return withExtension.length === 1 ? withExtension[0]!.dir : null;
};

const log = (line: string) => console.log(`[orchestrator] Browser: ${line}`);

export function createBrowser(context: ServiceContext, deps: BrowserDeps = {}): BrowserService {
  const locate = deps.locate ?? realLocate();
  const open = deps.open ?? openDetached;
  const node = deps.node ?? process.execPath;
  const app = deps.app ?? { exe: null, version: '0.0.0', packaged: false };
  const extensionFolder = deps.extensionFolder ?? (() => shippedExtension(app.packaged));
  const readDefault = deps.systemDefault ?? (() => readDefaultBrowser(locate.platform, locate.env));
  const store = deps.store ?? { live: () => true, refresh: async () => false };
  let usedBy: BrowserStatus['usedBy'] | null = null;
  context.on((event) => {
    if (event.name === 'suites.changed') usedBy = null;
  });

  let remembered: { at: number; value: Promise<DefaultBrowser | null> } | null = null;
  const systemDefault = () => {
    if (!remembered || Date.now() - remembered.at > DEFAULT_TTL_MS) remembered = { at: Date.now(), value: readDefault().catch(() => null) };
    return remembered.value;
  };

  /** The browser in use and how it was chosen: the person's pick, else automatic's. */
  async function current() {
    const saved = context.settings.get().browser;
    const [found, installed] = [await systemDefault(), installedBrowsers(locate)];
    const auto = automaticBrowser(found, installed, saved?.paired ?? {});
    const pick = pickOf(saved);
    return { browser: pick ?? auto, auto, pick, profile: pick ? (saved?.profile ?? null) : null, systemDefault: found, installed };
  }
  const pairedWith = (browser: BrowserKind): BrowserPairing | null => context.settings.get().browser?.paired?.[browser] ?? null;
  /** The fallback connection code the person saved for this browser and profile. */
  const savedCode = async (browser: BrowserKind, profile: string | null) => context.keychain.get(tokenEntry(browser, profile ?? AUTO)).catch(() => null);

  /**
   * Linux: the pairing secret couldn't go in the keychain (no keyring, or a locked one). The browser works anyway: the
   * secret then lives in memory until Halfdesk closes, and the extension asks for the next one by itself. The setup says
   * so (`BrowserStatus.unsaved`). Nothing asks for the keyring again until it answers (`keys.changed`).
   */
  let unsaved = false;
  function notSaved(error: unknown): void {
    if (!(error instanceof KeychainError)) throw error;
    unsaved = true;
    log('no keyring to save the pairing in, so it lasts until Halfdesk closes.');
  }
  async function keepSecret(value: string): Promise<void> {
    if (!unsaved) await context.keychain.set(PAIRING_ENTRY, value).catch(notSaved);
  }
  context.on((event) => {
    if (event.name !== 'keys.changed' || !unsaved || !secret) return;
    unsaved = false;
    void secret
      .then(keepSecret)
      .then(changed)
      .catch((error: unknown) => log(`couldn't save the pairing secret (${(error as Error).message}).`));
  });
  /** The pairing secret: made once per install, then kept in the keychain. Never logged or written to a file. */
  let secret: Promise<string> | null = null;
  const pairingSecret = (): Promise<string> =>
    (secret ??= (async () => {
      const saved = await context.keychain.get(PAIRING_ENTRY).catch((error: unknown) => {
        if (error instanceof KeychainError) notSaved(error);
        return null;
      });
      if (saved) return saved;
      const made = randomBytes(32).toString('base64url');
      await keepSecret(made);
      return made;
    })().catch((error: unknown) => {
      secret = null;
      throw error;
    }));

  /**
   * A new pairing secret after a connection that failed: Playwright opens the connect page with the secret in its URL,
   * and when the extension isn't there to take it out, that page stays in a tab. The extension asks for the new one
   * by itself (a token it doesn't know gets one more hello).
   */
  async function rotateSecret(): Promise<void> {
    const made = randomBytes(32).toString('base64url');
    await keepSecret(made);
    secret = Promise.resolve(made);
  }

  async function suitesUsing(): Promise<BrowserStatus['usedBy']> {
    if (usedBy) return usedBy;
    const list = await context.call('suites.list', {});
    const found: BrowserStatus['usedBy'] = [];
    for (const suite of list) {
      if (suite.problems.length > 0) continue;
      const detail = await context.call('suites.get', { suiteId: suite.id }).catch(() => null);
      if (detail?.declares.browser) found.push({ suiteId: suite.id, name: suite.name });
    }
    usedBy = found;
    return found;
  }

  async function state(): Promise<Omit<BrowserStatus, 'usedBy'>> {
    const { browser, pick, profile, systemDefault, installed } = await current();
    const saved = context.settings.get().browser;
    const paired = pairedWith(browser);
    const found = findBrowser(browser, locate) !== null;
    const profiles = listProfiles(browser, locate);
    const inFolder = profiles.some((item) => (profile ? item.dir === profile : true) && item.extension);
    const code = (await savedCode(browser, profile)) !== null;
    const lastTest = saved?.lastTest ?? null;
    const listed = browserStoreUrl(browser);
    const live = store.live();
    return {
      browser,
      pick,
      systemDefault,
      installed,
      profile,
      profileInUse: profile ?? onlyOne(profiles),
      found,
      extension: paired !== null || inFolder || saved?.seen === true,
      paired,
      code,
      unsaved,
      lastTest,
      state: browserState(found, paired !== null, code, lastTest),
      install: { storeUrl: live ? listed : null, storeWaiting: !live && listed !== null, folder: extensionFolder(), extensionsPage: extensionsPage(browser) },
    };
  }

  async function status(): Promise<BrowserStatus> {
    return { ...(await state()), usedBy: await suitesUsing() };
  }

  async function changed(): Promise<BrowserStatus> {
    const now = await status();
    context.emit({ name: 'browser.changed', payload: now });
    return now;
  }

  /**
   * `pick`: a browser, null for automatic, absent to keep it. `profile`: a folder name, null for automatic, absent to
   * keep it; a profile belongs to one browser, so naming one pins the browser in use. The pairings are the browsers', so
   * they stay.
   */
  async function save(change: { pick?: BrowserKind | null; profile?: string | null; lastTest?: BrowserTest | null; seen?: boolean }): Promise<void> {
    const before = await current();
    await context.settings.update((settings) => {
      const saved = settings.browser;
      let pick = change.pick !== undefined ? change.pick : before.pick;
      const profile = change.profile !== undefined ? change.profile : before.profile;
      if (profile && !pick) pick = before.browser;
      const browser = pick ?? before.auto;
      // A new browser or profile has its own extension and code: what the last one proved doesn't carry over.
      const same = browser === before.browser && (pick ? profile : null) === before.profile;
      const lastTest = change.lastTest !== undefined ? change.lastTest : same ? (saved?.lastTest ?? null) : null;
      const seen = change.seen ?? (same ? saved?.seen === true : false);
      return {
        ...settings,
        browser: {
          ...(pick ? { pick } : {}),
          ...(pick && profile ? { profile } : {}),
          ...(lastTest ? { lastTest } : {}),
          ...(seen ? { seen } : {}),
          ...(saved?.paired ? { paired: saved.paired } : {}),
        },
      };
    });
  }

  /**
   * The extension said hello through the host: it's installed and holds the secret now. A failure recorded before the
   * hello no longer stands (the extension came back), so runs waiting for the browser go on.
   */
  async function hello(pairing: BrowserPairing): Promise<{ secret: string; app: string }> {
    const value = await pairingSecret();
    const now = await current();
    await context.settings.update((settings) => {
      const { lastTest, seen, ...before } = settings.browser ?? {};
      const paired: Paired = { ...before.paired };
      paired[pairing.browser] = pairing;
      // Automatic may move to the browser the extension was just added to.
      const browser = now.pick ?? automaticBrowser(now.systemDefault, now.installed, paired);
      const moved = browser !== now.browser;
      const chosen = browser === pairing.browser;
      const stale = moved || (chosen && lastTest !== undefined && !lastTest.ok && lastTest.at < pairing.at);
      return { ...settings, browser: { ...before, ...(lastTest && !stale ? { lastTest } : {}), ...(chosen || (seen && !moved) ? { seen: true } : {}), paired } };
    });
    void changed().catch((error: unknown) => log(`couldn't tell the app about the hello (${(error as Error).message}).`));
    return { secret: value, app: app.version };
  }

  /**
   * Opens a page in the person's browser: in the profile they browse with (automatic: Chrome opens it in its last used
   * profile, the window they're in), or the one they named. A test instance without a test browser only records it.
   */
  async function openPage(url: string): Promise<void> {
    const { browser, profile } = await current();
    const test = testBrowser(locate.env);
    if (locate.env['HALFDESK_TEST_INSTANCE'] === '1') appendFileSync(join(context.dataDir, 'test-open-urls.jsonl'), `${JSON.stringify({ url, browser, profile, at: Date.now() })}\n`);
    if (!test && locate.env['HALFDESK_TEST_INSTANCE'] === '1') return;
    const executable = findBrowser(browser, locate);
    if (!executable) throw new RpcError('unavailable', `${BROWSER_NAMES[browser]} isn't on this computer.`);
    open(executable, [...(test ? [`--user-data-dir=${test.userData}`] : []), ...(profile ? [`--profile-directory=${profile}`] : []), url]);
  }

  /** `unpaired`: a launch even before the extension paired (the proxy's, which lists the tools first). */
  async function launchFor(options: { name: string; color: string; vision: boolean; background: boolean; key: string; unpaired?: boolean }) {
    const { browser, profile } = await current();
    const paired = pairedWith(browser);
    const code = await savedCode(browser, profile);
    if (code === null && !paired && !options.unpaired) return null;
    let token = code;
    if (token === null) {
      try {
        token = await pairingSecret();
      } catch (error) {
        log(`couldn't read the pairing secret from the keychain (${(error as Error).message}).`);
        return null;
      }
    }
    const outputDir = join(context.dataDir, 'browser', 'output', options.key);
    mkdirSync(outputDir, { recursive: true });
    return browserLaunch({
      cli: playwrightCli(),
      node,
      browser,
      profile: profile ?? onlyOne(listProfiles(browser, locate)),
      token,
      extensionId: paired?.extensionId ?? defaultExtensionId(browser),
      executable: findBrowser(browser, locate),
      session: { name: options.name, color: options.color },
      vision: options.vision,
      background: options.background,
      outputDir,
      test: testBrowser(locate.env),
    });
  }

  /** Step 2: connects through the extension and opens one tab in the group, in front, so the person sees it. */
  async function test(suiteId: string | undefined): Promise<BrowserStatus> {
    let name = 'Halfdesk';
    if (suiteId) name = (await context.call('suites.get', { suiteId })).name;
    const launch = await launchFor({ name, color: sessionColor(suiteId ?? 'halfdesk'), vision: false, background: false, key: suiteId ?? 'test' });
    if (!launch) throw new RpcError('invalid_params', 'Install the Halfdesk extension first.');
    const { browser } = await current();
    let result: BrowserTest;
    try {
      const folder = join(context.dataDir, 'browser');
      mkdirSync(folder, { recursive: true });
      const upstream = await connectUpstream(launch, folder);
      try {
        const textOf = (answer: Awaited<ReturnType<typeof upstream.call>>) => answer.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
        const opened = await upstream.call('browser_navigate', { url: 'about:blank' }, AbortSignal.timeout(60_000));
        if (opened.isError) {
          result = { ok: false, at: Date.now(), error: plain(textOf(opened), browser) };
        } else {
          // The words are a nicety: a tab that opened is a connection that works.
          await upstream.call('browser_evaluate', { function: TEST_WORDS }, AbortSignal.timeout(15_000)).catch(() => null);
          result = { ok: true, at: Date.now(), error: null };
        }
      } finally {
        await upstream.close();
      }
    } catch (error) {
      result = { ok: false, at: Date.now(), error: plain((error as Error).message, browser) };
    }
    if (!result.ok) await rotateSecret().catch((error: unknown) => log(`couldn't renew the pairing secret (${(error as Error).message}).`));
    await save({ lastTest: result, ...(result.ok ? { seen: true } : {}) });
    return changed();
  }

  const appOnly = (origin: CallOrigin | undefined) => {
    if (origin && origin.by !== 'host') throw new RpcError('invalid_params', "The browser's connection code is saved from the app's own field only.");
  };

  const handlers: Handlers = {
    'browser.status': ({ checkStore }) => {
      // The setup is being shown: ask the server too, and let the card know if the answer moved it.
      if (checkStore) {
        void store.refresh().then((moved) => {
          if (moved) void changed().catch((error: unknown) => log(`couldn't tell the app about the store (${(error as Error).message}).`));
        });
      }
      return status();
    },
    'browser.profiles': ({ browser }) => ({ found: findBrowser(browser, locate) !== null, profiles: listProfiles(browser, locate) }),
    'browser.setProfile': async ({ browser, profile }) => {
      await save({ pick: browser, profile });
      return changed();
    },
    'browser.openStore': async () => {
      // Until the extension is published there's no page to open: the browser won't open its extensions page from
      // another program (checked live, it opens a new tab), so the setup shows the address to paste instead.
      const { browser } = await current();
      const url = browserStoreUrl(browser);
      if (url && !store.live()) throw new RpcError('unavailable', STORE_WAITING);
      if (!url) throw new RpcError('unavailable', `Halfdesk's extension isn't in the store yet. Load it from ${extensionsPage(browser)}: turn on Developer mode, then Load unpacked.`);
      await openPage(url);
      return status();
    },
    'browser.openManage': async () => {
      const { browser } = await current();
      await openPage(`chrome-extension://${pairedWith(browser)?.extensionId ?? defaultExtensionId(browser)}/manage.html`);
      return status();
    },
    'browser.setToken': async ({ token: text }, origin?: CallOrigin) => {
      appOnly(origin);
      const value = tokenOf(text);
      if (!value) throw new RpcError('invalid_params', "That isn't the extension's connection code. Copy it from the Halfdesk extension's page.");
      const { browser, profile } = await current();
      await context.keychain.set(tokenEntry(browser, profile ?? AUTO), value);
      await save({ lastTest: null });
      return changed();
    },
    'browser.forget': async () => {
      const { browser, profile } = await current();
      await context.keychain.delete(tokenEntry(browser, profile ?? AUTO)).catch(() => {});
      await save({ lastTest: null });
      return changed();
    },
    'browser.test': ({ suiteId }) => test(suiteId),
  };

  let pairing: Promise<Pairing | null> | null = null;

  return {
    handlers,
    status,
    state,
    async noteFailure(error) {
      await rotateSecret().catch((cause: unknown) => log(`couldn't renew the pairing secret (${(cause as Error).message}).`));
      await save({ lastTest: { ok: false, at: Date.now(), error: plain(error, (await current()).browser) } });
      await changed();
    },
    // Runs and chats work in the background: the person keeps working while an agent uses their browser.
    upstream: ({ suiteId, suiteName, vision }) => launchFor({ name: suiteName, color: sessionColor(suiteId), vision, background: true, key: suiteId, unpaired: true }),
    async start() {
      void store.refresh();
      pairing ??= openPairing({ dataDir: context.dataDir, onHello: hello, log }).catch((error: unknown) => {
        log(`couldn't listen for the extension (${(error as Error).message}).`);
        return null;
      });
      await pairing;
      try {
        const placed = await registerHost({
          dataDir: context.dataDir,
          appExe: app.exe,
          packaged: app.packaged,
          platform: locate.platform,
          env: locate.env,
          home: locate.home,
          test: testBrowser(locate.env),
        });
        if (placed.length > 0) log(`registered the extension's native messaging host (${placed.length} ${placed.length === 1 ? 'place' : 'places'}).`);
      } catch (error) {
        log(`couldn't register the extension's native messaging host (${(error as Error).message}).`);
      }
    },
    async close() {
      const listening = await pairing;
      pairing = null;
      await listening?.close();
    },
  };
}

/** Playwright's timeout when the extension didn't take the connect page (it names the token and the profile). */
const NO_ANSWER = /did not connect within (\d+)s/i;

/** A failure in a sentence: Playwright's first line, without its markdown heading, stack or call log. */
function plain(text: string, browser: BrowserKind): string {
  const late = NO_ANSWER.exec(text);
  if (late) return `Halfdesk’s extension didn’t answer in ${BROWSER_NAMES[browser]} within ${late[1]} seconds. Check that it’s added and turned on.`;
  const line = text.split(/\r?\n/).find((item) => item.trim() && !/^\s*(at\s|#)/.test(item)) ?? 'The browser did not answer.';
  return line
    .replace(/^(Error:\s*)+/, '')
    .replace(/^browserBackend\.callTool:\s*/, '')
    .trim()
    .slice(0, 300);
}
