import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RpcError, BROWSER_EXTENSION_ID, BROWSER_STORE_URL, type BrowserKind, type BrowserStatus, type BrowserTest } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import type { Settings } from '../settings';
import { connectUpstream } from '../mcp-proxy/upstream';
import { browserLaunch, browserState, playwrightCli, SAME_TAB_LINKS, sessionColor, tokenEntry, tokenOf } from './launch';
import { findBrowser, listProfiles, realLocate, testBrowser, type LocateDeps } from './locate';

/**
 * M10: the person's own browser for suites that declare `browser:`. One browser and profile for the app (Settings →
 * Browser), its extension's token in the keychain, and the three setup steps: open the extension's store page, save
 * its token (the app's own field only), and test a connection. `upstream` gives the MCP proxy the server to start.
 */

type BrowserSetting = NonNullable<Settings['browser']>;
/** Chrome, and no profile named: the one the person browses with, where they add the extension. */
export const DEFAULT_BROWSER: BrowserSetting = { browser: 'chrome' };
/** The keychain's name for the token of the automatic profile. */
const AUTO = 'auto';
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
   * The Playwright MCP server for a suite's session, or null when it isn't set up (no token). The token rides in its
   * environment; the proxy holds it, and agents only ever see the proxy's URL.
   */
  upstream(options: { suiteId: string; suiteName: string; vision: boolean }): Promise<ReturnType<typeof browserLaunch> | null>;
  /** Where setup stands, without which suites use it (requirements read this: it never calls back into the suites). */
  state(): Promise<Omit<BrowserStatus, 'usedBy'>>;
  status(): Promise<BrowserStatus>;
  /** A browser tool said the extension didn't connect: the setup shows it failed until a test or a new token. */
  noteFailure(error: string): Promise<void>;
}

export interface BrowserDeps {
  locate?: LocateDeps;
  /** Opens a URL in the browser: its program, the profile, and the URL (tests replace it). */
  open?: (executable: string, args: string[]) => void;
  /** The program that runs Playwright MCP's `cli.js` as Node. */
  node?: string;
}

function openDetached(executable: string, args: string[]): void {
  const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: false, shell: false });
  child.on('error', (error) => console.error(`[orchestrator] Browser: couldn't open the browser (${error.message}).`));
  child.unref();
}

