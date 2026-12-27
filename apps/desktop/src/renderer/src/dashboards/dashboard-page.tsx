import { openSetupChat } from '@/setup/setup-state';
import { isDeclined, type BuildProblem, type DashboardInfo, type SuiteDetail, type RunId, type RunInfo } from '@halfdesk/types';
import { AppWindow, BookOpenText, CalendarClock, Ellipsis, FileArchive, FolderOpen, History, Info, KeyRound, MessageSquare, MonitorUp, Pencil, Plug, RotateCw, Settings2, SquareTerminal, Stamp, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Kbd,
  LoadingButton,
  Notice,
  Spinner,
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useInstant,
} from '@halfdesk/ui';
import { ChatThread } from '@/chat/chat-thread';
import { SuiteContextSheet } from '@/context/context-sheet';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { prefillComposer } from '@/chat/composer-prefill';
import { call, errorMessage, listen } from '@/lib/data';
import { TopBarPortal } from '@/components/top-bar';
import { doneReviewRequest, openAppPage, takeDevPanel, takeSuiteSettings, useReviewRequest } from '@/lib/navigate';
import { hideAgents, useAgentsPanel } from '@/lib/agents-panel';
import { useDesktopActions } from '@/suites/desktop-actions';
import { useDevMode } from '@/suites/dev-mode';
import { useHotkey } from '@/lib/use-hotkey';
import { isActive, needsSetup } from '@/suites/describe';
import { SuiteProblems } from '@/suites/suite-problems';
import { SuiteSettings } from '@/suites/suite-settings';
import { useSafety } from '@/suites/safety-card';
import { hasSetup, SetupTab, useSuiteSetup, type SetupState } from '@/suites/setup-tab';
import { keyNeedTitle, KeyNeedFix, needingAction } from '@/suites/key-need';
import { useRuns } from '@/suites/use-runs';
import { LearningNotices, useLearning } from '@/suites/learning';
import { SchedulesSheet } from '@/schedules/suite-schedules';
import { PendingReviews } from '@/suites/review-card';
import { ApprovalsSheet, pendingGates, type ApprovalFocus } from './approvals-sheet';
import { ChangesView } from './changes-view';
import { RunsSection } from './runs-section';
import { choiceParams, CreateOptions, useAgents, type CreateChoice } from './create-suite';
import { DashboardFrame, type FrameError, type FrameHost } from './dashboard-frame';
import { PreviewBar } from './preview-bar';
import { useReviewPreview } from './review-preview';
import { DevPanel } from './dev-panel';
import { fixRequest, problemPlace, runtimeFixRequest } from './describe';
import { EditBox } from './edit-box';
import { ExportDialog } from './export-dialog';
import { useMarketMenu } from '@/market/actions';
import { SuggestionBar } from './suggestion-bar';
import { adjustText, useSuggestionFlow, type SuggestionFlow, type SuggestionNotice } from './suggestion-state';
import type { DashboardState } from './use-dashboard';

type Panel = 'approvals' | 'chat' | 'history' | 'settings' | 'schedules' | 'context' | 'dev';

const panelTitles: Record<Panel, string> = {
  approvals: 'Approvals',
  chat: 'Chat',
  history: 'History',
  settings: 'Settings',
  schedules: 'Schedules',
  context: 'Context',
  dev: 'Developer',
};

/**
 * A Created suite: its dashboard fills the work area. The window's top bar is its bar too (one bar, DESIGN.md
 * "Dashboards"): the request box (Edit) goes in its middle, and Approvals (M5b), History, Chat and a menu (Edit suite,
 * Context, Settings, Reload, Open folder and the rest) before the app's own buttons. Approvals, History, Chat and
 * Settings open in one panel on the right, over the dashboard, so the frame never resizes. Approvals holds what only
 * the user's click here can decide: every pending gate across the runs, and a "Safety settings changed" card. Build
 * problems, a Create that fell back and the frame's own errors float at the bottom left, for the same reason. While
 * setup is missing, the Setup form comes first.
 *
 * A chat change waiting for Keep or Discard can be previewed: the frame runs its proposed version, with the preview bar
 * at the bottom. The waiting list, Approvals, a review card and the chat ask for it (`showReview`), or for the
 * change's card, which opens the chat on it (History when this suite's chat doesn't hold it).
 */
