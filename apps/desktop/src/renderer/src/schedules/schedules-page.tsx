import type { SuiteDetail, SuiteId, SuiteSummary, Schedule } from '@halfdesk/types';
import { CalendarClock, Pause, Play, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  EmptyState,
  formatCount,
  Kbd,
  LoadingButton,
  Notice,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@halfdesk/ui';
import { pages } from '@/components/sidebar';
import { ServiceDown } from '@/components/ui/service-down';
import { Term } from '@/components/term';
import { platform } from '@/lib/api';
import { call, errorMessage, listen, useServiceRunning } from '@/lib/data';
import { DataScope } from '@/lib/data-scope';
import { openSuite } from '@/lib/navigate';
import { useHotkey } from '@/lib/use-hotkey';
import { scheduleRank } from './describe';
import { ScheduleForm, type ScheduleDraft } from './schedule-form';
import { ScheduleRow } from './schedule-list';
import { useDamagedSchedules, usePausedAll, useSchedules } from './use-schedules';

/** The sidebar's shortcut to AI Suites, where suites are imported: Ctrl and 1, or ⌘ and 1. */
const suitesKeys = [platform === 'darwin' ? '⌘' : 'Ctrl', String(pages.findIndex((page) => page.id === 'suites') + 1)];

/**
 * The Schedules page (M6): every schedule across the suites, grouped by suite, with Pause all and New schedule (N).
 * With no suite that can run, there's nothing to schedule: it says where suites come from instead of offering a form.
 */
export function SchedulesPage() {
  return (
    <DataScope>
      <Schedules />
    </DataScope>
  );
}

function Schedules() {
  const service = useServiceRunning();
  const { schedules, error, retry, put, drop } = useSchedules();
  const { paused, setPaused } = usePausedAll();
  const { damaged, dismiss } = useDamagedSchedules();
  const [pausing, setPausing] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const [form, setForm] = useState<{ draft: ScheduleDraft; instant: boolean } | null>(null);
  const suites = useSuites(schedules);
  // Unknown while the list loads (or if it can't be read): the form says so itself then.
  const canSchedule = suites.summaries === null || suites.summaries.some((suite) => suite.problems.length === 0);
  const create = (instant: boolean) => setForm({ draft: { kind: 'new' }, instant });
  useHotkey('n', () => create(true), { enabled: form === null && service.running && canSchedule });

  const groups = useMemo(() => {
    const bySuite = new Map<SuiteId, Schedule[]>();
    for (const schedule of schedules ?? []) bySuite.set(schedule.suiteId, [...(bySuite.get(schedule.suiteId) ?? []), schedule]);
    const name = (id: SuiteId) => suites.summaries?.find((p) => p.id === id)?.name ?? '';
    return [...bySuite.entries()]
      .map(([suiteId, list]) => ({ suiteId, name: name(suiteId), list: list.sort((a, b) => scheduleRank(a) - scheduleRank(b) || a.createdAt - b.createdAt) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [schedules, suites.summaries]);

  if (!service.running) {
    return <ServiceDown service={service}>Schedules fire through it. Restart it to see them, and to let them fire again.</ServiceDown>;
  }

  const togglePause = async () => {
    setPausing(true);
    setPauseError(null);
    try {
      const result = await call('schedules.pauseAll', { paused: !paused });
      setPaused(result.paused);
    } catch (cause) {
      setPauseError(errorMessage(cause));
    } finally {
      setPausing(false);
    }
  };

  const formEl = <ScheduleForm draft={form?.draft ?? null} instant={form?.instant} onClose={() => setForm(null)} onSaved={put} />;
  // What couldn't be read from disk: one line each, with where the copy is.
  const damagedEl = damaged.length > 0 && (
    <div className="mt-4 flex flex-col gap-3">
      {damaged.map((item) => (
        <Notice
          key={item.id}
          icon={TriangleAlert}
          action={
            <Button size="sm" variant="ghost" className="shrink-0" onClick={() => dismiss(item.id)}>
              Dismiss
            </Button>
          }
        >
          {item.message}
        </Notice>
      ))}
    </div>
  );
  const newButton = (inEmptyState: boolean) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="primary" disabled={!canSchedule} onClick={(event) => create(event.detail === 0)}>
          <Plus strokeWidth={1.75} aria-hidden />
          New schedule
          {inEmptyState && (
            <Kbd variant="inherit" className="ml-1">
              N
            </Kbd>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align={inEmptyState ? 'center' : 'end'} className="flex items-center gap-2">
        Run a workflow or an action on a timetable <Kbd variant="inverse">N</Kbd>
      </TooltipContent>
    </Tooltip>
  );

  // With no schedules, what the page offers depends on the suites, so it waits for them too and never swaps its state.
  if (!schedules || (schedules.length === 0 && suites.loading)) {
    return error ? (
      <EmptyState icon={TriangleAlert} title="Couldn’t load the schedules" action={<Button onClick={retry}>Try again</Button>}>
        {error}
      </EmptyState>
    ) : (
      <div aria-busy aria-label="Loading the schedules" className="px-6 pt-5">
        <Skeleton className="h-4 w-96 max-w-full" />
        <div className="mt-8 flex flex-col gap-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3 w-72 max-w-full" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (schedules.length === 0 && !canSchedule) {
    const none = suites.summaries?.length === 0;
    return (
      <div className="flex min-h-full flex-col px-6 pt-1 pb-16">
        {damagedEl}
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={CalendarClock}
            title={none ? 'No suites to schedule yet' : 'No suite can run yet'}
            action={
              <p className="flex items-center gap-1.5 text-caption text-fg-tertiary">
                Open AI Suites
                {suitesKeys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </p>
            }
          >
            {none
              ? 'A schedule runs a suite’s workflow or action on a timetable, such as a rankings check every morning. Import a suite in AI Suites first, then schedule it here.'
              : 'A schedule runs a suite’s workflow or action on a timetable. Each of your suites has a problem to fix before it can run: AI Suites says what.'}
          </EmptyState>
        </div>
      </div>
    );
  }

  if (schedules.length === 0) {
    return (
      <div className="flex min-h-full flex-col px-6 pt-1 pb-16">
        {damagedEl}
        <div className="flex flex-1 items-center justify-center">
          <EmptyState icon={CalendarClock} title="No schedules yet" action={newButton(true)}>
            A schedule runs one of a suite’s <Term word="workflow">workflows</Term> or actions on a timetable, such as a rankings check every morning. It fires with
            the window closed too, from the tray. You can also make one from a suite: Schedule… beside Run, or More → Schedules on its
            dashboard.
          </EmptyState>
        </div>
        {formEl}
      </div>
    );
  }

  return (
    <div className="px-6 pt-5 pb-16">
      <header className="flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p className="max-w-[640px] text-body text-fg-secondary">
          {formatCount(schedules.length)} {schedules.length === 1 ? 'schedule' : 'schedules'} across your suites. They fire with the window closed
          too.
        </p>
        <div className="ml-auto flex items-center gap-2">
          <LoadingButton loading={pausing} disabled={paused === null} onClick={() => void togglePause()}>
            {paused ? <Play strokeWidth={1.75} aria-hidden /> : <Pause strokeWidth={1.75} aria-hidden />}
            {paused ? 'Resume all' : 'Pause all'}
          </LoadingButton>
          {newButton(false)}
        </div>
      </header>
      {pauseError && (
        <Notice tone="failed" className="mt-3">
          Couldn’t {paused ? 'resume' : 'pause'} the schedules: {pauseError}
        </Notice>
      )}
      {damagedEl}
      {paused && (
        <Notice icon={Pause} className="mt-4">
          Every schedule is paused. Nothing fires until you resume them; fires missed meanwhile don’t run later.
        </Notice>
      )}

      {groups.map((group) => (
        <section key={group.suiteId} aria-labelledby={`group-${group.suiteId}`} className="mt-8">
          <div className="flex min-w-0 items-center justify-between gap-4">
            <h2 id={`group-${group.suiteId}`} className="min-w-0 truncate text-title-sm text-fg" title={group.name}>
              {group.name || 'A suite that was removed'}
            </h2>
            <Button variant="ghost" size="sm" className="shrink-0" onClick={() => openSuite(group.suiteId)}>
              Open suite
            </Button>
          </div>
          <ul className="mt-2 divide-y divide-border border-y border-border">
            {group.list.map((schedule) => (
              <ScheduleRow
                key={schedule.id}
                schedule={schedule}
                pausedAll={paused === true}
                workflows={suites.details.get(schedule.suiteId)?.workflows ?? null}
                actions={suites.details.get(schedule.suiteId)?.declares.actions}
                collections={suites.details.get(schedule.suiteId)?.declares.collections}
                showWorkflow
                onEdit={(s, instant) => setForm({ draft: { kind: 'edit', schedule: s }, instant })}
                onChanged={put}
                onRemoved={drop}
              />
            ))}
          </ul>
        </section>
      ))}
      {formEl}
    </div>
  );
}

/**
 * The suites' names, and the details of those with schedules (for workflow, action and collection titles). `loading`
 * holds until the list is read or fails.
 */
function useSuites(schedules: Schedule[] | null) {
  const [summaries, setSummaries] = useState<SuiteSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [details, setDetails] = useState(new Map<SuiteId, SuiteDetail>());
  useEffect(() => {
    const load = () => void call('suites.list', {}).then(setSummaries, () => setFailed(true));
    load();
    return listen((event) => {
      if (event.name === 'suites.changed') setSummaries(event.payload);
    });
  }, []);
  const ids = [...new Set((schedules ?? []).map((s) => s.suiteId))].sort().join(',');
  useEffect(() => {
    let live = true;
    for (const id of ids ? ids.split(',') : []) {
      if (details.has(id)) continue;
      call('suites.get', { suiteId: id }).then(
        (detail) => live && setDetails((current) => new Map(current).set(id, detail)),
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [ids]);
  return { summaries, details, loading: summaries === null && !failed };
}
