import type { MarketHome, MarketSetup } from '@halfdesk/types';
import { ChevronLeft, CloudOff, Import, Search, Store } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, cn, EmptyState, Input, Kbd, LoadingButton, plural, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { ServiceDown } from '@/components/ui/service-down';
import { call, errorMessage, useDataMode, useServiceRunning, type DataMode } from '@/lib/data';
import { DataScope } from '@/lib/data-scope';
import { openAppPage } from '@/lib/navigate';
import { requestImport } from '@/lib/rail';
import { useTopBarTitle } from '@/lib/top-bar';
import { isTyping, useHotkey } from '@/lib/use-hotkey';
import { Browse, noFilters, type Filters } from './browse';
import { Categories, CategoriesSkeleton, HomeSections, HomeSkeleton } from './home';
import { PublisherPage } from './publisher-page';
import { SendForReview, SentForReview } from './sent';
import { doneMarketRequest, putMarketSetup, refreshSubmissions, useMarketRequest } from './store';
import { SuitePage } from './suite-page';

/**
 * The Marketplace page (M8, Ctrl+7): the home (search, categories, featured, Official, Popular, New), search and
 * browse results, a suite's page and a publisher's page, and Send for review with the suites sent from here. Suites
 * and publishers open over the home like a stack: the
 * top bar's back button or Escape returns to where the user was, scroll position included. A `halfdesk://suite/<slug>`
 * link opens a suite's page here; it never installs anything.
 */
export function MarketPage() {
  // The work area's scroller is every page's: opened, the Marketplace starts at its top, not where the last page was.
  const anchor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = anchor.current?.closest('main');
    if (main) main.scrollTop = 0;
  }, []);
  return (
    <div ref={anchor} className="contents">
      <DataScope>
        <Market />
      </DataScope>
    </div>
  );
}

type View = { kind: 'suite'; slug: string } | { kind: 'publisher'; handle: string };
const viewKey = (view: View) => (view.kind === 'suite' ? `suite:${view.slug}` : `publisher:${view.handle}`);

/** The last home per data mode: coming back to the Marketplace shows it at once, laid out as it was, while it's read again. */
const seenHomes = new Map<DataMode, MarketHome>();

