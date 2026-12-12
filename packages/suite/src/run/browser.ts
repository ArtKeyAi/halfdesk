import type { DeclaredBrowser } from '@halfdesk/types';
import { BROWSER_SERVER } from '../manifest';

/**
 * M10: what every session of a suite with `browser:` is told about the person's own browser: where its tools are, that
 * it is signed in as them, what it must never touch, and that sending, buying, publishing and deleting in it still go
 * through the suite's gates. The same rules reach the agent as the browser server's MCP instructions.
 */

/** The requirement the person meets in setup (Connect's Browser row); "Run without it" sets it aside for one run only. */
export const BROWSER_REQUIREMENT = `browser:${BROWSER_SERVER}`;

export const BROWSER_RULES = [
  "The browser is the person's own Chrome, Edge or Brave, signed in as them. Work only in the tabs of your own tab group: open new tabs there with `browser_tabs`, and leave their other tabs alone.",
  "Your group keeps its tabs between runs: list them with `browser_tabs` first, reuse what's there and close what you don't need.",
  "A link that opens a new tab opens it in your group: `browser_tabs` lists it and selects it. To open a page beside another yourself, use `browser_tabs` (action new, with its address).",
  'Never read, copy or change cookies, passwords, saved logins, payment details or browsing history, and never sign in, sign out or change account settings unless the task says so.',
  'Use `browser_snapshot` to see a page and act on its elements; a click by position is for what the snapshot doesn\'t show.',
  "The tab `browser_tabs` marks as current is the one you work in, not the one the person sees: they keep their own tab in front, and your tabs stay in the background. Never say a tab became visible, came to the front, or that the person can see it.",
  'When a site needs the person (to sign in, solve a CAPTCHA, enter a 2FA or email code, or accept something only they can decide), open the page in your group and call `browser_ask_person` with what to do; go on once it returns. Never ask for a password or a code in text.',
];

const GATED_IN_BROWSER =
  'In the browser, a click that sends, buys, pays, publishes, posts or deletes counts as such an action: before it, use the suite\'s gated action or call `ask_approval`, and go on only if it is approved.';
const GATED_IN_CHAT = 'In the browser, ask the person in the chat before a click that sends, buys, pays, publishes, posts or deletes, and go on only if they say yes.';

/** The prompt's lines for a session that has the browser (`chat`: the suite's chat, which has no run to hold a gate). */
export function browserLines(browser: DeclaredBrowser | undefined, options: { chat?: boolean } = {}): string[] {
  if (!browser) return [];
  return [
    `Your browser tools are the \`mcp__${BROWSER_SERVER}__…\` tools (\`browser_navigate\`, \`browser_click\`, \`browser_type\`, \`browser_file_upload\`, \`browser_tabs\`${browser.vision ? ', and `browser_mouse_click_xy` to click at a position' : ''}).`,
    ...BROWSER_RULES,
    options.chat ? GATED_IN_CHAT : GATED_IN_BROWSER,
  ];
}
