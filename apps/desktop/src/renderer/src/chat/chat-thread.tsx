import { ContinueSetup, hasSetupLeft } from '@/setup/continue-setup';
import { useSetupState } from '@/setup/setup-state';
import {
  AssistantRuntimeProvider,
  AuiIf,
  MessageNotSentError,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import { AGENT_NAMES, type AgentInfo, type ChatFile, type ChatId, type ChatItem, type ChatRef, type ChatState } from '@halfdesk/types';
import { ArrowDown, Info, RotateCw, TriangleAlert } from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent as KeyEvent, type ReactNode } from 'react';
import { Button } from '@halfdesk/ui';
import { EmptyState } from '@halfdesk/ui';
import { Notice } from '@halfdesk/ui';
import { pages } from '@/components/sidebar';
import { ServiceDown } from '@/components/ui/service-down';
import { LoadingButton, Spinner } from '@halfdesk/ui';
import { platform } from '@/lib/api';
import { call, errorMessage, listen, useServiceRunning } from '@/lib/data';
import { cn } from '@halfdesk/ui';
import { ChatEmpty } from './chat-empty';
import { ChatActionsContext, type Answer, type ChatActions } from './chat-context';
import {
  applyItem,
  conversationTitle,
  fold,
  hasRecordedAnswers,
  inferPermission,
  sameConversation,
  waitsForUser,
  withBusy,
  type ChatMessage,
} from './chat-log';
import { DataPart, Thinking, type PartData } from './chat-parts';
import { FileChip, RefChip, refKey } from './composer-chips';
import { Composer, type OutgoingMessage } from './composer';
import { aboutFor, ComposerPrefill, forgetAbout } from './composer-prefill';
import { ChatHeader, type Pending } from './conversations';
import { MarkdownText } from './markdown';

/**
 * One chat: a suite's, or the app chat. Its transcript comes from the orchestrator (`chat.open`, then
 * `chat.event` and `chat.busy`); assistant-ui's external-store runtime renders it and drives the composer.
 * A chat holds one conversation at a time; the header switches to kept ones and starts new ones.
 * `autoFocus` false: the message box doesn't take focus when the chat first opens (a suite's page, where the page's
 * single-key shortcuts come first). A conversation opened from the chat itself (New chat, Ctrl+N, a switch) still does.
 */
export function ChatThread({ chatId, autoFocus = true }: { chatId: ChatId; autoFocus?: boolean }) {
  return <Chat key={chatId} chatId={chatId} autoFocus={autoFocus} />;
}

/** `generation` grows whenever another conversation opens, which remounts the runtime on a clean thread. */
type Loaded = { info: ChatState; log: ChatMessage[]; openedAt: number; generation: number };

/** A line above the composer: why something failed, or a neutral note. */
type Note = { tone: 'failed' | 'neutral'; text: string };

const agentsShortcut = `${platform === 'darwin' ? '⌘' : 'Ctrl+'}${pages.findIndex((page) => page.id === 'agents') + 1}`;

