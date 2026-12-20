import type { AgentEvent, ChatFile, ChatItem, ChatRef, PermissionMode, Question, RequestAnswer, RunId, ToolKind } from '@halfdesk/types';
import { type PermissionRequest } from '@halfdesk/ui';

/**
 * A chat's transcript, folded from its `ChatItem`s in order: one user message per `user` item, and one agent message
 * per turn holding the agent's text, thinking, tools, subagents, requests, runs, cards and notices.
 * Plain functions over immutable data: a message object changes only when something in it does, so the chat view
 * (and assistant-ui's converter cache) re-renders only what changed.
 */

export type ToolStatus = 'running' | 'done' | 'failed' | 'declined' | 'stopped';

/** One of the app's own actions, called by the chat agent through the bridge (for example `runs.start`). */
export interface AppAction {
  method: string;
  area: string;
  title: string;
}

export interface ToolEntry {
  id: string;
  name: string;
  kind: ToolKind;
  title: string;
  status: ToolStatus;
  app: AppAction | null;
}

/**
 * Where a request stands in the transcript. `resolved` means it was answered: the transcript records how (`answer`),
 * or, in transcripts from before answers were recorded, the turn simply went on past it.
 */
export type RequestState = 'pending' | 'cancelled' | 'resolved';

export type ChatPart = { key: string; at: number } & (
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; tool: ToolEntry }
  /** Everything one subagent did. `spawner` is the tool call that started it, when the transcript shows one. */
  | { type: 'subagent'; id: string; spawner: ToolEntry | null; tools: ToolEntry[] }
  /** `answer` is the user's answer as the transcript records it, once it went to the agent. */
  | { type: 'permission'; requestId: string; request: PermissionRequest; state: RequestState; fromSubagent: boolean; answer: RequestAnswer | null }
  | { type: 'question'; requestId: string; questions: Question[]; state: RequestState; fromSubagent: boolean; answer: RequestAnswer | null }
  | { type: 'run'; runId: RunId }
  /** M6: a chat edit waiting for Keep or Discard; the card loads and follows the review itself. */
  | { type: 'review'; reviewId: string }
  /** M6b: a suggested dashboard update's record card; it loads and follows the suggestion itself. */
  | { type: 'suggestion'; suggestionId: string; suiteId: string }
  /** M10: the browser setup card; it follows the setup itself. */
  | { type: 'browserSetup'; suiteId: string | null }
  | { type: 'connect'; suiteId: string; service: string }
  /**
   * M9: `always`: the card offers "Always allow this" (pending), or it was chosen (confirmed). `mode`: the card holds the
   * mode chooser for a suite being added, starting there (pending), or the mode it was added in (confirmed).
   */
  | {
      type: 'confirm';
      requestId: string;
      title: string;
      detail: string | null;
      /** `failed`: confirmed, but it didn't work; `error` says why. */
      state: 'pending' | 'confirmed' | 'cancelled' | 'failed';
      error?: string;
      always: boolean;
      mode?: PermissionMode;
    }
  | {
      type: 'keyInput';
      requestId: string;
      name: string;
      label: string | null;
      /** A suite's declared key: the card says what it's for and links what it saves. */
      suite?: { id: string; name: string; why: string | null };
      state: 'pending' | 'saved' | 'cancelled';
    }
  | { type: 'notice'; level: 'info' | 'error'; text: string }
  /** M9: steps the chat proposes on one card, with Approve all. */
  | { type: 'plan'; requestId: string; title: string; steps: Array<{ title: string; detail: string | null }>; state: 'pending' | 'approved' | 'cancelled' }
  /** M9: "Done · Undo": something done at once. */
  | { type: 'done'; requestId: string; title: string; undo: boolean; state: 'done' | 'undone' }
  /** M9: buttons the agent offers after an answer. */
  | { type: 'buttons'; requestId: string; buttons: Array<{ id: string; label: string }>; chosen: string | null }
);

export type TurnEnd = { status: 'completed' | 'interrupted' | 'failed'; error: string | null };
export type TurnUsage = { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };

export interface UserMessage {
  role: 'user';
  id: string;
  text: string;
  /** M9: the @mentions and files sent with it. */
  refs: ChatRef[];
  files: ChatFile[];
  at: number;
}

