import type { AgentEvent, AgentId, AllowRule, AskLevel, ChatAnswer, ChatId, ChatInfo, ChatItem, ChatSession, PermissionMode, RunInfo } from '@halfdesk/types';
import { RpcError, toolRule } from '@halfdesk/types';
import { REMEMBER } from './ask';
import { reviewChat } from './learning';
import { adjustReply, suggestionChat } from './suggestions';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: demo data for the chats (M3 task 7). A scripted agent answers by keyword:
 * "key" opens the secure key card, "undo" a confirm card (with Always allow), "plan" a plan card that ends in Done lines
 * with Undo and buttons (M9), "Run…" starts a run through the app (its live progress card), and anything else streams
 * a reply with tools, a subagent and a permission card (with Always allow). "Demo" opens a fresh chat; "Worst case" opens a
 * long saved history (which also shows resume) and answers with the worst of everything; "Empty" has no agent.
 * Each chat keeps the conversations New chat left (`chat.sessions`, `chat.switch`), seeded with a few to switch to.
 */

type Waiter = { resolve: (answer: ChatAnswer) => void; reject: (error: Error) => void };

interface Chat {
  id: ChatId;
  agentId: AgentId | null;
  mode: PermissionMode;
  items: ChatItem[];
  busy: boolean;
  stopped: boolean;
  waiters: Map<string, Waiter>;
  /** Open confirm, key and plan cards, re-sent with their outcome once answered. */
  cards: Map<string, ChatItem>;
  /** Conversations kept from before, newest first. */
  kept: Array<{ id: string; items: ChatItem[] }>;
  /** A kept conversation to open when the reply going on ends. */
  switchTo: string | null;
}

class Stopped extends Error {}