function Chat({ chatId, autoFocus }: { chatId: ChatId; autoFocus: boolean }) {
  const service = useServiceRunning();
  const [chat, setChat] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(() => new Map());
  const [note, setNote] = useState<Note | null>(null);
  const [stopping, setStopping] = useState(false);
  // Grows when the chat holds another conversation (a switch or a new chat, from here or elsewhere): open it again.
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState<Pending>(null);
  const agents = useAgents(service.running);
  // The index the next new item will have in the transcript. Events at a lower index are already in it.
  const nextIndex = useRef(0);

  // Subscribe first, then open: events that arrive before the transcript are kept, and applied after it when they're
  // newer than it (by index).
  useEffect(() => {
    if (!service.running) return;
    let opened = false;
    let cancelled = false;
    const early: Array<{ index: number; item: ChatItem }> = [];
    const stop = listen((event) => {
      if (event.name === 'chat.event' && event.payload.chatId === chatId) {
        const { index, item } = event.payload;
        if (!opened) early.push({ index, item });
        else if (index >= nextIndex.current) {
          nextIndex.current = index + 1;
          setChat((current) => current && { ...current, log: applyItem(current.log, item) });
        }
      }
      if (event.name === 'chat.busy' && event.payload.chatId === chatId && opened) {
        setBusy(event.payload.busy);
        if (!event.payload.busy) setStopping(false);
      }
      if (event.name === 'chat.switched' && event.payload.chatId === chatId) setReload((value) => value + 1);
      // M9: the mode, model or ask level changed (here, by a command, the chat's agent or a suite's settings).
      if (event.name === 'chat.state' && event.payload.id === chatId) {
        const info = event.payload;
        setChat((current) => current && { ...current, info });
      }
    });
    call('chat.open', { chatId }).then(
      ({ items, ...info }) => {
        if (cancelled) return;
        opened = true;
        const newer = early.filter((event) => event.index >= items.length).sort((a, b) => a.index - b.index);
        nextIndex.current = (newer.at(-1)?.index ?? items.length - 1) + 1;
        const log = fold([...items, ...newer.map((event) => event.item)]);
        setLoadError(null);
        setBusy(info.busy);
        setPending(null);
        // Opening the same conversation again (a reconnect, or a switch reported twice) keeps the runtime and the draft.
        setChat((current) => ({
          info,
          log,
          openedAt: Date.now(),
          generation: current && sameConversation(current.log, log) ? current.generation : (current?.generation ?? 0) + 1,
        }));
      },
      (error: unknown) => {
        if (cancelled) return;
        setPending(null);
        // A transcript that can't be opened again isn't the one the chat holds any more: show why, with Try again.
        setChat(null);
        setLoadError(errorMessage(error));
      },
    );
    return () => {
      cancelled = true;
      stop();
    };
  }, [chatId, service.running, attempt, reload]);

  // Another conversation: answers and notes about the last one go.
  const generation = chat?.generation;
  useEffect(() => {
    setAnswers(new Map());
    setNote(null);
  }, [generation]);

  const log = chat?.log;
  const recordsAnswers = useMemo(() => (log ? hasRecordedAnswers(log) : false), [log]);

  const mark = useCallback((requestId: string, answer: Answer | null) => {
    setAnswers((current) => {
      const next = new Map(current);
      if (answer) next.set(requestId, answer);
      else next.delete(requestId);
      return next;
    });
  }, []);

  const actions = useMemo<Omit<ChatActions, 'agentName' | 'openedAt' | 'answers' | 'recordsAnswers'>>(
    () => ({
      chatId,
      answerPermission: (requestId, decision, note, always) => {
        const sending = decision === 'allow' ? 'allowing' : 'denying';
        mark(requestId, { type: 'permission', state: sending, error: null });
        call('chat.answer', {
          chatId,
          requestId,
          answer: { type: 'permission', decision, ...(note ? { message: note } : {}), ...(always && decision === 'allow' ? { always: true } : {}) },
        }).then(
          () => mark(requestId, { type: 'permission', state: decision === 'allow' ? 'allowed' : 'denied', note }),
          (error: unknown) => mark(requestId, { type: 'permission', state: 'pending', error: errorMessage(error) }),
        );
      },
      answerQuestion: (requestId, values) => {
        mark(requestId, { type: 'question', state: 'sending', error: null });
        call('chat.answer', { chatId, requestId, answer: { type: 'question', answers: values } }).then(
          () => mark(requestId, { type: 'question', state: 'answered', answers: values }),
          (error: unknown) => mark(requestId, { type: 'question', state: 'pending', error: errorMessage(error) }),
        );
      },
      answerConfirm: (requestId, ok, always, mode) => {
        // The card stays busy until the service sends its new state.
        mark(requestId, { type: 'confirm', sending: ok ? 'confirm' : 'cancel', error: null });
        call('chat.answer', { chatId, requestId, answer: { type: 'confirm', ok, ...(always && ok ? { always: true } : {}), ...(mode && ok ? { mode } : {}) } }).catch((error: unknown) =>
          mark(requestId, { type: 'confirm', sending: null, error: errorMessage(error) }),
        );
      },
      // M9: these cards also stay busy until the service sends their new state.
      answerPlan: (requestId, ok) => {
        mark(requestId, { type: 'plan', sending: ok ? 'approve' : 'cancel', error: null });
        call('chat.answer', { chatId, requestId, answer: { type: 'plan', ok } }).catch((error: unknown) =>
          mark(requestId, { type: 'plan', sending: null, error: errorMessage(error) }),
        );
      },
      undo: (requestId) => {
        mark(requestId, { type: 'undo', sending: true, error: null });
        call('chat.answer', { chatId, requestId, answer: { type: 'undo' } }).then(
          () => mark(requestId, null),
          (error: unknown) => mark(requestId, { type: 'undo', sending: false, error: errorMessage(error) }),
        );
      },
      pressButton: (requestId, buttonId) => {
        mark(requestId, { type: 'button', sending: buttonId, error: null });
        call('chat.answer', { chatId, requestId, answer: { type: 'button', buttonId } }).then(
          () => mark(requestId, null),
          (error: unknown) => mark(requestId, { type: 'button', sending: null, error: errorMessage(error) }),
        );
      },
    }),
    [chatId, mark],
  );

  const stop = useCallback(async () => {
    setStopping(true);
    try {
      await call('chat.stop', { chatId });
    } catch (error) {
      setStopping(false);
      setNote({ tone: 'failed', text: `Couldn't stop the agent: ${errorMessage(error)}` });
    }
  }, [chatId]);

  const send = useCallback(
    async ({ text, refs, attachments }: OutgoingMessage) => {
      setNote(null);
      // M6b: a message Adjust in chat started says which suggestion it's about.
      const about = aboutFor(chatId, text);
      await call('chat.send', {
        chatId,
        text,
        ...(about ? { about } : {}),
        ...(refs.length ? { refs } : {}),
        ...(attachments.length ? { attachments } : {}),
      });
      forgetAbout(chatId);
    },
    [chatId],
  );
  const onSendError = useCallback((text: string) => setNote({ tone: 'failed', text }), []);
  const updateInfo = useCallback((update: (info: ChatState) => ChatState) => setChat((current) => current && { ...current, info: update(current.info) }), []);

  // The new conversation (or the kept one) opens through `chat.open` like any other, once the call is done; the
  // `chat.switched` event that comes with it asks for the same, and only the first changes anything.
  const reset = useCallback(async () => {
    setPending('reset');
    setNote(null);
    try {
      await call('chat.reset', { chatId });
      setReload((value) => value + 1);
    } catch (error) {
      setPending(null);
      setNote({ tone: 'failed', text: `Couldn't start a new chat: ${errorMessage(error)}` });
    }
  }, [chatId]);

  const switchTo = useCallback(
    async (sessionId: string) => {
      setPending('switch');
      setNote(null);
      try {
        const { switched } = await call('chat.switch', { chatId, sessionId });
        if (switched) {
          setReload((value) => value + 1);
        } else {
          // The agent started a reply in the meantime: the switch happens when it ends (`chat.switched`).
          setPending(null);
          setNote({ tone: 'neutral', text: 'That conversation opens when the reply ends.' });
        }
      } catch (error) {
        setPending(null);
        setNote({ tone: 'failed', text: `Couldn't open that conversation: ${errorMessage(error)}` });
      }
    },
    [chatId],
  );

  const ready = chat !== null && service.running;
  const canReset = ready && !busy && pending === null && (chat?.log.length ?? 0) > 0;

  // Ctrl+N (⌘N) starts a new chat while focus is in this chat. Not a page-wide key: a dashboard keeps its chat
  // mounted while the panel is closed, and a new chat mustn't start out of sight.
  const onKeyDown = (event: KeyEvent) => {
    if (event.key.toLowerCase() !== 'n' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.repeat) return;
    event.preventDefault();
    if (canReset) void reset();
  };

  return (
    <div className="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      {/* Shown while the transcript opens too, so nothing moves when it arrives; not over a full-page error. */}
      {(chat !== null || (service.running && !loadError)) && (
        <ChatHeader
          chatId={chatId}
          title={chat ? conversationTitle(chat.log) : undefined}
          ready={ready}
          busy={busy}
          hasContent={(chat?.log.length ?? 0) > 0}
          pending={ready ? pending : null}
          version={chat?.generation ?? 0}
          onReset={() => void reset()}
          onSwitch={(sessionId) => void switchTo(sessionId)}
        />
      )}
      <div className="flex min-h-0 flex-1 flex-col">{body()}</div>
    </div>
  );

  function body() {
    if (!chat) {
      if (!service.running) {
        return (
          <ServiceDown service={service}>
            The chat runs through the background service. Restart it to pick up where you left off.
          </ServiceDown>
        );
      }
      if (loadError) {
        return (
          <div className="flex h-full items-center justify-center pb-16">
            <EmptyState
              icon={TriangleAlert}
              title="Couldn't open this chat"
              action={
                <Button variant="primary" onClick={() => setAttempt((value) => value + 1)}>
                  <RotateCw strokeWidth={1.75} aria-hidden />
                  Try again
                </Button>
              }
            >
              {loadError}
            </EmptyState>
          </div>
        );
      }
      // Opening: the composer's place is kept, so nothing jumps when the transcript arrives.
      return <ChatLayout loading />;
    }

    // Opening a chat doesn't wait for the agents' first check, so its agent may be unknown then: the default agent
    // named as the checks come in is the one a turn runs on.
    const agentId = chat.info.agentId ?? agents?.find((candidate) => candidate.isDefault)?.id ?? null;
    const agent = agents?.find((candidate) => candidate.id === agentId) ?? null;
    // The engine behind the model providers asks as "The model" ("The model wants to run…").
    const agentName = agentId === 'opencode' ? 'The model' : agentId ? AGENT_NAMES[agentId] : 'The agent';
    const firstChecks = agents === null || agents.some((candidate) => candidate.checkedAt === 0);
    const reason = composerReason(service, { ...chat.info, agentId }, agent, firstChecks);

    return (
      <ChatActionsContext.Provider value={{ ...actions, agentName, openedAt: chat.openedAt, answers, recordsAnswers }}>
        <ChatRuntime
          key={chat.generation}
          // The first conversation is generation 1; a later one was opened from the chat, so its box takes focus.
          autoFocus={autoFocus || chat.generation > 1}
          log={chat.log}
          busy={busy}
          stopping={stopping}
          suite={chat.info.suiteId !== null}
          reason={reason}
          note={note}
          info={{ ...chat.info, agentId }}
          agent={agent}
          onInfo={updateInfo}
          onSend={send}
          onSendError={onSendError}
          onStop={stop}
          onReset={() => void reset()}
        />
      </ChatActionsContext.Provider>
    );
  }
}

