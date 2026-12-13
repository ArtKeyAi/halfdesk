import type { AgentInfo, ToolKind } from '@halfdesk/types';
import {
  Activity,
  Ban,
  BookOpenText,
  Check,
  ChevronRight,
  CircleHelp,
  CircleMinus,
  FileText,
  Globe,
  Info,
  Layers,
  LayoutDashboard,
  ListTree,
  MessageSquare,
  Pencil,
  Search,
  SquareTerminal,
  Workflow,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { PermissionCard } from '@halfdesk/ui';
import { QuestionCard } from '@halfdesk/ui';
import { StatusDot } from '@halfdesk/ui';
import { Notice } from '@halfdesk/ui';
import { Spinner } from '@halfdesk/ui';
import { formatCount, formatUsd, plural } from '@halfdesk/ui';
import { cn } from '@halfdesk/ui';
import { call, listen } from '@/lib/data';
import { alwaysFor } from '@/settings/ask';
import { LiveReviewCard } from '@/suites/review-card';
import { ButtonsRow, ConfirmCard, DoneLine, KeyCard } from './action-cards';
import { PlanCard } from './plan-card';
import { RunProgressCard } from './run-progress-card';
import { LiveSuggestionCard } from './suggestion-card';
import { BrowserSetupCard } from '@/browser/browser-card';
import { ChatConnectCard } from '@/connect/chat-connect-card';
import { useChatActions } from './chat-context';
import type { ChatPart, ToolEntry, ToolStatus, TurnEnd, TurnUsage } from './chat-log';

/** What a `data-*` part carries: one folded part, or the turn's closing line. */
export type PartData =
  | { part: ChatPart; outcome: 'allowed' | 'denied' | null }
  | { turn: { model: string | null; usage: TurnUsage | null; end: TurnEnd | null } };

/** One part of an agent's turn, other than its text and thinking. */
// ---- Details: a suite chat's internals -----------------------------------------------------------------

/**
 * A suite's chat reads like the suite, not like an agent's log: its tool calls (`records upsert`), model, tokens and
 * dollars stay behind Details, one switch for every suite chat, remembered on this computer. The app's chat shows them.
 */
const DETAILS_KEY = 'halfdesk.chat.details';
let detailsShown = (() => {
  try {
    return localStorage.getItem(DETAILS_KEY) === '1';
  } catch {
    return false;
  }
})();
const detailListeners = new Set<() => void>();
function setDetailsShown(next: boolean): void {
  detailsShown = next;
  try {
    localStorage.setItem(DETAILS_KEY, next ? '1' : '0');
  } catch {
    // Not kept; it still switches for now.
  }
  for (const listener of detailListeners) listener();
}
const subscribeDetails = (listener: () => void) => {
  detailListeners.add(listener);
  return () => detailListeners.delete(listener);
};
function useDetails(chatId: string): boolean {
  const shown = useSyncExternalStore(subscribeDetails, () => detailsShown);
  return chatId === 'app' || shown;
}

export function DataPart({ data }: { data: PartData }) {
  const { openedAt, chatId } = useChatActions();
  const details = useDetails(chatId);
  if ('turn' in data) return <TurnFooter {...data.turn} />;
  const { part, outcome } = data;
  // Saved history appears at once; what arrives while the chat is open fades in.
  const enter = part.at > openedAt ? 'appear' : undefined;

  switch (part.type) {
    case 'tool':
      return details ? <ToolLine tool={part.tool} className={enter} /> : null;
    case 'subagent':
      return details ? <SubagentCard id={part.id} spawner={part.spawner} tools={part.tools} className={enter} /> : null;
    case 'permission':
      return <PermissionPart part={part} outcome={outcome} />;
    case 'question':
      return <QuestionPart part={part} />;
    case 'run':
      return <RunProgressCard runId={part.runId} className={enter} />;
    case 'review':
      return <LiveReviewCard reviewId={part.reviewId} suiteId={chatId === 'app' ? null : chatId} className={enter} />;
    case 'suggestion':
      return <LiveSuggestionCard suggestionId={part.suggestionId} suiteId={part.suiteId} className={enter} />;
    case 'browserSetup':
      return <BrowserSetupCard suiteId={part.suiteId} className={enter} />;
    case 'connect':
      return <ChatConnectCard suiteId={part.suiteId} service={part.service} className={enter} />;
    case 'confirm':
      return <ConfirmCard part={part} />;
    case 'keyInput':
      return <KeyCard part={part} />;
    case 'plan':
      return <PlanCard part={part} />;
    case 'done':
      return <DoneLine part={part} className={enter} />;
    case 'buttons':
      return <ButtonsRow part={part} className={enter} />;
    case 'notice':
      return part.level === 'error' ? (
        <Notice tone="failed" className={enter}>
          {part.text}
        </Notice>
      ) : (
        <Notice icon={Info} className={enter}>
          {part.text}
        </Notice>
      );
    case 'text':
    case 'thinking':
      return null;
  }
}

// ---- Tools ------------------------------------------------------------------------------------------

const kindIcon: Record<ToolKind, LucideIcon> = {
  read: FileText,
  edit: Pencil,
  execute: SquareTerminal,
  fetch: Globe,
  search: Search,
  question: CircleHelp,
  other: Wrench,
};

/** The app's own actions carry the icon of the page they belong to. */
const areaIcon: Record<string, LucideIcon> = {
  suites: Workflow,
  runs: Workflow,
  agents: SquareTerminal,
  session: SquareTerminal,
  keys: Layers,
  company: Layers,
  mcp: Layers,
  tools: Layers,
  chat: MessageSquare,
  activity: Activity,
  system: Activity,
  suggestions: LayoutDashboard,
  context: BookOpenText,
};

function ToolStatusIcon({ status }: { status: ToolStatus }) {
  switch (status) {
    case 'running':
      return <Spinner label="Running" className="text-fg-tertiary" />;
    case 'done':
      return <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-label="Done" />;
    case 'failed':
      return (
        <span className="flex items-center gap-1">
          <X className="size-3.5 shrink-0 text-status-failed" strokeWidth={2} aria-hidden />
          Failed
        </span>
      );
    case 'declined':
      return (
        <span className="flex items-center gap-1">
          <Ban className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          Declined
        </span>
      );
    case 'stopped':
      return (
        <span className="flex items-center gap-1">
          <CircleMinus className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          Stopped
        </span>
      );
  }
}

/**
 * One tool call on one line: what it is, and its status at the end. A long title truncates; clicking the line shows
 * all of it, with the tool's own name.
 */
export function ToolLine({ tool, className }: { tool: ToolEntry; className?: string }) {
  const [open, setOpen] = useState(false);
  const Icon = tool.app ? (areaIcon[tool.app.area] ?? Wrench) : kindIcon[tool.kind];
  const title = tool.app?.title ?? tool.title;
  const detail = tool.app ? tool.name : tool.name !== tool.title ? tool.name : null;

  return (
    <div className={cn('min-w-0', className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-6 w-full min-w-0 items-center gap-2 rounded-xs text-left text-caption text-fg-secondary hover:text-fg"
      >
        <Icon className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <span className={cn('min-w-0 flex-1', open ? 'py-1 [overflow-wrap:anywhere] select-text' : 'truncate')} title={open ? undefined : title}>
          {title}
          {open && detail && <span className="mt-0.5 block font-mono text-fg-tertiary">{detail}</span>}
        </span>
        <span className="flex shrink-0 items-center text-fg-tertiary">
          <ToolStatusIcon status={tool.status} />
        </span>
      </button>
    </div>
  );
}

// ---- Subagents --------------------------------------------------------------------------------------

const TOOLS_SHOWN = 8;

/** Everything one subagent did, under one collapsible card. Closed, it shows what the subagent is doing now. */
function SubagentCard({ id, spawner, tools, className }: { id: string; spawner: ToolEntry | null; tools: ToolEntry[]; className?: string }) {
  const [open, setOpen] = useState(false);
  // Opened from the keyboard: the list appears at once (DESIGN.md: keyboard actions don't animate).
  const [instant, setInstant] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  const status: ToolStatus =
    spawner?.status ?? (tools.some((tool) => tool.status === 'running') ? 'running' : tools.some((tool) => tool.status === 'failed') ? 'failed' : 'done');
  const current = status === 'running' ? tools.findLast((tool) => tool.status === 'running') ?? tools.at(-1) : null;
  const shown = showAll ? tools : tools.slice(-TOOLS_SHOWN);
  const hidden = tools.length - shown.length;
  const title = spawner?.title && spawner.title !== spawner.name ? spawner.title : 'Subagent';

  return (
    <section aria-label={`Subagent: ${title}`} data-subagent={id} className={cn('min-w-0 rounded-md border border-border', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={(event) => {
          setInstant(event.detail === 0);
          setOpen((value) => !value);
        }}
        className="flex w-full min-w-0 items-start gap-2 rounded-md px-3 py-2 text-left hover:bg-bg-subtle"
      >
        <ChevronRight
          className={cn('mt-0.5 size-4 shrink-0 text-fg-tertiary transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')}
          strokeWidth={1.75}
          aria-hidden
        />
        <ListTree className="mt-0.5 size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-fg" title={title}>
            {title}
          </span>
          <span className="block truncate text-caption text-fg-tertiary tabular-nums">
            {current ? current.app?.title ?? current.title : plural(tools.length, 'tool call', 'tool calls')}
          </span>
        </span>
        <span className="mt-0.5 flex shrink-0 items-center text-caption text-fg-tertiary">
          <ToolStatusIcon status={status} />
        </span>
      </button>
      {open && (
        <div id={listId} className={cn('flex flex-col gap-0.5 border-t border-border py-2 pr-3 pl-[52px]', !instant && 'appear')}>
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="mb-1 self-start text-caption text-fg underline underline-offset-2"
            >
              Show {plural(hidden, 'earlier call', 'earlier calls')}
            </button>
          )}
          {shown.map((tool) => (
            <ToolLine key={tool.id} tool={tool} />
          ))}
        </div>
      )}
    </section>
  );
}

// ---- Thinking ---------------------------------------------------------------------------------------

/** The agent's thinking, folded to one line; open, it reads as quiet text. */
export function Thinking({ text, running }: { text: string; running: boolean }) {
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const id = useId();
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={(event) => {
          setInstant(event.detail === 0);
          setOpen((value) => !value);
        }}
        className="flex h-6 items-center gap-1.5 rounded-xs text-caption text-fg-tertiary hover:text-fg-secondary"
      >
        <ChevronRight
          className={cn('size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')}
          strokeWidth={1.75}
          aria-hidden
        />
        Thinking
        {running && <Spinner className="ml-0.5" />}
      </button>
      {open && (
        <p
          id={id}
          className={cn(
            'mt-1 max-h-64 overflow-y-auto pl-5 text-caption whitespace-pre-wrap text-fg-tertiary select-text [overflow-wrap:anywhere]',
            !instant && 'appear',
          )}
        >
          {text.trim()}
        </p>
      )}
    </div>
  );
}

// ---- Requests ---------------------------------------------------------------------------------------

function PermissionPart({ part, outcome }: { part: Extract<ChatPart, { type: 'permission' }>; outcome: 'allowed' | 'denied' | null }) {
  const { answers, agentName, answerPermission, recordsAnswers } = useChatActions();
  // M9: which allow is on its way (the answer's state only says "allowing").
  const [always, setAlways] = useState(false);
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'permission' ? answer : undefined;
  const recorded = part.answer?.type === 'permission' ? part.answer : null;
  const asker = part.fromSubagent ? `${agentName}’s subagent` : agentName;
  const rule = alwaysFor(part.request);
  const props = {
    request: part.request,
    agentName: asker,
    onAllow: () => {
      setAlways(false);
      answerPermission(part.requestId, 'allow');
    },
    onDeny: (note: string) => answerPermission(part.requestId, 'deny', note || undefined),
    ...(rule
      ? {
          onAlways: () => {
            setAlways(true);
            answerPermission(part.requestId, 'allow', undefined, true);
          },
          alwaysHint: rule,
        }
      : {}),
  };

  // The transcript records the answer: that's exact.
  if (recorded) {
    return <PermissionCard {...props} state={recorded.decision === 'allow' ? 'allowed' : 'denied'} note={recorded.message} always={recorded.always === true} />;
  }
  // Only transcripts from before answers were recorded need the answer guessed from what the agent did next.
  const guess = recordsAnswers ? null : outcome;
  // The transcript says it was withdrawn: that wins over an answer still on its way.
  const settled = local && (local.state === 'allowed' || local.state === 'denied');
  if (part.state === 'resolved' && !settled && !guess) {
    return <AnsweredLine icon={Check}>{part.request.title}</AnsweredLine>;
  }
  const state =
    part.state === 'cancelled' && !settled
      ? 'cancelled'
      : local
        ? local.state
        : part.state === 'resolved'
          ? (guess ?? 'allowed')
          : 'pending';

  return <PermissionCard {...props} state={state} note={local?.note} error={local?.error} always={always} />;
}

function QuestionPart({ part }: { part: Extract<ChatPart, { type: 'question' }> }) {
  const { answers, agentName, answerQuestion } = useChatActions();
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'question' ? answer : undefined;
  const recorded = part.answer?.type === 'question' ? part.answer : null;
  const asker = part.fromSubagent ? `${agentName}’s subagent` : agentName;
  const settled = local?.state === 'answered';
  const state = recorded
    ? 'answered'
    : part.state === 'cancelled' && !settled
      ? 'cancelled'
      : local
        ? local.state
        : part.state === 'resolved'
          ? 'answered'
          : 'pending';

  return (
    <QuestionCard
      questions={part.questions}
      agentName={asker}
      state={state}
      answers={recorded?.answers ?? local?.answers}
      error={recorded ? null : local?.error}
      onSubmit={(values) => answerQuestion(part.requestId, values)}
    />
  );
}

/** A request from saved history, answered in an earlier session: the transcript doesn't say how. */
function AnsweredLine({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2 py-0.5 text-caption text-fg-secondary">
      <Icon className="mt-px size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="text-fg">Answered</span> · {children}
      </p>
    </div>
  );
}

// ---- The end of a turn --------------------------------------------------------------------------------

/** How the turn ended, and what it used, as one quiet line. A completed turn shows only its usage. */
function TurnFooter({ model, usage, end }: { model: string | null; usage: TurnUsage | null; end: TurnEnd | null }) {
  const label = useModelLabel(model);
  // A subscription isn't charged per turn, so the cost shows only on an API key (or the providers' own keys).
  const charged = useChargedPerUse(model);
  const { chatId } = useChatActions();
  const details = useDetails(chatId);
  const status = end?.status ?? 'completed';
  if (status === 'completed' && !usage) return null;
  // A suite chat's switch for its internals sits at the end of each turn's line.
  const toggle = chatId !== 'app' && (
    <button type="button" aria-pressed={details} onClick={() => setDetailsShown(!details)} className="text-fg-tertiary underline underline-offset-2 hover:text-fg">
      {details ? 'Hide details' : 'Details'}
    </button>
  );
  const items: ReactNode[] = [
    status === 'interrupted' && (
      <span className="text-fg-secondary">
        <CircleMinus className="mr-1.5 inline size-3.5 align-[-3px]" strokeWidth={1.75} aria-hidden />
        Stopped
      </span>
    ),
    status === 'failed' && (
      <span className="text-fg-secondary">
        <StatusDot tone="failed" className="mr-2 inline-block" />
        Failed
      </span>
    ),
    // The model's name, as the rest of the app shows it; its id only when no agent lists it.
    details && model && (label ? <span title={model}>{label}</span> : <span className="font-mono">{model}</span>),
    details && usage?.inputTokens != null && `${formatCount(usage.inputTokens)} input tokens`,
    details && usage?.outputTokens != null && `${formatCount(usage.outputTokens)} output`,
    details && charged && usage?.costUsd != null && formatUsd(usage.costUsd),
    toggle,
  ].filter(Boolean);

  return (
    <div className="flex min-w-0 flex-col gap-1">
      {/* Inline text, with each dot held to the item before it, so a wrapped line never starts with one. */}
      <p className="min-w-0 text-caption text-fg-tertiary tabular-nums [overflow-wrap:anywhere]">
        {items.map((item, index) => (
          <span key={index}>
            {index > 0 && <span aria-hidden>{' · '}</span>}
            {item}
          </span>
        ))}
      </p>
      {end?.error && (
        <p className="max-h-32 overflow-y-auto text-caption whitespace-pre-line text-fg-secondary select-text [overflow-wrap:anywhere]">{end.error}</p>
      )}
    </div>
  );
}

// ---- Model names --------------------------------------------------------------------------------

/**
 * The agents' model names by id ("gpt-6-luna@medium" is "GPT-6-Luna (medium)"), from their catalogs: read once for
 * every footer on screen, kept current by `agents.changed`, and dropped when the last footer goes.
 */
/**
 * Whether an agent's tokens are charged per use: signed in with an API key, or the model providers' engine on stored
 * keys. On a subscription (or when it can't be told) the agent's dollar figure is only an API-price equivalent.
 */
const chargedPerUse = (agent: AgentInfo) =>
  agent.id === 'opencode' ? agent.providers.length > 0 : agent.auth.state === 'signedIn' && !agent.auth.plan && /api.?key/i.test(agent.auth.method ?? '');

/** Each model's name, and whether its agent is charged per use (`charged`), from the agents list. */
interface ModelNames {
  labels: ReadonlyMap<string, string>;
  charged: ReadonlySet<string>;
}

const modelNames = (() => {
  let names: ModelNames | null = null;
  let stop: (() => void) | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();
  const take = (agents: AgentInfo[]) => {
    names = {
      labels: new Map(agents.flatMap((agent) => agent.models.map((model) => [model.id, model.label] as const))),
      charged: new Set(agents.filter(chargedPerUse).flatMap((agent) => agent.models.map((model) => model.id))),
    };
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (!stop) {
        const mine = ++generation;
        stop = listen((event) => {
          if (event.name === 'agents.changed') take(event.payload);
        });
        call('agents.list', {}).then((agents) => mine === generation && take(agents), () => {});
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
        names = null;
        generation++;
      };
    },
    get: () => names,
  };
})();

function useModelLabel(id: string | null): string | null {
  const names = useSyncExternalStore(modelNames.subscribe, modelNames.get);
  return id ? (names?.labels.get(id) ?? null) : null;
}

/** True when the model's agent is charged per use, so the turn's dollar figure is what it cost. */
function useChargedPerUse(id: string | null): boolean {
  const names = useSyncExternalStore(modelNames.subscribe, modelNames.get);
  return id !== null && (names?.charged.has(id) ?? false);
}