export function chatDemo(context: DemoContext): Record<string, Handler> {
  const { mode, emit, sleep } = context;
  const chats = new Map<ChatId, Chat>();
  let ids = 0;
  // Worst case: the first message doesn't go through, so the send error and the restored draft can be checked.
  let failNextSend = mode === 'worst';
  // Worst case: the first Undo and the first button fail, so their inline errors can be checked.
  let failNextUndo = mode === 'worst';
  let failNextButton = mode === 'worst';
  const nextId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(++ids).toString(36)}`;
  // M9: chats show the app's ask level (the ask demo), kept current from its events.
  let askLevel: AskLevel = mode === 'worst' ? 'nothing' : 'risky';
  context.tap((event) => {
    if (event.name === 'ask.changed') askLevel = event.payload.level;
  });

  const create = (id: ChatId, items: ChatItem[] = []): Chat => {
    const chat: Chat = {
      id,
      agentId: mode === 'empty' ? null : 'claude',
      mode: id === 'app' ? 'manual' : 'acceptEdits',
      items,
      busy: false,
      stopped: false,
      waiters: new Map(),
      cards: new Map(),
      kept: mode === 'empty' ? [] : keptSeed(mode === 'worst'),
      switchTo: null,
    };
    chats.set(id, chat);
    return chat;
  };

  // Worst case: the list fails to load once, so its error and Try again can be checked.
  let failSessions = mode === 'worst';
  /** Keeps the conversation open now (when it has anything) and opens `items` in its place. */
  const replace = (chat: Chat, items: ChatItem[]) => {
    if (chat.items.length > 0) chat.kept.unshift({ id: String(Date.now()), items: chat.items });
    chat.items = items;
    chat.cards.clear();
    emit({ name: 'chat.switched', payload: { chatId: chat.id } });
  };
  const switchSession = (chat: Chat, sessionId: string) => {
    const index = chat.kept.findIndex((session) => session.id === sessionId);
    if (index < 0) throw new Error("That conversation isn't there any more.");
    const [target] = chat.kept.splice(index, 1);
    replace(chat, target!.items);
  };
  const get = (id: ChatId) => chats.get(id) ?? create(id);

  // Worst case: the saved history holds a real demo run, started once per session (opens can overlap).
  let worstRun: Promise<string> | null = null;
  const worstRunId = async (): Promise<string> => {
    for (const suiteId of ['wrst0001', 'wrst0002', 'wrst0003', 'wrst0004', 'wrst0005']) {
      try {
        return ((await context.request('runs.start', { suiteId, inputs: {} })) as RunInfo).id;
      } catch {
        // Broken, or a run is still going: try the next one.
      }
    }
    try {
      const runs = (await context.request('runs.list', { suiteId: 'wrst0004' })) as RunInfo[];
      if (runs[0]) return runs[0].id;
    } catch {
      // No Suites demo: the run card shows its own error.
    }
    return 'wrst0run';
  };
  // M6: a suite chat opens on the chat edits waiting for review (Keep or Discard).
  const open = async (id: ChatId): Promise<Chat> => {
    // M6b: and on its suggested dashboard updates' record cards.
    const cards = [...reviewChat(id, context.fixture), ...suggestionChat(id, context.fixture)];
    if (mode !== 'worst') return chats.get(id) ?? create(id, cards);
    worstRun ??= worstRunId();
    const runId = await worstRun;
    return chats.get(id) ?? create(id, [...worstHistory(runId), ...cards]);
  };

  const info = (chat: Chat): ChatInfo => ({
    id: chat.id,
    suiteId: chat.id === 'app' ? null : chat.id,
    agentId: chat.agentId,
    mode: chat.mode,
    ask: askLevel,
    model: null,
    route: null,
    busy: chat.busy,
    items: [...chat.items],
  });

  const add = (chat: Chat, item: ChatItem) => {
    chat.items.push(item);
    emit({ name: 'chat.event', payload: { chatId: chat.id, index: chat.items.length - 1, item } });
  };
  const setBusy = (chat: Chat, busy: boolean) => {
    chat.busy = busy;
    emit({ name: 'chat.busy', payload: { chatId: chat.id, busy } });
  };

  function turn(chat: Chat, text: string) {
    chat.stopped = false;
    const pause = async (ms: number) => {
      await sleep(ms);
      if (chat.stopped) throw new Stopped();
    };
    const agent = (event: AgentEvent) => add(chat, { type: 'agent', event, at: Date.now() });
    const stream = async (value: string, size = 6, every = 28) => {
      for (let i = 0; i < value.length; i += size) {
        await pause(every);
        agent({ type: 'text', delta: value.slice(i, i + size) });
      }
    };
    const wait = (requestId: string) =>
      new Promise<ChatAnswer>((resolve, reject) => chat.waiters.set(requestId, { resolve, reject }));
    const card = (item: Extract<ChatItem, { type: 'confirm' | 'keyInput' | 'plan' }>) => {
      chat.cards.set(item.requestId, item);
      add(chat, item);
    };
    const s: Turn = { chat, agent, stream, pause, wait, card, context };

    const script =
      // M6b: Adjust in chat fills the composer with this; the agent revises the suggestion.
      /^About the suggestion “/.test(text)
        ? adjustReply
        : mode === 'worst'
        ? worstReply
        : /\bkey\b/i.test(text)
          ? keyReply
          : /\bundo\b/i.test(text)
            ? undoReply
            : /\bplan\b/i.test(text)
              ? planReply
              : /^\s*(run|start)\b/i.test(text)
                ? runReply
                : showcaseReply;
    setBusy(chat, true);
    void script(s, text)
      .catch((error: unknown) => {
        // Stopped: withdraw what's still open, the way the real service does.
        for (const requestId of chat.waiters.keys()) {
          const open = chat.cards.get(requestId);
          if (open) add(chat, { ...open, state: 'cancelled', at: Date.now() } as ChatItem);
          else agent({ type: 'requestCancelled', requestId });
        }
        chat.waiters.clear();
        if (!(error instanceof Stopped)) agent({ type: 'error', message: String(error) });
        agent({ type: 'turnEnd', status: 'interrupted', error: null });
      })
      .finally(() => {
        setBusy(chat, false);
        const queued = chat.switchTo;
        chat.switchTo = null;
        if (queued) switchSession(chat, queued);
      });
  }

  /** Undo on a Done line, or a button the agent offered: settled at once, the way the service does. */
  const answerLater = async (chat: Chat, requestId: string, answer: Extract<ChatAnswer, { type: 'undo' | 'button' }>) => {
    const item = chat.items.findLast((entry) => (entry.type === 'done' ? entry.id : entry.type === 'buttons' ? entry.requestId : null) === requestId);
    if (answer.type === 'undo') {
      if (item?.type !== 'done' || item.state === 'undone') throw new Error('That was already undone.');
      if (failNextUndo) {
        failNextUndo = false;
        throw new Error('The schedule changed since: it was edited in Schedules a moment ago. Undo it there, or try again.');
      }
      await sleep(350);
      add(chat, { ...item, state: 'undone', at: Date.now() });
      return {};
    }
    if (item?.type !== 'buttons' || item.chosen !== null) throw new Error('One of these was already chosen.');
    const button = item.buttons.find((entry) => entry.id === answer.buttonId);
    if (!button) throw new Error('That button isn’t there any more.');
    if (failNextButton) {
      failNextButton = false;
      throw new Error('Weekly newsletter has a run going. Wait for it to finish, or stop it first.');
    }
    await sleep(300);
    add(chat, { ...item, chosen: button.id, at: Date.now() });
    // A click is the user's own: it does what it says, here at once, with Undo.
    add(chat, { type: 'done', id: nextId('d'), title: `${button.label}: done`, undo: true, state: 'done', at: Date.now() });
    return {};
  };

  return {
    'chat.open': async ({ chatId }: { chatId: ChatId }) => {
      await sleep(mode === 'worst' ? 700 : 250);
      return info(await open(chatId));
    },
    'chat.send': async ({ chatId, text }: { chatId: ChatId; text: string }) => {
      await sleep(120);
      const chat = get(chatId);
      if (!chat.agentId) throw new Error('Nothing is set up to run this chat yet. Connect a model provider or sign in to an agent on the Agents page.');
      if (chat.busy) throw new Error('The agent is still answering. Stop it first, or wait for it to finish.');
      if (failNextSend) {
        failNextSend = false;
        throw new Error("Claude Code didn't start: spawn C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\.local\\bin\\claude.exe EBUSY. Try again in a moment.");
      }
      add(chat, { type: 'user', id: nextId('u'), text, at: Date.now() });
      turn(chat, text);
      return {};
    },
    'chat.stop': async ({ chatId }: { chatId: ChatId }) => {
      await sleep(200);
      const chat = get(chatId);
      chat.stopped = true;
      for (const waiter of chat.waiters.values()) waiter.reject(new Stopped());
      return {};
    },
    'chat.answer': async ({ chatId, requestId, answer }: { chatId: ChatId; requestId: string; answer: ChatAnswer }) => {
      await sleep(150);
      const chat = get(chatId);
      // M9: Done lines and buttons are answered after their turn, with no one waiting.
      if (answer.type === 'undo' || answer.type === 'button') return answerLater(chat, requestId, answer);
      const waiter = chat.waiters.get(requestId);
      if (!waiter) throw new Error('That request was already answered or withdrawn.');
      chat.waiters.delete(requestId);
      // The transcript records what the agent was told, as the real service does.
      if (answer.type === 'permission' || answer.type === 'question') add(chat, { type: 'answer', requestId, answer, at: Date.now() });
      waiter.resolve(answer);
      return {};
    },
    'chat.reset': async ({ chatId }: { chatId: ChatId }) => {
      await sleep(200);
      const chat = get(chatId);
      if (chat.busy) throw new Error('Stop the agent before starting a new chat.');
      replace(chat, []);
      return info(chat);
    },
    'chat.sessions': async ({ chatId }: { chatId: ChatId }) => {
      await sleep(mode === 'worst' ? 600 : 150);
      if (failSessions) {
        failSessions = false;
        throw new Error("The chat's conversations folder couldn't be read: EBUSY, resource busy or locked. Try again in a moment.");
      }
      const chat = get(chatId);
      return [sessionOf('current', chat.items, true), ...chat.kept.map((session) => sessionOf(session.id, session.items, false))];
    },
    'chat.switch': async ({ chatId, sessionId }: { chatId: ChatId; sessionId: string }) => {
      await sleep(150);
      const chat = get(chatId);
      if (sessionId === 'current') return { switched: true };
      if (!chat.kept.some((session) => session.id === sessionId)) throw new Error("That conversation isn't there any more.");
      if (chat.busy) {
        chat.switchTo = sessionId;
        return { switched: false };
      }
      switchSession(chat, sessionId);
      return { switched: true };
    },
  };
}

// ---- Kept conversations ---------------------------------------------------------------------------

/** A conversation as `chat.sessions` lists it, the way the service words it. */
function sessionOf(id: string, items: ChatItem[], current: boolean): ChatSession {
  const asked = items.filter((item): item is Extract<ChatItem, { type: 'user' }> => item.type === 'user');
  const first = asked[0]?.text.replace(/\s+/g, ' ').trim() ?? '';
  const title = first ? (first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first) : null;
  return { id, current, title, at: items.at(-1)?.at ?? (current ? Date.now() : Number(id)), messages: asked.length };
}

/** A short kept conversation: the user's messages, each answered. */
function keptConversation(at: number, asks: string[]): { id: string; items: ChatItem[] } {
  let t = at;
  const items = asks.flatMap((text, index): ChatItem[] => [
    { type: 'user', id: `k${at}-${index}`, text, at: (t += 4000) },
    { type: 'agent', event: { type: 'text', delta: 'Done. Anything else?' }, at: (t += 6000) },
    { type: 'agent', event: { type: 'turnEnd', status: 'completed', error: null }, at: (t += 10) },
  ]);
  return { id: String(at), items };
}

function keptSeed(worst: boolean): Array<{ id: string; items: ChatItem[] }> {
  const now = Date.now();
  if (!worst) {
    return [
      keptConversation(now - 2 * 3600_000, ['Which of my agents are ready to run suites?', 'Make my OpenAI subscription the default']),
      keptConversation(now - 26 * 3600_000, ['Run Weekly newsletter with the topic “matcha”']),
      keptConversation(now - 9 * 86400_000, ['Add my OpenAI key', 'Now check that it works', 'Thanks']),
    ];
  }
  const long =
    'Look through C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Documents\\Suites\\quarterly-content-calendar-with-a-very-long-folder-name and tell me everything that went wrong in the last twelve runs';
  return [
    keptConversation(now - 60_000, [long]),
    // Nothing from the user: only the app's own cards.
    { id: String(now - 5 * 60_000), items: [{ type: 'notice', level: 'info', text: 'A suggested update is waiting.', at: now - 5 * 60_000 }] },
    keptConversation(now - 3 * 3600_000, ['日本語のテキストで、最後の実行の結果を要約してください。それから、失敗した手順をもう一度実行してください。']),
    keptConversation(now - 30 * 3600_000, ['ok']),
    keptConversation(now - 40 * 86400_000, Array.from({ length: 128 }, (_, i) => `Message ${i + 1}`)),
    ...Array.from({ length: 30 }, (_, i) => keptConversation(now - (50 + i) * 86400_000, [`Rewrite the intro of post ${i + 1} so it reads like the brand guide asks, then publish it`])),
  ];
}

// ---- Scripts --------------------------------------------------------------------------------------

interface Turn {
  chat: Chat;
  agent: (event: AgentEvent) => void;
  stream: (text: string, size?: number, every?: number) => Promise<void>;
  pause: (ms: number) => Promise<void>;
  wait: (requestId: string) => Promise<ChatAnswer>;
  card: (item: Extract<ChatItem, { type: 'confirm' | 'keyInput' | 'plan' }>) => void;
  context: DemoContext;
}

/** M9: what "Always allow this" remembers in the app chat (a suite chat's rules are the suites demo's). */
function remember(s: Turn, rule: Omit<AllowRule, 'id' | 'at'> | null) {
  if (rule && s.chat.id === 'app') void s.context.request(REMEMBER, rule).catch(() => {});
}

type Script = (s: Turn, text: string) => Promise<void>;

const tool = (
  id: string,
  name: string,
  title: string,
  status: 'running' | 'done' | 'failed' | 'declined',
  kind: Extract<AgentEvent, { type: 'tool' }>['kind'] = 'other',
  subagent?: string,
): AgentEvent => ({ type: 'tool', id, name, kind, title, status, ...(subagent ? { subagent } : {}) });

const bridge = (method: string) => `mcp__halfdesk__${method.replace('.', '_')}`;

const finish = (s: Turn, cost: number) => {
  s.agent({ type: 'usage', inputTokens: 18_420, outputTokens: 612, costUsd: cost });
  s.agent({ type: 'turnEnd', status: 'completed', error: null });
};

/** A reply with a little of everything: thinking, an app action, a subagent with its own tools, a permission card. */
const showcaseReply: Script = async (s) => {
  const { agent, stream, pause, wait } = s;
  await pause(400);
  agent({ type: 'started', sessionId: 'c0ffee12', model: 'claude-haiku-4-5' });
  agent({
    type: 'thinking',
    delta:
      'They want to know which agents can run suites. I can list the agents through the app, then have a subagent check each sign-in in parallel.',
  });
  await stream('Let me check your agents.');
  agent(tool('t1', bridge('agents.list'), 'agents_list', 'running'));
  await pause(500);
  agent(tool('t1', bridge('agents.list'), 'agents_list', 'done'));
  agent(tool('task1', 'Task', 'Check the sign-in of each agent', 'running'));
  await pause(300);
  agent(tool('s1', 'Bash', 'claude --version', 'running', 'execute', 'sub-7f3a'));
  await pause(450);
  agent(tool('s1', 'Bash', 'claude --version', 'done', 'execute', 'sub-7f3a'));
  agent(tool('s2', 'Bash', 'codex login status', 'running', 'execute', 'sub-7f3a'));
  await pause(500);
  agent(tool('s2', 'Bash', 'codex login status', 'done', 'execute', 'sub-7f3a'));
  agent(tool('s3', 'Bash', 'opencode auth list', 'running', 'execute', 'sub-7f3a'));
  await pause(300);
  agent({
    type: 'permission',
    requestId: 'p1',
    toolName: 'Bash',
    kind: 'execute',
    title: 'opencode auth list',
    detail: 'opencode auth list',
    paths: [],
    subagent: 'sub-7f3a',
  });
  const answer = await wait('p1');
  const allowed = answer.type === 'permission' && answer.decision === 'allow';
  if (allowed && answer.always) remember(s, toolRule('Bash', 'opencode auth list'));
  await pause(400);
  agent(tool('s3', 'Bash', 'opencode auth list', allowed ? 'done' : 'declined', 'execute', 'sub-7f3a'));
  agent(tool('s4', 'Read', 'C:\\Users\\you\\AppData\\Roaming\\Halfdesk\\agents.json', 'running', 'read', 'sub-7f3a'));
  await pause(300);
  agent(tool('s4', 'Read', 'C:\\Users\\you\\AppData\\Roaming\\Halfdesk\\agents.json', 'done', 'read', 'sub-7f3a'));
  agent(tool('task1', 'Task', 'Check the sign-in of each agent', 'done'));
  await pause(200);
  await stream(
    [
      '\n\nThree of your four agents can run suites:',
      '',
      '| Agent | Version | Signed in | Runs suites |',
      '| --- | --- | --- | --- |',
      '| Claude subscription | Claude Code 2.1 | claude.ai (Max), your default | Yes |',
      allowed ? '| Model providers | Ollama, OpenRouter | 9 models | Yes |' : '| Model providers | Not checked | Not checked | Probably |',
      '| OpenAI subscription | Codex 0.160 | Signed out | Yes, on `OPENAI_API_KEY` |',
      '| Google AI subscription | — | Not installed | No |',
      '',
      '**Google AI subscription** needs Antigravity, which isn’t installed. Once it is, check it from the terminal:',
      '',
      '```powershell',
      'agy --version',
      'agy auth status',
      '```',
      '',
      'Then open **Agents** and choose *Check again*.',
    ].join('\n'),
  );
  finish(s, 0.0123);
};

