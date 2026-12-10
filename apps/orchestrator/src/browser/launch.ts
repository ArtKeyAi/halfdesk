import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpLaunch } from '@halfdesk/agents';
import { BROWSER_SERVER } from '@halfdesk/suite';
import type { BrowserKind, BrowserState, BrowserTest } from '@halfdesk/types';

/**
 * M10: how Halfdesk starts Playwright MCP for a suite's sessions. It ships next to the orchestrator's bundle
 * (`dist/playwright-mcp`, copied at build time) and runs with the app's own binary as Node, so the person needs no
 * Node.js. M12: it opens Halfdesk's extension (the patched playwright-core reads `PLAYWRIGHT_MCP_EXTENSION_ID`), and the
 * token is the pairing secret or the person's connection code, only ever in its environment, never its arguments.
 */

/** The tab group colours the extension knows. Each suite keeps one, from its id. */
export const SESSION_COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const;

export function sessionColor(key: string): (typeof SESSION_COLORS)[number] {
  return SESSION_COLORS[createHash('sha256').update(key).digest()[0]! % SESSION_COLORS.length]!;
}

/** Playwright MCP's `cli.js`: next to the bundle in the app, else from node_modules (tests, a bare run). */
export function playwrightCli(): string {
  const shipped = join(dirname(fileURLToPath(import.meta.url)), 'playwright-mcp', 'node_modules', '@playwright', 'mcp', 'cli.js');
  if (existsSync(shipped)) return shipped;
  return join(dirname(createRequire(import.meta.url).resolve('@playwright/mcp/package.json')), 'cli.js');
}

/**
 * Runs in the agent's tabs only (Playwright adds it to the tabs its session controls, never the person's other tabs): a
 * link that would open a new tab opens in the same tab. A tab the page opens itself brings a minimized browser to the
 * front, and in the background a session isn't handed it (checked with playwright-core 1.66 and the extension 0.7.0),
 * so the agent would lose the page and the person their quiet window. A page that handles the click itself is left be.
 */
export const SAME_TAB_LINKS = `// Halfdesk: in an agent's tabs, a link that would open a new tab opens in the same tab.
window.addEventListener('click', (event) => {
  if (window.top !== window || event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!link || (link.getAttribute('target') || '').toLowerCase() !== '_blank') return;
  const url = new URL(link.href, location.href);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  event.preventDefault();
  location.assign(url.href);
});
`;

export interface BrowserLaunchOptions {
  cli: string;
  /** The program that runs `cli.js` as Node: the app's own binary (`ELECTRON_RUN_AS_NODE`), or Node in tests. */
  node: string;
  browser: BrowserKind;
  /**
   * The profile folder to connect to; null: the one the person browses with (Playwright takes the last used profile
   * that has the extension, so their own logins).
   */
  profile: string | null;
  /** The pairing secret, or the connection code the person saved. */
  token: string;
  /** The extension whose connect page Playwright opens: the one that said hello, else Halfdesk's default id. */
  extensionId: string;
  /** The browser's program Halfdesk found (the test one in a test instance); null: Playwright looks for it itself. */
  executable: string | null;
  /** The tab group: its title (the suite's name) and colour. */
  session: { name: string; color: string };
  /** Adds the tools that click, drag and scroll at a position. */
  vision: boolean;
  /** Runs and chats work behind the person's windows; the setup test comes to the front so they see it. */
  background: boolean;
  /** Where screenshots without a name go (not the suite folder). */
  outputDir: string;
  /** `SAME_TAB_LINKS` as a file, for `--init-script`. */
  initScript: string;
  /** A test instance's browser and throwaway profile folder (`testBrowser`). */
  test?: { executable: string; userData: string } | null;
}

/**
 * The stdio launch the MCP proxy holds: one tab group per suite, titled with the suite's name in the suite's colour, so
 * the person sees what is being driven. `--resume-session` takes back the suite's grey group from its last run, so its
 * tabs stay in one place. `--background` keeps the browser behind the person's work: playwright-core 1.66 turns on
 * focus emulation through the extension, so a tab in the background or a covered window keeps rendering and clicks
 * don't stall (0.0.86's own core left it off, and its clicks timed out). Nothing that reads cookies or storage is
 * turned on (`--caps` is vision only).
 */
export function browserLaunch(options: BrowserLaunchOptions): McpLaunch & { type: 'stdio' } {
  const args = [
    options.cli,
    '--extension',
    '--browser',
    options.browser,
    ...(options.profile ? ['--profile-dir-name', options.profile] : []),
    '--session-name',
    options.session.name,
    '--session-color',
    options.session.color,
    '--resume-session',
    ...(options.background ? ['--background'] : []),
    ...(options.vision ? ['--caps', 'vision'] : []),
    '--output-dir',
    options.outputDir,
    '--init-script',
    options.initScript,
  ];
  const env: Record<string, string> = {
    ELECTRON_RUN_AS_NODE: '1',
    PLAYWRIGHT_MCP_EXTENSION_TOKEN: options.token,
    PLAYWRIGHT_MCP_EXTENSION_ID: options.extensionId,
  };
  // The program Halfdesk found also skips Playwright's own install check, which reads the profile's Preferences.
  if (options.executable) env['PLAYWRIGHT_MCP_EXECUTABLE_PATH'] = options.executable;
  // No profile named: the browser opens the connect page in its last used profile, the window the person is in.
  if (!options.profile) env['PLAYWRIGHT_MCP_EXTENSION_ANY_PROFILE'] = '1';
  if (options.test) env['PWTEST_EXTENSION_USER_DATA_DIR'] = options.test.userData;
  return { name: BROWSER_SERVER, type: 'stdio', command: options.node, args, env };
}

/** The connection code from what was pasted: the value alone, or the extension's whole `PLAYWRIGHT_MCP_EXTENSION_TOKEN=…` line. */
export function tokenOf(text: string): string | null {
  let value = text.trim();
  const at = value.lastIndexOf('PLAYWRIGHT_MCP_EXTENSION_TOKEN');
  if (at !== -1) value = value.slice(at + 'PLAYWRIGHT_MCP_EXTENSION_TOKEN'.length).replace(/^\s*[=:]\s*/, '');
  value = value.replace(/^["'`]+|["'`]+$/g, '').trim();
  return /^[A-Za-z0-9_\-+/=.]{8,2000}$/.test(value) ? value : null;
}

/** Where setup stands: the browser, then the extension paired (or a code saved), then the last test. */
export function browserState(found: boolean, paired: boolean, code: boolean, lastTest: BrowserTest | null): BrowserState {
  if (!found) return 'no-browser';
  if (!paired && !code) return 'install';
  return !lastTest ? 'test' : lastTest.ok ? 'ready' : 'failed';
}

/**
 * The keychain entry of the fallback connection code, per browser and profile. M12 renamed it from M10's
 * `browser-token:`: a token saved for Microsoft's extension would only fail against Halfdesk's.
 */
export const tokenEntry = (browser: BrowserKind, profile: string) => `browser-code:${browser}/${profile}`;
