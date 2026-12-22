import { ContinueSetup, hasSetupLeft } from '@/setup/continue-setup';
import { useSetupState } from '@/setup/setup-state';
import type { SuiteDetail, SuiteId, SuiteSummary } from '@halfdesk/types';
import { Blocks, Check, Import, Search, TriangleAlert, Workflow } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, cn, EmptyState, formatAgo, Input, Kbd, Notice, Skeleton, Tooltip, TooltipContent, TooltipTrigger, useInstant } from '@halfdesk/ui';
import { useMarketUpdate } from '@/market/store';
import { Term } from '@/components/term';
import { ExportDialog } from '@/dashboards/export-dialog';
import { platform } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';
import { requestSuiteSettings } from '@/lib/navigate';
import { useHotkey } from '@/lib/use-hotkey';
import { useDesktopActions } from './desktop-actions';
import { modeLabel, suiteMark } from './describe';
import { InstallRow, ProgressRing } from './install-row';
import type { Installs } from './use-installs';
import { StatusMark } from './status-mark';
import { SuiteIcon, useSuiteImages } from './suite-icon';
import { SuiteMenu, type SuiteAction } from './suite-menu';
import { RemoveSuiteDialog } from './remove-suite';

// Name, state, and when it last ran over its mode: two quiet columns leave the name the room at 960px. The row's …
// button sits in room kept for it at the end, so nothing moves when it shows.
const columns = 'grid-cols-[minmax(0,1fr)_minmax(0,9.5rem)_minmax(0,9rem)]';
// A row's Continue setup is an icon in a list under 48rem (the window's smallest sizes), so the description keeps its room.
const narrowSetup = '@max-[48rem]:w-7 @max-[48rem]:gap-0 @max-[48rem]:px-0 @max-[48rem]:text-[0px]';
/** From this many suites, a filter sits above the list. */
const FILTER_FROM = 6;
const findKey = platform === 'darwin' ? '⌘F' : 'Ctrl F';

type ListAction = Exclude<SuiteAction, 'window' | 'shortcut'>;

/**
 * Every suite: its icon, state, name, what it does, when it last ran and its mode, with "Dashboard" before the mode when
 * it was Created. A row opens the suite; its menu (…, or a right-click) has the suite's window, shortcut, export,
 * settings and remove. From six suites a filter (Ctrl+F) sits above them. Imports still open sit above the list;
 * Marketplace installs (M11) sit at its end, where their suites will join it. Import (I) is the page's primary action, beside Skill to a suite (S).
 */
