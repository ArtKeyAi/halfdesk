import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseUsageLimit, type AgentSession } from '@halfdesk/agents';
import { NO_SECRETS, type Secrets } from '@halfdesk/host';
import { BROWSER_SERVER, loadSuite, type Suite } from '@halfdesk/suite';
import {
  AGENT_PROGRAMS,
  allowedBy,
  modeForAsk,
  parseCommand,
  toolRule,
  unescapeCommand,
  type AgentEvent,
  type AgentId,
  type AgentInstall,
  type AllowRule,
  type AskLevel,
  type ChatAttachment,
  type ChatFile,
  type ChatId,
  type ChatInfo,
  type ChatItem,
  type ChatModelPick,
  type ChatRef,
  type ChatState,
  type EditResult,
  type PermissionMode,
  type RunInfo,
  type RunStatus,
  type SuiteDetail,
  type Suggestion,
} from '@halfdesk/types';
import { scrubEvents } from '../agents/scrub-events';
import { allowedFor, levelFor, remember } from '../ask';
import { allowBridgeTools, allowTools, isBridgeTool, type BridgeAccess, type BridgeTool } from '../bridge';
import { HOST_ORIGIN, type CallOrigin, type ServiceContext } from '../context';
import { createSecrets } from '../dashboards/secrets';
import type { HandlerGroup } from '../handlers';
import { openProxy, type McpProxy } from '../mcp-proxy';
import type { Work } from '../routing';
import { keepTurn, snapshotTurn, sweepTurn, type TurnSnapshot } from '../suites/edit/sweep';
import { suiteLaunch, type Withhold } from '../suites/launch';
import { withholdFor } from '../suites/safety';
import { readSetup } from '../suites/setup';
import { limitMessage } from '../usage/text';
import { OPTIMIZE_INSTRUCTION, OPTIMIZE_LABEL, preamble, promptText } from './prompts';
import { chatFolder, openChatStore, sessionOf, type ChatMeta, type ChatStore } from './store';
import { findSuggestion } from '../suggestions/store';
import { promptContextFor } from '../user-context';
import { runCommand, type CommandChat } from './commands';
import { forAgent, saveAttachments } from './files';
import { refNotes } from './refs';
import { cardFor, chatTools, installsInApp, readyAfterInstall, type Call, type ChatToolHooks, type ConfirmAsk, type Method } from './tools';
import { actionRule } from './policy';

/** The chats: one per suite, plus the app chat (M3 task 5). */

/** `Chat.switchTo` for a new, empty conversation. */
const NEW_CONVERSATION = '';

export type ChatMethods =
  | 'chat.open'
  | 'chat.send'
  | 'chat.stop'
  | 'chat.answer'
  | 'chat.reset'
  | 'chat.sessions'
  | 'chat.switch'
  | 'chat.setMode'
  | 'chat.setModel'
  | 'suites.optimize';

/** The agent's process closes after this long without a turn; the next message resumes its session. */
export const IDLE_CLOSE_MS = 10 * 60_000;
/** How long quitting waits for turns being cut off to finish their after-turn sweep. */
const CLOSE_SWEEP_MS = 5_000;

const CHAT_ORIGIN: CallOrigin = { by: 'chat' };
const DASHBOARD_TURN: CallOrigin = { by: 'chat', fromDashboard: true };

const BUSY = 'The agent is still working on the last message. Stop it, or wait for it to finish.';
const NO_AGENT = 'Nothing is set up to run this yet. Connect a model provider or sign in to an agent on the Agents page.';

/** M9: how a run the chat started ended, for its notification. */
const ENDED: Partial<Record<RunStatus, { title: string; word: string }>> = {
  completed: { title: 'Task done', word: 'finished' },
  failed: { title: 'Task failed', word: 'failed' },
  stopped: { title: 'Task stopped', word: 'stopped' },
};

/** Edit jobs: a review one parks shows its card in the chat that started it (as the chat's tools do). */
const EDIT_JOBS = new Set<Method>(['suites.create', 'dashboards.change', 'suites.setParameters']);

/** The model a live session started on, to see when it changed. */
const modelKey = (route: { model: string | null; effort?: string | null }) => `${route.model ?? ''}|${route.effort ?? ''}`;

/** The command an agent's permission prompt is about, for "Always allow" (null for an edit or another tool). */
const commandOf = (event: Extract<AgentEvent, { type: 'permission' }>) => (event.kind === 'execute' ? event.detail : null);

interface Live {
  agentId: AgentId;
  session: AgentSession;
  access: BridgeAccess;
  /** M6d: the suite's MCP servers, through the proxy: read-only tools only, since a chat has no run to hold a gate. */
  proxy: McpProxy | null;
  tools: BridgeTool[];
  mode: PermissionMode;
  /** The preamble, until the first prompt of a fresh (not resumed) session has carried it. */
  intro: string | null;
  /**
   * The model it started on (`modelKey`): the chat's pick, else the route's. When that changes (another pick, or the
   * route's: another model provider in use), the next message restarts it there, resuming the conversation.
   */
  model: string;
  /** M9: "Allowed without asking", read at each turn's start: a matching permission prompt is allowed at once. */
  allowed: AllowRule[];
  idle: ReturnType<typeof setTimeout> | null;
  /** Bridge permission requests, answered by the app and kept out of the chat. */
  answered: Set<string>;
  closing: boolean;
  /**
   * Prefixes the agent's request ids in the transcript. Agents reuse ids across processes (Codex and ACP agents
   * number each process's requests from 0), so a resumed chat's new request must not match an answered old one.
   */
  prefix: string;
}

interface Chat {
  id: ChatId;
  suiteId: string | null;
  store: ChatStore;
  items: ChatItem[];
  meta: ChatMeta;
  runs: Set<string>;
  /** The reviews the chat shows a card for. */
  reviews: Set<string>;
  /** M6b: the suggested dashboard updates the chat shows a card for. */
  suggestions: Set<string>;
  live: Live | null;
  busy: boolean;
  /** The turn going on, with its after-turn sweep; null between turns. */
  turn: Promise<void> | null;
  /** A kept conversation to open once the turn going on ends (`chat.switch` while busy). */
  switchTo: string | null;
  /**
   * Who the chat's tool calls come from: the chat, and while the latest message came from a dashboard's `chat.send`,
   * a dashboard turn, which can't decide an always-ask gate (M5b D11). Set by each message, never reset at a turn's
   * end, so a late call from a dashboard turn keeps its mark.
   */
  origin: CallOrigin;
  /** M9: the state last sent (`chat.state`, `chat.open`), so an unchanged one isn't sent again. */
  shownState: string | null;
  /**
   * M9: the turn's first card that's still waiting. A second card in the same turn joins it on one plan card with
   * Approve all ("approve a plan once"), so a turn never piles up cards one by one.
   */
  group: { requestId: string; steps: Array<{ title: string; detail: string | null; method: Method; params: unknown }> } | null;
}

type Card = Extract<ChatItem, { type: 'confirm' | 'keyInput' }>;

/** Where and how a chat's agent runs. */
interface Target {
  agentId: AgentId | null;
  mode: PermissionMode;
  /** M9: how much Halfdesk asks in this chat: the suite's level, or the app's. */
  level: AskLevel;
  suite: SuiteDetail | null;
}

