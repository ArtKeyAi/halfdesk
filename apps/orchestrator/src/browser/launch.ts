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
 * Node.js. The token reaches it only through its environment, never its arguments.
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

export interface BrowserLaunchOptions {
  cli: string;
  /** The program that runs `cli.js` as Node: the app's own binary (`ELECTRON_RUN_AS_NODE`), or Node in tests. */
  node: string;
  browser: BrowserKind;
  profile: string;
  token: string;
  /** The tab group: its title (the suite's name) and colour. */
  session: { name: string; color: string };
  /** Adds the tools that click, drag and scroll at a position. */
  vision: boolean;
  /** Where screenshots without a name go (not the suite folder). */
  outputDir: string;
  /** A test instance's browser and throwaway profile folder (`testBrowser`). */
  test?: { executable: string; userData: string } | null;
}

/**
 * The stdio launch the MCP proxy holds: one tab group per session, titled with the suite's name in the suite's colour,
 * so the person sees what is being driven. Nothing that reads cookies or storage is turned on (`--caps` is vision only).
 * (`--resume-session`, which would take back a suite's grey group, isn't in a released Playwright MCP yet: 0.0.86.)
 * No `--background`: a tab it leaves in the background is throttled, and clicks then time out (checked with 0.0.86 and
 * extension 0.7.0), so the browser comes forward while an agent works in it.
 */
export function browserLaunch(options: BrowserLaunchOptions): McpLaunch & { type: 'stdio' } {
  const args = [
    options.cli,
    '--extension',
    '--browser',
    options.browser,
    '--profile-dir-name',
    options.profile,
    '--session-name',
    options.session.name,
    '--session-color',
    options.session.color,
    ...(options.vision ? ['--caps', 'vision'] : []),
    '--output-dir',
    options.outputDir,
  ];
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', PLAYWRIGHT_MCP_EXTENSION_TOKEN: options.token };
  if (options.test) {
    env['PLAYWRIGHT_MCP_EXECUTABLE_PATH'] = options.test.executable;
    env['PWTEST_EXTENSION_USER_DATA_DIR'] = options.test.userData;
  }
  return { name: BROWSER_SERVER, type: 'stdio', command: options.node, args, env };
}

/** The token from what was pasted: the value alone, or the extension's whole `PLAYWRIGHT_MCP_EXTENSION_TOKEN=…` line. */
export function tokenOf(text: string): string | null {
  let value = text.trim();
  const at = value.lastIndexOf('PLAYWRIGHT_MCP_EXTENSION_TOKEN');
  if (at !== -1) value = value.slice(at + 'PLAYWRIGHT_MCP_EXTENSION_TOKEN'.length).replace(/^\s*[=:]\s*/, '');
  value = value.replace(/^["'`]+|["'`]+$/g, '').trim();
  return /^[A-Za-z0-9_\-+/=.]{8,2000}$/.test(value) ? value : null;
}

/** Where setup stands, from what Halfdesk can see. */
export function browserState(found: boolean, extension: boolean, token: boolean, lastTest: BrowserTest | null): BrowserState {
  if (!found) return 'no-browser';
  if (token) return !lastTest ? 'test' : lastTest.ok ? 'ready' : 'failed';
  return extension ? 'connect' : 'install';
}

/** The keychain entry of a browser profile's token (the extension gives each profile its own). */
export const tokenEntry = (browser: BrowserKind, profile: string) => `browser-token:${browser}/${profile}`;