/** Starts a run through the app's own API, the way the chat agent does through the bridge. */
const runReply: Script = async (s, text) => {
  const { chat, agent, stream, pause, context } = s;
  await pause(350);
  agent({ type: 'started', sessionId: 'c0ffee12', model: 'claude-haiku-4-5' });
  const topic = /[“"]([^”"]+)[”"]/.exec(text)?.[1] ?? 'green tea';
  await stream(`I’ll start a run with the topic “${topic}”.`);

  let suiteId: string | null = chat.id === 'app' ? null : chat.id;
  if (!suiteId) {
    agent(tool('r1', bridge('suites.list'), 'suites_list', 'running'));
    await pause(300);
    try {
      const list = (await context.request('suites.list', {})) as Array<{ id: string }>;
      suiteId = list[0]?.id ?? null;
    } catch {
      suiteId = 'sample01';
    }
    agent(tool('r1', bridge('suites.list'), 'suites_list', 'done'));
  }

  agent(tool('r2', bridge('runs.start'), 'runs_start', 'running'));
  await pause(500);
  if (!suiteId) {
    agent(tool('r2', bridge('runs.start'), 'runs_start', 'failed'));
    await stream('\n\nThere are no suites yet. Add one from a folder on the AI Suites page, then ask me again.');
    finish(s, 0.0031);
    return;
  }
  let run: Pick<RunInfo, 'id' | 'number'>;
  try {
    run = (await context.request('runs.start', { suiteId, inputs: { topic } })) as RunInfo;
  } catch (error) {
    // The Suites demo may not have runs yet: show the card anyway, with a made-up run.
    if (!(error instanceof RpcError && error.code === 'unknown_method')) {
      agent(tool('r2', bridge('runs.start'), 'runs_start', 'failed'));
      await stream(`\n\nI couldn’t start it: ${error instanceof Error ? error.message : String(error)}`);
      finish(s, 0.0031);
      return;
    }
    run = { id: 'demo0003', number: 3 };
  }
  agent(tool('r2', bridge('runs.start'), 'runs_start', 'done'));
  addItem(s, { type: 'run', runId: run.id, at: Date.now() });
  await pause(200);
  await stream(`\n\nStarted run ${run.number}. It will stop before **Publish** and wait for your approval, with its price.`);
  finish(s, 0.0042);
};