function Market() {
  const service = useServiceRunning();
  const mode = useDataMode();
  const [setup, setSetup] = useState<MarketSetup | null>(null);
  const [home, setHome] = useState<MarketHome | null>(() => seenHomes.get(mode) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const [typed, setTyped] = useState('');
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [seeAll, setSeeAll] = useState(false);
  const browsing = seeAll || filters.q.trim() !== '' || typed.trim() !== '' || filters.category !== null || filters.badge !== null;

  const [stack, setStack] = useState<View[]>([]);
  const [instant, setInstant] = useState(true);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const search = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const scrolls = useRef<number[]>([]);
  const restore = useRef<number | null>(null);
  const top = stack.at(-1) ?? null;

  useEffect(() => {
    if (!service.running) return;
    let live = true;
    setError(null);
    (async () => {
      const next = await call('market.setup', {});
      if (!live) return;
      setSetup(next);
      putMarketSetup(next);
      if (next.serverUrl) {
        // The receipts still in review, read again each time the Marketplace opens.
        refreshSubmissions();
        const loaded = await call('market.home', {});
        seenHomes.set(mode, loaded);
        if (live) setHome(loaded);
      }
    })()
      .catch((cause: unknown) => live && setError(errorMessage(cause)))
      .finally(() => live && setRetrying(false));
    return () => {
      live = false;
    };
  }, [service.running, attempt]);

  // The search answers 250ms after typing stops, or at once on Enter.
  useEffect(() => {
    if (typed === filters.q) return;
    const timer = setTimeout(() => setFilters((current) => ({ ...current, q: typed })), 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const scroller = () => root.current?.closest('main') ?? null;
  const push = useCallback((view: View, fromKeyboard: boolean) => {
    scrolls.current.push(scroller()?.scrollTop ?? 0);
    restore.current = 0;
    setInstant(fromKeyboard);
    setStack((current) => [...current, view]);
  }, []);
  const pop = useCallback((fromKeyboard: boolean) => {
    restore.current = scrolls.current.pop() ?? 0;
    setInstant(fromKeyboard);
    setStack((current) => current.slice(0, -1));
  }, []);
  const popAll = useCallback((fromKeyboard: boolean) => {
    restore.current = scrolls.current[0] ?? 0;
    scrolls.current = [];
    setInstant(fromKeyboard);
    setStack([]);
  }, []);
  useLayoutEffect(() => {
    if (restore.current === null) return;
    const el = scroller();
    if (el) el.scrollTop = restore.current;
    restore.current = null;
  }, [stack]);

  const openSuite = useCallback((slug: string, fromKeyboard: boolean) => push({ kind: 'suite', slug }, fromKeyboard), [push]);
  const openPublisher = useCallback((handle: string, fromKeyboard: boolean) => push({ kind: 'publisher', handle }, fromKeyboard), [push]);
  const nameView = useCallback((key: string, name: string) => setTitles((current) => (current[key] === name ? current : { ...current, [key]: name })), []);

  const clear = () => {
    setTyped('');
    setFilters(noFilters);
    setSeeAll(false);
  };
  const changeFilters = (next: Filters) => {
    setFilters(next);
    setTyped(next.q);
  };

  // A link from the website: that suite's page, over the home.
  const asked = useMarketRequest();
  useEffect(() => {
    if (!asked) return;
    doneMarketRequest(asked.seq);
    scrolls.current = [0];
    setInstant(false);
    setStack([{ kind: 'suite', slug: asked.slug }]);
  }, [asked?.seq]);

  // `/` searches from anywhere on the page, coming back to the home first.
  useHotkey('/', () => {
    if (stack.length > 0) popAll(true);
    requestAnimationFrame(() => search.current?.focus());
  });

  // Escape: a field blurs first; then a suite or publisher page goes back, and search results go back to the home.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return;
      if (isTyping(event.target)) {
        (event.target as HTMLElement).blur();
        return;
      }
      if (stack.length > 0) pop(true);
      else if (browsing) clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stack.length, browsing, pop]);

  const topKey = top ? viewKey(top) : null;
  const topName = topKey ? (titles[topKey] ?? '') : '';
  const title = useMemo(
    () =>
      topKey === null ? null : (
        <div className="flex min-w-0 items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="sm" aria-label="Back" className="-ml-2 w-7 shrink-0 px-0" onClick={(event) => pop(event.detail === 0)}>
                <ChevronLeft strokeWidth={1.75} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start" className="flex items-center gap-2">
              Back <Kbd variant="inverse">Esc</Kbd>
            </TooltipContent>
          </Tooltip>
          <button type="button" className="no-drag shrink-0 rounded-xs text-body text-fg-secondary hover:text-fg" onClick={(event) => popAll(event.detail === 0)}>
            Marketplace
          </button>
          <span aria-hidden className="text-fg-tertiary">
            /
          </span>
          <h1 dir="auto" className="min-w-0 truncate text-body font-medium text-fg" title={topName}>
            {topName}
          </h1>
        </div>
      ),
    [topKey, topName, pop, popAll],
  );
  useTopBarTitle(title);

  if (!service.running) {
    return <ServiceDown service={service}>The marketplace is reached through it. Restart it to browse again.</ServiceDown>;
  }

  if (setup && !setup.serverUrl) {
    return (
      <div className="flex min-h-full items-center justify-center pb-16">
        <EmptyState
          icon={Store}
          title="The marketplace isn’t set up in this build"
          action={
            <Button
              variant="primary"
              onClick={() => {
                requestImport(false);
                openAppPage('suites');
              }}
            >
              <Import strokeWidth={1.75} aria-hidden />
              Import a suite
            </Button>
          }
        >
          This copy of Halfdesk was built without a marketplace server, so there’s nothing to browse. You can still import
          suites from GitHub, a folder or a .dsuite file.
        </EmptyState>
      </div>
    );
  }

  if (error && !home) {
    return (
      <div className="flex min-h-full items-center justify-center pb-16">
        <EmptyState
          icon={CloudOff}
          title="The marketplace is out of reach"
          action={
            <LoadingButton
              variant="primary"
              loading={retrying}
              onClick={() => {
                setRetrying(true);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </LoadingButton>
          }
        >
          {error}
          <span className="mt-2 block text-caption text-fg-tertiary">Suites you’ve installed keep working without it.</span>
        </EmptyState>
      </div>
    );
  }

  const enter = instant
    ? ''
    : 'transition-[opacity,translate] duration-200 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-120 motion-reduce:starting:translate-y-0';

  return (
    <>
      <div ref={root} hidden={top !== null} className="px-6 pt-5 pb-16">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <p className="max-w-[640px] text-body text-fg-secondary">
            AI Suites from Halfdesk and publishers it has checked. Every package is signed, and every file is checked
            against it before the suite is added.
          </p>
          {/* Until the totals come, a bar of their width holds the line, so the row wraps as it will when they arrive. */}
          <p className="text-caption text-fg-tertiary tabular-nums">
            {home ? (
              `${plural(home.totals.suites, 'suite', 'suites')} from ${plural(home.totals.publishers, 'publisher', 'publishers')}`
            ) : (
              <>
                {' '}
                <span aria-hidden className="inline-block h-3 w-40 rounded-xs bg-bg-muted align-middle" />
              </>
            )}
          </p>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="relative w-full max-w-[560px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            <Input
              ref={search}
              type="search"
              aria-label="Search the marketplace"
              placeholder="Search suites, publishers and what they do"
              maxLength={100}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') setFilters((current) => ({ ...current, q: typed }));
                if (event.key !== 'Escape') return;
                // The first Escape clears the search, the next leaves the field.
                event.preventDefault();
                if (typed) {
                  setTyped('');
                  setFilters((current) => ({ ...current, q: '' }));
                } else event.currentTarget.blur();
              }}
              className="peer pr-10 pl-8"
            />
            <Kbd
              aria-hidden
              className={cn('pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 transition-opacity duration-120 ease-out peer-focus:opacity-0', typed && 'opacity-0')}
            >
              /
            </Kbd>
          </div>
          <div className="ml-auto">
            <SendForReview />
          </div>
        </div>

        <div className="mt-3 min-h-7">
          {browsing ? (
            <Button size="sm" variant="ghost" className="-ml-2" onClick={clear}>
              <ChevronLeft strokeWidth={1.75} aria-hidden />
              Marketplace home
            </Button>
          ) : home ? (
            <Categories categories={home.categories} onPick={(category) => changeFilters({ ...noFilters, category })} />
          ) : (
            <CategoriesSkeleton />
          )}
        </div>

        <div className="mt-8">
          {browsing ? (
            <Browse filters={filters} onFilters={changeFilters} onClear={clear} onOpen={openSuite} />
          ) : home ? (
            home.totals.suites === 0 ? (
              <EmptyState icon={Store} title="Nothing listed yet">
                The marketplace has no suites yet. Suites from Halfdesk and checked publishers show here as they’re published.
              </EmptyState>
            ) : (
              <HomeSections
                home={home}
                onOpen={openSuite}
                onSeeAll={(what) => {
                  setSeeAll(true);
                  changeFilters({ ...noFilters, badge: what === 'official' ? 'official' : null, sort: what === 'new' ? 'new' : 'popular' });
                }}
              />
            )
          ) : (
            <HomeSkeleton />
          )}
          {!browsing && <SentForReview />}
        </div>
      </div>

      {top && topKey && (
        <div key={topKey} className={enter}>
          {top.kind === 'suite' ? (
            <SuitePage slug={top.slug} onName={(name) => nameView(topKey, name)} onOpenPublisher={openPublisher} />
          ) : (
            <PublisherPage handle={top.handle} onName={(name) => nameView(topKey, name)} onOpen={openSuite} />
          )}
        </div>
      )}
    </>
  );
}