export function createBrowser(context: ServiceContext, deps: BrowserDeps = {}): BrowserService {
  const locate = deps.locate ?? realLocate();
  const open = deps.open ?? openDetached;
  const node = deps.node ?? process.execPath;
  let usedBy: BrowserStatus['usedBy'] | null = null;
  context.on((event) => {
    if (event.name === 'suites.changed') usedBy = null;
  });

  const choice = () => {
    const saved = context.settings.get().browser ?? DEFAULT_BROWSER;
    return { browser: saved.browser, profile: saved.profile ?? null };
  };
  const token = async () => {
    const { browser, profile } = choice();
    return context.keychain.get(tokenEntry(browser, profile ?? AUTO)).catch(() => null);
  };
  /**
   * The profile a connection uses. A named one as it is. Automatic: the one profile that has the extension; with none or
   * several, none is named and Playwright takes the last used profile that has it (the one the person browses with).
   */
  const profileInUse = (browser: BrowserKind, profile: string | null): string | null => {
    if (profile) return profile;
    const withExtension = listProfiles(browser, locate).filter((item) => item.extension);
    return withExtension.length === 1 ? withExtension[0]!.dir : null;
  };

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
    const { browser, profile } = choice();
    const saved = context.settings.get().browser;
    const found = findBrowser(browser, locate) !== null;
    const lastTest = saved?.lastTest ?? null;
    const inFolder = listProfiles(browser, locate).some((item) => (profile ? item.dir === profile : true) && item.extension);
    const extension = inFolder || saved?.seen === true;
    const hasToken = (await token()) !== null;
    const inUse = profileInUse(browser, profile);
    return { browser, profile, profileInUse: inUse, found, extension, token: hasToken, lastTest, state: browserState(found, extension, hasToken, lastTest) };
  }

  async function status(): Promise<BrowserStatus> {
    return { ...(await state()), usedBy: await suitesUsing() };
  }

  async function changed(): Promise<BrowserStatus> {
    const now = await status();
    context.emit({ name: 'browser.changed', payload: now });
    return now;
  }

  /** `profile`: a folder name, null for automatic, absent to keep it. */
  async function save(change: { browser?: BrowserKind; profile?: string | null; lastTest?: BrowserTest | null; seen?: boolean }): Promise<void> {
    await context.settings.update((current) => {
      const before = current.browser ?? DEFAULT_BROWSER;
      const browser = change.browser ?? before.browser;
      const profile = change.profile !== undefined ? change.profile : (before.profile ?? null);
      // A new browser or profile has its own extension and token: what the last one proved doesn't carry over.
      const same = browser === before.browser && profile === (before.profile ?? null);
      const lastTest = change.lastTest !== undefined ? change.lastTest : same ? (before.lastTest ?? null) : null;
      const seen = change.seen ?? (same ? before.seen === true : false);
      return { ...current, browser: { browser, ...(profile ? { profile } : {}), ...(lastTest ? { lastTest } : {}), ...(seen ? { seen } : {}) } };
    });
  }

  /**
   * Opens a page in the person's browser: in the profile they browse with (automatic: Chrome opens it in its last used
   * profile, the window they're in), or the one they named. A test instance without a test browser only records it.
   */
  function openPage(url: string): void {
    const { browser, profile } = choice();
    const test = testBrowser(locate.env);
    if (!test && locate.env['HALFDESK_TEST_INSTANCE'] === '1') {
      appendFileSync(join(context.dataDir, 'test-open-urls.jsonl'), `${JSON.stringify({ url, browser, profile, at: Date.now() })}\n`);
      return;
    }
    const executable = findBrowser(browser, locate);
    if (!executable) throw new RpcError('unavailable', `${browser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge'} isn't on this computer.`);
    open(executable, [...(test ? [`--user-data-dir=${test.userData}`] : []), ...(profile ? [`--profile-directory=${profile}`] : []), url]);
  }

  async function launchFor(options: { name: string; color: string; vision: boolean; background: boolean; key: string }) {
    const value = await token();
    if (value === null) return null;
    const { browser, profile } = choice();
    const outputDir = join(context.dataDir, 'browser', 'output', options.key);
    mkdirSync(outputDir, { recursive: true });
    const initScript = join(context.dataDir, 'browser', 'same-tab-links.js');
    if (!existsSync(initScript) || readFileSync(initScript, 'utf8') !== SAME_TAB_LINKS) writeFileSync(initScript, SAME_TAB_LINKS);
    return browserLaunch({
      cli: playwrightCli(),
      node,
      browser,
      profile: profileInUse(browser, profile),
      token: value,
      session: { name: options.name, color: options.color },
      vision: options.vision,
      background: options.background,
      outputDir,
      initScript,
      test: testBrowser(locate.env),
    });
  }

  /** Step 3: connects with the token and opens one tab in the group, in front, so the person sees it. */
  async function test(suiteId: string | undefined): Promise<BrowserStatus> {
    let name = 'Halfdesk';
    if (suiteId) name = (await context.call('suites.get', { suiteId })).name;
    const launch = await launchFor({ name, color: sessionColor(suiteId ?? 'halfdesk'), vision: false, background: false, key: suiteId ?? 'test' });
    if (!launch) throw new RpcError('invalid_params', 'Save the token from the extension first.');
    let result: BrowserTest;
    try {
      const folder = join(context.dataDir, 'browser');
      mkdirSync(folder, { recursive: true });
      const upstream = await connectUpstream(launch, folder);
      try {
        const textOf = (answer: Awaited<ReturnType<typeof upstream.call>>) => answer.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
        const opened = await upstream.call('browser_navigate', { url: 'about:blank' }, AbortSignal.timeout(60_000));
        if (opened.isError) {
          result = { ok: false, at: Date.now(), error: plain(textOf(opened)) };
        } else {
          // The words are a nicety: a tab that opened is a connection that works.
          await upstream.call('browser_evaluate', { function: TEST_WORDS }, AbortSignal.timeout(15_000)).catch(() => null);
          result = { ok: true, at: Date.now(), error: null };
        }
      } finally {
        await upstream.close();
      }
    } catch (error) {
      result = { ok: false, at: Date.now(), error: plain((error as Error).message) };
    }
    await save({ lastTest: result, ...(result.ok ? { seen: true } : {}) });
    return changed();
  }

  const appOnly = (origin: CallOrigin | undefined) => {
    if (origin && origin.by !== 'host') throw new RpcError('invalid_params', "The browser's token is saved from the app's own field only.");
  };

  const handlers: Handlers = {
    'browser.status': () => status(),
    'browser.profiles': ({ browser }) => ({ found: findBrowser(browser, locate) !== null, profiles: listProfiles(browser, locate) }),
    'browser.setProfile': async ({ browser, profile }) => {
      await save({ browser, profile });
      return changed();
    },
    'browser.openStore': async () => {
      openPage(BROWSER_STORE_URL);
      return status();
    },
    'browser.openManage': async () => {
      openPage(`chrome-extension://${BROWSER_EXTENSION_ID}/manage.html`);
      return status();
    },
    'browser.setToken': async ({ token: text }, origin?: CallOrigin) => {
      appOnly(origin);
      const value = tokenOf(text);
      if (!value) throw new RpcError('invalid_params', "That isn't the extension's token. Copy the line that starts with PLAYWRIGHT_MCP_EXTENSION_TOKEN.");
      const { browser, profile } = choice();
      await context.keychain.set(tokenEntry(browser, profile ?? AUTO), value);
      await save({ lastTest: null });
      return changed();
    },
    'browser.forget': async () => {
      const { browser, profile } = choice();
      await context.keychain.delete(tokenEntry(browser, profile ?? AUTO)).catch(() => {});
      await save({ lastTest: null });
      return changed();
    },
    'browser.test': ({ suiteId }) => test(suiteId),
  };

  return {
    handlers,
    status,
    state,
    async noteFailure(error) {
      await save({ lastTest: { ok: false, at: Date.now(), error: plain(error) } });
      await changed();
    },
    // Runs and chats work in the background: the person keeps working while an agent uses their browser.
    upstream: ({ suiteId, suiteName, vision }) => launchFor({ name: suiteName, color: sessionColor(suiteId), vision, background: true, key: suiteId }),
  };
}

/** A failure in a sentence: Playwright's first line, without its markdown heading, stack or call log. */
function plain(text: string): string {
  const line = text.split(/\r?\n/).find((item) => item.trim() && !/^\s*(at\s|#)/.test(item)) ?? 'The browser did not answer.';
  return line
    .replace(/^(Error:\s*)+/, '')
    .replace(/^browserBackend\.callTool:\s*/, '')
    .trim()
    .slice(0, 300);
}