/** A deleting action: the bridge holds the call until the user clicks the confirm card. */
const undoReply: Script = async (s) => {
  const { chat, agent, stream, pause, wait, card, context } = s;
  await pause(350);
  agent({ type: 'started', sessionId: 'c0ffee12', model: 'claude-haiku-4-5' });
  await stream('I’ll undo run 2. That reverts what it changed in the suite’s folder.');
  agent(tool('u1', bridge('runs.undo'), 'runs_undo', 'running'));
  await pause(300);
  const requestId = 'confirm-undo';
  card({
    type: 'confirm',
    requestId,
    title: 'Undo run 2 of Sample suite?',
    detail: 'Reverts the 3 files run 2 changed. Later edits stay, and you can undo the undo from history.',
    state: 'pending',
    // M9: this kind of action can be allowed from now on.
    always: true,
    at: Date.now(),
  });
  const answer = await wait(requestId);
  const ok = answer.type === 'confirm' && answer.ok;
  const always = ok && answer.type === 'confirm' && answer.always === true;
  if (always) remember(s, { kind: 'action', name: 'runs.undo', prefix: null, label: 'Undo a run' });
  addItem(s, { type: 'confirm', requestId, title: 'Undo run 2 of Sample suite?', detail: null, state: ok ? 'confirmed' : 'cancelled', always, at: Date.now() });
  s.chat.cards.delete(requestId);
  if (ok && chat.id !== 'app') await context.request('runs.undo', { suiteId: chat.id }).catch(() => {});
  await pause(400);
  agent(tool('u1', bridge('runs.undo'), 'runs_undo', ok ? 'done' : 'declined'));
  await stream(ok ? '\n\nDone. Run 2 is undone: `out/ideas.md` and `out/draft.md` are back to how they were.' : '\n\nOkay, I left run 2 as it is.');
  finish(s, 0.0028);
};