export function DashboardPage({
  suite,
  onSuite,
  dashboard,
  onRemoved,
  instant,
  onEdit,
}: {
  suite: SuiteDetail;
  onSuite: (suite: SuiteDetail) => void;
  dashboard: DashboardState;
  onRemoved: () => void;
  /** Opened from the keyboard: appear at once. */
  instant: boolean;
  /** Opens the suite editor (M6, also P). */
  onEdit: (fromKeyboard: boolean) => void;
}) {
  const { info, error: infoError, retry } = dashboard;
  const setup = useSuiteSetup(suite, onSuite);
  // The list's row menu → Settings opens the suite on its Settings panel.
  const [panel, setPanel] = useState<Panel | null>(() => (takeSuiteSettings(suite.id) ? 'settings' : takeDevPanel(suite.id) ? 'dev' : null));
  const [panelInstant, setPanelInstant] = useState(false);
  // M6d: More → Export suite, opened by pointer or from the keyboard.
  const [exporting, setExporting] = useState<{ instant: boolean } | null>(null);
  // M6e: More → Open in its own window, and Create desktop shortcut. Its notice floats with the page's others.
  const desktop = useDesktopActions(suite, { floating: true });
  const [chatOpened, setChatOpened] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [layers, setLayers] = useState<Record<string, boolean>>({});
  const [frameError, setFrameError] = useState<(FrameError & { count: number }) | null>(null);
  const [focus, setFocus] = useState<ApprovalFocus | null>(null);
  const editRef = useRef<HTMLInputElement>(null);
  const { runs, error: runsError, retry: retryRuns, put } = useRuns(suite.id);
  const safety = useSafety(suite.id);
  const learning = useLearning(suite.id);
  const pending = pendingGates(runs);
  // Chat changes waiting for Keep or Discard, and the one the frame previews.
  const preview = useReviewPreview(suite.id, info?.buildId ?? null);
  const approvals = pending.length + preview.pending.length + (safety.changes.length > 0 ? 1 : 0);
  // M6b: suggested updates. While one waits, the frame runs its draft and the bar floats over the frame.
  const suggestions = useSuggestionFlow(suite.id, info?.buildId ?? null);
  const [barHeights, setBarHeights] = useState({ suggestion: 0, preview: 0 });
  const barHeight = Math.max(barHeights.suggestion, barHeights.preview);
  // M8b: developer mode, for a suite imported from a folder on this computer. Its panel and bar button show while it's on.
  const dev = useDevMode(suite.id);
  const devOn = dev.status?.on ?? false;

  const open = (next: Panel | null, fromKeyboard: boolean) => {
    setPanelInstant(fromKeyboard);
    setPanel(next);
    if (next === 'chat') setChatOpened(true);
    // One drawer on the right at a time: the Agents panel and this one never stack, so closing one never uncovers the other.
    if (next) hideAgents();
  };
  const agentsOpen = useAgentsPanel().open;
  useEffect(() => {
    if (agentsOpen) setPanel(null);
  }, [agentsOpen]);
  const toggle = (next: Panel, fromKeyboard: boolean) => open(panel === next ? null : next, fromKeyboard);
  // Connect, opened on a row: a key a run failed for (its field open and marked, with why), or the first missing one.
  const [connectAt, setConnectAt] = useState<{ id: string | null; seq: number; open?: boolean; reason: string | null } | null>(null);
  const openConnect = (key: string | null, fromKeyboard = false) => {
    const declared = key ? suite.declares.keys.find((item) => item.name === key) : undefined;
    const run = key ? runs?.find((item) => item.status === 'failed' && item.needsKey?.name === key) : undefined;
    const action = run?.needsKey ? needingAction(run, run.needsKey) : null;
    setConnectAt((current) => ({
      id: declared ? `key:${declared.name}` : null,
      seq: (current?.seq ?? 0) + 1,
      open: Boolean(declared),
      reason: declared ? `${suite.name} needs your ${declared.title}${action ? ` for ${action}` : ''}. Paste it below and save; it goes straight to your keychain.` : null,
    }));
    open('settings', fromKeyboard);
  };
  const toggleApprovals = (fromKeyboard: boolean) => {
    setFocus(null);
    toggle('approvals', fromKeyboard);
  };
  // The frame's `approvals.show` (its run panel's Review): the sheet opens on that gate.
  const host: FrameHost = {
    openApprovals: (target: { runId: RunId; stepId: string }) => {
      setFocus({ ...target, at: Date.now() });
      open('approvals', false);
    },
    // A run the dashboard started was refused until something is connected, or the frame asked (`connect.show`, on the
    // key a run failed for): the settings sheet opens on Connect, at that key or the first missing row.
    openConnect: (key) => openConnect(key ?? null),
    // M11: the checklist's row or Continue setup: the suite's page shows the setup chat there.
    openSetup: (item) => openSetupChat(suite.id, item ?? null),
  };
  const layer = (name: string) => (isOpen: boolean) => setLayers((current) => (current[name] === isOpen ? current : { ...current, [name]: isOpen }));

  // A change's card asked for: found in the side panel, scrolled to and marked; History when the chat doesn't hold it.
  const panelRef = useRef<HTMLElement>(null);
  const [reveal, setReveal] = useState<{ reviewId: string; where: 'chat' | 'history' } | null>(null);
  useEffect(() => {
    if (!reveal) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      const card = panelRef.current?.querySelector<HTMLElement>(`[data-review-id="${CSS.escape(reveal.reviewId)}"]`);
      if (card && card.getClientRects().length > 0) {
        window.clearInterval(timer);
        markCard(card);
        setReveal(null);
        return;
      }
      // The chat loads its history first; past that, the card isn't in it.
      if (++tries < REVEAL_TRIES) return;
      window.clearInterval(timer);
      if (reveal.where === 'chat') {
        open('history', false);
        setReveal({ reviewId: reveal.reviewId, where: 'history' });
      } else {
        setReveal(null);
      }
    }, REVEAL_EVERY);
    return () => window.clearInterval(timer);
  }, [reveal]);

  const showCard = (reviewId: string) => {
    open('chat', false);
    setReveal({ reviewId, where: 'chat' });
  };

  const request = useReviewRequest(suite.id);
  useEffect(() => {
    if (!request) return;
    doneReviewRequest(request);
    const { reviewId, show } = request;
    if (!reviewId) {
      preview.back();
      return;
    }
    if (show === 'card') {
      showCard(reviewId);
      return;
    }
    // The preview takes the whole frame, so the side panel closes. A change that can't be previewed shows its card.
    void preview.start(reviewId).then((started) => (started ? open(null, false) : showCard(reviewId)));
  }, [request]);

  useHotkey('a', () => toggleApprovals(true));
  useHotkey('h', () => toggle('history', true));
  useHotkey('c', () => toggle('chat', true));
  useHotkey('e', () => editRef.current?.focus());

  // The chat's `dev.show` while this dashboard is open (App asked for the panel just before).
  useEffect(
    () =>
      listen((event) => {
        if (event.name === 'dev.show' && event.payload.suiteId === suite.id && takeDevPanel(suite.id)) open('dev', false);
      }),
    [suite.id],
  );

  // Turned off (here, in Settings or from the chat): its panel closes. A turn-on that failed stays open with its reason.
  const wasOn = useRef(devOn);
  useEffect(() => {
    if (wasOn.current && !devOn && panel === 'dev') setPanel(null);
    wasOn.current = devOn;
  }, [devOn, panel]);

  // Escape closes the panel. Text fields and open layers keep it first. With no panel open it does nothing here: a
  // dashboard is an app of its own, so Escape never leaves it (SuiteView).
  useEffect(() => {
    if (!panel) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      event.preventDefault();
      open(null, true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [panel]);

  const job = info?.job ?? null;
  const building = info?.status === 'building';
  const ready = !suite.needsSetup || !setup.enabled;
  const broken = suite.problems.length > 0;
  // The History list follows each finished job and each new build.
  const historyVersion = `${job?.id}-${job?.status}-${info?.buildId}-${info?.status}`;

  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-col',
        // Arriving from the chat (Create finished) or the list: the page settles in; the frame fades in on its own once ready.
        !instant &&
          'transition-[opacity,transform] duration-240 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-120 motion-reduce:starting:translate-y-0',
      )}
    >
      {/* The page's parts of the top bar: the request box in its middle, its buttons before the app's own. */}
      <TopBarPortal slot="middle">
        <div className={cn('flex min-w-0 flex-1 @max-[48px]:invisible', !instant && barEnter)}>
          <EditBox
            suiteId={suite.id}
            job={job}
            inputRef={editRef}
            buildFailed={info?.status === 'failed'}
            onShowHistory={() => open('history', false)}
            onLayer={layer('progress')}
          />
        </div>
      </TopBarPortal>
      <TopBarPortal slot="actions">
        <div className={cn('flex items-center gap-0.5', !instant && barEnter)}>
          <ApprovalsButton
            count={approvals}
            gates={pending.length}
            reviews={preview.pending.length}
            safety={safety.changes.length > 0}
            active={panel === 'approvals'}
            onClick={toggleApprovals}
          />
          <PanelButton icon={History} label="History" shortcut="H" active={panel === 'history'} onClick={(kb) => toggle('history', kb)} />
          <PanelButton icon={MessageSquare} label="Chat" shortcut="C" active={panel === 'chat'} onClick={(kb) => toggle('chat', kb)} />
          {devOn && (
            <PanelButton
              icon={SquareTerminal}
              label="Developer"
              active={panel === 'dev'}
              waiting={dev.status?.waiting != null || dev.status?.held != null}
              onClick={(kb) => toggle('dev', kb)}
            />
          )}
          <PageMenu
            suite={suite}
            settingsOpen={panel === 'settings' || panel === 'schedules' || panel === 'context'}
            onContext={(kb) => open('context', kb)}
            onConnect={
              hasSetup(suite)
                ? (kb) => {
                    setConnectAt(null);
                    open('settings', kb);
                  }
                : null
            }
            onSettings={(kb) => open('settings', kb)}
            onSchedules={(kb) => open('schedules', kb)}
            onEdit={onEdit}
            onReload={() => {
              setFrameError(null);
              setReloads((n) => n + 1);
            }}
            folder={suite.folder}
            onLayer={layer('menu')}
            onExport={(kb) => setExporting({ instant: kb })}
            desktop={desktop}
            dev={dev.status?.available ? { on: devOn } : null}
            onDev={(kb) => {
              if (!devOn) void dev.set(true);
              open('dev', kb);
            }}
          />
        </div>
      </TopBarPortal>

      {/* A size container: the notices read its width to stand clear of the kit's sidebar nav. */}
      <div className="@container relative min-h-0 flex-1 overflow-hidden">
        {broken ? (
          <Column>
            <SuiteProblems suite={suite} onSuite={onSuite} />
          </Column>
        ) : !ready ? (
          <SetupFirst suite={suite} setup={setup} />
        ) : !info ? (
          infoError ? (
            <EmptyState
              icon={TriangleAlert}
              title="Couldn’t load the dashboard"
              action={
                <Button variant="primary" onClick={retry}>
                  Try again
                </Button>
              }
            >
              {infoError}
            </EmptyState>
          ) : null
        ) : info.buildId ? (
          <DashboardFrame
            key={suite.id}
            suiteId={suite.id}
            draft={suggestions.shown}
            reviewId={preview.shown}
            // Developer mode reaches a frame in its hello, so switching it loads the frame again. A preview is laid over
            // the dashboard's build, so a new build rebuilds it.
            version={`${preview.shown ? `review-${preview.shown}-${info.buildId}` : (suggestions.shown?.version ?? info.buildId)}-${reloads}-${devOn ? 'dev' : ''}`}
            dev={devOn}
            waiting={info.waitingForKeyring ?? false}
            job={job}
            title={`${suite.name} dashboard`}
            host={host}
            onError={(error, origin) => {
              // A preview's problem shows in its bar. A suggestion's draft that breaks is set aside with its own notice.
              // The dashboard's own errors keep theirs.
              if (origin.reviewId) {
                preview.fail(origin.reviewId, { message: error.message, loaded: origin.loaded });
                return;
              }
              if (origin.draft && suggestions.fail(origin.draft, error.message)) return;
              setFrameError((current) => ({ ...error, count: current?.message === error.message ? current.count + 1 : 1 }));
            }}
          />
        ) : info.status === 'failed' ? (
          <FirstBuildFailed suite={suite} info={info} />
        ) : (
          <FirstBuild />
        )}

        {building && info?.buildId && (
          <div role="progressbar" aria-label="Rebuilding the dashboard" className="pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden">
            <div className="indeterminate h-full w-1/4 bg-fg-tertiary" />
          </div>
        )}

        {/* Clicks inside the frame never reach this document, so an open menu or popover gets this to close on. */}
        {Object.values(layers).some(Boolean) && <div aria-hidden className="absolute inset-0 z-10" />}

        {/* More works on every state of the page, so the stack is there for its notice even before the dashboard is. */}
        <Notices lift={ready && !broken && info?.buildId && barHeight ? barHeight + 8 : 0}>
          {ready && !broken && info && (
            <>
              {info.status === 'failed' && info.buildId && <BuildFailedNotice suite={suite} info={info} />}
              <FellBackNotice suite={suite} info={info} onDescribe={() => editRef.current?.focus()} />
              {frameError && <FrameErrorNotice suite={suite} info={info} error={frameError} onDismiss={() => setFrameError(null)} />}
              <RunFailedNotice runs={runs} suiteName={suite.name} onConnect={hasSetup(suite) ? (key) => openConnect(key) : null} />

              <SuggestionNotices flow={suggestions} />
              <LearningNotices suiteId={suite.id} learning={learning} />
            </>
          )}
          {desktop.notice}
          {/* Mounted in the stack, so its "Exported" notice floats here. */}
          <ExportDialog suite={suite} open={exporting !== null} instant={exporting?.instant} onOpenChange={(next) => !next && setExporting(null)} floating />
        </Notices>

        {ready && !broken && info?.buildId && (
          <SuggestionBar
            flow={suggestions}
            hidden={preview.previewed !== null}
            panelOpen={panel !== null}
            panelInstant={panelInstant}
            onHeight={(height) => setBarHeights((current) => ({ ...current, suggestion: height }))}
            onAdjust={(suggestion, fromKeyboard) => {
              // The chat opens with the message started; the user says what to change, and the chat agent revises it.
              prefillComposer(suite.id, adjustText(suggestion.title), { suggestionId: suggestion.id });
              open('chat', fromKeyboard);
            }}
          />
        )}
        {ready && !broken && info?.buildId && (
          <PreviewBar
            preview={preview}
            panelOpen={panel !== null}
            panelInstant={panelInstant}
            onHeight={(height) => setBarHeights((current) => ({ ...current, preview: height }))}
          />
        )}

        <SidePanel panel={panel} instant={panelInstant} onClose={(kb) => open(null, kb)} panelRef={panelRef}>
          {panel === 'approvals' && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ApprovalsSheet
                suite={suite}
                runs={runs}
                reviews={preview.pending}
                onRun={put}
                focus={focus}
                safetyChanges={safety.changes}
                onSafety={safety.setState}
                onSuite={onSuite}
              />
            </div>
          )}
          {chatOpened && (
            <div className={cn('flex min-h-0 flex-1 flex-col', panel !== 'chat' && 'hidden')}>
              <ChatThread chatId={suite.id} />
            </div>
          )}
          {panel === 'history' && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <PendingReviews suiteId={suite.id} className="border-b border-border px-4 pt-4 pb-5" />
              <section aria-label="Changes" className="border-b border-border">
                <h3 className="px-4 pt-4 text-label text-fg">Changes</h3>
                <ChangesView suiteId={suite.id} version={historyVersion} now={Date.now()} />
              </section>
              <RunsSection suiteId={suite.id} runs={runs} error={runsError} onRetry={retryRuns} workflows={suite.workflows ?? null} now={Date.now()} onRun={put} />
            </div>
          )}
          {panel === 'settings' && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <SettingsSheet suite={suite} setup={setup} onSuite={onSuite} onRemoved={onRemoved} connectAt={connectAt} />
            </div>
          )}
          {panel === 'schedules' && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <SchedulesSheet suite={suite} runs={runs} />
            </div>
          )}
          {panel === 'context' && (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <SuiteContextSheet suite={suite} />
            </div>
          )}
          {panel === 'dev' && <DevPanel suiteId={suite.id} status={dev.status} busy={dev.busy} error={dev.error} onTurnOff={() => void dev.set(false)} />}
        </SidePanel>
      </div>
    </div>
  );
}

