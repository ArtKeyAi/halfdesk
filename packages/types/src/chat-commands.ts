/**
 * M9: the chat's slash commands. Typing `/` in the message box opens a searchable menu of these. Each runs straight
 * through the app's own calls wherever it can, without waiting on the agent; `/schedule` with words goes to the agent.
 */

export const CHAT_COMMANDS = [
  { name: 'run', args: '[workflow]', description: "Run a suite's workflow (in the app chat, @mention the suite)" },
  { name: 'task', args: '<what to do>', description: "Start a task in a suite, in the background" },
  { name: 'schedule', args: '[what and when]', description: 'Schedule a workflow, or list the schedules' },
  { name: 'suite', args: '<name>', description: 'Open a suite' },
  { name: 'new', args: '', description: 'Start a new conversation' },
  { name: 'mode', args: '<manual | edits | auto>', description: "Change this chat's mode" },
  { name: 'model', args: '[model | auto]', description: "Change this chat's model" },
  { name: 'effort', args: '[level | auto]', description: "Change this chat's thinking level" },
  { name: 'ask', args: '<risky | everything | nothing>', description: 'How much Halfdesk asks before it acts' },
  { name: 'undo', args: '', description: 'Undo the last thing done here' },
  { name: 'status', args: '', description: "What's running now" },
  { name: 'approve', args: '', description: 'What waits for you' },
  { name: 'connect', args: '', description: 'Open Connect: keys, MCP servers and tools' },
  { name: 'help', args: '', description: 'List the commands' },
] as const;

export type ChatCommandName = (typeof CHAT_COMMANDS)[number]['name'];
export type ChatCommand = { name: ChatCommandName; args: string };

const NAMES = new Set<string>(CHAT_COMMANDS.map((command) => command.name));

/**
 * A message that is a command: `/name`, then its arguments after a space. Not a command: an unknown name (`/etc/hosts`
 * is a path), text before the slash, or a message that starts with `//` (sent as `/…`, see `unescapeCommand`).
 */
export function parseCommand(text: string): ChatCommand | null {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match || !NAMES.has(match[1]!)) return null;
  return { name: match[1] as ChatCommandName, args: (match[2] ?? '').trim() };
}

/** A message that starts with `//` is sent as written with one slash, never run as a command. */
export const unescapeCommand = (text: string): string => (text.trimStart().startsWith('//') ? text.trimStart().slice(1) : text);

/** The commands the menu shows for a query typed after `/`: names that start with it first, then names that contain it. */
export function matchCommands(query: string): Array<(typeof CHAT_COMMANDS)[number]> {
  const wanted = query.toLowerCase();
  return [
    ...CHAT_COMMANDS.filter((command) => command.name.startsWith(wanted)),
    ...CHAT_COMMANDS.filter((command) => !command.name.startsWith(wanted) && command.name.includes(wanted)),
  ];
}
