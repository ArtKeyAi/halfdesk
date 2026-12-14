import type { ActivityItem, RunId, RunInfo, SuiteId } from '@halfdesk/types';
import { ArrowLeft, ArrowUpRight, ChevronRight, SquareTerminal, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, cn, EmptyState, formatAgo, formatCount, Kbd, StatusDot, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { defaultAgent, RunTranscript } from '@/components/run-transcript';
import { gateStep, useActivity, useWaitingRuns } from '@/components/use-activity';
import { hideAgents, showAgents, toggleAgents, useAgentsPanel } from '@/lib/agents-panel';
import { call, listen, useDataMode } from '@/lib/data';
import { formatDuration } from '@/lib/format';
import { openAppPage, openSuite } from '@/lib/navigate';
import { windowSuite } from '@/lib/suite-window';
import { useHotkey } from '@/lib/use-hotkey';
import { labelOn } from '@/agents/models';
import { RunCard } from '@/suites/run-card';
import { useNow, useRun } from '@/suites/use-runs';

// A close from the keyboard is instant (DESIGN.md: keyboard actions don't animate). The store keeps how the panel
// opened; how it closes is kept here, set just before the store tells the panel.
let closingInstant = false;

/** Opens or closes the panel, as the top bar's agents button and Ctrl+J do. From the keyboard it switches at once. */
export function toggleAgentsPanel(fromKeyboard: boolean): void {
  closingInstant = fromKeyboard;
  toggleAgents({ instant: fromKeyboard });
}

function closeAgentsPanel(fromKeyboard: boolean): void {
  closingInstant = fromKeyboard;
  hideAgents();
}

const kinds: Record<ActivityItem['kind'], string> = {
  step: 'Run',
  coordinator: 'Orchestrator',
  chat: 'Chat',
  test: 'Agent test',
  import: 'Import',
  edit: 'Dashboard edit',
  suggestion: 'Suggesting an update',
  learning: 'Learning',
};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * The Agents panel: every agent at work and everything a run waits on you for, then one run in detail with its cards
 * and the live transcript of each of its agents. It slides in from the right over the work area, in the main window and
 * in a suite's own window, and isn't modal. The top bar's agents button, Ctrl+J, a waiting row, a chat line and the
 * chat's `activity.show` all open it through `showAgents`; its X, the button, Ctrl+J and Escape close it.
 */
export function AgentsPanel() {
  const { open, target, instant, seq } = useAgentsPanel();
  const mode = useDataMode();
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const isOpen = useRef(open);
  isOpen.current = open;
  // The views stay for the slide out, then go, so a closed panel follows no run.
  const mounted = useLinger(open, 200);
  // A view switch inside the open panel settles in; the first view rides in with the panel itself.
  const wasOpen = useRef(false);
  const switching = open && wasOpen.current && !instant;
  useEffect(() => {
    wasOpen.current = open;
  });

  // The chat or a dashboard asked for it. Every window hears the event: the main window always answers, and a suite's
  // own window only while the user is in it.
  useEffect(
    () =>
      listen((event) => {
        if (event.name !== 'activity.show' || (windowSuite && !document.hasFocus())) return;
        showAgents({ runId: event.payload.runId, stepId: event.payload.stepId });
      }),
    [mode],
  );

  useHotkey('j', () => toggleAgentsPanel(true), { mod: true });

  // Escape closes the panel before a page's own Escape (going back, stopping the chat's agent). Registered once, at
  // the start, so it runs before the listeners pages add later. Text fields and open layers keep it first.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isOpen.current) return;
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return;
      if (isTyping(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeAgentsPanel(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // From the keyboard, focus moves into the panel. Closing gives it back to where it was, since the panel turns inert.
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const active = document.activeElement;
    if (open) {
      if (!node.contains(active)) opener.current = active;
      if (instant) node.focus({ preventScroll: true });
      return;
    }
    if (!node.contains(active)) return;
    const back = opener.current;
    if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    else if (active instanceof HTMLElement) active.blur();
  }, [open, seq]);

  const runId = target?.runId ?? null;
  const enter = switching ? (runId ? enterForward : enterBack) : '';

  return (
    <aside
      ref={panel}
      id="agents-panel"
      aria-label="Agents"
      tabIndex={-1}
      inert={!open || undefined}
      data-instant={(open ? instant : closingInstant) || undefined}
      className={cn(
        'no-drag fixed top-11 right-0 bottom-0 z-30 flex w-[400px] max-w-[calc(100%-96px)] flex-col border-t border-l border-border bg-bg text-fg shadow-layer outline-none',
        'transition-[transform,opacity] duration-240 ease-out motion-reduce:transition-opacity motion-reduce:duration-120 data-instant:transition-none',
        open ? 'translate-x-0' : 'translate-x-[calc(100%+24px)] duration-180 motion-reduce:translate-x-0 motion-reduce:opacity-0',
      )}
    >
      {mounted &&
        (runId ? (
          <RunDetail key={`run:${runId}`} runId={runId} wanted={target?.stepId ?? null} seq={seq} enter={enter} />
        ) : (
          <AgentsList key="list" enter={enter} />
        ))}
    </aside>
  );
}

// List ↔ run: the new view settles 8px from the side it comes from, as the old one goes at once (no overlap, no jump).
const enterBase =
  'transition-[opacity,transform] duration-180 ease-out starting:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-120 motion-reduce:starting:translate-x-0';
const enterForward = `${enterBase} starting:translate-x-2`;
const enterBack = `${enterBase} starting:-translate-x-2`;

/** The panel's 44px header. The close button stays put while the rest of the header changes with the view. */
function PanelHeader({ enter, children, actions }: { enter: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border pr-2">
      <div className={cn('flex min-w-0 flex-1 items-center gap-1', enter)}>{children}</div>
      {actions}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="sm" className="w-7 px-0" aria-label="Close agents" onClick={(event) => closeAgentsPanel(event.detail === 0)}>
            <X strokeWidth={1.75} aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end" className="flex items-center gap-2">
          Close <Kbd variant="inverse">Esc</Kbd>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

// ---- The list ----

/** Where an agent's work lives outside the panel, when it has no run to show here. */
function elsewhere(item: ActivityItem): (() => void) | null {
  if (item.chatId === 'app') return () => openAppPage('chat');
  if (item.chatId) {
    const suiteId = item.chatId;
    return () => openSuite(suiteId);
  }
  if (item.kind === 'test') return () => openAppPage('agents');
  if (item.kind !== 'import' && item.suiteId) {
    const suiteId = item.suiteId;
    return () => openSuite(suiteId);
  }
  return null;
}

function AgentsList({ enter }: { enter: string }) {
  const activity = useActivity();
  const waiting = useWaitingRuns();
  const working = activity ?? [];
  const now = useNow(working.length > 0);
  const total = waiting.length + working.length;

  const openActivity = (item: ActivityItem, fromKeyboard: boolean) => {
    if (item.runId) {
      showAgents({ runId: item.runId, stepId: item.stepId ?? null }, { instant: fromKeyboard });
      return;
    }
    const go = elsewhere(item);
    if (!go) return;
    closeAgentsPanel(fromKeyboard);
    go();
  };

  return (
    <>
      <PanelHeader enter={enter}>
        <h2 className="pl-4 text-body font-medium text-fg">Agents</h2>
      </PanelHeader>
      <div className={cn('min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-4', enter)}>
        {activity !== null && total === 0 && (
          <EmptyState icon={SquareTerminal} title="No agents at work" className="py-16">
            Runs, chats and imports show their agents here while they work, with anything they need from you.
          </EmptyState>
        )}

        {waiting.length > 0 && (
          <section aria-labelledby="agents-waiting">
            <SectionTitle id="agents-waiting" count={waiting.length}>
              Waiting for you
            </SectionTitle>
            <ul className="flex flex-col">
              {waiting.map((item) => (
                <li key={item.id}>
                  <Row
                    onOpen={(fromKeyboard) => showAgents({ runId: item.runId, stepId: gateStep(item) }, { instant: fromKeyboard })}
                    mark={<StatusDot tone="waiting" />}
                    title={item.title}
                    meta={`${item.kind === 'gate' ? 'Approval' : 'An agent asks'} · ${item.suiteName} · ${formatAgo(item.since, now).replace(/^on /, '')}`}
                    end={
                      // The row is the button; this only says what it does.
                      <span className="flex h-7 items-center rounded-sm border border-border-strong bg-bg px-2.5 text-body font-medium text-fg">
                        {item.kind === 'gate' ? 'Review' : 'Answer'}
                      </span>
                    }
                  />
                </li>
              ))}
            </ul>
          </section>
        )}

        {working.length > 0 && (
          <section aria-labelledby="agents-working" className={cn(waiting.length > 0 && 'mt-4')}>
            <SectionTitle id="agents-working" count={working.length}>
              Working
            </SectionTitle>
            <ul className="flex flex-col">
              {working.map((item) => {
                const opens = item.runId ? 'here' : elsewhere(item) ? 'away' : null;
                return (
                  <li key={item.id}>
                    <Row
                      onOpen={opens ? (fromKeyboard) => openActivity(item, fromKeyboard) : null}
                      mark={<StatusDot tone="running" pulse />}
                      title={item.label}
                      meta={`${kinds[item.kind]} · ${labelOn(item.agentId, item.modelLabel, item.model)}`}
                      end={
                        <>
                          <span className="text-caption whitespace-nowrap text-fg-tertiary tabular-nums">{formatDuration(Math.max(0, now - item.since))}</span>
                          <span className="flex w-4 justify-center text-fg-tertiary">
                            {opens === 'here' && <ChevronRight className="size-4" strokeWidth={1.75} aria-hidden />}
                            {opens === 'away' && <ArrowUpRight className="size-4" strokeWidth={1.75} aria-hidden />}
                          </span>
                        </>
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

function SectionTitle({ id, count, children }: { id: string; count: number; children: ReactNode }) {
  return (
    <h3 id={id} className="flex items-baseline gap-2 px-2 pt-2 pb-1 text-label text-fg">
      {children}
      <span className="text-caption font-normal text-fg-tertiary tabular-nums">{formatCount(count)}</span>
    </h3>
  );
}

/** One row: its mark, a title over a line of detail, and what's at its end. Clickable when it opens something. */
function Row({
  onOpen,
  mark,
  title,
  meta,
  end,
}: {
  onOpen: ((fromKeyboard: boolean) => void) | null;
  mark: ReactNode;
  title: string;
  meta: string;
  end: ReactNode;
}) {
  const body = (
    <>
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">{mark}</span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-body text-fg [overflow-wrap:anywhere]" title={title.length > 70 ? title : undefined}>
          {title}
        </span>
        <span className="block truncate text-caption text-fg-tertiary" title={meta}>
          {meta}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">{end}</span>
    </>
  );
  const layout = 'flex w-full min-w-0 items-start gap-2.5 rounded-sm px-2 py-2 text-left [&>span:last-child]:self-center';
  if (!onOpen) return <div className={layout}>{body}</div>;
  return (
    <button
      type="button"
      onClick={(event) => onOpen(event.detail === 0)}
      className={cn(layout, 'transition-colors duration-120 ease-out hover:bg-bg-muted focus-visible:bg-bg-muted')}
    >
      {body}
    </button>
  );
}

// ---- One run ----

/** A suite's name, for the run's header (the run itself carries only the suite's id). */
function useSuiteName(suiteId: SuiteId | null): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!suiteId) return;
    let live = true;
    call('suites.list', {}).then(
      (suites) => live && setName(suites.find((suite) => suite.id === suiteId)?.name ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [suiteId]);
  return name;
}

const needsYou = (run: RunInfo) => run.status === 'waiting' && (run.requests.length > 0 || run.gates.some((gate) => gate.state === 'pending'));

function RunDetail({ runId, wanted, seq, enter }: { runId: RunId; wanted: string | null; seq: number; enter: string }) {
  const { run } = useRun(runId);
  const suiteName = useSuiteName(run?.suiteId ?? null);
  const [picked, setPicked] = useState<{ seq: number; stepId: string } | null>(null);
  const stepId = run ? (picked?.seq === seq ? picked.stepId : defaultAgent(run, wanted)) : null;

  // The agent to read is settled once per opening, so the view doesn't hop from agent to agent as the run moves on.
  // A run that waits for you opens at its cards; one that works opens at the bottom, following its agent.
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stuck = useRef(false);
  const loaded = run !== null;
  useEffect(() => {
    if (!run || picked?.seq === seq) return;
    setPicked({ seq, stepId: defaultAgent(run, wanted) });
    stuck.current = !needsYou(run);
    const node = scroller.current;
    if (node) node.scrollTop = stuck.current ? node.scrollHeight : 0;
  }, [loaded, seq]);

  const follow = useCallback(() => {
    const node = scroller.current;
    if (node && stuck.current) node.scrollTop = node.scrollHeight;
  }, []);
  // The card above loads and grows too: stay at the bottom whatever grew.
  useEffect(() => {
    const inner = content.current;
    if (!inner) return;
    const observer = new ResizeObserver(follow);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [follow]);

  const back = (fromKeyboard: boolean) => showAgents({}, { instant: fromKeyboard });

  return (
    <>
      <PanelHeader
        enter={enter}
        actions={
          run && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-7 px-0"
                  aria-label="Open the suite"
                  onClick={(event) => {
                    closeAgentsPanel(event.detail === 0);
                    openSuite(run.suiteId);
                  }}
                >
                  <ArrowUpRight strokeWidth={1.75} aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Open the suite</TooltipContent>
            </Tooltip>
          )
        }
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="sm" className="ml-2 w-7 shrink-0 px-0" aria-label="All agents" onClick={(event) => back(event.detail === 0)}>
              <ArrowLeft strokeWidth={1.75} aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start">
            All agents
          </TooltipContent>
        </Tooltip>
        <h2 className="min-w-0 truncate text-body font-medium text-fg" title={suiteName ?? undefined}>
          {suiteName}
        </h2>
      </PanelHeader>
      <div
        ref={scroller}
        onScroll={(event) => {
          const node = event.currentTarget;
          stuck.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
        }}
        className={cn('min-h-0 flex-1 overflow-x-hidden overflow-y-auto', enter)}
      >
        <div ref={content}>
          <div className="px-4 pt-4 pb-6">
            <RunCard runId={runId} variant="panel" initial={run ?? undefined} />
          </div>
          {/* An action's run is a script or an MCP tool: no agent, so no transcript. */}
          {run && stepId && run.kind !== 'action' && (
            <RunTranscript run={run} stepId={stepId} onPick={(next) => setPicked({ seq, stepId: next })} onChange={follow} />
          )}
        </div>
      </div>
    </>
  );
}

/** True while `on`, and for `ms` after it turns off, so a closing layer can finish its exit. */
function useLinger(on: boolean, ms: number): boolean {
  const [shown, setShown] = useState(on);
  useEffect(() => {
    if (on) {
      setShown(true);
      return;
    }
    const timer = setTimeout(() => setShown(false), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on || shown;
}