type RuntimeProps = {
  autoFocus: boolean;
  log: ChatMessage[];
  busy: boolean;
  stopping: boolean;
  suite: boolean;
  reason: ReactNode | null;
  note: Note | null;
  info: ChatState;
  agent: AgentInfo | null;
  onInfo: (update: (info: ChatState) => ChatState) => void;
  onSend: (message: OutgoingMessage) => Promise<void>;
  onSendError: (message: string) => void;
  onStop: () => Promise<void>;
  onReset: () => void;
};

/** The assistant-ui runtime over our transcript. Remounted when another conversation opens, so it starts clean. */
function ChatRuntime({ autoFocus, log, busy, stopping, suite, reason, note, info, agent, onInfo, onSend, onSendError, onStop, onReset }: RuntimeProps) {
  // When the agent isn't working, its last turn can't still be running.
  const messages = useMemo(() => withBusy(log, busy), [log, busy]);
  // The composer sends with its chips and files; a failure shows above it, and the composer keeps what was typed.
  const sendMessage = useCallback(
    async (message: OutgoingMessage) => {
      try {
        await onSend(message);
      } catch (error) {
        onSendError(`Couldn't send: ${errorMessage(error)}`);
        throw error;
      }
    },
    [onSend, onSendError],
  );
  // assistant-ui's own send (text only) goes the same way, should anything start one.
  const onNew = useCallback(
    async (message: AppendMessage) => {
      const text = message.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n')
        .trim();
      if (!text) return;
      try {
        await sendMessage({ text, refs: [], attachments: [] });
      } catch (error) {
        // Not sent: assistant-ui puts the text back in the composer, so nothing typed is lost.
        throw new MessageNotSentError(errorMessage(error));
      }
    },
    [sendMessage],
  );

  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isRunning: busy,
    isDisabled: reason !== null,
    onNew,
    onCancel: onStop,
  });

  // Escape stops the agent from the message box (assistant-ui handles that one) or from anywhere outside a field,
  // unless it's closing a dialog or menu first. In a card's field (a key, a note) it stays that field's own key.
  useEffect(() => {
    if (!busy) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || stopping) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[data-radix-popper-content-wrapper]')) return;
      void onStop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, stopping, onStop]);

  const working = busy && !waitsForUser(messages);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ComposerPrefill />
      <ChatLayout
        thread={
          <>
            <AuiIf condition={(state) => state.thread.isEmpty}>
              <ChatEmpty suite={suite} disabled={reason !== null} />
            </AuiIf>
            <ThreadPrimitive.Messages>
              {({ message }) => (message.role === 'user' ? <UserMessage /> : <AgentMessage />)}
            </ThreadPrimitive.Messages>
            {working && (
              <p role="status" className="appear mt-4 flex h-6 items-center gap-2 text-caption text-fg-tertiary">
                <Spinner />
                {stopping ? 'Stopping' : 'Working'}
              </p>
            )}
          </>
        }
        footer={
          <>
            {note && (
              <Notice tone={note.tone} icon={Info} className="mb-2">
                {note.text}
              </Notice>
            )}
            {info.suiteId && <ChatSetupChip suiteId={info.suiteId} />}
            <Composer
              autoFocus={autoFocus}
              busy={busy}
              stopping={stopping}
              reason={reason}
              placeholder={suite ? 'Ask about this suite, or tell it what to do' : 'Ask the app to do something'}
              info={info}
              agent={agent}
              onInfo={onInfo}
              onSend={sendMessage}
              onReset={onReset}
              onProblem={onSendError}
            />
          </>
        }
      />
    </AssistantRuntimeProvider>
  );
}

