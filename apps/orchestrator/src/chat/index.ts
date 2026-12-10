import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseUsageLimit, type AgentSession } from '@halfdesk/agents';
import { loadSuite, type Suite } from '@halfdesk/suite';
import type { AgentEvent, AgentId, ChatId, ChatInfo, ChatItem, PermissionMode, SuiteDetail, Suggestion } from '@halfdesk/types';
import { allowedFor, levelFor } from '../ask';
import { allowBridgeTools, isBridgeTool, type BridgeAccess, type BridgeTool } from '../bridge';
import { HOST_ORIGIN, type CallOrigin, type ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { openProxy, type McpProxy } from '../mcp-proxy';
import { snapshotTurn, sweepTurn, type TurnSnapshot } from '../suites/edit/sweep';
import { suiteLaunch, type Withhold } from '../suites/launch';
import { withholdFor } from '../suites/safety';
import { readSetup } from '../suites/setup';
import { limitMessage } from '../usage/text';
import { OPTIMIZE_INSTRUCTION, OPTIMIZE_LABEL, preamble, promptText } from './prompts';
import { chatFolder, openChatStore, sessionOf, type ChatMeta, type ChatStore } from './store';
import { findSuggestion } from '../suggestions/store';
import { promptContextFor } from '../user-context';
import { chatTools, type Call, type Method } from './tools';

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
}

type Card = Extract<ChatItem, { type: 'confirm' | 'keyInput' }>;

