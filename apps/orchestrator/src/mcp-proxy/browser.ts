import { BROWSER_REQUIREMENT, BROWSER_RULES } from '@halfdesk/suite';
import type { BridgeTool, ToolResult } from '../bridge';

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

/** browser-ready: a browser tool's text is cut at this many characters, like Agent360's page text cap. */
export const BROWSER_RESULT_MAX = 30_000;

/**
 * A big page (a long snapshot, a page's text) would fill the agent's context: the text parts are cut at `max`
 * characters in all, with a note saying how to read a part instead. Images and short results pass as they are.
 */
export function capBrowserResult(result: ToolResult, max = BROWSER_RESULT_MAX): ToolResult {
  const parts = result.content as Array<{ type: string; text?: unknown }>;
  const total = parts.reduce((sum, part) => sum + (part.type === 'text' && typeof part.text === 'string' ? part.text.length : 0), 0);
  if (total <= max) return result;
  let left = max;
  const content = parts.flatMap((part) => {
    if (part.type !== 'text' || typeof part.text !== 'string') return [part];
    const text = part.text.slice(0, Math.max(0, left));
    left -= text.length;
    return text ? [{ ...part, text }] : [];
  });
  content.push({
    type: 'text',
    text:
      `[Halfdesk cut this result at ${max.toLocaleString('en-US')} of its ${total.toLocaleString('en-US')} characters. Read a part of the page instead: ` +
      '`browser_find` (text or a regex) to find an element and its ref, `browser_snapshot` with a `target` (an element\'s ref) or a `depth`, ' +
      "or `browser_evaluate` returning only the text you need, such as `() => document.querySelector('main')?.innerText.slice(0, 20000)`.]",
  });
  return { ...result, content: content as ToolResult['content'] };
}

/** browser-ready: the tool an agent asks the person with, when a site needs them (Halfdesk's own, beside Playwright's). */
export const ASK_TOOL = 'browser_ask_person';

export const ASK_TOOL_SPEC: Omit<BridgeTool, 'run'> = {
  name: ASK_TOOL,
  title: 'Ask the person in their browser',
  description:
    "Asks the person to do something themselves in their browser that you can't or mustn't: sign in, solve a CAPTCHA, enter a 2FA or email code, or accept a consent only they can decide on. Open the page in your tab group first. Halfdesk shows them what to do and in which tab group (a popup and a notification); they do it and press Done, and this call returns. If it answers that it's still waiting, call it again with the same arguments. Never ask for a password or a code in text, and never type one you weren't given.",
  inputSchema: {
    type: 'object',
    properties: {
      task: {
        type: 'string',
        maxLength: 300,
        description: 'What to do, in one short sentence in plain words, such as "Sign in to GitHub" or "Solve the CAPTCHA on the sign-up page".',
      },
    },
    required: ['task'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

/** What a chat's agent hears: the chat asks the person itself (the person is right there), with a Done button. */
export const chatAsk = (task: string, group: string) =>
  `Halfdesk: in a chat you ask the person yourself. Tell them in one sentence to do this in their browser, in the “${group}” tab group: ${task}. Then offer a Done button with chat_buttons (say: "Done"), end your turn, and go on when they answer. Never ask for a password or a code in the chat.`;

/** The failure's first line when it means the browser isn't connected (a run then waits for it); null for any other tool error. */
export function browserTrouble(text: string): string | null {
  if (!TROUBLE.some((pattern) => pattern.test(text))) return null;
  return text.split(/\r?\n/).find((line) => line.trim() && TROUBLE.some((pattern) => pattern.test(line)))?.replace(/^(Error:\s*)+/, '').trim() ?? text.trim();
}
