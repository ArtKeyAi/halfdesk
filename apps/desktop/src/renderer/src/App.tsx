import type { SuiteId } from '@halfdesk/types';
import { Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AgentsPage } from '@/agents/agents-page';
import { AgentsPanel } from '@/components/agents-panel';
import { ProposalPopup } from '@/attention/proposal-popup';
import { ConnectPopup } from '@/connect/connect-popup';
import { ChatPage } from '@/chat/chat-page';
import { ContextPage } from '@/context/context-page';
import { ShortcutsDialog } from '@/components/shortcuts-dialog';
import { pages, RAIL_WIDTH, settingsPage, shortcutKey, Sidebar, SIDEBAR_WIDTH, welcomePage, type Page } from '@/components/sidebar';
import { TopBar } from '@/components/top-bar';
import { Button, cn, Kbd, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@halfdesk/ui';
import { EnvironmentPage } from '@/environment/environment-page';
import { call, listen, useDataMode } from '@/lib/data';
import { MarketPage } from '@/market/market-page';
import { requestMarketSuite } from '@/market/store';
import { whenLeaving } from '@/lib/leave-guard';
import { followSuiteHash, onAppPage, openSuite, requestDevPanel, showReview, showSuiteList, useSuiteRequest } from '@/lib/navigate';
import { requestImport, useOpenDashboard } from '@/lib/rail';
import { TopBarTitleProvider, useTopBarSlot } from '@/lib/top-bar';
import { useHotkey } from '@/lib/use-hotkey';
import { SuitesPage } from '@/suites/suites-page';
import { DevLinkConfirm } from '@/suites/dev-link';
import { SchedulesPage } from '@/schedules/schedules-page';
import { SettingsPage } from '@/settings/settings-page';
import { hideWelcome, rememberWelcome, seenWelcome, welcomeHidden } from '@/welcome/prefs';
import { isSetUp, startPage } from '@/welcome/setup';
import { useSetup } from '@/welcome/use-setup';
import { forgetWaiting, keepWaiting } from '@/welcome/waiting';
import { WelcomePage } from '@/welcome/welcome-page';

/** The window: sidebar and top bar in `bg-subtle` around the work area in `bg` (DESIGN.md "The shell"). */
export function App() {
  // The first run opens on the Welcome page, chosen before the first render so nothing flashes.
  const [firstRun] = useState(() => !seenWelcome());
  const [page, setPage] = useState<Page>(firstRun ? 'welcome' : 'suites');
  const setup = useSetup();
  const setupNow = useRef(setup);
  setupNow.current = setup;
  // Nothing waits once a first run is done: the suite's page is all a link needs.
  useEffect(() => {
    if (setup && isSetUp(setup)) forgetWaiting();
  }, [setup]);
  const [welcomeOff, setWelcomeOff] = useState(welcomeHidden);
  const navigated = useRef(false);
  const current = useRef(page);
  current.current = page;

  // Leaving the page drops an editor's unsaved draft, so that asks first (M6).
  const navigate = (next: Page) => {
    const go = () => {
      navigated.current = true;
      setPage(next);
    };
    if (next === current.current) go();
    else whenLeaving(go);
  };
  // The sidebar and Ctrl+1–7: AI Suites while a suite is open goes back to its list, as the top bar's back button does.
  // Opening a suite from elsewhere uses `navigate` alone, so it never lands on the list.
  const choose = (next: Page, instant: boolean) => {
    if (next === 'suites' && current.current === 'suites') whenLeaving(() => showSuiteList(instant));
    else navigate(next);
  };
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  // M6b: another part of the app can ask for a page (a failed run's notice opens Environment).
  useEffect(() => onAppPage((next) => navigateRef.current(next)), []);
  // The chat's `welcome.show` opens the Welcome page.
  const dataMode = useDataMode();
  useEffect(
    () =>
      listen((event) => {
        if (event.name === 'welcome.show') navigateRef.current('welcome');
        // M8: a `halfdesk://suite/<slug>` link shows that suite's marketplace page; nothing installs. The Welcome page
        // keeps it waiting for someone who still has to connect an agent.
        if (event.name === 'market.open') {
          const { slug, fromDownload } = event.payload;
          const keep = () => {
            if (!setupNow.current || !isSetUp(setupNow.current)) keepWaiting(slug);
          };
          const open = () => {
            keep();
            requestMarketSuite(slug);
            navigateRef.current('market');
          };
          if (!fromDownload) open();
          // From a file's name, which can say anything: only a suite that's listed and not here yet, and never over
          // something the person already started doing.
          else {
            call('market.suite', { slug }).then(
              (found) => {
                if (found.installed) return;
                if (navigated.current) keep();
                else open();
              },
              () => {},
            );
          }
        }
        // M8b: the chat's `dev.show` opens the suite's dashboard on its Developer panel.
        if (event.name === 'dev.show') {
          requestDevPanel(event.payload.suiteId);
          openSuite(event.payload.suiteId);
        }
        // The chat's `dashboards.preview` shows a waiting change on its suite's dashboard (null: back to the current one).
        if (event.name === 'dashboards.preview') showReview(event.payload.suiteId, event.payload.reviewId);
      }),
    [dataMode],
  );

  // While a suite's dashboard is open, the sidebar narrows to its rail (DESIGN.md, "The rail"). Expanding it holds for
  // that dashboard only: opening one again, or another one, starts narrow, and other pages always have the full sidebar.
  const dashboard = useOpenDashboard();
  const [expandedFor, setExpandedFor] = useState<SuiteId | null>(null);
  const [railInstant, setRailInstant] = useState(false);
  useEffect(() => {
    setRailInstant(false);
    if (expandedFor !== null && expandedFor !== dashboard) setExpandedFor(null);
  }, [dashboard]);
  const onDashboard = page === 'suites' && dashboard !== null;
  const rail = onDashboard && expandedFor !== dashboard;
  // M6e: Full window hides the sidebar, so the dashboard fills the window. It holds from one dashboard to the next, and
  // every other page keeps its sidebar.
  const [fullWindow, setFullWindow] = useState(false);
  const full = onDashboard && fullWindow;
  const column = full ? 0 : rail ? RAIL_WIDTH : SIDEBAR_WIDTH;

  // The column's width changes once, so the dashboard's frame is laid out once. A click then slides the top bar and the
  // work area from where they were (transform only), over the sidebar's cross-fade. Ctrl+B and F switch at once.
  const topRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const slide = useRef(0);
  const slideTo = (next: number, fromKeyboard: boolean) => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    slide.current = fromKeyboard || reduce ? 0 : column - next;
    setRailInstant(fromKeyboard);
  };
  const toggleRail = (fromKeyboard: boolean): boolean => {
    if (!onDashboard || dashboard === null || full) return false;
    slideTo(rail ? SIDEBAR_WIDTH : RAIL_WIDTH, fromKeyboard);
    setExpandedFor(rail ? dashboard : null);
    return true;
  };
  const toggleRef = useRef(toggleRail);
  toggleRef.current = toggleRail;
  const toggleFull = (fromKeyboard: boolean) => {
    if (!onDashboard) return;
    slideTo(full ? (rail ? RAIL_WIDTH : SIDEBAR_WIDTH) : 0, fromKeyboard);
    setFullWindow(!full);
  };
  useHotkey('f', () => toggleFull(true), { enabled: onDashboard });
  useLayoutEffect(() => {
    const dx = slide.current;
    slide.current = 0;
    for (const element of [topRef.current, mainRef.current]) {
      if (!element) continue;
      // From where it is on screen now, so a second click mid-slide carries on from there.
      const transform = getComputedStyle(element).transform;
      const now = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
      for (const running of element.getAnimations()) running.cancel();
      if (dx + now === 0) continue;
      element.animate([{ transform: `translateX(${dx + now}px)` }, { transform: 'translateX(0)' }], {
        duration: 200,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
      });
    }
  }, [column]);

  // Later runs open on the page `startPage` gives, once it's known.
  const routed = useRef(firstRun);
  useEffect(() => {
    if (firstRun) rememberWelcome();
  }, [firstRun]);
  useEffect(() => {
    const start = setup && startPage(setup, welcomeOff);
    if (routed.current || !start) return;
    routed.current = true;
    // The agents' check can take a few seconds: never away from a dashboard opened meanwhile.
    if (!navigated.current && dashboard === null) setPage(start);
  }, [setup]);
  const showWelcome = page === 'welcome' || (setup !== null && !isSetUp(setup) && !welcomeOff);

  // Ctrl+1..7 (⌘ on macOS) switch pages; Ctrl+, opens Settings.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      // Ctrl+B (⌘B) expands or narrows the sidebar while a dashboard is open.
      if (event.key.toLowerCase() === 'b') {
        if (toggleRef.current(true)) event.preventDefault();
        return;
      }
      const target = event.key === ',' ? settingsPage : pages[Number(event.key) - 1];
      if (!target) return;
      event.preventDefault();
      choose(target.id, true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Opening a suite from elsewhere (the waiting list, the Schedules page, or main's `#suite=<id>` from the tray or
  // a notification) switches to Suites first; the Suites page then opens it.
  useEffect(() => followSuiteHash(), []);
  const suiteRequest = useSuiteRequest();
  useEffect(() => {
    if (suiteRequest) navigate('suites');
  }, [suiteRequest?.seq]);

  const [pageTitle, setPageTitle] = useTopBarSlot();
  const title = pageTitle ?? [...pages, settingsPage, welcomePage].find((item) => item.id === page)?.label ?? '';

  return (
    <TooltipProvider delayDuration={500} skipDelayDuration={300}>
      <div
        className="grid h-full grid-rows-[44px_minmax(0,1fr)] overflow-hidden"
        style={{ gridTemplateColumns: `${column}px minmax(0,1fr)` }}
      >
        <Sidebar
          page={page}
          onNavigate={(next) => choose(next, false)}
          rail={rail}
          hidden={full}
          instant={railInstant}
          onImport={requestImport}
          welcome={showWelcome}
          onHideWelcome={() => {
            hideWelcome();
            setWelcomeOff(true);
          }}
        />
        {/* Above the sidebar, so they slide over its fading layer. */}
        <div ref={topRef} className="relative z-10 min-w-0 bg-bg-subtle">
          <TopBar
            title={title}
            windowEdge={full}
            leading={
              onDashboard ? (
                <div className="flex shrink-0 items-center gap-0.5">
                  {!full && <RailToggle rail={rail} onToggle={toggleRail} />}
                  <FullWindowToggle full={full} onToggle={toggleFull} />
                </div>
              ) : undefined
            }
          />
        </div>
        <main
          ref={mainRef}
          className={cn('relative z-10 overflow-auto select-text border-t border-border bg-bg', !full && 'rounded-tl-md border-l')}
        >
          <TopBarTitleProvider value={setPageTitle}>
            {page === 'suites' && <SuitesPage />}
            {page === 'schedules' && <SchedulesPage />}
            {page === 'chat' && <ChatPage />}
            {page === 'agents' && <AgentsPage />}
            {page === 'market' && <MarketPage />}
            {page === 'environment' && <EnvironmentPage />}
            {page === 'context' && <ContextPage />}
            {page === 'settings' && <SettingsPage />}
            {page === 'welcome' && <WelcomePage setup={setup} onNavigate={navigate} />}
          </TopBarTitleProvider>
        </main>
      </div>
      {/* Over the work area, from the right: the agents at work and what they wait on you for. */}
      <AgentsPanel />
      {/* Above every page: a dashboard's or an agent's schedule proposal, waiting for Turn on or Decline. */}
      <ProposalPopup />
      <ConnectPopup />
      {/* ? or Ctrl+/ (⌘/), Settings and the Welcome page. */}
      <ShortcutsDialog />
      {/* M8b: a halfdesk://dev link asks first; nothing is imported or watched until Confirm. */}
      <DevLinkConfirm />
    </TooltipProvider>
  );
}

/** M6e: beside the rail toggle on a dashboard: hides the sidebar so the suite fills the window, or brings it back (F). */
function FullWindowToggle({ full, onToggle }: { full: boolean; onToggle: (fromKeyboard: boolean) => void }) {
  const label = full ? 'Show the sidebar' : 'Full window';
  const Icon = full ? Minimize2 : Maximize2;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={label}
          aria-pressed={full}
          className={cn('no-drag w-7 shrink-0 px-0', full && '-ml-3')}
          onClick={(event) => onToggle(event.detail === 0)}
        >
          <Icon strokeWidth={1.75} aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="flex items-center gap-2">
        {label} <Kbd variant="inverse">F</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

/** Before the title while a dashboard is open: expands the rail to the full sidebar, or narrows it again (Ctrl+B). */
function RailToggle({ rail, onToggle }: { rail: boolean; onToggle: (fromKeyboard: boolean) => boolean }) {
  const label = rail ? 'Expand the sidebar' : 'Collapse the sidebar';
  const Icon = rail ? PanelLeftOpen : PanelLeftClose;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={label}
          aria-expanded={!rail}
          className="no-drag -ml-3 w-7 shrink-0 px-0"
          onClick={(event) => onToggle(event.detail === 0)}
        >
          <Icon strokeWidth={1.75} aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="flex items-center gap-2">
        {label} <Kbd variant="inverse">{shortcutKey}B</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}