export interface AgentMessage {
  role: 'assistant';
  id: string;
  at: number;
  parts: ChatPart[];
  /**
   * The model it ran on, for its footer: what its session reported as it started, else the answer before's (a session
   * reports its model once, and every turn of it runs there).
   */
  model: string | null;
  usage: TurnUsage | null;
  end: TurnEnd | null;
  /** The turn is over (ended, stopped, or its process closed): nothing in it runs or waits any more. */
  closed: boolean;
  /** Parts so far, for unique part keys. */
  next: number;
}

export type ChatMessage = UserMessage | AgentMessage;

export const emptyChat: ChatMessage[] = [];

export function fold(items: readonly ChatItem[]): ChatMessage[] {
  return items.reduce(applyItem, emptyChat);
}

export function applyItem(log: ChatMessage[], item: ChatItem): ChatMessage[] {
  switch (item.type) {
    case 'user': {
      if (log.some((message) => message.role === 'user' && message.id === item.id)) return log;
      const closed = closeLast(log, 'stopped');
      return [...closed, { role: 'user', id: item.id, text: item.text, refs: item.refs ?? [], files: item.files ?? [], at: item.at }];
    }
    case 'agent':
      return applyEvent(log, item.event, item.at);
    case 'run':
      return addPart(log, item.at, { type: 'run', runId: item.runId });
    case 'review':
      return addPart(log, item.at, { type: 'review', reviewId: item.reviewId });
    case 'browserSetup':
      return addPart(log, item.at, { type: 'browserSetup', suiteId: item.suiteId });
    case 'connect':
      return addPart(log, item.at, { type: 'connect', suiteId: item.suiteId, service: item.service });
    case 'suggestion': {
      // One card per suggestion: it follows the suggestion's own state, so a repeat adds nothing.
      const known = log.some((message) => message.role === 'assistant' && message.parts.some((part) => part.type === 'suggestion' && part.suggestionId === item.suggestionId));
      return known ? log : addPart(log, item.at, { type: 'suggestion', suggestionId: item.suggestionId, suiteId: item.suiteId });
    }
    case 'confirm': {
      const card = { type: 'confirm' as const, requestId: item.requestId, title: item.title, detail: item.detail, state: item.state, ...(item.error ? { error: item.error } : {}), always: item.always ?? false, ...(item.mode ? { mode: item.mode } : {}) };
      return replaceCard(log, item.requestId, card) ?? addPart(log, item.at, card);
    }
    case 'keyInput': {
      const card = { type: 'keyInput' as const, requestId: item.requestId, name: item.name, label: item.label, ...(item.suite ? { suite: item.suite } : {}), state: item.state };
      return replaceCard(log, item.requestId, card) ?? addPart(log, item.at, card);
    }
    case 'notice':
      return addPart(log, item.at, { type: 'notice', level: item.level, text: item.text });
    case 'plan': {
      const card = { type: 'plan' as const, requestId: item.requestId, title: item.title, steps: item.steps, state: item.state };
      return replaceCard(log, item.requestId, card) ?? addPart(log, item.at, card);
    }
    case 'done': {
      const card = { type: 'done' as const, requestId: item.id, title: item.title, undo: item.undo, state: item.state };
      return replaceCard(log, item.id, card) ?? addPart(log, item.at, card);
    }
    case 'buttons': {
      const card = { type: 'buttons' as const, requestId: item.requestId, buttons: item.buttons, chosen: item.chosen };
      return replaceCard(log, item.requestId, card) ?? addPart(log, item.at, card);
    }
    case 'answer':
      return updateParts(log, (part) =>
        (part.type === 'permission' || part.type === 'question') && part.requestId === item.requestId
          ? { ...part, answer: item.answer, state: 'resolved' }
          : null,
      );
  }
}