/**
 * M9: several things that would each ask, on one plan card. Approve all does them in order, each a Done line (with Undo
 * where it can be undone), and the answer ends with buttons for what's next.
 */
const planReply: Script = async (s) => {
  const { agent, stream, pause, wait, card } = s;
  await pause(350);
  agent({ type: 'started', sessionId: 'c0ffee12', model: 'claude-haiku-4-5' });
  await stream('Each of these would ask you on its own, so here they are on one card.');
  agent(tool('pl1', bridge('plan.propose'), 'plan_propose', 'running'));
  await pause(300);
  const requestId = 'plan-newsletter';
  const plan = {
    type: 'plan' as const,
    requestId,
    title: 'Send this week’s newsletter',
    steps: [
      { title: 'Add the Mailchimp MCP server', detail: 'Runs npx -y @mailchimp/mcp-server on this computer.' },
      { title: 'Delete the 3 old drafts in Newsletters', detail: 'The drafts from 12, 19 and 26 November.' },
      { title: 'Send issue 48 to 1,240 subscribers', detail: 'Through Mailchimp, from hello@yourshop.com.' },
    ],
    state: 'pending' as const,
    at: Date.now(),
  };
  card(plan);
  const answer = await wait(requestId);
  const ok = answer.type === 'plan' && answer.ok;
  addItem(s, { ...plan, state: ok ? 'approved' : 'cancelled', at: Date.now() });
  s.chat.cards.delete(requestId);
  agent(tool('pl1', bridge('plan.propose'), 'plan_propose', ok ? 'done' : 'declined'));
  if (!ok) {
    await stream('\n\nOkay, I left everything as it was.');
    finish(s, 0.0021);
    return;
  }
  const done: Array<{ title: string; undo: boolean }> = [
    { title: 'Added the Mailchimp MCP server', undo: true },
    { title: 'Deleted 3 old drafts in Newsletters', undo: true },
    { title: 'Sent issue 48 to 1,240 subscribers', undo: false },
  ];
  for (const [index, line] of done.entries()) {
    await pause(450);
    addItem(s, { type: 'done', id: `${requestId}-${index}`, title: line.title, undo: line.undo, state: 'done', at: Date.now() });
  }
  await pause(200);
  await stream('\n\nAll three are done. Issue 48 is out; a sent email can’t be taken back, the rest can be undone.');
  addItem(s, {
    type: 'buttons',
    requestId: `${requestId}-next`,
    buttons: [
      { id: 'schedule', label: 'Schedule it every Monday' },
      { id: 'report', label: 'Show the open rates tomorrow' },
      { id: 'dashboard', label: 'Add it to the dashboard' },
    ],
    chosen: null,
    at: Date.now(),
  });
  finish(s, 0.0064);
};