export function SuiteList({
  suites,
  waiting,
  loadError,
  imports,
  installs,
  now,
  onImport,
  onConvert,
  onOpen,
  onRetry,
}: {
  suites: SuiteSummary[] | null;
  /** Suites with anything waiting for the user (`attention.list`), whichever run it's in. */
  waiting: ReadonlySet<SuiteId>;
  loadError: string | null;
  /** The open imports' rows, or nothing. */
  imports: ReactNode;
  installs: Installs;
  now: number;
  onImport: (instant: boolean) => void;
  /** Skill to a suite. */
  onConvert: (instant: boolean) => void;
  onOpen: (suite: SuiteSummary, instant: boolean) => void;
  onRetry: () => void;
}) {
  const images = useSuiteImages(suites);
  const [query, setQuery] = useState('');
  const filter = useRef<HTMLInputElement>(null);
  const [menuFor, setMenuFor] = useState<SuiteId | null>(null);
  // Both dialogs stay mounted once used: Export's notice outlives it, and each closes with its own animation.
  const [exporting, setExporting] = useState<{ suite: SuiteDetail; open: boolean; instant: boolean } | null>(null);
  const [removing, setRemoving] = useState<{ suite: SuiteSummary; open: boolean; instant: boolean } | null>(null);
  const [failed, setFailed] = useState<{ id: SuiteId; text: string } | null>(null);
  // Neither dialog has a trigger of its own, so focus goes back to the … button its menu was opened from, unless its
  // suite was removed.
  const returnTo = useRef<HTMLElement | null>(null);
  const removed = useRef(false);
  const giveFocusBack = () => {
    const target = returnTo.current;
    requestAnimationFrame(() => {
      if (!removed.current && target?.isConnected) target.focus();
    });
  };
  // After a Remove, focus goes to the row that took its place, else the one before it, else Import, once the list no
  // longer has the suite (`suites.changed` can arrive before or after `suites.remove` answers).
  const [refocus, setRefocus] = useState<{ gone: SuiteId; to: SuiteId[] } | null>(null);
  const importRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!refocus || !suites || suites.some((suite) => suite.id === refocus.gone)) return;
    setRefocus(null);
    requestAnimationFrame(() => {
      const row = refocus.to.map((id) => document.querySelector<HTMLElement>(`[data-suite-row="${CSS.escape(id)}"]`)).find((node) => node !== null);
      (row ?? importRef.current)?.focus();
    });
  }, [refocus, suites]);

  const showFilter = (suites?.length ?? 0) >= FILTER_FROM || query !== '';
  useHotkey(
    'f',
    () => {
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) return;
      filter.current?.focus();
      filter.current?.select();
    },
    { mod: true, enabled: showFilter },
  );

  const act = (suite: SuiteSummary, action: ListAction, instant: boolean, trigger: HTMLElement | null) => {
    returnTo.current = trigger;
    removed.current = false;
    setFailed(null);
    if (action === 'settings') {
      requestSuiteSettings(suite.id);
      onOpen(suite, instant);
    } else if (action === 'remove') {
      setRemoving({ suite, open: true, instant });
    } else {
      // The export names what "my data" covers, from the suite's detail.
      call('suites.get', { suiteId: suite.id }).then(
        (detail) => setExporting({ suite: detail, open: true, instant }),
        (cause: unknown) => setFailed({ id: suite.id, text: `Couldn’t read ${suite.name} to export it: ${errorMessage(cause)}` }),
      );
    }
  };

  // The empty state's buttons show their keys inside them (DESIGN.md); the header's keep them in the tooltips.
  const importButton = (inEmptyState: boolean) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button ref={importRef} variant="primary" onClick={(event) => onImport(event.detail === 0)}>
          <Import strokeWidth={1.75} aria-hidden />
          Import
          {inEmptyState && (
            <Kbd variant="inherit" className="ml-1">
              I
            </Kbd>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align={inEmptyState ? 'center' : 'end'} className="flex items-center gap-2">
        Add a suite that’s ready, from a file, a folder or GitHub <Kbd variant="inverse">I</Kbd>
      </TooltipContent>
    </Tooltip>
  );
  const convertButton = (inEmptyState: boolean) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button onClick={(event) => onConvert(event.detail === 0)}>
          <Blocks strokeWidth={1.75} aria-hidden />
          Skill to a suite
          {inEmptyState && <Kbd className="ml-1">S</Kbd>}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align={inEmptyState ? 'center' : 'end'} className="flex items-center gap-2">
        Have an agent turn a skill, plugin or project into a suite <Kbd variant="inverse">S</Kbd>
      </TooltipContent>
    </Tooltip>
  );

  if (suites === null && loadError) {
    return (
      <EmptyState
        icon={TriangleAlert}
        title="Couldn't load your suites"
        action={
          <Button onClick={onRetry}>Try again</Button>
        }
      >
        {loadError}
      </EmptyState>
    );
  }

  if (suites?.length === 0 && installs.tiles.length === 0) {
    const buttons = (
      <div className="flex gap-2">
        {importButton(true)}
        {convertButton(true)}
      </div>
    );
    return (
      <div className="flex min-h-full flex-col">
        {imports && <div className="px-6 pt-5">{imports}</div>}
        <div className="flex flex-1 items-center justify-center pb-16">
          <EmptyState icon={Workflow} title="No AI Suites yet" action={buttons}>
            An AI Suite is an agent workflow, with its <Term word="sop">SOP</Term>, <Term word="subagent">subagents</Term> and
            actions, that runs on your own agents. Import one that’s ready, or turn a skill, plugin or project into one.
          </EmptyState>
        </div>
      </div>
    );
  }

  const needle = query.trim().toLocaleLowerCase();
  // A suite an install's tile stands for shows once the tile hands over.
  const shown = suites?.filter(
    (suite) =>
      !installs.hidden.has(suite.id) &&
      (!needle || suite.name.toLocaleLowerCase().includes(needle) || (suite.description ?? '').toLocaleLowerCase().includes(needle)),
  );
  const tiles = installs.tiles.filter((info) => !needle || info.install!.name.toLocaleLowerCase().includes(needle));
  const listTop = showFilter ? 'mt-3' : imports ? 'mt-2' : 'mt-4';

  return (
    <div className="px-6 pt-5 pb-16">
      {/* The text wraps in its own column, so the buttons stay on the first line at any width. */}
      <header className="flex min-h-8 items-start justify-between gap-6">
        <p className="max-w-[640px] min-w-0 flex-1 pt-1.5 text-body text-fg-secondary">
          Each <Term word="suite">suite</Term> runs its <Term word="sop">SOP</Term> and actions on your own agents. Open one to run
          it, or to talk to it in its chat.
        </p>
        <div className="flex shrink-0 gap-2">
          {convertButton(false)}
          {importButton(false)}
        </div>
      </header>
      {imports && (
        <>
          <div className="mt-6">{imports}</div>
          <h2 className="mt-8 text-label text-fg-secondary">AI Suites</h2>
        </>
      )}

      {showFilter && (
        <div className={`relative w-full max-w-[320px] ${imports ? 'mt-2' : 'mt-5'}`}>
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          <Input
            ref={filter}
            aria-label="Filter suites"
            placeholder="Filter by name or description"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              // The first Escape clears the filter, the next leaves the field.
              event.preventDefault();
              if (query) setQuery('');
              else event.currentTarget.blur();
            }}
            className="pr-14 pl-8"
          />
          {!query && (
            <Kbd aria-hidden className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">
              {findKey}
            </Kbd>
          )}
        </div>
      )}

      {/* Mounted above the list, so an export's inline notice shows here, not past the last row. */}
      {exporting && (
        <ExportDialog
          key={exporting.suite.id}
          suite={exporting.suite}
          open={exporting.open}
          instant={exporting.instant}
          onOpenChange={(open) => {
            if (open) return;
            setExporting((current) => current && { ...current, open: false });
            giveFocusBack();
          }}
        />
      )}
      {!shown ? (
        <ul aria-label="Loading suites" aria-busy className={`${listTop} border-t border-border`}>
          {[0, 1, 2, 3].map((row) => (
            <li key={row} className={`grid ${columns} items-center gap-x-6 border-b border-border py-3 pr-13`}>
              <div className="flex items-center gap-3">
                <Skeleton className="size-6 shrink-0 rounded-sm" />
                <div className="flex min-w-0 flex-col gap-1.5 py-0.5">
                  <Skeleton className="h-3.5 w-36" />
                  <Skeleton className="h-3 w-56 max-w-full" />
                </div>
              </div>
              <Skeleton className="h-3.5 w-20" />
              <div className="flex flex-col gap-1.5 py-0.5">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-3 w-16" />
              </div>
            </li>
          ))}
        </ul>
      ) : shown.length === 0 && tiles.length === 0 ? (
        <div className={`${listTop} flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-6`}>
          <p className="min-w-0 text-body text-fg-secondary [overflow-wrap:anywhere]">No suite’s name or description has “{query.trim()}”.</p>
          <Button
            size="sm"
            onClick={() => {
              setQuery('');
              filter.current?.focus();
            }}
          >
            Clear filter
          </Button>
        </div>
      ) : (
        <ul aria-label="AI Suites" className={`${listTop} @container border-t border-border`}>
          {shown.map((suite) => (
            <SuiteRow
              key={suite.id}
              suite={suite}
              waiting={waiting.has(suite.id)}
              image={images.get(suite.id) ?? null}
              fresh={installs.fresh.has(suite.id)}
              now={now}
              menuOpen={menuFor === suite.id}
              failed={failed?.id === suite.id ? failed.text : null}
              onMenu={(open) => setMenuFor((current) => (open ? suite.id : current === suite.id ? null : current))}
              onOpen={onOpen}
              onAction={(action, instant, trigger) => act(suite, action, instant, trigger)}
            />
          ))}
          {/* By slug: Try again's new job takes its failed one's place. */}
          {tiles.map((info) => (
            <InstallRow key={info.market?.slug ?? info.id} info={info} />
          ))}
        </ul>
      )}

      {removing && (
        <RemoveSuiteDialog
          // One per suite: it opens once that suite's schedules are read, never on another suite's count.
          key={removing.suite.id}
          suite={removing.suite}
          open={removing.open}
          instant={removing.instant}
          onOpenChange={(open) => {
            if (open) return;
            setRemoving((current) => current && { ...current, open: false });
            giveFocusBack();
          }}
          onEscape={() => setRemoving((current) => current && { ...current, instant: true })}
          // The list follows `suites.changed`; focus follows the list (`refocus`).
          onRemoved={() => {
            removed.current = true;
            const list = shown ?? [];
            const at = list.findIndex((suite) => suite.id === removing.suite.id);
            const next = at < 0 ? [] : [list[at + 1], list[at - 1]].flatMap((suite) => (suite ? [suite.id] : []));
            setRefocus({ gone: removing.suite.id, to: next });
          }}
        />
      )}
    </div>
  );
}

