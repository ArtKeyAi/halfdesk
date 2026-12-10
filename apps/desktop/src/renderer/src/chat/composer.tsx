import { ComposerPrimitive, useAui, useAuiState } from '@assistant-ui/react';
import { matchCommands, parseCommand, type AgentInfo, type ChatAttachment, type ChatModelPick, type ChatRef, type ChatState, type PermissionMode } from '@halfdesk/types';
import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Badge, Button, cn, Kbd, LoadingButton, Spinner, StatusDot, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { AttachmentChip, RefChip, refKey } from './composer-chips';
import { dragsFiles, filesOf, useAttachments } from './composer-files';
import { mentionItems, mentionQuery, useMentionSources } from './composer-mentions';
import { ModeMenu } from './composer-mode';
import { ModelMenu } from './composer-model';
import { CommandLine, commandHint, commandItems, completeCommand, localCommand, openFor, slashQuery } from './composer-slash';
import { optionId, SuggestAnchor, SuggestLayer, SuggestList, SuggestRoot } from './composer-suggest';

/** What a message carries to `chat.send`. */
export interface OutgoingMessage {
  text: string;
  refs: ChatRef[];
  attachments: ChatAttachment[];
}

/** The most @mentions one message takes (`chat.send`). */
const MAX_REFS = 20;

type ComposerProps = {
  busy: boolean;
  stopping: boolean;
  /** Why the user can't send right now, shown in place of the bar's controls. Null when they can. */
  reason: ReactNode | null;
  placeholder: string;
  /**
   * Whether the box takes focus when it opens (and again when it's enabled, a run starts or the transcript jumps to
   * the latest). Off on a suite's page, so its single-key shortcuts work; once the user has been in the box, it's on.
   */
  autoFocus: boolean;
  /** The chat's mode, model and ask level, kept current by `chat.state`. */
  info: ChatState;
  agent: AgentInfo | null;
  onInfo: (update: (info: ChatState) => ChatState) => void;
  /** Sends the message; rejects when it wasn't sent (the reason is already shown). */
  onSend: (message: OutgoingMessage) => Promise<void>;
  /** `/new`: the chat's New chat. */
  onReset: () => void;
  /** Says what went wrong above the box. */
  onProblem: (text: string) => void;
};

/**
 * The message box: Enter sends, Shift+Enter starts a new line. While the agent works, Send becomes Stop (Escape), and
 * Enter still sends a slash command. Under the box: files, the mode, the model, and "Never asks" when nothing asks.
 * `/` opens the commands, `@` the mentions; files come by the paperclip, a drop or a paste. Sending is the composer's
 * own (assistant-ui's composer gives text only): it carries the chips and works with files and no words.
 */