/** The secure key card: the user types the value into the card, which stores it itself. */
const keyReply: Script = async (s) => {
  const { agent, stream, pause, wait, card } = s;
  await pause(350);
  agent({ type: 'started', sessionId: 'c0ffee12', model: 'claude-haiku-4-5' });
  await stream('I’ll open a secure field for it. The value goes straight to your system keychain, so I never see it.');
  agent(tool('k1', bridge('keys.set'), 'keys_set', 'running'));
  await pause(300);
  const requestId = 'key-openai';
  card({ type: 'keyInput', requestId, name: 'OPENAI_API_KEY', label: 'OpenAI', state: 'pending', at: Date.now() });
  const answer = await wait(requestId);
  const saved = answer.type === 'keyInput' && answer.saved;
  addItem(s, { type: 'keyInput', requestId, name: 'OPENAI_API_KEY', label: 'OpenAI', state: saved ? 'saved' : 'cancelled', at: Date.now() });
  s.chat.cards.delete(requestId);
  await pause(300);
  agent(tool('k1', bridge('keys.set'), 'keys_set', saved ? 'done' : 'declined'));
  await stream(saved ? '\n\nSaved. Your OpenAI subscription and the OpenAI provider can use `OPENAI_API_KEY` now.' : '\n\nNo problem, nothing was saved.');
  finish(s, 0.0019);
};

function addItem(s: Turn, item: ChatItem) {
  s.chat.items.push(item);
  s.context.emit({ name: 'chat.event', payload: { chatId: s.chat.id, index: s.chat.items.length - 1, item } });
}

// ---- Worst case -----------------------------------------------------------------------------------

const longPath =
  'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Documents\\Halfdesk\\Quarterly board reporting — FINAL (revised) v12\\very-long-folder-name-without-any-spaces-that-keeps-going-and-going-and-going\\out\\summary.md';

const hugeCode = Array.from(
  { length: 220 },
  (_, i) =>
    `  ${i % 7 === 0 ? '// ' : ''}const step${i} = await runStep({ agent: 'draft-${i}', inputs: { topic: 'Benachrichtigungseinstellungen und Datenschutzerklärung', index: ${i} }, timeoutMs: ${i * 1000} });`,
).join('\n');

const worstMarkdown = [
  '# Report on the quarterly board suite and every one of its steps, with a heading long enough to wrap twice',
  '',
  `I read \`${longPath}\` and found 14 problems. Here is the full list, with the evidence for each one and what I suggest:`,
  '',
  '1. **The draft step** keeps timing out after 600 seconds because the model is overloaded.',
  '   - It retried 3 times.',
  '   - Each retry started from scratch, so nothing was saved between them, which also means the costs added up: $0.42, $0.39 and $0.47.',
  '2. The publish gate had no price declared, so the estimate says “No price declared”.',
  '3. A very long unbroken token: https://example.com/a/really/long/url/that/should/wrap/somewhere/instead/of/pushing/the/layout/out/of/the/column?with=query&and=more&parameters=1234567890abcdef',
  '',
  '> Quoted from the step’s own output: “I couldn’t find the file, so I wrote a new one.”',
  '',
  '| Run | Step | Agent and model | Started | Duration | Cost | Result | Output file |',
  '| ---: | --- | --- | --- | ---: | ---: | --- | --- |',
  ...Array.from(
    { length: 12 },
    (_, i) =>
      `| ${i + 1} | ${i % 4 === 0 ? 'Reconcile the figures from all 14 finance exports' : 'draft'} | Hermes 4 405B Instruct, free, on OpenRouter | 2026-11-${String(10 + i).padStart(2, '0')} 07:30 | ${i * 7 + 3}m | $${(i * 0.37).toFixed(2)} | ${i % 3 === 0 ? '~~Timed out~~ Retried' : 'Done'} | out/run-${i + 1}/summary-for-the-board-${i + 1}.md |`,
  ),
  '',
  '- [x] Read every run’s outputs',
  '- [ ] Fix the inputs (needs your approval)',
  '- [ ] Re-run step 3 on a model that isn’t overloaded',
  '',
  '![A chart the agent tried to embed from the web](https://example.com/chart.png)',
  '',
  '```typescript',
  'export async function runEverything() {',
  hugeCode,
  '}',
  '```',
  '',
  '`' + 'x'.repeat(400) + '`',
  '',
  '---',
  '',
  'Ελληνικά, 日本語のテキスト, العربية, and עברית all appear in the outputs; the right-to-left lines should still read correctly.',
].join('\n');

/** Long, short and non-Latin plan steps (M9). */
const planTitles = [
  'Collect every figure from the 14 finance exports and reconcile them against the board pack, cell by cell',
  'Translate',
  'Übersetzung ins Deutsche mit Fachbegriffen aus dem Glossar',
  '日本語への翻訳とレビュー',
  'Send to 18,000 investors',
];