function applyEvent(log: ChatMessage[], event: AgentEvent, at: number): ChatMessage[] {
  switch (event.type) {
    // A session starting (another agent, another model, or the same one resumed) says its model, if any: what this
    // answer and the next ones run on until another start.
    case 'started':
      return updateCurrent(log, at, (message) => ({ ...message, model: event.model }));
    case 'text':
    case 'thinking':
      return updateCurrent(log, at, (message) => {
        const last = message.parts.at(-1);
        if (last?.type === event.type) {
          return { ...message, parts: [...message.parts.slice(0, -1), { ...last, text: last.text + event.delta }] };
        }
        return push(message, at, { type: event.type, text: event.delta });
      });
    case 'tool':
      return applyTool(log, event, at);
    case 'permission':
      return updateCurrent(log, at, (message) =>
        push(message, at, {
          type: 'permission',
          requestId: event.requestId,
          request: {
            title: event.title,
            toolName: event.toolName,
            kind: event.kind,
            detail: event.detail,
            paths: event.paths,
            ...(event.callKind ? { callKind: event.callKind } : {}),
          },
          state: 'pending',
          fromSubagent: event.subagent !== undefined,
          answer: null,
        }),
      );
    case 'question':
      return updateCurrent(log, at, (message) =>
        push(message, at, {
          type: 'question',
          requestId: event.requestId,
          questions: event.questions,
          state: 'pending',
          fromSubagent: event.subagent !== undefined,
          answer: null,
        }),
      );
    case 'requestCancelled':
      return updateParts(log, (part) =>
        (part.type === 'permission' || part.type === 'question') && part.requestId === event.requestId && part.state === 'pending'
          ? { ...part, state: 'cancelled' }
          : null,
      );
    case 'usage':
      return updateLast(log, (message) => ({
        ...message,
        usage: { inputTokens: event.inputTokens, outputTokens: event.outputTokens, costUsd: event.costUsd },
      }));
    case 'limits':
      // Plan limits refresh the Agents page through `agents.changed`; the chat doesn't repeat them.
      return log;
    case 'turnEnd':
      return updateLast(log, (message) =>
        settle({ ...message, end: { status: event.status, error: event.error } }, event.status === 'completed' ? 'done' : 'stopped'),
      );
    case 'error':
      return updateCurrent(log, at, (message) => push(message, at, { type: 'notice', level: 'error', text: event.message }));
    case 'exit':
      // The chat's process closes after it sits idle; anything still open in the turn can no longer be answered.
      return closeLast(log, 'stopped');
  }
}

// ---- Tools and subagents ----------------------------------------------------------------------

const SPAWNERS = new Set(['task', 'agent', 'subagent']);

/** A plain line for a step that came with only its tool's raw name ("execute", "bash"), by what kind of step it is. */
export const KIND_TITLES: Record<ToolKind, string> = {
  execute: 'Run a command',
  read: 'Read a file',
  edit: 'Edit a file',
  search: 'Search',
  fetch: 'Fetch a web page',
  question: 'Ask a question',
  other: 'Use a tool',
};

/**
 * The step's line: the agent's own title, unless it's just the tool's raw name (one word, such as Code Mode's
 * "execute"); then a plain line for its kind.
 */
export function toolTitle(kind: ToolKind, title: string): string {
  const raw = title.trim();
  return raw && !/^[A-Za-z][\w-]*$/.test(raw) ? raw : KIND_TITLES[kind];
}

function applyTool(log: ChatMessage[], event: Extract<AgentEvent, { type: 'tool' }>, at: number): ChatMessage[] {
  const entry: ToolEntry = {
    id: event.id,
    name: event.name,
    kind: event.kind,
    // Claude Code loads deferred tools with ToolSearch ("select:mcp__halfdesk__runs_start"): plumbing, not an action.
    title: event.name === 'ToolSearch' && event.title.startsWith('select:') ? 'Load tools' : toolTitle(event.kind, event.title),
    status: event.status,
    app: appAction(event.name) ?? appAction(event.title),
  };

  // A tool we've seen: update it wherever it sits (on its own, starting a subagent, or inside one).
  let found = false;
  const updated = updateParts(log, (part) => {
    if (found) return null;
    if (part.type === 'tool' && part.tool.id === entry.id) {
      found = true;
      return { ...part, tool: entry };
    }
    if (part.type === 'subagent') {
      if (part.spawner?.id === entry.id) {
        found = true;
        return { ...part, spawner: entry };
      }
      const index = part.tools.findIndex((tool) => tool.id === entry.id);
      if (index >= 0) {
        found = true;
        const tools = [...part.tools];
        tools[index] = entry;
        return { ...part, tools };
      }
    }
    return null;
  });
  if (found) return updated;

  if (event.subagent === undefined) return updateCurrent(log, at, (message) => push(message, at, { type: 'tool', tool: entry }));

  const subagent = event.subagent;
  let grouped = false;
  const joined = updateParts(log, (part) => {
    if (grouped || part.type !== 'subagent' || part.id !== subagent) return null;
    grouped = true;
    return { ...part, tools: [...part.tools, entry] };
  });
  if (grouped) return joined;

  // The subagent's first event: its card takes the place of the tool call that started it, when there is one.
  return updateCurrent(log, at, (message) => {
    const spawnerAt = findSpawner(message.parts, subagent);
    if (spawnerAt < 0) return push(message, at, { type: 'subagent', id: subagent, spawner: null, tools: [entry] });
    const spawner = message.parts[spawnerAt] as Extract<ChatPart, { type: 'tool' }>;
    const parts = [...message.parts];
    parts[spawnerAt] = { key: spawner.key, at: spawner.at, type: 'subagent', id: subagent, spawner: spawner.tool, tools: [entry] };
    return { ...message, parts };
  });
}