/** The column: the transcript scrolls; the composer stays at the bottom, with "Jump to latest" above it. */
function ChatLayout({ thread, footer, loading }: { thread?: ReactNode; footer?: ReactNode; loading?: boolean }) {
  if (loading) {
    return (
      <div className="flex h-full min-h-0 flex-col" aria-busy>
        <div className="flex-1" />
        <div className="px-6 pb-4">
          <div className="mx-auto h-[86px] max-w-[640px] rounded-md border border-border-strong bg-bg-subtle" />
        </div>
      </div>
    );
  }
  return (
    <ThreadPrimitive.Root className="flex h-full min-h-0 flex-col">
      <ThreadPrimitive.Viewport className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[688px] flex-1 flex-col px-6 pt-5 pb-6">{thread}</div>
        <ThreadPrimitive.ViewportFooter className="sticky bottom-0 bg-bg px-6 pt-2 pb-4">
          <div className="relative mx-auto max-w-[640px]">
            <ThreadPrimitive.ScrollToBottom asChild>
              <Button
                size="sm"
                className="absolute bottom-full left-1/2 mb-3 -translate-x-1/2 shadow-layer transition-[opacity,translate] duration-180 ease-out disabled:pointer-events-none disabled:translate-y-1 disabled:opacity-0 motion-reduce:disabled:translate-y-0 motion-reduce:duration-120"
              >
                <ArrowDown strokeWidth={1.75} aria-hidden />
                Jump to latest
              </Button>
            </ThreadPrimitive.ScrollToBottom>
            {footer}
          </div>
        </ThreadPrimitive.ViewportFooter>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
}

// ---- Messages ---------------------------------------------------------------------------------------

const USER_CLAMP = 1200;
const NONE: never[] = [];

function UserMessage() {
  const openedAt = useContext(ChatActionsContext)?.openedAt ?? 0;
  const at = useAuiState((state) => state.message.metadata.custom['at'] as number | undefined) ?? 0;
  const text = useAuiState((state) => state.message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''));
  // M9: the @mentions and files it went with.
  const refs = useAuiState((state) => state.message.metadata.custom['refs'] as ChatRef[] | undefined) ?? NONE;
  const files = useAuiState((state) => state.message.metadata.custom['files'] as ChatFile[] | undefined) ?? NONE;
  const [expanded, setExpanded] = useState(false);
  const long = text.length > USER_CLAMP || text.split('\n').length > 16;

  return (
    <MessagePrimitive.Root className={cn('flex flex-col items-end pt-6 first:pt-0', at > openedAt && 'appear')}>
      {text && (
        <div className="max-w-[85%] rounded-md bg-bg-muted px-3 py-2 text-body whitespace-pre-wrap text-fg select-text [overflow-wrap:anywhere]">
          <p className={cn(long && !expanded && 'line-clamp-[12]')}>{text}</p>
        </div>
      )}
      {long && (
        <button type="button" onClick={() => setExpanded((value) => !value)} className="mt-1 text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {expanded ? 'Show less' : 'Show all'}
        </button>
      )}
      {(refs.length > 0 || files.length > 0) && (
        <div aria-label="Sent with the message" role="group" className={cn('flex max-w-[85%] flex-wrap justify-end gap-1.5', text && 'mt-1.5')}>
          {refs.map((ref) => (
            <RefChip key={refKey(ref)} value={ref} />
          ))}
          {files.map((file, index) => (
            <FileChip key={`${file.path}:${index}`} file={file} />
          ))}
        </div>
      )}
    </MessagePrimitive.Root>
  );
}

