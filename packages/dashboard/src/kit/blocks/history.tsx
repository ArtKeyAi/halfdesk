import { runElapsedMs, type RunInfo, type RunKind } from '@halfdesk/types';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  cn,
  EmptyState,
  formatAgo,
  formatCount,
  LoadingButton,
  Notice,
  Segmented,
  Skeleton,
  useInstant,
} from '@halfdesk/ui';
import { useState, type ReactNode } from 'react';
import { undoLastRun } from '../../react/actions';
import { useNow, useSuite, useRuns } from '../../react/hooks';
import { isActive } from '../../react/live';
import { formatDuration, kindLabels, runMark, runTitle, startedByLabels, usageParts } from '../format';
import { runHeading } from '../run-stages';
import { useActions } from '../../react/actions-run';
import { ClockIcon, UndoIcon } from '../icons';
import { StatusMark } from '../status-mark';
import { errorMessage } from './util';

type Filter = 'all' | RunKind;

const filterLabels: Record<Filter, string> = { all: 'All', suite: 'Runs', task: 'Tasks', action: 'Actions' };

function feedbackNote(run: RunInfo): string | null {
  const last = run.feedback.at(-1);
  if (!last) return null;
  return last.verdict === 'approve' ? 'You approved it' : last.verdict === 'reject' ? 'You rejected it' : 'You commented';
}

/**
 * Every run of the suite, newest first: suite runs, agent tasks and scripts, each with its status, when, how
 * long, its cost and your feedback. A filter appears once there's more than one kind. Undo sits on the last run.
 */
export function History({
  limit = 100,
  selectedId,
  onSelect,
  empty,
}: {
  limit?: number;
  /** The run shown beside the list, highlighted. */
  selectedId?: string | null;
  /** Makes rows pickable, for a list-and-details page. */
  onSelect?: (run: RunInfo) => void;
  empty?: ReactNode;
}) {
  const runs = useRuns({ limit });
  const workflows = useSuite().data?.workflows ?? [];
  const actions = useActions().data ?? [];
  const [filter, setFilter] = useState<Filter>('all');
  const now = useNow((runs.data ?? []).some(isActive));

  if (!runs.data) {
    if (runs.error) {
      return (
        <Notice tone="failed" action={<Button size="sm" onClick={runs.refresh}>Try again</Button>}>
          Couldn't load the runs: {runs.error}
        </Notice>
      );
    }
    return (
      <div aria-hidden className="flex flex-col gap-3 px-2 py-2">
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center gap-2.5">
            <Skeleton className="size-3.5" />
            <Skeleton className="h-3.5 w-48" />
          </div>
        ))}
      </div>
    );
  }

  if (runs.data.length === 0) {
    return (
      <>
        {empty ?? (
          <EmptyState icon={ClockIcon} title="No runs yet">
            Each run, agent task and script shows here with its status, time and cost, so you can go back to it.
          </EmptyState>
        )}
      </>
    );
  }

  const kinds = new Set(runs.data.map((run) => run.kind));
  const shown = filter === 'all' ? runs.data : runs.data.filter((run) => run.kind === filter);
  const filters = (['all', 'suite', 'task', 'action'] as const).filter((kind) => kind === 'all' || kinds.has(kind));
  const last = runs.data.find((run) => run.canUndo) ?? null;

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 pb-2">
        <p className="text-caption text-fg-tertiary tabular-nums">
          {formatCount(shown.length)} {shown.length === 1 ? 'run' : 'runs'}
          {runs.data.length >= limit ? ' (the latest)' : ''}
        </p>
        <div className="flex items-center gap-2">
          {filters.length > 2 && (
            <Segmented
              aria-label="Show"
              value={filter}
              onValueChange={setFilter}
              options={filters.map((value) => ({ value, label: filterLabels[value] }))}
            />
          )}
          {last && <UndoLastRun run={last} />}
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="px-2 py-6 text-center text-caption text-fg-tertiary">No {filterLabels[filter].toLowerCase()} yet.</p>
      ) : (
        <ul aria-label="Runs" className="-mx-2 flex flex-col">
          {shown.map((run) => (
            <li key={run.id}>
              <HistoryRow run={run} now={now} selected={run.id === selectedId} onSelect={onSelect} heading={runHeading(run, { workflows, actions })} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function HistoryRow({
  run,
  now,
  selected,
  onSelect,
  heading,
}: {
  run: RunInfo;
  now: number;
  selected: boolean;
  onSelect?: (run: RunInfo) => void;
  /** What the run is in the field's words: "Review contract · Apex Cloud MSA", never "Run 7". */
  heading: string;
}) {
  const mark = runMark(run);
  const cost = usageParts(run.usage)[1];
  const elapsed = runElapsedMs(run, now);
  const note = feedbackNote(run);
  const body = (
    <>
      <StatusMark mark={mark} className="mt-[3px]" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline justify-between gap-3">
          <span className="truncate text-body font-medium text-fg" title={`${heading} · run ${run.number}`}>
            {heading}
          </span>
          <span className="shrink-0 text-caption whitespace-nowrap text-fg-tertiary tabular-nums">
            {[formatDuration(elapsed), cost].filter(Boolean).join(' · ')}
          </span>
        </span>
        <span className="block truncate text-caption text-fg-tertiary">
          <span className="text-fg-secondary">{mark.label}</span>
          {run.kind !== 'suite' && ` · ${kindLabels[run.kind]}`}
          {run.startedBy && ` · ${startedByLabels[run.startedBy]}`}
          {` · ${formatAgo(run.startedAt, now).replace(/^on /, '')}`}
          {note && ` · ${note}`}
        </span>
        {run.status === 'undone' && run.error && <span className="block text-caption text-fg-secondary [overflow-wrap:anywhere]">{run.error}</span>}
      </span>
    </>
  );
  const rowClass = cn('flex w-full min-w-0 items-start gap-2.5 rounded-sm px-2 py-2 text-left', selected && 'bg-bg-emphasis');
  if (!onSelect) return <div className={rowClass}>{body}</div>;
  return (
    <button
      type="button"
      aria-current={selected || undefined}
      onClick={() => onSelect(run)}
      className={cn(rowClass, 'transition-colors duration-120 ease-out', !selected && 'hover:bg-bg-muted')}
    >
      {body}
    </button>
  );
}

/**
 * Undoes the suite's last run after a confirm that says what it reverts and what it can't. Shows only while the
 * last run can be undone.
 */
export function UndoLastRun({ run }: { run: RunInfo }) {
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const instant = useInstant();
  const title = runTitle(run);

  const undo = async () => {
    setUndoing(true);
    setError(null);
    try {
      await undoLastRun();
      setOpen(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button size="sm" className="text-status-failed" {...instant.trigger}>
          <UndoIcon aria-hidden />
          Undo last run
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent instant={instant.instant} onEscapeKeyDown={() => instant.setInstant(true)}>
        <AlertDialogTitle>Undo “{title}”?</AlertDialogTitle>
        <AlertDialogDescription>
          This puts back the files it changed in the suite's folder, as they were before it ran. What you changed yourself stays. Anything it sent or published,
          such as emails or posts, can't be undone. It stays in history, marked undone.
        </AlertDialogDescription>
        {error && (
          <Notice tone="failed" className="mt-3">
            Couldn't undo it: {error}
          </Notice>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button>Cancel</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <LoadingButton
              loading={undoing}
              className="text-status-failed"
              onClick={(event) => {
                event.preventDefault();
                void undo();
              }}
            >
              <UndoIcon aria-hidden />
              Undo it
            </LoadingButton>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