export function Composer({ busy, stopping, reason, placeholder, autoFocus, info, agent, onInfo, onSend, onReset, onProblem }: ComposerProps) {
  const aui = useAui();
  const text = useAuiState((state) => state.composer.text);
  const disabled = reason !== null;
  const [focusing, setFocusing] = useState(autoFocus);
  const [caret, setCaret] = useState(0);
  const [refs, setRefs] = useState<ChatRef[]>([]);
  const files = useAttachments(onProblem);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  // The `/` or `@` the user closed with Escape: it stays closed until they type another.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const listId = useId();

  // ---- What's being typed: a command, a mention, or a command's arguments.
  const slash = disabled ? null : slashQuery(text, caret);
  const mention = disabled || slash !== null ? null : mentionQuery(text, caret);
  const hint = disabled || slash !== null || mention ? null : commandHint(text);
  const trigger = slash !== null ? '/' : mention ? `@${mention.start}` : hint ? `hint:${hint.name}` : null;
  const shut = trigger !== null && dismissed === trigger;

  useEffect(() => {
    if (dismissed !== null && dismissed !== trigger) setDismissed(null);
  }, [dismissed, trigger]);

  const chosenSuiteId = refs.find((ref) => ref.type === 'suite')?.suiteId ?? null;
  const sources = useMentionSources(mention !== null && !shut, info.suiteId, chosenSuiteId);

  const commands = slash !== null ? matchCommands(slash) : [];
  const mentions = mention ? mentionItems(sources, mention.query, info.suiteId, chosenSuiteId, (ref) => pickRef(ref)) : null;
  // A command that takes nothing runs when picked; one that takes something gets its name completed.
  const items =
    slash !== null
      ? commandItems(slash, (command) => (command.args ? complete(command.name) : void submit(completeCommand(text, command.name).text)))
      : (mentions?.items ?? []);
  const listOpen = !shut && (slash !== null ? commands.length > 0 : mention !== null);
  const hintOpen = !shut && hint !== null;

  // A new query starts at the top of the list.
  const query = slash ?? mention?.query ?? null;
  useEffect(() => setActive(0), [query, trigger]);
  const activeIndex = Math.min(active, Math.max(items.length - 1, 0));

  // ---- Editing the text from here keeps the caret where it belongs.
  const replaceText = (next: string, at: number) => {
    pendingCaret.current = at;
    aui.composer.setText(next);
    setCaret(at);
    if (next === text) placeCaret();
  };
  const placeCaret = () => {
    const at = pendingCaret.current;
    if (at === null || !input.current) return;
    pendingCaret.current = null;
    input.current.focus();
    input.current.setSelectionRange(at, at);
  };
  useLayoutEffect(placeCaret, [text]);

  const complete = (name: string) => {
    const next = completeCommand(text, name);
    replaceText(next.text, next.caret);
  };

  function pickRef(ref: ChatRef) {
    if (!mention) return;
    const before = text.slice(0, mention.start);
    const after = text.slice(caret);
    replaceText(before.endsWith(' ') && after.startsWith(' ') ? before + after.slice(1) : before + after, mention.start);
    if (refs.length >= MAX_REFS) {
      onProblem(`A message can mention ${MAX_REFS} things at most.`);
      return;
    }
    setRefs((list) => (list.some((other) => refKey(other) === refKey(ref)) ? list : [...list, ref]));
  }

  // ---- Sending.
  const canSend = !disabled && (text.trim() !== '' || files.attachments.length > 0);

  const submit = async (typedText?: string) => {
    if (disabled || sending) return;
    const typed = (typedText ?? aui.composer.getState().text).trim();
    const sentFiles = files.attachments;
    const sentRefs = refs;
    if (!typed && sentFiles.length === 0) return;

    // `/suite`, `/connect` and `/new` are done here; with files attached, the message goes as typed.
    const local = sentFiles.length === 0 ? localCommand(typed) : null;
    if (local?.kind === 'new') {
      aui.composer.setText('');
      onReset();
      return;
    }
    if (local) {
      const problem = await openFor(local, sentRefs, info.suiteId).catch((error: unknown) => `Couldn't open it: ${errorMessage(error)}`);
      if (problem) {
        onProblem(problem);
        return;
      }
      aui.composer.setText('');
      setRefs([]);
      return;
    }
    // While the agent works, only commands go (the orchestrator runs them at once).
    if (busy && !parseCommand(typed)) return;

    setSending(true);
    aui.composer.setText('');
    try {
      await onSend({ text: typed, refs: sentRefs, attachments: sentFiles.map((attachment) => attachment.payload) });
      files.clear(sentFiles);
      setRefs((list) => list.filter((ref) => !sentRefs.includes(ref)));
    } catch {
      // Not sent: the words come back unless something new was typed meanwhile; the chips stay.
      if (!aui.composer.getState().text) aui.composer.setText(typed);
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (listOpen && items.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((activeIndex + step + items.length) % items.length);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        const command = slash !== null ? commands[activeIndex] : undefined;
        // Tab only completes a command's name.
        if (command && event.key === 'Tab') complete(command.name);
        else items[activeIndex]?.onPick();
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      // While the agent works, Enter sends a command and leaves anything else to the box.
      if (busy && !parseCommand(text.trim())) return;
      event.preventDefault();
      void submit();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    // Copied cells and documents carry a picture of themselves too: text wins over it.
    if (event.clipboardData.getData('text/plain')) return;
    const pasted = filesOf(event.clipboardData);
    if (!pasted.length) return;
    event.preventDefault();
    void files.add(pasted);
  };

  // ---- Dropping files on the composer.
  const onDragOver = (event: DragEvent) => {
    if (!dragsFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    if (!disabled) setDragging(true);
  };
  const onDragLeave = (event: DragEvent) => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
  };
  const onDrop = (event: DragEvent) => {
    if (!dragsFiles(event.dataTransfer)) return;
    // Never let a file dropped here open in the window.
    event.preventDefault();
    setDragging(false);
    if (!disabled) void files.add(filesOf(event.dataTransfer));
  };

  // ---- The bar's settings, at once on screen, then as the service says.
  const setMode = (mode: PermissionMode) => {
    const before = info.mode;
    onInfo((current) => ({ ...current, mode }));
    call('chat.setMode', { chatId: info.id, mode }).then(
      ({ items: _items, ...next }) => onInfo(() => next),
      (error: unknown) => {
        onInfo((current) => (current.mode === mode ? { ...current, mode: before } : current));
        onProblem(`Couldn't change the mode: ${errorMessage(error)}`);
      },
    );
  };
  const setModel = (pick: ChatModelPick | null) => {
    const before = info.model;
    onInfo((current) => ({ ...current, model: pick }));
    call('chat.setModel', { chatId: info.id, pick }).then(
      ({ items: _items, ...next }) => onInfo(() => next),
      (error: unknown) => {
        onInfo((current) => (current.model === pick ? { ...current, model: before } : current));
        onProblem(`Couldn't change the model: ${errorMessage(error)}`);
      },
    );
  };

  const hasChips = refs.length > 0 || files.attachments.length > 0;
  const activeId = listOpen && items.length > 0 ? optionId(listId, activeIndex) : undefined;

  return (
    <SuggestRoot open={listOpen || hintOpen} onDismiss={() => setDismissed(trigger)}>
      <SuggestAnchor asChild>
        <ComposerPrimitive.Root
          ref={root}
          data-chat-composer
          onSubmit={(event) => {
            // Our own send, so files, chips and commands go with it.
            event.preventDefault();
            void submit();
          }}
          onDragEnter={onDragOver}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={cn(
            // The message box is focused nearly all the time, so focus shows as a darker border rather than the ring.
            '@container rounded-md border bg-bg transition-colors duration-120 ease-out',
            dragging ? 'border-dashed border-fg-tertiary bg-bg-subtle' : 'border-border-strong has-[textarea:focus]:border-focus',
            disabled && 'bg-bg-subtle',
          )}
        >
          {hasChips && (
            <div aria-label="Sent with the message" role="group" className="flex max-h-[68px] flex-wrap gap-1.5 overflow-y-auto px-2.5 pt-2.5">
              {refs.map((ref) => (
                <RefChip key={refKey(ref)} value={ref} onRemove={() => setRefs((list) => list.filter((other) => other !== ref))} />
              ))}
              {files.attachments.map((attachment) => (
                <AttachmentChip key={attachment.id} name={attachment.name} image={attachment.image} preview={attachment.preview} onRemove={() => files.remove(attachment.id)} />
              ))}
            </div>
          )}
          <ComposerPrimitive.Input
            ref={input}
            autoFocus={focusing}
            onFocus={() => setFocusing(true)}
            onChange={(event) => setCaret(event.currentTarget.selectionStart)}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            // Escape closes an open list first; it stops the agent only when nothing is open.
            cancelOnEscape={!(listOpen || hintOpen)}
            aria-autocomplete="list"
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={activeId}
            rows={1}
            maxRows={12}
            submitMode="enter"
            addAttachmentOnPaste={false}
            placeholder={placeholder}
            aria-label="Message"
            className="block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-body text-fg select-text placeholder:text-fg-tertiary focus-visible:outline-none disabled:text-fg-disabled"
          />
          <div className="flex min-h-10 items-center gap-2 px-1.5 pb-1.5">
            {disabled ? (
              // Lines up with the message's text above.
              <div className="min-w-0 flex-1 pl-1.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">{reason}</div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-0.5">
                <AttachButton onClick={() => picker.current?.click()} />
                <ModeMenu mode={info.mode} onChange={setMode} />
                <ModelMenu agent={agent} info={info} onPick={setModel} />
                {info.ask === 'nothing' && <FullAuto suite={info.suiteId !== null} />}
              </div>
            )}
            {busy ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <ComposerPrimitive.Cancel asChild>
                    <LoadingButton size="sm" loading={stopping} className="@max-[26rem]:w-7 @max-[26rem]:px-0">
                      <Square className="size-3! fill-current" strokeWidth={1.75} aria-hidden />
                      <span className="@max-[26rem]:sr-only">Stop</span>
                    </LoadingButton>
                  </ComposerPrimitive.Cancel>
                </TooltipTrigger>
                <TooltipContent className="flex items-center gap-2">
                  Stop the agent <Kbd variant="inverse">Esc</Kbd>
                </TooltipContent>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* A disabled button gets no pointer events; the wrapper keeps the tooltip. */}
                  <span className="shrink-0 rounded-sm">
                    <LoadingButton type="submit" variant="primary" size="sm" loading={sending} disabled={!canSend && !sending} className="@max-[26rem]:w-7 @max-[26rem]:px-0">
                      <ArrowUp strokeWidth={1.75} aria-hidden />
                      <span className="@max-[26rem]:sr-only">Send</span>
                    </LoadingButton>
                  </span>
                </TooltipTrigger>
                <TooltipContent className="flex items-center gap-2">
                  Send <Kbd variant="inverse">Enter</Kbd>
                  <span className="text-inverse-fg/70">New line</span> <Kbd variant="inverse">Shift+Enter</Kbd>
                </TooltipContent>
              </Tooltip>
            )}
          </div>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            tabIndex={-1}
            onChange={(event) => {
              void files.add(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
        </ComposerPrimitive.Root>
      </SuggestAnchor>
      {(listOpen || hintOpen) && (
        <SuggestLayer label={slash !== null ? 'Commands' : mention ? 'Mentions' : 'Command'} within={() => root.current}>
          {listOpen ? (
            <SuggestList
              id={listId}
              label={slash !== null ? 'Commands' : 'Mention a suite, file, record or run'}
              items={items}
              active={activeIndex}
              onActive={setActive}
              footer={mentions && <MentionsFooter loading={mentions.loading} empty={items.length === 0} query={mention?.query ?? ''} />}
            />
          ) : (
            hint && (
              <div className="px-3 py-2">
                <p className="truncate text-body text-fg">
                  <CommandLine command={hint} />
                </p>
                <p className="truncate text-caption text-fg-tertiary">{hint.description}</p>
              </div>
            )
          )}
        </SuggestLayer>
      )}
    </SuggestRoot>
  );
}

function MentionsFooter({ loading, empty, query }: { loading: boolean; empty: boolean; query: string }) {
  if (loading) {
    return (
      <p role="status" className="flex h-8 items-center gap-2 px-2 text-caption text-fg-tertiary">
        <Spinner />
        Looking
      </p>
    );
  }
  if (!empty) return null;
  return (
    <p className="px-2 py-3 text-center text-caption text-fg-tertiary [overflow-wrap:anywhere]">
      {query ? <>Nothing matches “{query}”.</> : 'Nothing to mention yet: suites, files, records and runs show here.'}
    </p>
  );
}

function AttachButton({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="sm" className="w-7 px-0" aria-label="Attach files" onClick={onClick}>
          <Paperclip strokeWidth={1.75} aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Attach files, or drop or paste them here</TooltipContent>
    </Tooltip>
  );
}

/** Shown when this chat's ask level is Never: everything goes ahead without a card. */
function FullAuto({ suite }: { suite: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge tabIndex={0} className="ml-1 gap-1.5">
          <StatusDot tone="waiting" />
          <span className="@max-[26rem]:sr-only">Never asks</span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">
        It never checks with you here: paying, publishing, sending, deleting and gates go ahead on their own. Change it in Settings
        {suite ? ' or the suite’s settings' : ''}.
      </TooltipContent>
    </Tooltip>
  );
}