function AgentMessage() {
  return (
    <MessagePrimitive.Root className="flex min-w-0 flex-col gap-3 pt-6 first:pt-0">
      <MessagePrimitive.Parts>
        {({ part }) => {
          switch (part.type) {
            case 'text':
              return <MarkdownText />;
            case 'reasoning':
              return <Thinking text={part.text} running={part.status.type === 'running'} />;
            case 'data':
              return <DataPart data={part.data as PartData} />;
            default:
              return <></>;
          }
        }}
      </MessagePrimitive.Parts>
    </MessagePrimitive.Root>
  );
}

// ---- Glue -------------------------------------------------------------------------------------------

/** Our messages as assistant-ui sees them. Module-level, so its per-message cache holds. */
function convertMessage(message: ChatMessage): ThreadMessageLike {
  const createdAt = new Date(message.at);
  if (message.role === 'user') {
    return {
      id: message.id,
      role: 'user',
      content: [{ type: 'text', text: message.text }],
      createdAt,
      metadata: { custom: { at: message.at, refs: message.refs, files: message.files } },
    };
  }
  const content: Array<Exclude<ThreadMessageLike['content'], string>[number]> = message.parts.map((part) => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'thinking') return { type: 'reasoning', text: part.text };
    const data: PartData = { part, outcome: part.type === 'permission' ? inferPermission(message, part.request) : null };
    return { type: `data-${part.type}`, id: part.key, data };
  });
  if (message.usage || message.end) {
    const data: PartData = { turn: { model: message.model, usage: message.usage, end: message.end } };
    content.push({ type: 'data-turn', id: 'turn', data });
  }
  return { id: message.id, role: 'assistant', content, createdAt, metadata: { custom: { at: message.at } } };
}