/** How often, and how many times, the side panel is searched for a change's card while its list loads (about 2s). */
const REVEAL_EVERY = 150;
const REVEAL_TRIES = 14;

/**
 * Brings a change's card into view in its panel and marks it like a gate the Approvals sheet opens on, until the next
 * click. It takes focus without its buttons, so a key the user meant for something else can't keep or discard it.
 */
function markCard(card: HTMLElement): void {
  let scroller = card.parentElement;
  while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
  if (scroller) {
    const top = scroller.scrollTop + card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ top, behavior: still ? 'auto' : 'smooth' });
  }
  card.dataset['marked'] = '';
  card.focus({ preventScroll: true });
  window.addEventListener('pointerdown', () => delete card.dataset['marked'], { once: true, capture: true });
}

/** The page's parts of the top bar settle in with the page (DESIGN.md: state changes, 180ms). */
const barEnter = 'transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120';
/** When the top bar is short of room (its `data-compact`, components/top-bar.tsx) a button keeps its icon; its name stays in the tooltip. */
const compactLabel = 'group-data-[compact]/bar:hidden';

function PanelButton({
  icon: Icon,
  label,
  shortcut,
  active,
  waiting = false,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  shortcut?: string;
  active: boolean;
  /** Something in it waits for the user (Developer: a save in the review, or held by a run): the waiting dot. */
  waiting?: boolean;
  onClick: (fromKeyboard: boolean) => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={active}
          aria-label={label}
          className={cn('group-data-[compact]/bar:w-7 group-data-[compact]/bar:px-0', active && 'bg-bg-emphasis text-fg enabled:hover:bg-bg-emphasis')}
          onClick={(event) => onClick(event.detail === 0)}
        >
          <Icon strokeWidth={1.75} aria-hidden />
          <span data-bar-label className={compactLabel}>
            {label}
          </span>
          {waiting && <StatusDot tone="waiting" className="transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        {waiting ? `${label}: a save waits for your review` : active ? `Close ${label.toLowerCase()}` : `Open ${label.toLowerCase()}`}
        {shortcut && <Kbd variant="inverse">{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Approvals, with the count of what waits for the user's click: amber only when something does (DESIGN.md: colour is
 * state). The count settles in when it first appears; the button's width change is the bar's only movement.
 */
function ApprovalsButton({
  count,
  gates,
  reviews,
  safety,
  active,
  onClick,
}: {
  count: number;
  gates: number;
  /** Chat changes waiting for Keep or Discard. */
  reviews: number;
  safety: boolean;
  active: boolean;
  onClick: (fromKeyboard: boolean) => void;
}) {
  const parts = [gates > 0 && (gates === 1 ? '1 gate' : `${gates} gates`), reviews > 0 && (reviews === 1 ? '1 change' : `${reviews} changes`), safety && 'a safety change'].filter(
    (part): part is string => Boolean(part),
  );
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={active}
          aria-label={count > 0 ? `Approvals, ${count} waiting` : 'Approvals'}
          className={cn('group-data-[compact]/bar:px-1.5', active && 'bg-bg-emphasis text-fg enabled:hover:bg-bg-emphasis')}
          onClick={(event) => onClick(event.detail === 0)}
        >
          <Stamp strokeWidth={1.75} aria-hidden />
          <span data-bar-label className={compactLabel}>
            Approvals
          </span>
          {count > 0 && (
            <span className="flex items-center gap-1.5 pl-0.5 text-fg tabular-nums transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120">
              <StatusDot tone="waiting" />
              {count}
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        {count > 0 ? `${what[0]!.toUpperCase()}${what.slice(1)} ${count === 1 ? 'waits' : 'wait'} for you` : 'Nothing waits for your approval'}{' '}
        <Kbd variant="inverse">A</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

function PageMenu({
  suite,
  settingsOpen,
  onContext,
  onConnect,
  onSettings,
  onSchedules,
  onEdit,
  onReload,
  folder,
  onLayer,
  onExport,
  desktop,
  dev,
  onDev,
}: {
  suite: Pick<SuiteDetail, 'id' | 'name'>;
  settingsOpen: boolean;
  onContext: (fromKeyboard: boolean) => void;
  /** Keys, sign-ins and what a run needs: the Settings panel opened on Connect. Null for a suite that needs nothing. */
  onConnect: ((fromKeyboard: boolean) => void) | null;
  onSettings: (fromKeyboard: boolean) => void;
  onSchedules: (fromKeyboard: boolean) => void;
  onEdit: (fromKeyboard: boolean) => void;
  onReload: () => void;
  folder: string;
  onLayer: (open: boolean) => void;
  onExport: (fromKeyboard: boolean) => void;
  desktop: Pick<ReturnType<typeof useDesktopActions>, 'createShortcut' | 'openWindow' | 'openWindowLabel'>;
  /** M8b: developer mode, for a suite imported from a folder; null for any other. */
  dev: { on: boolean } | null;
  onDev: (fromKeyboard: boolean) => void;
}) {
  const instant = useInstant();
  const [error, setError] = useState<string | null>(null);
  // The menu gives focus back to its button as it closes. That focus doesn't bring the tooltip back over what the choice
  // opened (the side panel's header and X); hovering or tabbing to the button still shows it.
  const [tooltip, setTooltip] = useState(false);
  const returning = useRef(false);
  // M8: "Update available" and "Send for review…", when they apply.
  const market = useMarketMenu(suite);
  return (
    <>
    <DropdownMenu onOpenChange={onLayer}>
      <Tooltip open={tooltip} onOpenChange={(next) => setTooltip(next && !returning.current)}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-label="More"
              className={cn('w-7 px-0', settingsOpen && 'bg-bg-emphasis text-fg enabled:hover:bg-bg-emphasis', error && 'text-status-failed')}
              {...instant.trigger}
            >
              <Ellipsis strokeWidth={1.75} aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">
          {error ? `Couldn’t open the folder: ${error}` : 'Edit suite, context, connect, settings, schedules, reload, export, desktop shortcut and folder'}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        instant={instant.instant}
        align="end"
        {...instant.content}
        onCloseAutoFocus={() => {
          // Runs just before Radix focuses the button, in the same task.
          returning.current = true;
          window.setTimeout(() => {
            returning.current = false;
          });
        }}
      >
        <DropdownMenuItem onSelect={() => onEdit(instant.instant)}>
          <Pencil strokeWidth={1.75} aria-hidden />
          Edit suite
          <Kbd className="ml-auto">P</Kbd>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onContext(instant.instant)}>
          <BookOpenText strokeWidth={1.75} aria-hidden />
          Context
        </DropdownMenuItem>
        {onConnect && (
          <DropdownMenuItem onSelect={() => onConnect(instant.instant)}>
            <Plug strokeWidth={1.75} aria-hidden />
            Connect
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => onSettings(instant.instant)}>
          <Settings2 strokeWidth={1.75} aria-hidden />
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSchedules(instant.instant)}>
          <CalendarClock strokeWidth={1.75} aria-hidden />
          Schedules
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onReload}>
          <RotateCw strokeWidth={1.75} aria-hidden />
          Reload dashboard
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onExport(instant.instant)}>
          <FileArchive strokeWidth={1.75} aria-hidden />
          Export suite
        </DropdownMenuItem>
        {dev && (
          <DropdownMenuItem onSelect={() => onDev(instant.instant)}>
            <SquareTerminal strokeWidth={1.75} aria-hidden />
            {dev.on ? 'Developer panel' : 'Turn on developer mode'}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={desktop.openWindow}>
          <AppWindow strokeWidth={1.75} aria-hidden />
          {desktop.openWindowLabel}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={desktop.createShortcut}>
          <MonitorUp strokeWidth={1.75} aria-hidden />
          Create desktop shortcut
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            setError(null);
            void call('files.open', { path: folder }).catch((cause: unknown) => {
              // The tooltip is where the reason shows; nothing else opened, so it covers nothing.
              setError(errorMessage(cause));
              setTooltip(true);
            });
          }}
        >
          <FolderOpen strokeWidth={1.75} aria-hidden />
          Open folder
        </DropdownMenuItem>
        {market.items}
      </DropdownMenuContent>
    </DropdownMenu>
    {market.layers}
    </>
  );
}

/** The right-hand panel: Approvals, Chat, History, Settings, Schedules, Context or Developer. It slides over the dashboard, so the frame keeps its size. */
function SidePanel({
  panel,
  instant,
  onClose,
  panelRef,
  children,
}: {
  panel: Panel | null;
  instant: boolean;
  onClose: (fromKeyboard: boolean) => void;
  panelRef: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  // The title stays while the panel slides out.
  const [title, setTitle] = useState<Panel>('chat');
  useEffect(() => {
    if (panel) setTitle(panel);
  }, [panel]);
  return (
    <aside
      ref={panelRef}
      aria-label={panelTitles[panel ?? title]}
      inert={!panel || undefined}
      data-instant={instant || undefined}
      className={cn(
        'absolute inset-y-0 right-0 z-20 flex w-[400px] max-w-[calc(100%-96px)] flex-col border-l border-border bg-bg shadow-layer',
        'transition-[transform,opacity] duration-240 ease-out motion-reduce:transition-opacity motion-reduce:duration-120 data-instant:transition-none',
        panel ? 'translate-x-0' : 'translate-x-[calc(100%+24px)] duration-180 motion-reduce:translate-x-0 motion-reduce:opacity-0',
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border pr-2 pl-4">
        <h2 className="text-body font-medium text-fg">{panelTitles[panel ?? title]}</h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="sm" className="w-7 px-0" aria-label="Close panel" onClick={(event) => onClose(event.detail === 0)}>
              <X strokeWidth={1.75} aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end" className="flex items-center gap-2">
            Close <Kbd variant="inverse">Esc</Kbd>
          </TooltipContent>
        </Tooltip>
      </div>
      {/* A panel that crashes shows a calm error with Try again; the dashboard and the other panels keep working. */}
      <ErrorBoundary title="This panel stopped working" resetKey={panel}>
        {children}
      </ErrorBoundary>
    </aside>
  );
}

/** Settings as they were in the action panel: setup (when the suite asks for any), then mode, agent, approvals, source, remove. */
function SettingsSheet({
  suite,
  setup,
  onSuite,
  onRemoved,
  connectAt,
}: {
  suite: SuiteDetail;
  setup: SetupState;
  onSuite: (suite: SuiteDetail) => void;
  onRemoved: () => void;
  /** The row Connect opens on, and why. */
  connectAt: { id: string | null; seq: number; open?: boolean; reason: string | null } | null;
}) {
  const { runs } = useRuns(suite.id);
  const running = runs?.[0] ? isActive(runs[0]) : false;
  return (
    <>
      {hasSetup(suite) && (
        // "Connect" everywhere: the More menu's item, the failed run's button and the suites' own words lead here.
        <section aria-label="Connect" className="border-b border-border">
          <h3 className="px-4 pt-4 text-label text-fg">Connect</h3>
          <SetupTab suite={suite} state={setup} focus={connectAt} reason={connectAt?.reason ?? null} />
        </section>
      )}
      <SuiteSettings suite={suite} running={running} onSuite={onSuite} onRemoved={onRemoved} />
    </>
  );
}

function Column({ children }: { children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[640px] px-6 pt-8 pb-16">{children}</div>
    </div>
  );
}

/** Setup comes first: the dashboard opens once the required keys and details are in. */
function SetupFirst({ suite, setup }: { suite: SuiteDetail; setup: SetupState }) {
  return (
    <Column>
      <h2 className="text-title text-fg">Finish setup</h2>
      <p className="mt-1 text-body text-fg-secondary">
        {suite.name} needs these before it can run. The dashboard opens as soon as they’re in. Keys stay in your keychain.
      </p>
      <div className="-mx-4 mt-2">
        <SetupTab suite={suite} state={setup} />
      </div>
    </Column>
  );
}

/** The first build is on its way: nothing to keep showing yet. */
function FirstBuild() {
  return (
    <div className="flex h-full items-center justify-center px-6 pb-12">
      <div className="flex max-w-[400px] flex-col items-center text-center">
        <Spinner className="size-5 text-fg-tertiary" />
        <h2 className="mt-4 text-title-sm text-fg">Building the dashboard</h2>
        <p className="mt-1 text-body text-fg-secondary">It compiles once, then opens here. Later changes rebuild it while the last version stays on screen.</p>
      </div>
    </div>
  );
}

function useFixRequest(suite: SuiteDetail, info: DashboardInfo) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = info.job?.status === 'working';
  const ask = async () => {
    setBusy(true);
    setError(null);
    try {
      await call('dashboards.change', { suiteId: suite.id, request: fixRequest(info.problems) });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, working, ask };
}

/** No build has ever worked: the problems, and the agent to fix them. */
function FirstBuildFailed({ suite, info }: { suite: SuiteDetail; info: DashboardInfo }) {
  const fix = useFixRequest(suite, info);
  return (
    <Column>
      <h2 className="flex items-center gap-2 text-title-sm text-fg">
        <StatusDot tone="failed" />
        The dashboard didn’t build
      </h2>
      <p className="mt-1 text-body text-fg-secondary">
        Its code in <span className="font-mono text-mono">dashboard/</span> has problems, so there’s nothing to show yet. The agent can fix them, or
        you can edit the files yourself: it rebuilds whenever they change.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <LoadingButton variant="primary" loading={fix.busy} disabled={fix.working} onClick={() => void fix.ask()}>
          Ask the agent to fix it
        </LoadingButton>
        <Button onClick={() => void call('files.open', { path: suite.folder }).catch(() => {})}>
          <FolderOpen strokeWidth={1.75} aria-hidden />
          Open folder
        </Button>
        {fix.working && <span className="text-caption text-fg-tertiary">An edit is running; it shows in the bar above.</span>}
      </div>
      {fix.error && (
        <Notice tone="failed" className="mt-3">
          {fix.error}
        </Notice>
      )}
      <ProblemList problems={info.problems} fold={10} className="mt-6 border-t border-border pt-4" />
    </Column>
  );
}

function ProblemList({ problems, fold, className }: { problems: BuildProblem[]; fold: number; className?: string }) {
  const [all, setAll] = useState(false);
  const shown = all || problems.length <= fold + 2 ? problems : problems.slice(0, fold);
  return (
    <div className={className}>
      <ul aria-label="Build problems" className="flex flex-col gap-2.5 select-text">
        {shown.map((problem, index) => (
          <li key={`${problemPlace(problem)}-${index}`} className="min-w-0">
            <p className="font-mono text-caption text-fg [overflow-wrap:anywhere]">{problemPlace(problem)}</p>
            <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">{problem.message}</p>
          </li>
        ))}
      </ul>
      {shown.length < problems.length && (
        <button type="button" className="mt-3 text-caption text-fg underline underline-offset-2" onClick={() => setAll(true)}>
          Show all {problems.length}
        </button>
      )}
    </div>
  );
}

/**
 * The floating notices' stack, bottom left, over the frame (so the frame never resizes for them). From 1100px of room,
 * where the kit shows its 184px sidebar nav, the stack starts right of it, so it never covers the nav's items (QA:
 * notices blocked Activity and Settings). While the suggestion
 * bar shows, the stack stands above it (`lift`, its height and a gap), moving with the bar's own rise. A stack taller
 * than the room left scrolls instead of running off the top, held at its newest end (the reversed column); its
 * padding leaves room for the cards' shadows.
 */
function Notices({ lift = 0, children }: { lift?: number; children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute bottom-0 left-0 z-10 flex max-h-full w-[min(472px,100%)] flex-col-reverse overflow-y-auto overscroll-contain p-4 transition-transform duration-200 ease-out motion-reduce:transition-none @min-[1100px]:left-[184px]"
      style={{ transform: lift ? `translateY(${-lift}px)` : undefined, maxHeight: lift ? `calc(100% - ${lift}px)` : undefined }}
    >
      <div className="flex flex-col gap-2 [&>*]:pointer-events-auto">{children}</div>
    </div>
  );
}

/**
 * What happened to a suggestion after it left the bar: its draft broke in the frame (it's set aside, and the frame is
 * back on the dashboard or the next draft), or Accept was refused (outdated, for one). Neutral: nothing here is
 * broken in the user's dashboard.
 */
function SuggestionNotices({ flow }: { flow: SuggestionFlow }) {
  return flow.notices.map((notice: SuggestionNotice) => (
    <FloatingNotice key={notice.id} icon={notice.kind === 'failed' ? TriangleAlert : Info} onDismiss={() => flow.dismissNotice(notice.id)}>
      <p className="line-clamp-2 text-body text-fg [overflow-wrap:anywhere]" title={notice.title.length > 80 ? notice.title : undefined}>
        {notice.kind === 'failed' ? `The suggested update “${notice.title}” didn’t load` : `“${notice.title}” wasn’t applied`}
      </p>
      {notice.kind === 'failed' && <p className="mt-0.5 text-caption text-fg-secondary">Its draft hit an error, so it was set aside. Your dashboard is unchanged.</p>}
      <p
        className={cn('mt-1 line-clamp-3 text-caption text-fg-secondary [overflow-wrap:anywhere]', notice.kind === 'failed' && 'font-mono')}
        title={notice.message.length > 120 ? notice.message : undefined}
      >
        {notice.message}
      </p>
    </FloatingNotice>
  ));
}

function FloatingNotice({
  icon: Icon,
  tone,
  onDismiss,
  children,
}: {
  icon?: LucideIcon;
  tone?: 'failed';
  onDismiss?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      role={tone === 'failed' ? 'alert' : 'status'}
      className="flex min-w-0 items-start gap-2.5 rounded-md border border-border bg-bg p-3 shadow-layer transition-[opacity,transform] duration-180 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0"
    >
      {tone === 'failed' ? (
        <StatusDot tone="failed" className="mt-1.5" />
      ) : (
        Icon && <Icon className="mt-0.5 size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      )}
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss && (
        <Button variant="ghost" size="sm" className="-mt-1 -mr-1.5 h-6 w-6 shrink-0 px-0" aria-label="Dismiss" onClick={onDismiss}>
          <X strokeWidth={1.75} aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** The running dashboard reported an error: what it said, and the agent to fix it (the same change job as the Edit box). */
function FrameErrorNotice({
  suite,
  info,
  error,
  onDismiss,
}: {
  suite: SuiteDetail;
  info: DashboardInfo;
  error: FrameError & { count: number };
  onDismiss: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const working = info.job?.status === 'working';
  const ask = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await call('dashboards.change', { suiteId: suite.id, request: runtimeFixRequest(error) });
      // The job shows in the Edit box from here.
      onDismiss();
    } catch (cause) {
      setFailed(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FloatingNotice icon={TriangleAlert} onDismiss={onDismiss}>
      <p className="text-body text-fg">The dashboard hit an error{error.count > 1 ? ` (${error.count} times)` : ''}</p>
      <p className="mt-0.5 line-clamp-2 font-mono text-caption text-fg-secondary [overflow-wrap:anywhere]" title={error.message}>
        {error.message}
      </p>
      {failed && (
        <Notice tone="failed" className="mt-2">
          {failed}
        </Notice>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <LoadingButton size="sm" loading={busy} disabled={working} onClick={() => void ask()}>
          Ask the agent to fix it
        </LoadingButton>
        {working && <span className="text-caption text-fg-tertiary">An edit is running.</span>}
      </div>
    </FloatingNotice>
  );
}

/**
 * The suite's latest run failed (M6b): say so over any dashboard, built before M6b or not, with the step that failed
 * and its own words. Try again goes on from that step; a missing tool, key or file points to Connect (Environment for a
 * suite that declares nothing to connect). A run you declined at a gate isn't one. Calm: the
 * failed tone on the card, the error as running text, and gone once dismissed or once a newer run starts.
 */
function RunFailedNotice({ runs, suiteName, onConnect }: { runs: RunInfo[] | null; suiteName: string; onConnect: ((key: string | null) => void) | null }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = runs?.reduce<RunInfo | null>((newest, run) => (!newest || run.startedAt > newest.startedAt ? run : newest), null) ?? null;
  // A run you declined at a gate didn't fail: History says "Declined", calmly, and nothing floats here.
  if (!latest || latest.status !== 'failed' || isDeclined(latest) || latest.id === dismissed) return null;
  const step = latest.steps.find((item) => item.status === 'failed') ?? null;
  const why = step?.error ?? latest.error ?? 'It ended without saying why.';
  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      await call('runs.resume', { runId: latest.id });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  // A key it failed for: which one, what it's for, and its field right here; Connect opens on it too.
  if (latest.needsKey) {
    const need = latest.needsKey;
    // Once the key is set up nothing is wrong any more: the red gives way to the key, and Run again is the one action.
    return (
      <FloatingNotice {...(need.state === 'ready' ? { icon: KeyRound } : { tone: 'failed' as const })} onDismiss={() => setDismissed(latest.id)}>
        <p className="text-body text-fg [overflow-wrap:anywhere]">{keyNeedTitle(latest, need)}</p>
        <KeyNeedFix
          run={latest}
          need={need}
          suiteName={suiteName}
          extra={
            onConnect && (
              <Button size="sm" variant="ghost" className="-ml-2" onClick={() => onConnect(need.name)}>
                Open Connect
              </Button>
            )
          }
        />
      </FloatingNotice>
    );
  }
  return (
    <FloatingNotice tone="failed" onDismiss={() => setDismissed(latest.id)}>
      <p className="text-body text-fg">{step ? `${step.title} didn’t finish` : 'The latest run didn’t finish'}</p>
      <p className="mt-0.5 line-clamp-3 text-caption text-fg-secondary [overflow-wrap:anywhere]" title={why}>
        {why}
      </p>
      {error && (
        <Notice tone="failed" className="mt-2">
          {error}
        </Notice>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {/* The suite's own Connect (More → Connect) when it declares what it needs; else the app's Environment. */}
        {needsSetup(why) && (
          <Button size="sm" onClick={() => (onConnect ? onConnect(null) : openAppPage('environment'))}>
            {onConnect ? 'Open Connect' : 'Open Environment'}
          </Button>
        )}
        {latest.canResume && (
          <LoadingButton size="sm" variant={needsSetup(why) ? 'ghost' : 'secondary'} loading={busy} onClick={() => void retry()}>
            Try again
          </LoadingButton>
        )}
      </div>
    </FloatingNotice>
  );
}

/** A newer build failed: the last good one stays on screen, with the problems a click away. */
function BuildFailedNotice({ suite, info }: { suite: SuiteDetail; info: DashboardInfo }) {
  const fix = useFixRequest(suite, info);
  const [expanded, setExpanded] = useState(false);
  // Hidden until the build fails differently: a new set of problems shows again.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const count = info.problems.length;
  const signature = JSON.stringify(info.problems);
  if (dismissed === signature) return null;
  return (
    <FloatingNotice tone="failed" onDismiss={() => setDismissed(signature)}>
      <p className="text-body text-fg">The latest change didn’t build</p>
      <p className="mt-0.5 text-caption text-fg-secondary">You’re seeing the last version that worked.</p>
      {expanded && (
        <div className="mt-2 max-h-[min(240px,40vh)] overflow-y-auto border-t border-border pt-2">
          <ProblemList problems={info.problems} fold={20} />
        </div>
      )}
      {fix.error && (
        <Notice tone="failed" className="mt-2">
          {fix.error}
        </Notice>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <LoadingButton size="sm" loading={fix.busy} disabled={fix.working} onClick={() => void fix.ask()}>
          Ask the agent to fix it
        </LoadingButton>
        <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
          {expanded ? 'Hide problems' : count === 1 ? 'Show the problem' : `Show ${count} problems`}
        </Button>
      </div>
    </FloatingNotice>
  );
}

/** Create kept the template because the agent's dashboard didn't build: say so, and offer another go or a change. */
function FellBackNotice({ suite, info, onDescribe }: { suite: SuiteDetail; info: DashboardInfo; onDescribe: () => void }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [choice, setChoice] = useState<CreateChoice>({ agentId: null, tier: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agents = useAgents();
  const job = info.job;
  if (!job || job.kind !== 'create' || job.status !== 'done' || !job.fellBack || job.id === dismissed) return null;

  const again = async (close: () => void) => {
    setBusy(true);
    setError(null);
    try {
      // The suite is already Created (with the template), so another go is a change that tailors it.
      await call('dashboards.change', {
        suiteId: suite.id,
        request: 'Tailor this dashboard to the suite. Create kept the plain template because the first attempt did not build.',
        ...choiceParams(choice, agents, suite.settings.agentId),
      });
      close();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FloatingNotice icon={Info} onDismiss={() => setDismissed(job.id)}>
      <p className="text-body text-fg">The template is in use</p>
      <p className="mt-0.5 text-caption text-fg-secondary">
        The agent’s own dashboard didn’t build, so this is the working template. Try again, maybe on a more capable model, or describe a change.
      </p>
      {error && (
        <Notice tone="failed" className="mt-2">
          {error}
        </Notice>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <CreateOptions
          choice={choice}
          onChoice={setChoice}
          agents={agents}
          suiteAgent={suite.settings.agentId}
          suiteModels={suite.settings.models}
          trigger={
            <Button size="sm">
              <RotateCw strokeWidth={1.75} aria-hidden />
              Try again with…
            </Button>
          }
          footer={(close) => (
            <LoadingButton size="sm" loading={busy} onClick={() => void again(close)}>
              Create again
            </LoadingButton>
          )}
        />
        <Button variant="ghost" size="sm" onClick={onDescribe}>
          Describe a change
        </Button>
      </div>
    </FloatingNotice>
  );
}