/**
 * The tool call that started a subagent: the one with its id (Codex names it `subagent:<id>`), else the earliest
 * agent-starting call that no subagent has claimed yet (Claude Code names subagents by a task id of their own).
 */
function findSpawner(parts: ChatPart[], subagent: string): number {
  const exact = parts.findIndex((part) => part.type === 'tool' && (part.tool.id === subagent || part.tool.id === `subagent:${subagent}`));
  if (exact >= 0) return exact;
  return parts.findIndex((part) => part.type === 'tool' && SPAWNERS.has(part.tool.name.toLowerCase()));
}

// ---- The app's own actions ----------------------------------------------------------------------

const appTitles: Record<string, string> = {
  'system.info': 'Check the background service',
  'agents.list': 'List agents',
  'agents.scan': 'Check agents',
  'agents.install': 'Install an agent',
  'agents.installs': 'Follow an agent’s install',
  'agents.installStop': 'Stop an agent’s install',
  'agents.signIn': 'Open an agent’s sign-in',
  'agents.connect': 'Connect a model provider',
  'agents.setDefault': 'Change the default agent',
  'agents.setTiers': 'Change an agent’s models',
  'agents.usage': 'Check plan usage',
  'session.start': 'Test an agent',
  'session.answer': 'Answer an agent test',
  'session.stop': 'Stop an agent test',
  'keys.list': 'List keys',
  'keys.set': 'Add a key',
  'keys.delete': 'Delete a key',
  'keys.keychain': 'Check the keychain',
  'company.get': 'Read company details',
  'company.set': 'Change company details',
  'mcp.list': 'List MCP servers',
  'mcp.search': 'Search the MCP registry',
  'mcp.add': 'Add an MCP server',
  'mcp.remove': 'Remove an MCP server',
  'mcp.test': 'Test an MCP server',
  'tools.check': 'Check shared tools',
  'tools.install': 'Install a tool',
  'suites.list': 'List suites',
  'suites.get': 'Read a suite',
  'suites.add': 'Add a suite',
  'suites.remove': 'Remove a suite',
  'suites.update': 'Change suite settings',
  'suites.optimize': 'Write suite.yaml',
  'runs.start': 'Start a run',
  'runs.stop': 'Stop a run',
  'runs.resume': 'Resume a run',
  'runs.list': 'List runs',
  'runs.get': 'Read a run',
  'runs.answer': 'Answer an agent’s request',
  'runs.decide': 'Decide on a gate',
  'runs.feedback': 'Leave feedback on a run',
  'runs.undo': 'Undo the last run',
  'runs.estimate': 'Estimate a run’s cost',
  'activity.list': 'List working agents',
  'activity.show': 'Open the Agents panel',
  'welcome.show': 'Open Getting started',
  'runs.transcript': 'Read an agent’s messages',
  'chat.sessions': 'List conversations',
  'chat.switch': 'Switch conversation',
  'chat.reset': 'Start a new chat',
  'suggestions.list': 'List suggested updates',
  'suggestions.diff': 'Read a suggested update’s changes',
  'suggestions.accept': 'Accept a suggested update',
  'suggestions.discard': 'Discard a suggested update',
  'suggestions.revise': 'Adjust a suggested update',
  'context.get': 'Read context',
  'context.steps': 'List which subagents have context',
  // M6d
  'actions.list': 'List actions',
  'actions.run': 'Run an action',
  'bundles.list': 'List bundle items',
  'bundles.get': 'Read a bundle item',
  'documents.get': 'Read a document',
  'suites.capabilities': 'Read what a suite can do',
  'suites.export': 'Export a suite',
  'suites.createShortcut': 'Create a desktop shortcut',
  'suites.openWindow': 'Open a suite in its own window',
  'suites.definition': 'Read a suite’s definition',
  'suites.edit': 'Edit a suite',
  'context.setNotes': 'Change context notes',
  'context.addFile': 'Add a file to context',
  'context.addPage': 'Add a web page to context',
  'context.refreshPage': 'Fetch a context page again',
  'context.remove': 'Remove from context',
};