/** Which agent the chat runs on, kept current. */
function useAgents(running: boolean): AgentInfo[] | null {
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  useEffect(() => {
    if (!running) return;
    const stop = listen((event) => {
      if (event.name === 'agents.changed') setAgents(event.payload);
    });
    call('agents.list', {}).then(setAgents, () => {});
    return stop;
  }, [running]);
  return agents;
}

/** Why the user can't send right now, or null when they can. `firstChecks`: the agents' first check is still going. */
function composerReason(
  service: ReturnType<typeof useServiceRunning>,
  info: ChatState,
  agent: AgentInfo | null,
  firstChecks: boolean,
): ReactNode | null {
  if (!service.running) {
    return (
      <span className="flex flex-wrap items-center gap-x-2">
        The background service isn't running.
        <LoadingButton variant="ghost" size="sm" className="h-6 px-1.5 text-caption" loading={service.restarting} onClick={service.restart}>
          Restart
        </LoadingButton>
      </span>
    );
  }
  // A first start after an update can take up to a minute; requests made meanwhile wait for it.
  if (service.starting) return 'Starting Halfdesk’s background service…';
  if (!info.agentId && firstChecks) return 'Checking your agents…';
  if (!info.agentId) return `Nothing is set up to run this chat yet. Connect a model provider or sign in to an agent on the Agents page (${agentsShortcut}).`;
  if (agent?.id === 'opencode' && !agent.models.length) return `No model provider is connected yet. Connect one on the Agents page (${agentsShortcut}).`;
  if (agent && !agent.installed) return `${AGENT_NAMES[agent.id]} isn't installed. Set it up on the Agents page (${agentsShortcut}).`;
  if (agent && agent.auth.state === 'signedOut' && agent.connections.length === 0) {
    return `${AGENT_NAMES[agent.id]} is signed out. Sign in on the Agents page (${agentsShortcut}).`;
  }
  return null;
}

/** M11: Continue setup above a suite chat's message box, while its setup has something left. */
function ChatSetupChip({ suiteId }: { suiteId: string }) {
  const { setup } = useSetupState(suiteId);
  if (!hasSetupLeft(setup)) return null;
  return (
    <div className="appear mb-1.5 flex">
      <ContinueSetup suiteId={suiteId} setup={setup} size="xs" className="-ml-1.5" />
    </div>
  );
}