/** Where and how a chat's agent runs. */
interface Target {
  agentId: AgentId | null;
  mode: PermissionMode;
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
  const chats = new Map<ChatId, Promise<Chat>>();
  /** Edit jobs the chats started, until they end: a job that parks a review shows its card in the chat that asked. */
  const jobChats = new Map<string, ChatId>();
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
        return { id, suiteId: id === 'app' ? null : id, store, items, meta, runs, reviews, suggestions, live: null, busy: false, turn: null, switchTo: null, origin: CHAT_ORIGIN };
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
    if (!chat.runs.has(runId)) add(chat, { type: 'run', runId, at: now() });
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
    if (!chat.suiteId) {
      if (wait) await registry.list();
      return { agentId: registry.defaultAgent(), mode: 'manual', suite: null };
    }
    const suite = (await call('suites.get', { suiteId: chat.suiteId })) as SuiteDetail;
    if (!suite.settings.agentId && wait) await registry.list();
    return { agentId: suite.settings.agentId ?? registry.defaultAgent(), mode: suite.settings.mode, suite };
  }

  async function info(chat: Chat): Promise<ChatInfo> {
    const { agentId, mode } = await target(chat, false);
    // M9 (stub): the ask level, the model pick and the route's pick come with the M9 chat task.
    return { id: chat.id, suiteId: chat.suiteId, agentId: chat.live?.agentId ?? agentId, mode, ask: 'risky', model: null, route: null, busy: chat.busy, items: chat.items };
  }

  function setBusy(chat: Chat, busy: boolean): void {
    chat.busy = busy;
    context.emit({ name: 'chat.busy', payload: { chatId: chat.id, busy } });
  }

  function onEvent(chat: Chat, live: Live, event: AgentEvent): void {
    if (event.type === 'permission' && isBridgeTool(live.agentId, event.toolName, live.tools)) {
      live.answered.add(event.requestId);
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

  function hooks(chat: Chat) {
    return {
      // Read at call time: the tools outlive a turn, and each message sets the origin.
      call: (method: Method, params: unknown) => callAs(chat.origin)(method, params),
      fromDashboard: () => chat.origin.fromDashboard === true,
      suiteId: chat.suiteId,
      async confirm(method: Method, params: unknown, ask: { title: string; detail: string | null }, always = false) {
        const requestId = randomUUID();
        chat.meta.pending[requestId] = { method, params, title: ask.title };
        await saveMeta(chat);
        add(chat, { type: 'confirm', requestId, title: ask.title, detail: ask.detail, state: 'pending', ...(always ? { always: true } : {}), at: now() });
      },
      // M9 (stubs until the M9 chat task lands).
      policy: async () => ({ level: await levelFor(context, chat.suiteId), allowed: await allowedFor(context, chat.suiteId) }),
      async done() {
        throw new Error('Not ready yet.');
      },
      async plan() {
        throw new Error('Not ready yet.');
      },
      async buttons() {
        throw new Error('Not ready yet.');
      },
      async keyInput(name: string, label: string | null, suite?: { id: string; name: string; why: string | null }) {
        add(chat, { type: 'keyInput', requestId: randomUUID(), name, label, ...(suite ? { suite } : {}), state: 'pending', at: now() });
      },
      runStarted: (runId: string) => runCard(chat, runId),
      reviewed: (reviewId: string, suiteId: string) => reviewCard(chat, reviewId, suiteId),
      jobStarted: (jobId: string) => void jobChats.set(jobId, chat.id),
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
      ? await openProxy(context, { suiteId: suite.id, suite: loadedSuite, folder: cwd, upstreams: launch.mcpServers, label: `chat:${chat.id}` })
      : null;
    return { launch, setup: setup.values, proxy };
  }

  async function start(chat: Chat, { agentId, mode, suite }: Target & { agentId: AgentId }): Promise<Live> {
    const detection = registry.detection(agentId) ?? (await registry.rescan(agentId), registry.detection(agentId));
    if (!detection?.installed) throw new Error(`${registry.info(agentId).name} isn't installed.`);
    const cwd = suite ? await realpath(suite.folder) : join(context.dataDir, 'chat');
    await mkdir(cwd, { recursive: true });
    const { launch, setup, proxy } = await suiteParts(chat, suite, cwd);

    const tools = chatTools(hooks(chat));
    const access = (await context.bridge()).open({ label: `chat:${chat.id}`, tools });
    const env = launch?.env ?? {};
    const route = context.routing.on(agentId, { kind: 'chat', tier: 'standard', suiteId: suite?.id ?? null, wanted: suite?.settings.agentId, wantedBy: 'suite' });
    const options = {
      cwd,
      mode,
      model: route.model,
      effort: route.effort ?? null,
      persist: true,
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
      return attach(chat, { agentId, session, access, proxy, tools, mode, intro: resumed ? null : preamble(suite, setup, promptContextFor(context.dataDir, suite ? cwd : null)) });
    } catch (error) {
      access.close();
      await proxy?.close();
      throw error;
    }
  }

  function attach(chat: Chat, parts: Pick<Live, 'agentId' | 'session' | 'access' | 'proxy' | 'tools' | 'mode' | 'intro'>): Live {
    const { session, tools } = parts;
    const live: Live = { ...parts, idle: null, answered: new Set(), closing: false, prefix: randomUUID().slice(0, 8) };
    chat.live = live;
    // Ours first: the first listener gets the events the session queued before anyone listened.
    session.onEvent((event) => onEvent(chat, live, event));
    allowBridgeTools(session, tools);
    return live;
  }

  /** The chat's running session on its current agent and mode, started (or resumed) if needed. */
  async function ready(chat: Chat, wanted: Target): Promise<Live> {
    if (!wanted.agentId) throw new Error('No agent is set up yet. Install and sign in to one under Agents.');
    const live = chat.live;
    if (live && live.agentId !== wanted.agentId) {
      await closeLive(chat);
      notice(chat, 'info', `This chat now runs on ${registry.info(wanted.agentId).name}, in a new conversation.`);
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

  async function turn(chat: Chat, text: string): Promise<void> {
    const wanted = await target(chat);
    const live = await ready(chat, wanted);
    if (live.idle) clearTimeout(live.idle);
    live.idle = null;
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
    const prompt = promptText(text, { intro: live.intro, notes });
    live.intro = null;
    if (notes.length) {
      chat.meta.notes = [];
      void saveMeta(chat);
    }
    try {
      await live.session.prompt(prompt);
    } finally {
      stopActivity();
      if (chat.live === live) {
        live.idle = setTimeout(() => void closeLive(chat), idleCloseMs);
        live.idle.unref?.();
      }
      // A failed or stopped turn is swept too.
      if (snapshot) await sweep(chat, snapshot);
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
   * After a suite-chat turn (M6): the definition files the agent wrote itself go back as they were, and its versions
   * wait in a review card for Keep or Discard. The app's own writes meanwhile (rules, runs, kept edits) stay.
   */
  async function sweep(chat: Chat, snapshot: TurnSnapshot): Promise<void> {
    try {
      const review = await sweepTurn(context, snapshot);
      if (!review) return;
      reviewCard(chat, review.id, review.suiteId);
      const files = review.files.map((file) => file.path).join(', ');
      chat.meta.notes.push(`Your own edits to ${files} were put back; they wait for the user's Keep or Discard on a review card.`);
      await saveMeta(chat);
    } catch (error) {
      notice(chat, 'error', `Couldn't check the files the agent changed: ${(error as Error).message}`);
    }
  }

  /**
   * Shows `shown` as the user's message and sends `prompt` to the agent. Returns once the message is stored. `note`
   * goes to the agent with this turn, as an app note.
   */
  async function send(chatId: ChatId, shown: string, prompt: string, fromDashboard = false, note: string | null = null): Promise<void> {
    const chat = await load(chatId);
    if (chat.busy) throw new Error('The agent is still working on the last message. Stop it, or wait for it to finish.');
    if (note) chat.meta.notes.push(note);
    chat.origin = fromDashboard ? DASHBOARD_TURN : CHAT_ORIGIN;
    setBusy(chat, true);
    add(chat, { type: 'user', id: randomUUID(), text: shown, at: now() });
    chat.turn = turn(chat, prompt)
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

  async function answerConfirm(chat: Chat, requestId: string, ok: boolean): Promise<void> {
    const item = pendingCard(chat, 'confirm', requestId);
    const action = chat.meta.pending[requestId];
    delete chat.meta.pending[requestId];
    if (!ok || !action) {
      add(chat, { ...item, state: 'cancelled', at: now() });
      chat.meta.notes.push(`The user cancelled: ${item.title}.`);
      await saveMeta(chat);
      return;
    }
    add(chat, { ...item, state: 'confirmed', at: now() });
    try {
      // The user's click: the chat's action, whoever started the turn that asked for it.
      await callAs(CHAT_ORIGIN)(action.method as Method, action.params);
      notice(chat, 'info', `Done: ${action.title}.`);
      chat.meta.notes.push(`The user confirmed, and it is done: ${action.title}.`);
    } catch (error) {
      const message = (error as Error).message;
      notice(chat, 'error', `Couldn't finish "${action.title}": ${message}`);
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

  const off = context.on((event) => {
    if (event.name === 'suggestions.changed') void suggestionCards(event.payload.suiteId).catch(() => {});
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
    async 'chat.send'({ chatId, text, about }, origin?: CallOrigin) {
      const fromDashboard = origin?.by === 'dashboard' || origin?.fromDashboard === true;
      await send(chatId, text, text, fromDashboard, about && !fromDashboard ? aboutSuggestion(about.suggestionId) : null);
      return {};
    },
    async 'chat.stop'({ chatId }) {
      await (await load(chatId)).live?.session.interrupt();
      return {};
    },
    async 'chat.answer'({ chatId, requestId, answer }) {
      const chat = await load(chatId);
      if (answer.type === 'confirm') await answerConfirm(chat, requestId, answer.ok);
      else if (answer.type === 'keyInput') await answerKey(chat, requestId, answer.saved);
      else if (answer.type === 'plan' || answer.type === 'undo' || answer.type === 'button') throw new Error('Not ready yet.');
      else {
        const live = chat.live;
        if (!live || !requestId.startsWith(`${live.prefix}:`)) throw new Error('That request is no longer open.');
        await live.session.answer(requestId.slice(live.prefix.length + 1), answer);
        add(chat, { type: 'answer', requestId, answer, at: now() });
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
    'chat.setMode'() {
      throw new Error('Not ready yet.');
    },
    'chat.setModel'() {
      throw new Error('Not ready yet.');
    },
    async 'suites.optimize'({ suiteId }) {
      await call('suites.get', { suiteId });
      await send(suiteId, OPTIMIZE_LABEL, OPTIMIZE_INSTRUCTION);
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