function SuiteRow({
  suite,
  waiting,
  image,
  fresh,
  now,
  menuOpen,
  failed,
  onMenu,
  onOpen,
  onAction,
}: {
  suite: SuiteSummary;
  waiting: boolean;
  image: string | null;
  /** Just added by a Marketplace install (M11): it reads "Ready" as its tile did, and the tile's ring fades out. */
  fresh: boolean;
  now: number;
  menuOpen: boolean;
  /** Why the row's last action couldn't start. */
  failed: string | null;
  onMenu: (open: boolean) => void;
  onOpen: (suite: SuiteSummary, instant: boolean) => void;
  onAction: (action: ListAction, instant: boolean, trigger: HTMLElement | null) => void;
}) {
  const desktop = useDesktopActions(suite);
  const instant = useInstant();
  const trigger = useRef<HTMLButtonElement>(null);
  // M8: a newer version in the marketplace, said quietly beside the name.
  const update = useMarketUpdate(suite.id);
  const mark = suiteMark(suite, waiting);
  // M11: setup left to offer: Continue setup sits at the row's end, before its menu.
  const { setup } = useSetupState(suite.id);
  const setupLeft = hasSetupLeft(setup) ? setup : null;
  const problem = suite.problems[0];
  const detail = problem
    ? `${problem.file}${problem.line !== null ? `:${problem.line}` : ''} · ${problem.message}`
    : suite.description;
  return (
    <li className="border-b border-border">
      <div
        className="group relative -mx-3 transition-colors duration-120 ease-out hover:bg-bg-muted has-[[data-state=open]]:bg-bg-muted"
        onContextMenu={(event) => {
          event.preventDefault();
          instant.setInstant(false);
          onMenu(true);
        }}
      >
        <button
          type="button"
          data-suite-row={suite.id}
          // A click from the keyboard (Enter or Space) has no pointer detail: it opens without animation.
          onClick={(event) => onOpen(suite, event.detail === 0)}
          className={cn(`grid w-full ${columns} items-center gap-x-6 py-2.5 pl-3 text-left`, setupLeft ? 'pr-21 @min-[48rem]:pr-48' : 'pr-16')}
        >
          <span className="flex min-w-0 items-center gap-3">
            <span className="relative shrink-0">
              <SuiteIcon suite={suite} image={image} />
              {fresh && <ProgressRing state="ready" percent={null} className="opacity-0 transition-opacity duration-240 ease-out starting:opacity-100 motion-reduce:duration-120" />}
            </span>
            <span className="min-w-0">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-body font-medium text-fg" title={suite.name}>
                  {suite.name}
                </span>
                {update && <Badge title={`Version ${update.latest} is in the marketplace. Update from the row’s menu or its marketplace page.`}>Update {update.latest}</Badge>}
              </span>
              {fresh ? (
                <span className="flex min-w-0 items-center gap-1 text-caption text-fg-tertiary">
                  <Check className="size-3 shrink-0 text-fg-secondary" strokeWidth={2} aria-hidden />
                  <span className="truncate">Ready</span>
                </span>
              ) : (
                detail && (
                  <span className="block truncate text-caption text-fg-tertiary" title={detail}>
                    {detail}
                  </span>
                )
              )}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-body text-fg-secondary">
            <StatusMark mark={mark} />
            <span className="truncate">{mark.label}</span>
          </span>
          <span className="min-w-0 text-caption">
            <span className="block truncate text-fg-tertiary tabular-nums">
              {suite.lastRunAt ? `Ran ${formatAgo(suite.lastRunAt, now)}` : 'Never run'}
            </span>
            <span className="block truncate text-fg-secondary">
              {suite.hasDashboard && 'Dashboard · '}
              {modeLabel(suite.settings.mode)}
            </span>
          </span>
        </button>
        {setupLeft && <ContinueSetup suiteId={suite.id} setup={setupLeft} open className={cn('absolute top-1/2 right-12 -translate-y-1/2', narrowSetup)} />}
        <SuiteMenu
          suiteId={suite.id}
          name={suite.name}
          open={menuOpen}
          instant={instant}
          windowLabel={desktop.openWindowLabel}
          triggerRef={trigger}
          onOpenChange={onMenu}
          onAction={(action) => {
            if (action === 'window') desktop.openWindow();
            else if (action === 'shortcut') desktop.createShortcut();
            else onAction(action, instant.instant, trigger.current);
          }}
        />
      </div>
      {desktop.notice && <div className="pb-2.5">{desktop.notice}</div>}
      {failed && (
        <Notice tone="failed" className="pb-2.5">
          {failed}
        </Notice>
      )}
    </li>
  );
}