export interface ChatServiceOptions {
  now?: () => number;
  idleCloseMs?: number;
}

export function createChatService(
  context: ServiceContext,
  { now = Date.now, idleCloseMs = IDLE_CLOSE_MS }: ChatServiceOptions = {},
): HandlerGroup<ChatMethods> & { closeAll(): Promise<void> } {
  const { registry } = context;
  const secrets = createSecrets(context);
  const chats = new Map<ChatId, Promise<Chat>>();
  /** Edit jobs the chats started, until they end: a job that parks a review shows its card in the chat that asked. */
  const jobChats = new Map<string, ChatId>();
  /** M9: runs the chats started, until they end: their end shows a notification. */
  const runChats = new Map<string, ChatId>();
  /** Agent installs the chats started and stopped waiting for: their end shows in the chat. */
  const installChats = new Map<AgentId, ChatId>();
  const callAs = (origin: CallOrigin): Call => (method, params) =>
    (context.call as (method: Method, params: unknown, origin: CallOrigin) => Promise<unknown>)(method, params, origin);
  /** The chat service's own reads (the suite, the run list). */
  const call = callAs(HOST_ORIGIN);

  function load(id: ChatId): Promise<Chat> {
    let chat = chats.get(id);
    if (!chat) {
      chat = (async () => {
        const store = openChatStore(chatFolder(context.dataDir, id));
        const items = await store.items();
        const runs = new Set(items.flatMap((item) => (item.type === 'run' ? [item.runId] : [])));
        const reviews = new Set(items.flatMap((item) => (item.type === 'review' ? [item.reviewId] : [])));
        const suggestions = new Set(items.flatMap((item) => (item.type === 'suggestion' ? [item.suggestionId] : [])));
        const meta = await store.meta();
        return { id, suiteId: id === 'app' ? null : id, store, items, meta, runs, reviews, suggestions, live: null, busy: false, turn: null, switchTo: null, origin: CHAT_ORIGIN, shownState: null, group: null };
      })();
      chats.set(id, chat);
      chat.catch(() => chats.delete(id));
    }
    return chat;
  }

  /** Appends an item. A newer confirm or key card is appended too; `index` is its place in `ChatInfo.items`. */
  function add(chat: Chat, item: ChatItem): void {
    const index = chat.items.push(item) - 1;
    if (item.type === 'run') chat.runs.add(item.runId);
    if (item.type === 'review') chat.reviews.add(item.reviewId);
    if (item.type === 'suggestion') chat.suggestions.add(item.suggestionId);
    void chat.store.append(item);
    context.emit({ name: 'chat.event', payload: { chatId: chat.id, index, item } });
  }

  const notice = (chat: Chat, level: 'info' | 'error', text: string) => add(chat, { type: 'notice', level, text, at: now() });
  const saveMeta = (chat: Chat) =>
    chat.store.saveMeta(chat.meta).catch((error: unknown) => console.error(`[orchestrator] Couldn't save a chat: ${(error as Error).message}`));

  function runCard(chat: Chat, runId: string): void {
    if (chat.runs.has(runId)) return;
    runChats.set(runId, chat.id);
    add(chat, { type: 'run', runId, at: now() });
  }

  /** The card for a change waiting for Keep or Discard; the UI draws it live from the review, in its suite. */
  function reviewCard(chat: Chat, reviewId: string, suiteId: string): void {
    if (!chat.reviews.has(reviewId)) add(chat, { type: 'review', reviewId, suiteId, at: now() });
  }

  /** M6b: a card for each new suggested update of the chat's suite; the UI draws it live, with its buttons. */
  async function suggestionCards(suiteId: string): Promise<void> {
    const chat = await load(suiteId);
    const suggestions = (await call('suggestions.list', { suiteId })) as Suggestion[];
    for (const suggestion of suggestions) {
      if (suggestion.state === 'pending' && !chat.suggestions.has(suggestion.id)) add(chat, { type: 'suggestion', suggestionId: suggestion.id, suiteId, at: now() });
    }
  }

  /** M6b, Adjust in chat: the turn's note naming the suggestion the message is about, so the agent revises that one. */
  function aboutSuggestion(suggestionId: string): string {
    const suggestion = findSuggestion(context.dataDir, suggestionId);
    if (!suggestion) return `The user's message is about a suggested update (suggestionId ${suggestionId}) that no longer exists; say so.`;
    return `The user's message is about the suggested update "${suggestion.title}" (suggestionId ${suggestion.id}, revision ${suggestion.revision}, ${suggestion.state}, suite ${suggestion.suiteId}). To change it, call suggestions_revise with this suggestionId and their request; never dashboards_change.`;
  }

  /** An error the chat shows: a usage-limit failure in words, with its reset time, instead of the adapter's marker. */
  function shownError(agentId: AgentId | null, text: string): string {
    const limit = parseUsageLimit(text);
    return limit ? limitMessage(agentId ? registry.info(agentId).name : 'The agent', limit) : text;
  }

  /**
   * The chat's agent and mode. The default agent is known once the agents' first check ends: a turn waits for it, while
   * opening a chat doesn't (`wait` false), so a slow agent never holds up the Chat page; the app names the default then.
   */
  async function target(chat: Chat, wait = true): Promise<Target> {
    const level = await levelFor(context, chat.suiteId);
    if (!chat.suiteId) {
      if (wait) await registry.list();
      // M9: the app chat's own mode, else what the ask level implies.
      return { agentId: registry.defaultAgent(), mode: chat.meta.mode ?? modeForAsk(level), level, suite: null };
    }
    const suite = (await call('suites.get', { suiteId: chat.suiteId })) as SuiteDetail;
    if (!suite.settings.agentId && wait) await registry.list();
    return { agentId: suite.settings.agentId ?? registry.defaultAgent(), mode: level === 'nothing' ? 'auto' : suite.settings.mode, level, suite };
  }

  /** The routing work of a chat's session; a model pick pins it. */
  const chatWork = (suite: SuiteDetail | null): Work => ({ kind: 'chat', tier: 'standard', suiteId: suite?.id ?? null, wanted: suite?.settings.agentId, wantedBy: 'suite' });

  /**
   * The model the chat's next message runs on: its own pick, else the smart route's, which follows the model provider
   * in use (`chatRoute` and the composer's `route` agree, so the composer shows what runs).
   */
  function chatRoute(chat: Chat, agentId: AgentId, suite: SuiteDetail | null) {
    const pick = usablePick(chat.meta.model, agentId);
    return context.routing.on(agentId, { ...chatWork(suite), ...(pick ? { model: pick.model, effort: pick.effort } : {}) });
  }

  /** The smart route's pick for the chat (the model menu's "Default"). */
  function routeOf(agentId: AgentId | null, suite: SuiteDetail | null): ChatState['route'] {
    if (!agentId) return null;
    const route = context.routing.on(agentId, chatWork(suite));
    return route.model ? { model: route.model, effort: route.effort ?? null } : null;
  }

  /** The pick, unless the agent lists its models and this isn't one of them (the chat's agent changed since). */
  function usablePick(pick: ChatModelPick | null, agentId: AgentId): ChatModelPick | null {
    const models = registry.info(agentId).models ?? [];
    return pick && (models.length === 0 || models.some((model) => model.id === pick.model)) ? pick : null;
  }

  /** The agent the chat is on: a turn's while it goes, else the one the next message runs on (`ready` moves it there). */
  const agentOn = (chat: Chat, wanted: AgentId | null): AgentId | null => (chat.busy ? chat.live?.agentId : null) ?? wanted;

  async function state(chat: Chat): Promise<ChatState> {
    const { agentId, mode, level, suite } = await target(chat, false);
    const used = agentOn(chat, agentId);
    const model = used ? usablePick(chat.meta.model, used) : chat.meta.model;
    const payload: ChatState = { id: chat.id, suiteId: chat.suiteId, agentId: used, mode, ask: level, model, route: routeOf(used, suite), busy: chat.busy };
    // `chat.busy` says when the chat is busy.
    chat.shownState = JSON.stringify({ ...payload, busy: false });
    return payload;
  }

  async function info(chat: Chat): Promise<ChatInfo> {
    return { ...(await state(chat)), items: chat.items };
  }

  /** M9: `chat.state`, when the chat's mode, model or ask level changed since it was last sent. */
  async function emitState(chat: Chat): Promise<void> {
    const before = chat.shownState;
    const payload = await state(chat);
    if (chat.shownState !== before) context.emit({ name: 'chat.state', payload });
  }

  function setBusy(chat: Chat, busy: boolean): void {
    chat.busy = busy;
    context.emit({ name: 'chat.busy', payload: { chatId: chat.id, busy } });
    // The default agent may have changed during the turn: the chat is on it from here.
    if (!busy) void emitState(chat).catch(() => {});
  }

  /**
   * browser-ready: the person's browser asks nothing per click (M10), in a chat as in a run: its tools are answered
   * allow, and kept out of the chat, like the app's own. The proxy is the policy (sending, buying and publishing ask in
   * the chat first, by the browser rules).
   */
  const ownBrowserTool = (live: Live, toolName: string) => live.proxy?.owns(live.agentId, toolName, BROWSER_SERVER) === true;

  function onEvent(chat: Chat, live: Live, event: AgentEvent): void {
    if (event.type === 'permission' && (isBridgeTool(live.agentId, event.toolName, live.tools) || ownBrowserTool(live, event.toolName))) {
      live.answered.add(event.requestId);
      return;
    }
    // M9: what "Always allow this" remembered is allowed at once; the transcript shows the prompt, answered.
    if (event.type === 'permission' && allowedBy(live.allowed, { kind: 'tool', name: event.toolName, command: commandOf(event) })) {
      const requestId = `${live.prefix}:${event.requestId}`;
      const answer = { type: 'permission', decision: 'allow', always: true } as const;
      add(chat, { type: 'agent', event: { ...event, requestId }, at: now() });
      add(chat, { type: 'answer', requestId, answer, at: now() });
      void live.session.answer(event.requestId, answer).catch((error: unknown) => notice(chat, 'error', `Couldn't allow "${event.title}": ${(error as Error).message}`));
      return;
    }
    if (event.type === 'requestCancelled' && live.answered.delete(event.requestId)) return;
    if (event.type === 'exit') {
      // Closed by us (idle, reset, shutdown), or ended on its own: either way the next message starts it again.
      if (chat.live === live) void closeLive(chat);
      return;
    }
    if (event.type === 'limits') {
      // M6: the usage guard's readings stay fresh from chat turns too. The chat doesn't show them.
      registry.limits.note(live.agentId, event.usage);
      return;
    }
    if (event.type === 'started' && event.sessionId) {
      chat.meta.agentId = live.agentId;
      chat.meta.sessionId = event.sessionId;
      void saveMeta(chat);
    }
    const stored =
      event.type === 'permission' || event.type === 'question' || event.type === 'requestCancelled'
        ? { ...event, requestId: `${live.prefix}:${event.requestId}` }
        : event.type === 'turnEnd' && event.error
          ? { ...event, error: shownError(live.agentId, event.error) }
          : event.type === 'error'
            ? { ...event, message: shownError(live.agentId, event.message) }
            : event;
    add(chat, { type: 'agent', event: stored, at: now() });
  }

  /** Puts what's on disk now (another conversation) in place of the chat's items, and tells open threads to reload. */
  async function reopen(chat: Chat): Promise<void> {
    chat.items = await chat.store.items();
    chat.runs = new Set(chat.items.flatMap((item) => (item.type === 'run' ? [item.runId] : [])));
    chat.reviews = new Set(chat.items.flatMap((item) => (item.type === 'review' ? [item.reviewId] : [])));
    chat.suggestions = new Set(chat.items.flatMap((item) => (item.type === 'suggestion' ? [item.suggestionId] : [])));
    chat.meta = await chat.store.meta();
    context.emit({ name: 'chat.switched', payload: { chatId: chat.id } });
  }

  /** Starts an empty conversation; the one open now is kept. */
  async function startNew(chat: Chat): Promise<void> {
    await closeLive(chat);
    await chat.store.archive(now());
    await reopen(chat);
  }

  /** Opens a kept conversation; its agent session resumes with the next message. The one open now is kept. */
  async function switchSession(chat: Chat, sessionId: string): Promise<void> {
    await closeLive(chat);
    await chat.store.restore(sessionId, now());
    await reopen(chat);
  }

  async function closeLive(chat: Chat): Promise<void> {
    const live = chat.live;
    if (!live) return;
    chat.live = null;
    live.closing = true;
    if (live.idle) clearTimeout(live.idle);
    live.access.close();
    await live.session.close().catch(() => {});
    await live.proxy?.close();
  }

  /**
   * A confirm card, or during a turn that already has a waiting card, one more step on that card's plan: the card turns
   * into a plan card (same id, in its place) whose Approve all runs exactly these calls. Every change to the chat is
   * made before the save, so calls the agent makes side by side see each other.
   */
  async function confirmCard(chat: Chat, method: Method, given: unknown, ask: ConfirmAsk, always: boolean): Promise<void> {
    // A card with the mode chooser: the call carries its starting mode, so a plan's Approve all adds it in that mode too.
    const params = ask.mode ? { ...(given as object), mode: (given as { mode?: unknown }).mode ?? ask.mode } : given;
    const step = { title: ask.title, detail: ask.detail, method, params };
    const group = chat.busy ? chat.group : null;
    if (group && (chat.meta.pending[group.requestId] || chat.meta.plans[group.requestId])) {
      group.steps.push(step);
      delete chat.meta.pending[group.requestId];
      chat.meta.plans[group.requestId] = group.steps.map(({ title, method: stepMethod, params: stepParams }) => ({ title, method: stepMethod, params: stepParams }));
      const others = group.steps.length - 1;
      const title = `${group.steps[0]!.title} and ${others} more`;
      add(chat, { type: 'plan', requestId: group.requestId, title, steps: group.steps.map(({ title: stepTitle, detail }) => ({ title: stepTitle, detail })), state: 'pending', at: now() });
      await saveMeta(chat);
      return;
    }
    const requestId = randomUUID();
    chat.meta.pending[requestId] = { method, params, title: ask.title };
    if (chat.busy) chat.group = { requestId, steps: [step] };
    const mode = ask.mode ? { mode: ask.mode } : {};
    add(chat, { type: 'confirm', requestId, title: ask.title, detail: ask.detail, state: 'pending', ...(always ? { always: true } : {}), ...mode, at: now() });
    await saveMeta(chat);
  }

  const policyOf = async (chat: Chat) => ({ level: await levelFor(context, chat.suiteId), allowed: await allowedFor(context, chat.suiteId) });

  /** M9: a "Done" line; with `undo`, its Undo runs that call as the user's click. */
  async function doneLine(chat: Chat, title: string, undo: { method: Method; params: unknown } | null): Promise<void> {
    const id = randomUUID();
    if (undo) {
      chat.meta.undos[id] = { method: undo.method, params: undo.params, title };
      await saveMeta(chat);
    }
    add(chat, { type: 'done', id, title, undo: undo !== null, state: 'done', at: now() });
  }

  function hooks(chat: Chat): ChatToolHooks {
    return {
      // Read at call time: the tools outlive a turn, and each message sets the origin.
      call: (method: Method, params: unknown) => callAs(chat.origin)(method, params),
      fromDashboard: () => chat.origin.fromDashboard === true,
      suiteId: chat.suiteId,
      confirm: (method, params, ask, always = false) => confirmCard(chat, method, params, ask, always),
      policy: () => policyOf(chat),
      done: (title, undo) => doneLine(chat, title, undo),
      async plan(title, steps) {
        const requestId = randomUUID();
        chat.meta.plans[requestId] = steps.map((step) => ({ title: step.title, method: step.method, params: step.params }));
        await saveMeta(chat);
        add(chat, { type: 'plan', requestId, title, steps: steps.map((step) => ({ title: step.title, detail: step.detail })), state: 'pending', at: now() });
      },
      async buttons(offered) {
        if (offered.length === 0) return;
        const requestId = randomUUID();
        const buttons = offered.slice(0, 4).map((button, index) => ({
          id: String(index + 1),
          label: button.label.slice(0, 60),
          ...(button.call ? { call: button.call } : {}),
          ...(button.say !== undefined ? { say: button.say } : {}),
        }));
        chat.meta.buttons[requestId] = buttons;
        await saveMeta(chat);
        add(chat, { type: 'buttons', requestId, buttons: buttons.map(({ id, label }) => ({ id, label })), chosen: null, at: now() });
      },
      async keyInput(name: string, label: string | null, suite?: { id: string; name: string; why: string | null }) {
        add(chat, { type: 'keyInput', requestId: randomUUID(), name, label, ...(suite ? { suite } : {}), state: 'pending', at: now() });
      },
      runStarted: (runId: string) => runCard(chat, runId),
      reviewed: (reviewId: string, suiteId: string) => reviewCard(chat, reviewId, suiteId),
      jobStarted: (jobId: string) => void jobChats.set(jobId, chat.id),
      installStarted: (agentId: AgentId) => void installChats.set(agentId, chat.id),
      async connectCard(suiteId, service) {
        add(chat, { type: 'connect', suiteId, service, at: now() });
      },
      async browserSetup(suiteId) {
        add(chat, { type: 'browserSetup', suiteId, at: now() });
      },
    };
  }

  /**
   * A suite's chat gets what its steps get: the keys, MCP servers and `bin/` (read at each session start). What
   * isn't set up yet is left out with a notice, so the chat still helps finish the setup.
   */
  async function suiteParts(chat: Chat, suite: SuiteDetail | null, cwd: string) {
    if (!suite?.declares) return { launch: null, setup: {}, proxy: null };
    const setup = readSetup(context.dataDir, suite.id);
    // Never a reserved key or server, pinned or current (D8, D10): a reservation removed from suite.yaml stays
    // withheld until the user confirms. Without a pin to read, suiteLaunch withholds the current ones.
    let withhold: Withhold | undefined;
    let loadedSuite: Suite | null = null;
    try {
      const loaded = await loadSuite(cwd);
      if (loaded.ok) withhold = await withholdFor(context.dataDir, suite.id, loaded.suite, { kind: 'chat' }, false);
      if (loaded.ok) loadedSuite = loaded.suite;
    } catch {
      withhold = undefined;
    }
    const { launch, problems } = await suiteLaunch({
      folder: cwd,
      declares: suite.declares,
      setup,
      keychain: context.keychain,
      sharedServers: context.settings.get().mcpServers,
      ...(context.mcpAuthHeader ? { authHeader: context.mcpAuthHeader } : {}),
      ...(withhold ? { withhold } : {}),
    });
    if (problems.length > 0) notice(chat, 'info', `Until the suite's setup is finished, this chat runs without part of it. ${problems.join(' ')}`);
    // M6d: the servers, resolved with their keys, stay in the orchestrator; the agent gets the proxy's endpoints.
    const proxy = loadedSuite
      ? await openProxy(context, {
          suiteId: suite.id,
          suite: loadedSuite,
          folder: cwd,
          upstreams: launch.mcpServers,
          label: `chat:${chat.id}`,
          // browser-ready: a browser call before it's set up shows the setup card here and waits for it.
          showBrowserSetup: async () => add(chat, { type: 'browserSetup', suiteId: suite.id, at: now() }),
        })
      : null;
    return { launch, setup: setup.values, proxy };
  }

  async function start(chat: Chat, { agentId, mode, suite }: Target & { agentId: AgentId }): Promise<Live> {
    const detection = registry.detection(agentId) ?? (await registry.rescan(agentId), registry.detection(agentId));
    if (!detection?.installed) throw new Error(`${registry.info(agentId).name} isn't installed.`);
    const cwd = suite ? await realpath(suite.folder) : join(context.dataDir, 'chat');
    await mkdir(cwd, { recursive: true });
    const { launch, setup, proxy } = await suiteParts(chat, suite, cwd);
    // A suite's agent gets its keys: their values never reach the chat or its file. The app chat's agent gets none.
    const hidden = suite ? await secrets.known(suite.id) : () => NO_SECRETS;

    const tools = chatTools(hooks(chat));
    const access = (await context.bridge()).open({ label: `chat:${chat.id}`, tools });
    const env = launch?.env ?? {};
    // M9: the chat's model pick pins only this chat's work; without one, the smart route picks (Automatic).
    const route = chatRoute(chat, agentId, suite);
    const options = {
      cwd,
      mode,
      model: route.model,
      effort: route.effort ?? null,
      persist: true,
      // The app chat works through the app's own tools (found with ToolSearch as needed), yet makes small edits and runs
      // single commands itself (M9 C), so it keeps the files and the shell; Claude Code's web, subagent, scheduling and
      // other built-in tools stay out: their descriptions went with every call of every turn (the Mac test: 165k input
      // tokens for a one-line task). A suite's chat keeps every tool.
      ...(suite ? {} : { lean: true }),
      mcpServers: [access.launch, ...(proxy?.servers ?? [])],
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(launch?.hooks ? { hooks: launch.hooks } : {}),
    };
    const resumeId = chat.meta.agentId === agentId ? chat.meta.sessionId : null;
    const adapter = registry.adapter(agentId);
    let session: AgentSession | null = null;
    let resumeError: Error | null = null;
    try {
      if (resumeId) {
        try {
          session = await adapter.start(detection, { ...options, resumeId });
        } catch (error) {
          resumeError = error as Error;
        }
      }
      const resumed = session !== null;
      session ??= await adapter.start(detection, options);
      // Forget the old conversation only once a new one has started: a failed start keeps it resumable.
      if (resumeError) {
        notice(chat, 'info', `The earlier conversation couldn't be resumed (${resumeError.message}), so this is a fresh one.`);
        chat.meta.sessionId = null;
        void saveMeta(chat);
      }
      const intro = resumed ? null : preamble(suite, setup, promptContextFor(context.dataDir, suite ? cwd : null), context.settings.get().company);
      return attach(chat, { agentId, session, access, proxy, tools, mode, intro, model: modelKey(route) }, hidden);
    } catch (error) {
      access.close();
      await proxy?.close();
      throw error;
    }
  }

  function attach(chat: Chat, parts: Pick<Live, 'agentId' | 'session' | 'access' | 'proxy' | 'tools' | 'mode' | 'intro' | 'model'>, hidden: () => Secrets): Live {
    const { session, tools } = parts;
    const live: Live = { ...parts, idle: null, answered: new Set(), closing: false, prefix: randomUUID().slice(0, 8), allowed: [] };
    chat.live = live;
    // Ours first: the first listener gets the events the session queued before anyone listened.
    const clean = scrubEvents(hidden);
    session.onEvent((event) => clean.push(event).forEach((shown) => onEvent(chat, live, shown)));
    allowBridgeTools(session, tools);
    allowTools(session, (toolName) => ownBrowserTool(live, toolName));
    return live;
  }

  /** The chat's running session on its current agent and mode, started (or resumed) if needed. */
  async function ready(chat: Chat, wanted: Target): Promise<Live> {
    if (!wanted.agentId) throw new Error(NO_AGENT);
    const live = chat.live;
    if (live && live.agentId !== wanted.agentId) {
      await closeLive(chat);
      notice(chat, 'info', `This chat now runs on ${registry.info(wanted.agentId).name}, in a new conversation.`);
    } else if (live && live.model !== modelKey(chatRoute(chat, wanted.agentId, wanted.suite))) {
      // M9: another model: the session starts again on it, resuming the conversation. On Automatic that's also the
      // route's change: a chat started before another model provider was put in use moves to it (the Linux re-test:
      // it kept sending to the old provider while its composer showed the new one).
      await closeLive(chat);
    } else if (live && live.mode !== wanted.mode) {
      try {
        await live.session.setMode(wanted.mode);
        live.mode = wanted.mode;
      } catch {
        await closeLive(chat);
      }
    }
    return chat.live ?? start(chat, { ...wanted, agentId: wanted.agentId });
  }

  async function turn(chat: Chat, text: string, files: ChatFile[]): Promise<void> {
    const wanted = await target(chat);
    const live = await ready(chat, wanted);
    if (live.idle) clearTimeout(live.idle);
    live.idle = null;
    // M9: read now, since permission prompts are answered synchronously as they come.
    live.allowed = await allowedFor(context, chat.suiteId);
    const attached = await forAgent(files, registry.adapter(live.agentId).takesImages === true);
    // M6: the suite's definition files as the turn starts. The real clock: app writes are noted with it.
    const snapshot = wanted.suite ? snapshotTurn(wanted.suite.id, wanted.suite.folder) : null;
    const stopActivity = context.activity.start({
      kind: 'chat',
      agentId: live.agentId,
      suiteId: chat.suiteId,
      chatId: chat.id,
      label: wanted.suite ? `${wanted.suite.name} · chat` : 'App chat',
    });
    const notes = chat.meta.notes;
    const prompt = promptText(text, { intro: live.intro, notes: attached.note ? [...notes, attached.note] : notes });
    live.intro = null;
    if (notes.length) {
      chat.meta.notes = [];
      void saveMeta(chat);
    }
    try {
      await live.session.prompt(prompt, attached.images.length > 0 ? attached.images : undefined);
    } finally {
      stopActivity();
      if (chat.live === live) {
        live.idle = setTimeout(() => void closeLive(chat), idleCloseMs);
        live.idle.unref?.();
      }
      // A failed or stopped turn is swept too.
      if (snapshot) await sweep(chat, snapshot, wanted.level);
    }
    // A suite's chat may have changed its files.
    if (chat.suiteId) {
      await context
        .call('suites.list', {})
        .then((suites) => context.emit({ name: 'suites.changed', payload: suites }))
        .catch((error: unknown) => console.error(`[orchestrator] Couldn't list the suites: ${(error as Error).message}`));
    }
  }

  /**
   * After a suite-chat turn (M9): the definition files the agent wrote itself are kept as one change, with a Done · Undo
   * line. Under Everything, or when they don't load or touch safety, they go back as they were and wait in a review card
   * for Keep or Discard. The app's own writes meanwhile (rules, runs, kept edits) stay.
   */
  async function sweep(chat: Chat, snapshot: TurnSnapshot, level: AskLevel): Promise<void> {
    try {
      const swept =
        level === 'everything'
          ? await sweepTurn(context, snapshot).then((review) => review && { review, files: review.files.map((file) => file.path) })
          : await keepTurn(context, snapshot);
      if (!swept) return;
      const files = swept.files.join(', ');
      if ('change' in swept) {
        await doneLine(chat, swept.change.summary, { method: 'suites.undoChange', params: { suiteId: snapshot.suiteId, changeId: swept.change.id } });
        chat.meta.notes.push(`Your own edits to ${files} were kept as one change ("Chat edit" in the suite's History) the user can undo.`);
      } else {
        reviewCard(chat, swept.review.id, swept.review.suiteId);
        chat.meta.notes.push(`Your own edits to ${files} were put back; they wait for the user's Keep or Discard on a review card.`);
      }
      await saveMeta(chat);
    } catch (error) {
      notice(chat, 'error', `Couldn't check the files the agent changed: ${(error as Error).message}`);
    }
  }

  interface Message {
    /** What the transcript shows as the user's message. */
    text: string;
    /** What the agent gets; `text` by default. */
    prompt?: string;
    fromDashboard?: boolean;
    /** App notes for this turn. */
    notes?: string[];
    refs?: ChatRef[];
    attachments?: ChatAttachment[];
  }

  /** Shows the user's message and sends it to the agent, with its notes, @mentions and files. Returns once it's stored. */
  async function send(chat: Chat, { text, prompt = text, fromDashboard = false, notes = [], refs = [], attachments = [] }: Message): Promise<void> {
    if (chat.busy) throw new Error(BUSY);
    const files = await saveAttachments(chatFolder(context.dataDir, chat.id), attachments);
    const mentioned = await refNotes(call, refs);
    // Another message may have gone in meanwhile.
    if (chat.busy) throw new Error(BUSY);
    chat.meta.notes.push(...notes, ...mentioned);
    chat.origin = fromDashboard ? DASHBOARD_TURN : CHAT_ORIGIN;
    chat.group = null;
    setBusy(chat, true);
    add(chat, { type: 'user', id: randomUUID(), text, ...(refs.length > 0 ? { refs } : {}), ...(files.length > 0 ? { files } : {}), at: now() });
    chat.turn = turn(chat, prompt.trim() ? prompt : 'See the attached files.', files)
      .catch((error: unknown) => notice(chat, 'error', shownError(chat.live?.agentId ?? chat.meta.agentId, (error as Error).message)))
      .finally(() => {
        chat.turn = null;
        setBusy(chat, false);
        const queued = chat.switchTo;
        chat.switchTo = null;
        if (queued !== null) void (queued === NEW_CONVERSATION ? startNew(chat) : switchSession(chat, queued)).catch((error: unknown) => notice(chat, 'error', `Couldn't open that conversation: ${(error as Error).message}`));
      });
  }

  function pendingCard<T extends Card['type']>(chat: Chat, type: T, requestId: string): Extract<Card, { type: T }> {
    const item = chat.items.findLast(
      (candidate): candidate is Extract<Card, { type: T }> =>
        candidate.type === type && (candidate as Card).requestId === requestId,
    );
    if (!item || item.state !== 'pending') throw new Error('That card has already been answered.');
    return item;
  }

  /** Runs a call as the user's click (the chat's action, whoever started the turn); what it starts shows its card. */
  async function runAsUser(chat: Chat, method: Method, params: unknown): Promise<unknown> {
    const result = await callAs(CHAT_ORIGIN)(method, params);
    if (method === 'runs.start' || method === 'runs.task') runCard(chat, (result as RunInfo).id);
    if ((method === 'actions.run' || method === 'schedules.runNow') && (result as { kind?: string }).kind === 'run') runCard(chat, (result as { run: RunInfo }).run.id);
    if (method === 'suites.edit' && (result as EditResult).status === 'review') {
      const { review } = result as Extract<EditResult, { status: 'review' }>;
      reviewCard(chat, review.id, review.suiteId);
    }
    if (EDIT_JOBS.has(method)) jobChats.set((result as { id: string }).id, chat.id);
    // An install started from a card: the chat says when it ends.
    const installing = installsInApp(method, params, result);
    if (installing) installChats.set(installing, chat.id);
    return result;
  }

  /** An install a chat started ended after its tool stopped waiting: one line in that chat, and a note for its agent. */
  async function installEnded(chatId: ChatId, install: AgentInstall): Promise<void> {
    const chat = await load(chatId);
    const program = AGENT_PROGRAMS[install.agentId];
    if (install.state === 'done' && (await readyAfterInstall(call, install.agentId))) {
      notice(chat, 'info', `${program} is installed and already signed in: it's ready to use.`);
      chat.meta.notes.push(`The install of ${program} you started finished: it is installed and already signed in.`);
    } else if (install.state === 'done') {
      notice(chat, 'info', `${program} is installed. Sign in to it next, on the Agents page or here.`);
      chat.meta.notes.push(`The install of ${program} you started finished: it is installed. Next the user signs in (agents_sign_in).`);
    } else {
      notice(chat, 'error', `Couldn't install ${program}: ${install.error ?? 'no reason given.'} Run it in Terminal on the Agents page, or ask here.`);
      chat.meta.notes.push(`The install of ${program} you started failed: ${install.error ?? 'no reason given'}. agents_install with terminal: true opens it in a terminal.`);
    }
    await saveMeta(chat);
  }

  async function answerConfirm(chat: Chat, requestId: string, ok: boolean, always: boolean, picked?: PermissionMode): Promise<void> {
    const { always: offered, ...item } = pendingCard(chat, 'confirm', requestId);
    const action = chat.meta.pending[requestId];
    // Answered already and still running (the card stays pending until it worked): a second Confirm changes nothing.
    // A card whose call was lost can still be cancelled.
    if (!action && ok) throw new Error('That card was answered already.');
    // The mode chooser's pick goes into the call; no pick keeps the card's own (Auto unless the user asked for another).
    if (action && item.mode) {
      item.mode = picked ?? item.mode;
      action.params = { ...(action.params as object), mode: item.mode };
    }
    delete chat.meta.pending[requestId];
    if (!ok || !action) {
      add(chat, { ...item, state: 'cancelled', at: now() });
      chat.meta.notes.push(`The user cancelled: ${item.title}.`);
      await saveMeta(chat);
      return;
    }
    // Only a card that offered "Always allow this" remembers it.
    const chosen = always && offered === true;
    if (chosen) {
      // The rule covers every call of this kind, so it's named by the kind ("Deleting keys"), not this card's title.
      await remember(context, chat.suiteId, actionRule(action.method as Method)).catch((error: unknown) =>
        notice(chat, 'error', `Couldn't remember "Always allow" for this: ${(error as Error).message}`),
      );
    }
    try {
      // The card says Confirmed (or Added) once it worked; until then its button shows the work going on.
      await runAsUser(chat, action.method as Method, action.params);
      add(chat, { ...item, state: 'confirmed', ...(chosen ? { always: true } : {}), at: now() });
      notice(chat, 'info', `Done: ${action.title}.`);
      chat.meta.notes.push(`The user confirmed, and it is done: ${action.title}.`);
    } catch (error) {
      const message = (error as Error).message;
      // The card itself turns to the failure: it never stays on "Confirmed" (or "Added") for something that didn't happen.
      add(chat, { ...item, state: 'failed', error: message.slice(0, 2_000), ...(chosen ? { always: true } : {}), at: now() });
      chat.meta.notes.push(`The user confirmed "${action.title}", but it failed: ${message}`);
    }
    await saveMeta(chat);
  }

  async function answerKey(chat: Chat, requestId: string, saved: boolean): Promise<void> {
    const item = pendingCard(chat, 'keyInput', requestId);
    add(chat, { ...item, state: saved ? 'saved' : 'cancelled', at: now() });
    const what = `the key ${item.name}`;
    const linked = item.suite ? ` and linked it to ${item.suite.name}` : '';
    chat.meta.notes.push(saved ? `The user stored ${what}${linked}.` : `The user cancelled storing ${what}.`);
    await saveMeta(chat);
  }

  /** M9: Approve all runs exactly the plan's stored calls, in order, as the user's click, and stops at the first failure. */
  async function answerPlan(chat: Chat, requestId: string, ok: boolean): Promise<void> {
    const item = chat.items.findLast((candidate): candidate is Extract<ChatItem, { type: 'plan' }> => candidate.type === 'plan' && candidate.requestId === requestId);
    if (!item || item.state !== 'pending') throw new Error('That plan has already been answered.');
    const steps = chat.meta.plans[requestId];
    delete chat.meta.plans[requestId];
    if (!ok || !steps) {
      add(chat, { ...item, state: 'cancelled', at: now() });
      chat.meta.notes.push(`The user cancelled the plan "${item.title}"; none of it ran.`);
      await saveMeta(chat);
      return;
    }
    add(chat, { ...item, state: 'approved', at: now() });
    const done: string[] = [];
    let failed: string | null = null;
    for (const step of steps) {
      try {
        await runAsUser(chat, step.method as Method, step.params);
      } catch (error) {
        const message = (error as Error).message;
        const left = steps.length - done.length - 1;
        failed = `${step.title} (${message})`;
        notice(chat, 'error', `Couldn't finish "${step.title}": ${message}${left > 0 ? ` The ${left} step${left === 1 ? '' : 's'} after it didn't run.` : ''}`);
        break;
      }
      done.push(step.title);
      await doneLine(chat, step.title, null);
    }
    const notRun = steps.slice(done.length + (failed ? 1 : 0)).map((step) => step.title);
    const outcome = [done.length > 0 ? `Done: ${done.join('; ')}.` : '', failed ? `Failed: ${failed}.` : '', notRun.length > 0 ? `Not run: ${notRun.join('; ')}.` : ''];
    chat.meta.notes.push([`The user approved the plan "${item.title}".`, ...outcome].filter(Boolean).join(' '));
    await saveMeta(chat);
  }

  /** M9: Undo on a "Done" line: its stored call, as the user's click. Returns the line's title. */
  async function undoDone(chat: Chat, id: string): Promise<string> {
    const item = chat.items.findLast((candidate): candidate is Extract<ChatItem, { type: 'done' }> => candidate.type === 'done' && candidate.id === id);
    if (!item || !item.undo || item.state !== 'done') throw new Error('That has been undone already.');
    const action = chat.meta.undos[id];
    if (!action) throw new Error("That can't be undone any more.");
    await runAsUser(chat, action.method as Method, action.params);
    delete chat.meta.undos[id];
    add(chat, { ...item, state: 'undone', at: now() });
    chat.meta.notes.push(`The user undid: ${item.title}.`);
    await saveMeta(chat);
    return item.title;
  }

  /** `/undo`: the latest "Done" line in this conversation that can still be undone. */
  async function undoLatest(chat: Chat): Promise<string | null> {
    const seen = new Set<string>();
    for (const item of chat.items.toReversed()) {
      if (item.type !== 'done' || seen.has(item.id)) continue;
      seen.add(item.id);
      if (item.state === 'done' && item.undo && chat.meta.undos[item.id]) return undoDone(chat, item.id);
    }
    return null;
  }

  /** M9: a button the agent offered: a call goes through the card policy as the user's click; words go as their message. */
  async function answerButton(chat: Chat, requestId: string, buttonId: string): Promise<void> {
    const item = chat.items.findLast((candidate): candidate is Extract<ChatItem, { type: 'buttons' }> => candidate.type === 'buttons' && candidate.requestId === requestId);
    if (!item || item.chosen !== null) throw new Error('That has already been answered.');
    const button = chat.meta.buttons[requestId]?.find((candidate) => candidate.id === buttonId);
    if (!button) throw new Error("That button isn't there any more.");
    if (button.say !== undefined && chat.busy) throw new Error(BUSY);
    delete chat.meta.buttons[requestId];
    add(chat, { ...item, chosen: buttonId, at: now() });
    await saveMeta(chat);
    if (button.say !== undefined) return send(chat, { text: button.say });
    if (!button.call) return;
    const method = button.call.method as Method;
    const { params } = button.call;
    const card = await cardFor(method, params, callAs(CHAT_ORIGIN), { ...(await policyOf(chat)), fromDashboard: false });
    if (card) return confirmCard(chat, method, params, card, card.always);
    try {
      await runAsUser(chat, method, params);
      await doneLine(chat, button.label, null);
      chat.meta.notes.push(`The user clicked "${button.label}", and it is done.`);
    } catch (error) {
      notice(chat, 'error', `Couldn't finish "${button.label}": ${(error as Error).message}`);
      chat.meta.notes.push(`The user clicked "${button.label}", but it failed: ${(error as Error).message}`);
    }
    await saveMeta(chat);
  }

  /** M9: "Always allow this" on an agent's permission prompt: its tool, and for a command the command's first words. */
  async function rememberTool(chat: Chat, live: Live, requestId: string): Promise<void> {
    const asked = chat.items.findLast((item) => item.type === 'agent' && item.event.type === 'permission' && item.event.requestId === requestId);
    if (asked?.type !== 'agent' || asked.event.type !== 'permission') return;
    const command = commandOf(asked.event);
    // A command prompt that doesn't show its command is never remembered: "any use" would allow every command.
    const rule = asked.event.kind === 'execute' && !command ? null : toolRule(asked.event.toolName, command, asked.event.callKind ?? asked.event.kind);
    if (!rule) {
      notice(chat, 'info', "This can't be allowed always (a command that runs more than one thing, or one the agent didn't show), so it was allowed this once.");
      return;
    }
    try {
      live.allowed.push(await remember(context, chat.suiteId, rule));
    } catch (error) {
      notice(chat, 'error', `Couldn't remember "Always allow" for this: ${(error as Error).message}`);
    }
  }

  /** M9: the chat's mode. The app chat keeps its own; a suite's chat changes the suite's, as `origin`. */
  async function setMode(chat: Chat, mode: PermissionMode, origin: CallOrigin): Promise<void> {
    if (chat.suiteId) await context.call('suites.update', { suiteId: chat.suiteId, mode }, origin);
    else {
      chat.meta.mode = mode;
      await saveMeta(chat);
    }
    const wanted = (await target(chat, false)).mode;
    const live = chat.live;
    // At once where the agent can; otherwise the next message starts it in the new mode.
    if (live && live.mode !== wanted) {
      await live.session.setMode(wanted).then(
        () => void (live.mode = wanted),
        () => {},
      );
    }
    await emitState(chat);
  }

  /** M9: the chat's model and thinking level, one of its agent's; null: Automatic. The next message starts with it. */
  async function setModel(chat: Chat, pick: ChatModelPick | null): Promise<void> {
    if (pick) {
      const agentId = agentOn(chat, (await target(chat)).agentId);
      if (!agentId) throw new Error(NO_AGENT);
      const agent = registry.info(agentId);
      const model = (agent.models ?? []).find((item) => item.id === pick.model);
      if (!model) throw new Error(`${agent.name} has no model "${pick.model}".`);
      const efforts = model.efforts ?? [];
      if (pick.effort !== null && !efforts.includes(pick.effort)) {
        throw new Error(efforts.length > 0 ? `${model.label} has no "${pick.effort}" thinking. Choose ${efforts.join(', ')} or Automatic.` : `${model.label} has no thinking levels to choose: leave it on Automatic.`);
      }
    }
    chat.meta.model = pick;
    await saveMeta(chat);
    await emitState(chat);
  }

  /** M9: what a slash command reaches of the chat. */
  function commandChat(chat: Chat, text: string, refs: ChatRef[]): CommandChat {
    let echoed = false;
    return {
      suiteId: chat.suiteId,
      refs,
      call: callAs(CHAT_ORIGIN),
      echo() {
        if (echoed) return;
        echoed = true;
        add(chat, { type: 'user', id: randomUUID(), text, ...(refs.length > 0 ? { refs } : {}), at: now() });
      },
      say: (level, words) => notice(chat, level, words),
      note(words) {
        chat.meta.notes.push(words);
        void saveMeta(chat);
      },
      runStarted: (runId) => runCard(chat, runId),
      setMode: (mode) => setMode(chat, mode, CHAT_ORIGIN),
      setModel: (pick) => setModel(chat, pick),
      async models() {
        const { agentId: wanted, suite } = await target(chat);
        const agentId = agentOn(chat, wanted);
        if (!agentId) throw new Error(NO_AGENT);
        const agent = registry.info(agentId);
        return { agentName: agent.name, models: agent.models ?? [], pick: chat.meta.model, route: routeOf(agentId, suite) };
      },
      async startNew() {
        // While the agent works on a reply, the new conversation starts when it ends.
        if (chat.busy) {
          chat.switchTo = NEW_CONVERSATION;
          return false;
        }
        await startNew(chat);
        return true;
      },
      undoLatest: () => undoLatest(chat),
    };
  }

  /** M9: a run a chat started ended: a notification, once. */
  async function notifyEnded(chatId: ChatId, run: RunInfo): Promise<void> {
    const ended = ENDED[run.status];
    if (!ended) return;
    const suite = (await call('suites.get', { suiteId: run.suiteId }).catch(() => null)) as SuiteDetail | null;
    context.emit({ name: 'notify', payload: { title: ended.title, body: `${suite?.name ?? 'A suite'} · run ${run.number} ${ended.word}`, chatId, runId: run.id } });
  }

  /** M9: the ask level, a suite's settings, the agents or the model picks changed: each loaded chat whose state it changed says so. */
  async function refreshStates(suitesOnly: boolean): Promise<void> {
    const loaded = (await Promise.allSettled(chats.values())).flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    await Promise.all(loaded.filter((chat) => !suitesOnly || chat.suiteId).map((chat) => emitState(chat).catch(() => {})));
  }

  const off = context.on((event) => {
    if (event.name === 'suggestions.changed') void suggestionCards(event.payload.suiteId).catch(() => {});
    if (event.name === 'ask.changed') void refreshStates(false);
    if (event.name === 'suites.changed') void refreshStates(true);
    // The agents' first check (or a later one) names the default agent and its models: a chat opened before it learns its route.
    if (event.name === 'agents.changed' || event.name === 'models.changed') void refreshStates(false);
    if (event.name === 'runs.event' && event.payload.event.type === 'run') {
      const { run } = event.payload.event;
      const chatId = runChats.get(run.id);
      if (chatId && ENDED[run.status]) {
        runChats.delete(run.id);
        void notifyEnded(chatId, run).catch(() => {});
      }
    }
    if (event.name === 'agents.installChanged' && event.payload.state !== 'running') {
      const chatId = installChats.get(event.payload.agentId);
      if (chatId) {
        installChats.delete(event.payload.agentId);
        void installEnded(chatId, event.payload).catch(() => {});
      }
    }
    // A chat's change job that parked a review, even after its tool stopped waiting.
    const job = event.name === 'dashboards.changed' ? event.payload.job : null;
    const chatId = job ? jobChats.get(job.id) : undefined;
    if (job && chatId) {
      if (job.status !== 'working') jobChats.delete(job.id);
      const { reviewId, suiteId } = job;
      if (reviewId) {
        void load(chatId)
          .then((chat) => reviewCard(chat, reviewId, suiteId))
          .catch(() => {});
      }
    }
  });

  return {
    async 'chat.open'({ chatId }) {
      return info(await load(chatId));
    },
    // A dashboard's `chat.send` arrives with the dashboard's origin: the whole turn it starts is marked.
    async 'chat.send'({ chatId, text, about, refs = [], attachments = [] }, origin?: CallOrigin) {
      const fromDashboard = origin?.by === 'dashboard' || origin?.fromDashboard === true;
      const chat = await load(chatId);
      // M9: a slash command runs at once, even while the agent works; only ever as the user's own words.
      const command = !fromDashboard && origin?.by !== 'agent' && attachments.length === 0 ? parseCommand(text) : null;
      if (command) {
        const result = await runCommand(command, commandChat(chat, text.trim(), refs));
        if (result) await send(chat, { text: text.trim(), notes: [result.toAgent], refs });
        return {};
      }
      const notes = about && !fromDashboard ? [aboutSuggestion(about.suggestionId)] : [];
      await send(chat, { text: unescapeCommand(text), fromDashboard, notes, refs, attachments });
      return {};
    },
    async 'chat.stop'({ chatId }) {
      await (await load(chatId)).live?.session.interrupt();
      return {};
    },
    async 'chat.answer'({ chatId, requestId, answer }) {
      const chat = await load(chatId);
      if (answer.type === 'confirm') await answerConfirm(chat, requestId, answer.ok, answer.always === true, answer.mode);
      else if (answer.type === 'keyInput') await answerKey(chat, requestId, answer.saved);
      else if (answer.type === 'plan') await answerPlan(chat, requestId, answer.ok);
      else if (answer.type === 'undo') await undoDone(chat, requestId);
      else if (answer.type === 'button') await answerButton(chat, requestId, answer.buttonId);
      else {
        const live = chat.live;
        if (!live || !requestId.startsWith(`${live.prefix}:`)) throw new Error('That request is no longer open.');
        await live.session.answer(requestId.slice(live.prefix.length + 1), answer);
        add(chat, { type: 'answer', requestId, answer, at: now() });
        if (answer.type === 'permission' && answer.decision === 'allow' && answer.always) await rememberTool(chat, live, requestId);
      }
      return {};
    },
    async 'chat.reset'({ chatId }) {
      const chat = await load(chatId);
      // While the agent works on a reply (the chat's own agent can ask), the new conversation starts when it ends.
      if (chat.busy) chat.switchTo = NEW_CONVERSATION;
      else await startNew(chat);
      return info(chat);
    },
    async 'chat.sessions'({ chatId }) {
      const chat = await load(chatId);
      await chat.store.flushed();
      return [sessionOf('current', chat.items, true, now()), ...(await chat.store.kept())];
    },
    // While the agent works on a reply, the switch waits for it to end (the chat's own agent can ask for one).
    async 'chat.switch'({ chatId, sessionId }) {
      const chat = await load(chatId);
      if (sessionId === 'current') return { switched: true };
      if (!(await chat.store.kept()).some((session) => session.id === sessionId)) throw new Error("That conversation isn't there any more.");
      if (chat.busy) {
        chat.switchTo = sessionId;
        return { switched: false };
      }
      await switchSession(chat, sessionId);
      return { switched: true };
    },
    // Your click, `/mode`, or the chat's agent behind its card; never a dashboard or another agent.
    async 'chat.setMode'({ chatId, mode }, origin?: CallOrigin) {
      if (origin && (origin.by === 'dashboard' || origin.by === 'agent' || origin.fromDashboard)) {
        throw new Error("Only you change a chat's mode, in the app or in your own words in the chat.");
      }
      const chat = await load(chatId);
      await setMode(chat, mode, origin ?? HOST_ORIGIN);
      return info(chat);
    },
    async 'chat.setModel'({ chatId, pick }) {
      const chat = await load(chatId);
      await setModel(chat, pick);
      return info(chat);
    },
    async 'suites.optimize'({ suiteId }) {
      await call('suites.get', { suiteId });
      await send(await load(suiteId), { text: OPTIMIZE_LABEL, prompt: OPTIMIZE_INSTRUCTION });
      return {};
    },
    async closeAll() {
      off();
      const loaded = (await Promise.allSettled(chats.values())).flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      await Promise.all(loaded.map((chat) => closeLive(chat)));
      // A turn cut off by quitting is still swept: its snapshot is in memory only. Quitting never waits long for it.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(loaded.map((chat) => chat.turn)), new Promise((resolve) => (timer = setTimeout(resolve, CLOSE_SWEEP_MS)))]);
      clearTimeout(timer);
      // The closing sessions' last events (an interrupted turn's end) are on disk before the process exits.
      await Promise.all(loaded.map((chat) => chat.store.flushed()));
    },
  };
}