function worstHistory(runId: string): ChatItem[] {
  const start = Date.now() - 3 * 3600_000;
  let t = start;
  const at = () => (t += 1500);
  const agent = (event: AgentEvent): ChatItem => ({ type: 'agent', event, at: at() });
  const subagentTools = (sub: string, count: number, failAt = -1): ChatItem[] =>
    Array.from({ length: count }, (_, i) =>
      agent(
        tool(
          `${sub}-t${i}`,
          i % 3 === 0 ? 'Read' : i % 3 === 1 ? 'Grep' : 'Bash',
          i % 3 === 0 ? `${longPath}\\part-${i}.md` : i % 3 === 1 ? `TODO|FIXME|HACK in **/*.{ts,tsx,md,yaml} (${i})` : `pnpm --filter @halfdesk/desktop exec vitest run --reporter=verbose step-${i}`,
          i === failAt ? 'failed' : 'done',
          i % 3 === 0 ? 'read' : i % 3 === 1 ? 'search' : 'execute',
          sub,
        ),
      ),
    );

  return [
    {
      type: 'user',
      id: 'w-u1',
      text: `Look through ${longPath} and every step's output, tell me everything that went wrong in the last 12 runs, and fix what you can without asking me. ${'Also check the inputs. '.repeat(40)}`,
      at: at(),
    },
    agent({ type: 'started', sessionId: '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f', model: 'openrouter/nousresearch/nousresearch-hermes-4-405b-instruct:free' }),
    agent({ type: 'thinking', delta: 'Considering which runs to read first and whether the folder is writable. '.repeat(30) }),
    agent({ type: 'text', delta: 'Reading the runs first.' }),
    agent(tool('w-t1', bridge('runs.list'), 'runs_list', 'done')),
    agent(tool('w-t2', 'mcp__northwind_warehouse__query_reporting_warehouse_with_row_level_security_and_audit', 'mcp__northwind_warehouse__query_reporting_warehouse_with_row_level_security_and_audit', 'failed')),
    agent(tool('w-t3', 'Bash', 'Remove-Item -Recurse -Force "C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Documents\\Halfdesk\\Quarterly board reporting — FINAL (revised) v12\\out"', 'declined', 'execute')),
    ...Array.from({ length: 6 }, (_, i) => agent(tool(`w-task${i}`, 'Task', i === 0 ? `Review the outputs of runs 1 to 12 for every step and write a summary with evidence, for the board ${'and the auditors '.repeat(4)}` : `Check step ${i + 1}`, i === 3 ? 'failed' : 'done'))),
    ...subagentTools('w-sub0', 40, 17),
    ...subagentTools('w-sub1', 3),
    ...subagentTools('w-sub2', 1),
    ...subagentTools('w-sub3', 5, 4),
    ...subagentTools('w-sub4', 2),
    ...subagentTools('w-sub5', 12),
    agent({ type: 'permission', requestId: 'w-p1', toolName: 'Bash', kind: 'execute', title: 'Run a PowerShell command that rewrites every output file', detail: 'Get-ChildItem -Recurse out | ForEach-Object { Set-Content $_.FullName -Value "" }', paths: [] }),
    agent(tool('w-t4', 'Bash', 'Run a PowerShell command that rewrites every output file', 'declined', 'execute')),
    agent({
      type: 'question',
      requestId: 'w-q1',
      questions: [{ question: 'Should I keep the old outputs?', header: null, multiSelect: false, options: [{ label: 'Keep', description: null }, { label: 'Delete', description: null }] }],
    }),
    agent({ type: 'text', delta: `\n\n${worstMarkdown}` }),
    agent({ type: 'error', message: 'The tool process exited with code 1: Set-Content : Access to the path is denied. At line:1 char:44 + ... | ForEach-Object { Set-Content $_.FullName -Value "" } + CategoryInfo : PermissionDenied' }),
    agent({ type: 'usage', inputTokens: 1_284_331, outputTokens: 96_002, costUsd: 12345.678 }),
    agent({
      type: 'turnEnd',
      status: 'failed',
      error:
        'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_011CUqA9f8e7d6c5b4a4c3d8e2f1a0b9c8d7e6f"} The model is overloaded. Try again in a few minutes, or pick another model for the fast tier.',
    }),
    { type: 'user', id: 'w-u2', text: 'Undo the last run, add my OpenAI key, and run it again', at: at() },
    agent({ type: 'text', delta: 'Undoing first.' }),
    { type: 'confirm', requestId: 'w-c1', title: `Undo run 12 of ${'Quarterly board reporting — FINAL (revised) v12 '.repeat(2)}?`, detail: null, state: 'cancelled', at: at() },
    { type: 'keyInput', requestId: 'w-k1', name: 'OPENAI_API_KEY_FOR_THE_QUARTERLY_BOARD_REPORTING_SUITE', label: null, state: 'saved', at: at() },
    { type: 'run', runId, at: at() },
    // M9: a plan approved, Done lines (one undone, one still undoable), buttons with one chosen, an Always allowed card.
    {
      type: 'plan',
      requestId: 'w-plan1',
      title: `Reconcile, translate and send the ${'Quarterly board reporting — FINAL (revised) v12 '.repeat(2)}`,
      steps: Array.from({ length: 11 }, (_, i) => ({ title: planTitles[i % planTitles.length]!, detail: i % 3 === 0 ? null : `${longPath} (${i + 1})` })),
      state: 'approved',
      at: at(),
    },
    { type: 'done', id: 'w-d1', title: `Deleted 14 working copies from ${longPath}`, undo: true, state: 'undone', at: at() },
    { type: 'done', id: 'w-d2', title: 'Switched on the Monday 07:30 schedule', undo: true, state: 'done', at: at() },
    { type: 'done', id: 'w-d3', title: 'Sent', undo: false, state: 'done', at: at() },
    {
      type: 'buttons',
      requestId: 'w-b1',
      buttons: [
        { id: 'b1', label: 'Run it again on a model that isn’t overloaded' },
        { id: 'b2', label: 'Schedule it' },
        { id: 'b3', label: '日本語のレポートも作成する' },
        { id: 'b4', label: 'Add the reconciliation to the dashboard' },
      ],
      chosen: 'b2',
      at: at(),
    },
    { type: 'buttons', requestId: 'w-b2', buttons: [{ id: 'c1', label: 'Try again' }, { id: 'c2', label: 'Open Environment' }], chosen: null, at: at() },
    {
      type: 'confirm',
      requestId: 'w-c2',
      title: 'Remove the OPENAI_API_KEY_FOR_THE_QUARTERLY_BOARD_REPORTING_SUITE key from your keychain?',
      detail: null,
      state: 'confirmed',
      always: true,
      at: at(),
    },
    { type: 'notice', level: 'info', text: 'The chat’s agent was closed after 10 idle minutes. Your next message resumes it.' },
    agent({ type: 'turnEnd', status: 'completed', error: null }),
    agent({ type: 'exit', code: 0 }),
    { type: 'user', id: 'w-u3', text: '?', at: at() },
    { type: 'notice', level: 'error', text: `The agent couldn't start: spawn C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\.local\\bin\\claude.exe ENOENT. Check Claude subscription on the Agents page.`, at: at() },
  ].map((item) => ({ at: at(), ...item }) as ChatItem);
}