/**
 * Recognises a call to the app's bridge, however the agent names it: `mcp__halfdesk__runs_start` (Claude Code),
 * `mcp_halfdesk_runs_start` (Antigravity), `halfdesk_runs_start`, `halfdesk.runs_start` or `halfdesk/runs_start`.
 */
export function appAction(name: string): AppAction | null {
  // Tool names are lower snake case (`agents_sign_in` for `agents.signIn`).
  const match = /^(?:mcp__?)?halfdesk(?:__|[_./:])([a-z]+)_([A-Za-z_]+)$/.exec(name.trim());
  if (!match) return null;
  const [, area, snake] = match as unknown as [string, string, string];
  const verb = snake.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  const method = `${area}.${verb}`;
  // A call without a title of its own reads in words: "Suites: read file", not "suites readFile".
  const words = verb.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return { method, area, title: appTitles[method] ?? `${area.charAt(0).toUpperCase()}${area.slice(1)}: ${words}` };
}

// ---- Settling a turn --------------------------------------------------------------------------------

/**
 * Closes a turn: requests nobody can answer any more and tools that will never report again. A request the agent
 * went on past was answered; one still waiting at the end of a stopped turn was withdrawn. A completed turn finished
 * its tools; a stopped one stopped them.
 */
export function settle(message: AgentMessage, tools: 'done' | 'stopped'): AgentMessage {
  if (message.closed) return message;
  const finish = (tool: ToolEntry): ToolEntry => (tool.status === 'running' ? { ...tool, status: tools } : tool);
  const lastAgentPart = message.parts.findLastIndex((part) => part.type !== 'run' && part.type !== 'review' && part.type !== 'suggestion' && part.type !== 'notice');
  const parts = message.parts.map((part, index): ChatPart => {
    const requests: RequestState = tools === 'done' || index < lastAgentPart ? 'resolved' : 'cancelled';
    switch (part.type) {
      case 'tool':
        return part.tool.status === 'running' ? { ...part, tool: finish(part.tool) } : part;
      case 'subagent':
        return { ...part, spawner: part.spawner && finish(part.spawner), tools: part.tools.map(finish) };
      case 'permission':
      case 'question':
        return part.state === 'pending' ? { ...part, state: requests } : part;
      default:
        return part;
    }
  });
  return { ...message, parts, closed: true };
}

/** The transcript as shown: when the agent isn't working, its last turn can't still be running. */
export function withBusy(log: ChatMessage[], busy: boolean): ChatMessage[] {
  if (busy) return log;
  return closeLast(log, 'stopped');
}

function closeLast(log: ChatMessage[], tools: 'done' | 'stopped'): ChatMessage[] {
  const last = log.at(-1);
  if (last?.role !== 'assistant' || last.closed) return log;
  return [...log.slice(0, -1), settle(last, tools)];
}

// ---- Helpers ----------------------------------------------------------------------------------

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NewPart = DistributiveOmit<ChatPart, 'key' | 'at'>;

function push(message: AgentMessage, at: number, part: NewPart): AgentMessage {
  return { ...message, parts: [...message.parts, { ...part, key: `p${message.next}`, at } as ChatPart], next: message.next + 1 };
}

function newAgentMessage(id: string, at: number, model: string | null): AgentMessage {
  return { role: 'assistant', id, at, parts: [], model, usage: null, end: null, closed: false, next: 0 };
}

/**
 * Runs `change` on the turn that's open: the last agent message, or a new one after a user message or after a turn
 * that already ended (a new turn the app started without a user message).
 */
function updateCurrent(log: ChatMessage[], at: number, change: (message: AgentMessage) => AgentMessage): ChatMessage[] {
  const last = log.at(-1);
  if (last?.role === 'assistant' && !last.closed) return [...log.slice(0, -1), change(last)];
  const id = last ? `${last.id}:${last.role === 'user' ? 'reply' : 'more'}` : 'start';
  // Still on the session the answer before ran on, unless a start says otherwise.
  const before = log.findLast((message): message is AgentMessage => message.role === 'assistant');
  return [...log, change(newAgentMessage(id, at, before?.model ?? null))];
}

