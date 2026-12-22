import type { ImportInfo, SuiteDetail, SuiteId, SuiteSummary } from '@halfdesk/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ServiceDown } from '@/components/ui/service-down';
import { isOpen } from '@/imports/describe';
import { ImportDialog } from '@/imports/import-dialog';
import { ImportFlowProvider, useImportFlowState } from '@/imports/import-flow';
import { ImportRows } from '@/imports/import-rows';
import { ReviewPage } from '@/imports/review-page';
import { useImports } from '@/imports/use-imports';
import { call, errorMessage, listen, useServiceRunning } from '@/lib/data';
import { DataScope } from '@/lib/data-scope';
import { useHotkey } from '@/lib/use-hotkey';
import { cn } from '@halfdesk/ui';
import { useWaitingSuites } from '@/attention/use-attention';
import { doneSuiteRequest, onSuiteList, useSuiteRequest } from '@/lib/navigate';
import { onImportFollow, onImportRequest } from '@/lib/rail';
import { whenLeaving } from '@/lib/leave-guard';
import { LegacyNotice } from './legacy-notice';
import { SuiteList } from './suite-list';
import { SuiteView } from './suite-view';
import { useInstalls } from './use-installs';

/** The Suites page: the list, a suite's chat with its action panel (M3 task 6), and imports with their review (M4). */
export function SuitesPage() {
  return (
    <DataScope>
      <Suites />
    </DataScope>
  );
}

type Open = { id: SuiteId; initial: SuiteDetail | null; instant: boolean };

function Suites() {
  const service = useServiceRunning();
  const [suites, setSuites] = useState<SuiteSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  // Coming back from a suite by clicking fades the list in; from the keyboard it appears at once.
  const [listInstant, setListInstant] = useState(true);
  const imports = useImports();
  const installs = useInstalls(imports, suites);
  const { flow, dialog, setDialogOpen, reviewing, closeReview } = useImportFlowState();
  const now = useMinuteClock();

  useEffect(
    () =>
      listen((event) => {
        if (event.name === 'suites.changed') setSuites(event.payload);
      }),
    [],
  );

  const load = useCallback(() => {
    setLoadError(null);
    call('suites.list', {}).then(setSuites, (error: unknown) => setLoadError(errorMessage(error)));
  }, []);

  useEffect(() => {
    if (service.running) load();
  }, [service.running, load]);

  useHotkey('i', () => flow.open(true), { enabled: open === null && reviewing === null && service.running && suites !== null });
  useHotkey('s', () => flow.open(true, 'convert'), { enabled: open === null && reviewing === null && service.running && suites !== null });
  // The sidebar rail's + (shown while a dashboard is open) imports from here too.
  const flowRef = useRef(flow);
  flowRef.current = flow;
  useEffect(() => onImportRequest((instant) => flowRef.current.open(instant)), []);
  // M8: a marketplace update shows here, in the same dialog and review as any import (an install has its tile: M11).
  useEffect(
    () => onImportFollow((info) => (info.status === 'ready' ? flowRef.current.review(info.id) : flowRef.current.follow(info, false))),
    [],
  );

  // A suite asked for from elsewhere (the top bar's waiting list, the Schedules page) opens here.
  const asked = useSuiteRequest();
  // Another suite replaces the open one, so an editor's unsaved draft asks first.
  useEffect(() => {
    if (!asked) return;
    doneSuiteRequest(asked);
    if (open?.id === asked.suiteId && !reviewing) return;
    whenLeaving(() => {
      if (reviewing) closeReview();
      setOpen((current) => (current?.id === asked.suiteId ? current : { id: asked.suiteId, initial: null, instant: false }));
    });
  }, [asked?.seq]);
  // Any waiting run counts, not only the latest (M6 attention).
  const waiting = useWaitingSuites();

  const back = useCallback((instant: boolean) => {
    setListInstant(instant);
    setOpen(null);
  }, []);

  // The sidebar's AI Suites (or Ctrl+1) while a suite or a review is open: back to the list. App asked about an
  // editor's unsaved draft first.
  useEffect(
    () =>
      onSuiteList((instant) => {
        setListInstant(instant);
        closeReview();
        setOpen(null);
      }),
    [closeReview],
  );

  // Back from a review returns to where it was opened: the list, or the suite an update came from.
  const leaveReview = useCallback(
    (instant: boolean) => {
      setListInstant(instant);
      closeReview();
    },
    [closeReview],
  );

  const accepted = useCallback(
    (detail: SuiteDetail) => {
      closeReview();
      setOpen({ id: detail.id, initial: detail, instant: false });
    },
    [closeReview],
  );

  const openImport = (info: ImportInfo, instant: boolean) => (info.status === 'ready' ? flow.review(info.id) : flow.follow(info, instant));

  if (!service.running) {
    return <ServiceDown service={service}>Your suites run through it. Restart it to see them again.</ServiceDown>;
  }

  // A Marketplace install is a tile in the list instead (M11).
  const openImports = (imports ?? []).filter((info) => isOpen(info.status) && !info.install);
  const page = reviewing ? (
    <ReviewPage key={reviewing} importId={reviewing} onBack={leaveReview} onAccepted={accepted} />
  ) : open ? (
    <SuiteView
      key={open.id}
      suiteId={open.id}
      summary={suites?.find((p) => p.id === open.id) ?? null}
      initial={open.initial}
      instant={open.instant}
      onBack={back}
    />
  ) : (
    <div className={cn('flex h-full flex-col', !listInstant && 'transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120')}>
      <LegacyNotice>
        <SuiteList
          suites={suites}
          waiting={waiting}
          loadError={loadError}
          imports={openImports.length > 0 ? <ImportRows imports={openImports} suites={suites} now={now} onOpen={openImport} /> : null}
          installs={installs}
          now={now}
          onImport={(instant) => flow.open(instant)}
          onConvert={(instant) => flow.open(instant, 'convert')}
          onOpen={(suite, instant) => setOpen({ id: suite.id, initial: null, instant })}
          onRetry={load}
        />
      </LegacyNotice>
    </div>
  );

  return (
    <ImportFlowProvider value={flow}>
      {page}
      <ImportDialog state={dialog} onOpenChange={setDialogOpen} onReady={(info) => flow.review(info.id)} />
    </ImportFlowProvider>
  );
}

/** The current time, refreshed every 30 seconds, for "Ran 5 minutes ago". */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
