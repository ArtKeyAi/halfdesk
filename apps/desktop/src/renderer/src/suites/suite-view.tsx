import type { SuiteDetail, SuiteId, SuiteSummary } from '@halfdesk/types';
import { BookOpenText, ChevronLeft, Pencil, TriangleAlert } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChatThread } from '@/chat/chat-thread';
import { SuiteContextSheet } from '@/context/context-sheet';
import { CreateSuite } from '@/dashboards/create-suite';
import { DashboardPage } from '@/dashboards/dashboard-page';
import { useDashboard } from '@/dashboards/use-dashboard';
import { formatAgo, Skeleton, Spinner } from '@halfdesk/ui';
import { Button } from '@halfdesk/ui';
import { EmptyState } from '@halfdesk/ui';
import { Kbd } from '@halfdesk/ui';
import { LoadingButton } from '@halfdesk/ui';
import { Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@halfdesk/ui';
import { call, errorMessage, listen } from '@/lib/data';
import { requestSuiteSettings, takeSuiteSettings } from '@/lib/navigate';
import { useTopBarTitle } from '@/lib/top-bar';
import { useHotkey } from '@/lib/use-hotkey';
import { whenLeaving } from '@/lib/leave-guard';
import { showDashboard } from '@/lib/rail';
import { windowSuite } from '@/lib/suite-window';
import { refreshSubmissions } from '@/market/store';
import type { Focus } from '@/editor/context';
import { cn } from '@halfdesk/ui';
import { ActionPanel } from './action-panel';
import { ContinueSetup, hasSetupLeft } from '@/setup/continue-setup';
import { SetupChat } from '@/setup/setup-chat';
import { closeSetupChat, openSetupChat, useSetupChatRequest, useSetupState } from '@/setup/setup-state';
import { ModeButton } from './mode-chooser';

/**
 * Continue setup as an icon (its label at no size, still its name) in a window up to 1152px wide, so the suite's name
 * keeps its room in the top bar. By the window's width, not the bar's `data-compact`: that one follows the bar's own
 * widths, and a label that came and went with it could flip it back and forth.
 */
const compactSetup = 'max-[72rem]:w-7 max-[72rem]:gap-0 max-[72rem]:px-0 max-[72rem]:text-[0px]';

// The suite editor (M6) is its own chunk, with `motion`; CodeMirror is a further one inside it.
const EditorPage = lazy(() => import('@/editor/editor-page'));

/** What the list knows that the open suite must follow: a change here means the folder or settings changed. */
const watched = (p: SuiteSummary) => JSON.stringify([p.name, p.description, p.folder, p.settings, p.problems]);

/**
 * A suite open. Imported: its chat in the middle and the action panel on the right, which offers Create. Created
 * (M5): its dashboard fills the work area. The page keys on the dashboard's live status, not on the detail's
 * `hasDashboard`, so Create and its undo switch it at once. The top bar shows the way back, the suite's name and its
 * mode; on a Created suite it's the dashboard's bar as well (DashboardPage). Escape goes back to the list from an
 * Imported suite only.
 */
export function SuiteView({
  suiteId,
  summary,
  initial,
  instant,
  onBack,
}: {
  suiteId: SuiteId;
  summary: SuiteSummary | null;
  initial: SuiteDetail | null;
  /** Opened from the keyboard: appear at once. */
  instant: boolean;
  onBack: (instant: boolean) => void;
}) {
  const standalone = windowSuite === suiteId;
  const [suite, setSuite] = useState<SuiteDetail | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const dashboard = useDashboard(suiteId);
  // The editor page (M6) opens over the suite: P, the top bar's Edit suite, or a Created page's More menu.
  const [editing, setEditing] = useState<(Focus & { instant: boolean }) | null>(null);
  const openEditor = useCallback((instant: boolean, focus: Focus = { section: 'workflows' }) => setEditing({ ...focus, instant }), []);
  const closeEditor = useCallback(() => setEditing(null), []);
  useHotkey('p', () => openEditor(true), { enabled: editing === null && suite !== null });

  const load = async () => {
    setLoading(true);
    try {
      setSuite(await call('suites.get', { suiteId }));
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  };

  // Loads once per suite; later changes arrive through `suites.changed`. A receipt still in review is read again.
  useEffect(() => {
    if (!initial) void load();
    refreshSubmissions(suiteId);
  }, [suiteId]);

  const current = useRef(suite);
  current.current = suite;
  const editingNow = useRef(false);
  editingNow.current = editing !== null;

  // Follow the folder and settings: removed, renamed, fixed or broken. A change in its history (an edit, a chat edit
  // kept, an undo, "Save as workflow") can change its workflows too, so the detail is read again, except while the
  // editor is open: it reads the detail after its own saves, and a refresh mid-edit would reset its draft.
  useEffect(
    () =>
      listen((event) => {
        if (event.name === 'history.changed' && event.payload.suiteId === suiteId && !editingNow.current) {
          void call('suites.get', { suiteId }).then(setSuite, () => {});
          return;
        }
        if (event.name !== 'suites.changed') return;
        const next = event.payload.find((p) => p.id === suiteId);
        if (!next) {
          onBack(true);
          return;
        }
        if (current.current && watched(current.current) !== watched(next)) {
          void call('suites.get', { suiteId }).then(setSuite, () => {});
        }
      }),
    [suiteId, onBack],
  );

  // Created or not: the dashboard's status once known, else what the detail says (null while neither has loaded).
  const created = dashboard.info ? dashboard.info.status !== 'none' : (suite?.declares.hasDashboard ?? null);

  // M11: the shared setup chat. A suite's first open shows it by itself; afterwards Continue setup (here, the tile,
  // the chat, the dashboard's checklist) opens it at the next step.
  const { setup, put: putSetup } = useSetupState(suite?.declares.onboarding ? suiteId : null);
  const setupAsked = useSetupChatRequest(suiteId);
  // Opened for its settings (the AI Suites list's row menu): the settings show, not the setup chat. The request is only
  // looked at here: the page that shows the settings (the dashboard's panel, the action panel's tab) takes it.
  const [settingsAsked] = useState(() => {
    if (!takeSuiteSettings(suiteId)) return false;
    requestSuiteSettings(suiteId);
    return true;
  });
  useLayoutEffect(() => {
    if (settingsAsked) closeSetupChat(suiteId);
  }, [settingsAsked, suiteId]);
  // The first open asks for it like a Continue setup would, so it stays up through the answers (after the first one
  // the suite isn't fresh any more) until it's finished, skipped or left.
  const firstOpen = !!setup?.fresh && !setup.skipped && setup.next !== null && !settingsAsked;
  useEffect(() => {
    if (firstOpen && !setupAsked) openSetupChat(suiteId);
  }, [firstOpen, setupAsked, suiteId]);
  const showSetup = !!suite && !!setup?.has && (setupAsked !== null || firstOpen);

  // An Imported suite opens with focus on the page, so R, S and P work at once; C goes to its chat's message box.
  useHotkey('c', () => document.querySelector<HTMLTextAreaElement>('[data-chat-composer] textarea')?.focus(), {
    enabled: editing === null && created === false,
  });

  // Escape: in a text field (the chat's composer, the request box) the first one only leaves the field, unless the
  // field used the key itself; dialogs and menus close first. Then an Imported suite goes back to the list. A Created
  // one is an app of its own: Escape closes its side panel (DashboardPage) and never leaves it, and a suite's own
  // window (M6e) has no list to go back to. While the editor is open, it owns Escape (back to the suite, after asking
  // about unsaved edits).
  useEffect(() => {
    if (editing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) {
        target.blur();
        return;
      }
      if (created !== true && !standalone) onBack(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack, editing, created, standalone]);

  // While its dashboard shows, or is about to (the list says it has one and the page is still loading), the app's
  // sidebar narrows to its rail and the top bar becomes the dashboard's bar (DashboardPage). Before paint, and from the
  // first frame, so the name and the app's buttons don't move when the dashboard arrives.
  const dashboardShown =
    editing === null && (created === true ? suite !== null || !error : created === null && !error && summary?.hasDashboard === true);
  useLayoutEffect(() => (dashboardShown ? showDashboard(suiteId) : undefined), [dashboardShown, suiteId]);

  // Create and its undo change what the folder declares (parameters, the dashboard): read the detail again, and let
  // the new page settle in rather than appear.
  const [switched, setSwitched] = useState(false);
  const lastCreated = useRef(created);
  useEffect(() => {
    const before = lastCreated.current;
    lastCreated.current = created;
    if (before === null || created === null || before === created) return;
    setSwitched(true);
    void call('suites.get', { suiteId }).then(setSuite, () => {});
  }, [created, suiteId]);

  const name = suite?.name ?? summary?.name ?? '';
  const hasDetail = suite !== null;
  // M6c: a suite without a dashboard reaches Edit suite and its context from the top bar. A Created one has them under
  // More, where Context opens in its side panel.
  const [contextOpen, setContextOpen] = useState<{ instant: boolean } | null>(null);
  const topBarActions = hasDetail && created === false;
  const mode = suite?.settings.mode ?? summary?.settings.mode ?? null;
  const ask = suite?.settings.ask ?? summary?.settings.ask;
  const isEditing = editing !== null;
  // A Created suite's bar is its dashboard's too (DashboardPage): a rebuild shows beside the name, and the name's
  // tooltip says when the dashboard was built.
  const rebuilding = created === true && dashboard.info?.status === 'building' && Boolean(dashboard.info.buildId);
  const builtAt = created === true ? (dashboard.info?.builtAt ?? null) : null;
  const title = useMemo(
    () =>
      isEditing ? (
        <div className="flex min-w-0 items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Back to ${name}`}
                className="-ml-2 w-7 shrink-0 px-0"
                onClick={() => whenLeaving(closeEditor)}
              >
                <ChevronLeft strokeWidth={1.75} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start" className="flex items-center gap-2">
              Back to the suite <Kbd variant="inverse">Esc</Kbd>
            </TooltipContent>
          </Tooltip>
          <span className="min-w-0 truncate text-body text-fg-secondary" title={name}>
            {name}
          </span>
          <span aria-hidden className="text-fg-tertiary">
            /
          </span>
          <h1 className="shrink-0 text-body font-medium text-fg">Edit suite</h1>
        </div>
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          {!standalone && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Back to AI Suites"
                  className="-ml-2 w-7 shrink-0 px-0"
                  onClick={(event) => onBack(event.detail === 0)}
                >
                  <ChevronLeft strokeWidth={1.75} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="start" className="flex items-center gap-2">
                Back to AI Suites {created !== true && <Kbd variant="inverse">Esc</Kbd>}
              </TooltipContent>
            </Tooltip>
          )}
          {/* In a dashboard's centred bar a long name truncates before the request box gives way (`data-bar-shrink`), and
              it's out of the window's drag region there so its tooltip, the way to read it in full, shows. */}
          {builtAt !== null ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <h1 data-bar-shrink className="no-drag min-w-0 truncate text-body font-medium text-fg">
                  {name}
                </h1>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="start" className="max-w-80 [overflow-wrap:anywhere]">
                <BuiltAgo name={name} at={builtAt} />
              </TooltipContent>
            </Tooltip>
          ) : (
            <h1 data-bar-shrink className={cn('min-w-0 truncate text-body font-medium text-fg', created === true && 'no-drag')} title={name}>
              {name}
            </h1>
          )}
          {mode && <ModeButton suiteId={suiteId} mode={mode} ask={ask} onSuite={setSuite} />}
          {!showSetup && hasSetupLeft(setup) && <ContinueSetup suiteId={suiteId} setup={setup} className={compactSetup} />}
          {rebuilding && (
            <span className="flex shrink-0 items-center gap-1.5 text-caption text-fg-tertiary transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120">
              <Spinner />
              Rebuilding
            </span>
          )}
          {topBarActions && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="sm" className="ml-1 shrink-0" onClick={(event) => openEditor(event.detail === 0)}>
                  <Pencil strokeWidth={1.75} aria-hidden />
                  Edit suite
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="flex items-center gap-2">
                Workflows, agents, instructions, rules and files <Kbd variant="inverse">P</Kbd>
              </TooltipContent>
            </Tooltip>
          )}
          {topBarActions && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="sm" className="shrink-0" onClick={(event) => setContextOpen({ instant: event.detail === 0 })}>
                  <BookOpenText strokeWidth={1.75} aria-hidden />
                  Context
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">What this suite's agents should know: notes, files and web pages</TooltipContent>
            </Tooltip>
          )}
        </div>
      ),
    [name, mode, ask, onBack, isEditing, topBarActions, created, openEditor, closeEditor, standalone, rebuilding, builtAt, showSetup, setup, suiteId],
  );
  useTopBarTitle(title);

  if (editing && suite) {
    return (
      <div className={cn('h-full min-h-0', !editing.instant && 'transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120')}>
        <Suspense fallback={null}>
          <EditorPage suite={suite} onSuite={setSuite} onClose={closeEditor} initial={editing} />
        </Suspense>
      </div>
    );
  }

  // Nothing to show until we know which page this is; both answers come quickly, so no skeleton flashes.
  if (created === null && !error) return null;

  // The top bar's Context opens this, on the Imported page only (it has no side panel).
  const contextDialog = suite && (
    <Dialog open={contextOpen !== null} onOpenChange={(open) => !open && setContextOpen(null)}>
      <DialogContent
        instant={contextOpen?.instant}
        onEscapeKeyDown={() => setContextOpen((value) => value && { instant: true })}
        className="max-w-[560px] gap-1 px-5 pt-5"
      >
        <DialogTitle>Context</DialogTitle>
        <DialogDescription className="text-caption">Notes, files and web pages this suite's agents get with their instructions.</DialogDescription>
        <div className="-mx-5 mt-2 max-h-[min(640px,calc(100vh-180px))] overflow-y-auto px-5 pb-5">
          <SuiteContextSheet suite={suite} />
        </div>
      </DialogContent>
    </Dialog>
  );

  if (showSetup && suite && setup) {
    return <SetupChat key={setupAsked?.item ?? 'next'} suite={suite} setup={setup} item={setupAsked?.item ?? null} onState={putSetup} onClose={() => closeSetupChat(suiteId)} />;
  }

  if (created && (suite || !error)) {
    if (!suite) return null;
    return (
      <DashboardPage
        suite={suite}
        onSuite={setSuite}
        dashboard={dashboard}
        onRemoved={() => onBack(false)}
        instant={instant && !switched}
        onEdit={(fromKeyboard) => openEditor(fromKeyboard)}
      />
    );
  }

  return (
    <div
      className={cn(
        'grid h-full min-h-0 grid-cols-[minmax(0,1fr)_360px]',
        (!instant || switched) && 'transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120',
      )}
    >
      <section aria-label="Chat" className="flex min-h-0 min-w-0 flex-col overflow-hidden">
        <ChatThread chatId={suiteId} autoFocus={false} />
      </section>
      <aside aria-label="Action panel" className="flex min-h-0 min-w-0 flex-col border-l border-border">
        {suite ? (
          <ActionPanel
            key={suite.id}
            suite={suite}
            onSuite={setSuite}
            onRemoved={() => onBack(false)}
            footer={<CreateSuite suite={suite} job={dashboard.info?.job ?? null} />}
          />
        ) : error ? (
          <EmptyState
            icon={TriangleAlert}
            title="Couldn't open this suite"
            action={
              <LoadingButton onClick={() => void load()} loading={loading}>
                Try again
              </LoadingButton>
            }
          >
            {error}
          </EmptyState>
        ) : (
          <PanelSkeleton />
        )}
      </aside>
      {contextDialog}
    </div>
  );
}

/** The suite's name and when its dashboard was built, read when the tooltip opens so "ago" is current. */
function BuiltAgo({ name, at }: { name: string; at: number }) {
  return (
    <>
      {name} · built {formatAgo(at)}
    </>
  );
}

function PanelSkeleton() {
  return (
    <div aria-busy aria-label="Loading the suite" className="flex flex-col">
      <div className="flex h-11 items-center gap-2 border-b border-border px-3">
        <Skeleton className="h-4 w-10" />
        <Skeleton className="h-4 w-14" />
        <Skeleton className="h-4 w-14" />
      </div>
      <div className="flex flex-col gap-3 px-4 pt-5">
        <Skeleton className="h-8 w-full" />
        <div className="flex items-center justify-between">
          <Skeleton className="h-3.5 w-44" />
          <Skeleton className="h-8 w-16" />
        </div>
      </div>
    </div>
  );
}