function updateLast(log: ChatMessage[], change: (message: AgentMessage) => AgentMessage): ChatMessage[] {
  const last = log.at(-1);
  if (last?.role !== 'assistant') return log;
  return [...log.slice(0, -1), change(last)];
}

/** Adds an app item (run, card, notice) to the latest turn, open or not. */
function addPart(log: ChatMessage[], at: number, part: NewPart): ChatMessage[] {
  const last = log.at(-1);
  if (last?.role === 'assistant') return [...log.slice(0, -1), push(last, at, part)];
  return updateCurrent(log, at, (message) => push(message, at, part));
}

/** The cards a newer item with the same request id replaces where they are. */
const REPLACED = new Set<ChatPart['type']>(['confirm', 'keyInput', 'plan', 'done', 'buttons']);

/** A newer version of a card (confirm, key, plan, done, buttons) replaces the old one where it is. Null when there's none yet. */
function replaceCard(log: ChatMessage[], requestId: string, card: NewPart): ChatMessage[] | null {
  let found = false;
  const next = updateParts(log, (part) => {
    if (found || !REPLACED.has(part.type) || !('requestId' in part) || part.requestId !== requestId) return null;
    found = true;
    return { ...card, key: part.key, at: part.at } as ChatPart;
  });
  return found ? next : null;
}

/**
 * Changes parts across the transcript, newest first. `change` returns the new part, or null to leave it.
 * Only the messages that changed are copied.
 */
function updateParts(log: ChatMessage[], change: (part: ChatPart) => ChatPart | null): ChatMessage[] {
  let result = log;
  for (let m = log.length - 1; m >= 0; m--) {
    const message = log[m]!;
    if (message.role !== 'assistant') continue;
    let parts: ChatPart[] | null = null;
    for (let p = message.parts.length - 1; p >= 0; p--) {
      const next = change(message.parts[p]!);
      if (next) {
        parts ??= [...message.parts];
        parts[p] = next;
      }
    }
    if (parts) {
      if (result === log) result = [...log];
      result[m] = { ...message, parts };
    }
  }
  return result;
}

// ---- Reading the transcript ---------------------------------------------------------------------

/** True while a permission, question, confirm or key card waits for the user. */
export function waitsForUser(log: ChatMessage[]): boolean {
  const last = log.at(-1);
  if (last?.role !== 'assistant') return false;
  return last.parts.some(
    (part) =>
      ((part.type === 'permission' || part.type === 'question') && part.state === 'pending') ||
      ((part.type === 'confirm' || part.type === 'keyInput' || part.type === 'plan') && part.state === 'pending'),
  );
}

/** The conversation's title, as `chat.sessions` gives it: the user's first message on one line. Null before there's one. */
export function conversationTitle(log: ChatMessage[]): string | null {
  const first = log.find((message) => message.role === 'user');
  return first?.text.replace(/\s+/g, ' ').trim() || null;
}

/**
 * True when both transcripts are the same conversation: they start with the same message. Two empty ones count as the
 * same, since there's nothing to tell apart.
 */
export function sameConversation(a: ChatMessage[], b: ChatMessage[]): boolean {
  const start = (log: ChatMessage[]) => (log[0] ? `${log[0].id}@${log[0].at}` : '');
  return start(a) === start(b);
}

/** True once the transcript records answers (`answer` items); older transcripts don't, and the UI infers them. */
export function hasRecordedAnswers(log: ChatMessage[]): boolean {
  return log.some(
    (message) =>
      message.role === 'assistant' &&
      message.parts.some((part) => (part.type === 'permission' || part.type === 'question') && part.answer !== null),
  );
}

/**
 * For transcripts without `answer` items: how a permission was answered, read from what the agent did next (its
 * tool with the same name and title). Null when the transcript doesn't say.
 */
export function inferPermission(message: AgentMessage, request: PermissionRequest): 'allowed' | 'denied' | null {
  const tools = message.parts.flatMap((part) =>
    part.type === 'tool' ? [part.tool] : part.type === 'subagent' ? [...(part.spawner ? [part.spawner] : []), ...part.tools] : [],
  );
  const tool = tools.find((candidate) => candidate.name === request.toolName && candidate.title === request.title);
  if (!tool || tool.status === 'running' || tool.status === 'stopped') return null;
  return tool.status === 'declined' ? 'denied' : 'allowed';
}
