import { CHAT_COMMANDS, matchCommands, parseCommand, type ChatRef, type SuiteId, type SuiteSummary } from '@halfdesk/types';
import { call } from '@/lib/data';
import { openAppPage, openSuite } from '@/lib/navigate';
import type { SuggestItem } from './composer-suggest';

/**
 * Slash commands in the message box (M9). Typing `/` at the start opens the list (`matchCommands`); picking one completes
 * its name. On send, `/suite` and `/connect` open a page here and `/new` starts a new conversation; every other
 * command goes to the orchestrator as typed (`chat.send`), which runs it. `//` sends a message that starts with `/`.
 */

export type Command = (typeof CHAT_COMMANDS)[number];

/** The command name being typed: the message starts with `/` and the caret is still in its first word. */
export function slashQuery(text: string, caret: number): string | null {
  if (!text.startsWith('/') || text.startsWith('//') || caret < 1) return null;
  const word = /^\/\S*/.exec(text)![0];
  return caret <= word.length ? text.slice(1, caret) : null;
}

/** The message with its first word replaced by the command, and where the caret goes: after the space. */
export function completeCommand(text: string, name: string): { text: string; caret: number } {
  const rest = text.slice(/^\/\S*/.exec(text)![0].length);
  const next = `/${name}${/^\s/.test(rest) ? rest : ` ${rest}`}`;
  return { text: next, caret: name.length + 2 };
}

/** The command whose arguments are being typed, while the message is one line: its arguments show as a hint. */
export function commandHint(text: string): Command | null {
  if (text.includes('\n')) return null;
  const match = /^\/([a-z]+)\s/.exec(text);
  const command = match ? CHAT_COMMANDS.find((candidate) => candidate.name === match[1]) : undefined;
  return command?.args ? command : null;
}

export function commandItems(query: string, onPick: (command: Command) => void): SuggestItem[] {
  return matchCommands(query).map((command) => ({
    key: command.name,
    title: <CommandLine command={command} />,
    detail: command.description,
    onPick: () => onPick(command),
  }));
}

export function CommandLine({ command }: { command: Command }) {
  return (
    <>
      /{command.name}
      {command.args && <span className="text-fg-tertiary"> {command.args}</span>}
    </>
  );
}

/** What the composer does itself instead of sending. */
export type LocalCommand = { kind: 'suite'; name: string } | { kind: 'connect' } | { kind: 'new' };

export function localCommand(text: string): LocalCommand | null {
  const command = parseCommand(text);
  if (command?.name === 'suite') return { kind: 'suite', name: command.args };
  if (command?.name === 'connect') return { kind: 'connect' };
  if (command?.name === 'new') return { kind: 'new' };
  return null;
}

/**
 * Opens what `/suite` or `/connect` names. `/suite` with no name opens a suite mentioned in the message, else this
 * chat's suite. Returns why it couldn't, or null once it did.
 */
export async function openFor(command: Exclude<LocalCommand, { kind: 'new' }>, refs: ChatRef[], chatSuiteId: SuiteId | null): Promise<string | null> {
  if (command.kind === 'connect') {
    openAppPage('environment');
    return null;
  }
  if (!command.name) {
    const mentioned = refs.find((ref) => ref.type === 'suite')?.suiteId ?? chatSuiteId;
    if (!mentioned) return 'Name the suite to open, as in “/suite Blog”, or @mention it.';
    openSuite(mentioned);
    return null;
  }
  const suite = matchSuite(await call('suites.list', {}), command.name);
  if (!suite) return `No suite is called “${command.name}”.`;
  openSuite(suite.id);
  return null;
}

/** The suite a typed name means: its exact name, then a name that starts with it, then one that contains it. */
function matchSuite(suites: SuiteSummary[], name: string): SuiteSummary | null {
  const wanted = name.toLowerCase();
  const named = (suite: SuiteSummary) => suite.name.toLowerCase();
  return (
    suites.find((suite) => named(suite) === wanted || suite.id === wanted) ??
    suites.find((suite) => named(suite).startsWith(wanted)) ??
    suites.find((suite) => named(suite).includes(wanted)) ??
    null
  );
}
