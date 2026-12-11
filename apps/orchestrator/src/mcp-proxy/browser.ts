import { BROWSER_REQUIREMENT, BROWSER_RULES } from '@halfdesk/suite';

/** M10: the proxy's side of the person's own browser (Playwright MCP through Halfdesk's extension). */

export { BROWSER_REQUIREMENT };

/** What a browser call gets after the person chose "Run without it" for this run. */
export const WITHOUT_BROWSER =
  "The person chose to run this run without their browser. Don't use it again in this run: do that part another way, or skip it and say so in your result.";

/**
 * Tools the agents don't get: running arbitrary Playwright code, and the network log, can reach the person's cookies
 * and the headers their sessions send.
 */
export const HIDDEN_BROWSER_TOOLS = new Set(['browser_run_code_unsafe', 'browser_network_requests', 'browser_network_request']);

/** The browser server's MCP instructions: the rules every prompt carries too. */
export const BROWSER_INSTRUCTIONS = [
  ...BROWSER_RULES,
  "Sending, buying, publishing and deleting in the browser need the person's approval first: the suite's gated action, `ask_approval` in a run, or a yes in the chat.",
].join(' ');

/**
 * Playwright's ways of saying the extension can't be reached (turned off, not installed, the browser closed), which
 * the extension's next hello, a connection code or a test fixes.
 */
const TROUBLE = [/extension did not connect/i, /extension not found in/i, /extension not connected/i, /extension disconnected/i, /executable not found/i];

/** The failure's first line when it means the browser isn't connected (a run then waits for it); null for any other tool error. */
export function browserTrouble(text: string): string | null {
  if (!TROUBLE.some((pattern) => pattern.test(text))) return null;
  return text.split(/\r?\n/).find((line) => line.trim() && TROUBLE.some((pattern) => pattern.test(line)))?.replace(/^(Error:\s*)+/, '').trim() ?? text.trim();
}