let worstIds = 0;
const nextWorst = () => `xw${Date.now().toString(36)}${(++worstIds).toString(36)}`;

/** In the worst case, every reply is the worst of everything: fast huge streams, many subagents, a failed turn. */
const worstReply: Script = async (s) => {
  const { agent, stream, pause, wait } = s;
  await pause(200);
  agent({ type: 'started', sessionId: '9f8e7d6c', model: 'openrouter/nousresearch/nousresearch-hermes-4-405b-instruct:free' });
  agent({ type: 'thinking', delta: 'Considering everything at once. '.repeat(60) });
  for (let i = 0; i < 4; i++) agent(tool(`x-task${i}`, 'Task', `Parallel check ${i + 1} of the very long folder ${longPath}`, 'running'));
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < 4; i++) {
      agent(tool(`x-${i}-${round}`, 'Grep', `pattern-${round} in ${longPath}`, 'running', 'search', `x-sub${i}`));
    }
    await pause(120);
    for (let i = 0; i < 4; i++) {
      agent(tool(`x-${i}-${round}`, 'Grep', `pattern-${round} in ${longPath}`, round === 3 && i === 2 ? 'failed' : 'done', 'search', `x-sub${i}`));
    }
  }
  agent({
    type: 'permission',
    requestId: 'x-p1',
    toolName: 'Bash',
    kind: 'execute',
    title: 'Run a PowerShell command that writes the file and then lists the whole folder, recursively, with sizes',
    detail: `Set-Content -Path "${longPath}" -Value "ok"; Get-ChildItem -Recurse -Force "${longPath}" | Format-Table -AutoSize\n<script>alert(1)</script> &amp; **not bold**`,
    paths: Array.from({ length: 9 }, (_, i) => `${longPath}\\file-${i}.txt`),
    subagent: 'x-sub1',
  });
  await wait('x-p1');
  // M9: a long plan; after Approve all, a Done line and buttons whose first Undo and click fail (worst case).
  const plan = {
    type: 'plan' as const,
    requestId: 'x-plan',
    title: `Fix everything in ${longPath}`,
    steps: Array.from({ length: 14 }, (_, i) => ({ title: planTitles[i % planTitles.length]!, detail: i % 2 ? `${longPath}\\step-${i + 1}` : null })),
    state: 'pending' as const,
    at: Date.now(),
  };
  s.card(plan);
  const planAnswer = await wait('x-plan');
  const approved = planAnswer.type === 'plan' && planAnswer.ok;
  addItem(s, { ...plan, state: approved ? 'approved' : 'cancelled', at: Date.now() });
  s.chat.cards.delete('x-plan');
  if (approved) {
    addItem(s, { type: 'done', id: nextWorst(), title: `Reconciled 14 exports into ${longPath}`, undo: true, state: 'done', at: Date.now() });
    addItem(s, {
      type: 'buttons',
      requestId: nextWorst(),
      buttons: [
        { id: 'w1', label: 'Send the investor letter to all 18,000 recipients in 41 countries now' },
        { id: 'w2', label: 'OK' },
      ],
      chosen: null,
      at: Date.now(),
    });
  }
  for (let i = 0; i < 4; i++) agent(tool(`x-task${i}`, 'Task', `Parallel check ${i + 1} of the very long folder ${longPath}`, i === 2 ? 'failed' : 'done'));
  await stream(`\n\n${worstMarkdown}`, 400, 16);
  agent({ type: 'error', message: 'The tool process exited with code 1: Set-Content : Access to the path is denied.' });
  agent({ type: 'usage', inputTokens: 1_284_331, outputTokens: 96_002, costUsd: 12345.678 });
  agent({ type: 'turnEnd', status: 'failed', error: 'API Error: 529 Overloaded. Try again in a few minutes, or pick another model for the fast tier.' });
};
