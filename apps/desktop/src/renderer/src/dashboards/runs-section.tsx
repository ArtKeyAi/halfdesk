import type { RunInfo, SuiteId, WorkflowInfo } from '@halfdesk/types';
import { useId } from 'react';
import { Button, cn, formatAgo, formatCount, Notice, Skeleton } from '@halfdesk/ui';
import { heldUntil, isHeld, runMarkOf, runTitle, startedByLabel } from '@/suites/describe';
import { StatusMark } from '@/suites/status-mark';
import { UndoRun } from '@/suites/undo-run';

/** Runs listed before the rest are left to the chat: History stays short, and Changes stays in reach under it. */
const RUNS_SHOWN = 10;

/**
 * The History panel's Runs: the suite's latest runs, newest first, each with what it did, its status, who started it
 * and when. The run that can be undone carries Undo (at most one: `undoState`), as on an Imported suite's page.
 * `runs` and `onRun` are the page's own, so an undo or a run's event updates the list at once.
 */
export function RunsSection({
  suiteId,
  runs,
  error,
  onRetry,
  workflows,
  now,
  onRun,
}: {
  suiteId: SuiteId;
  runs: RunInfo[] | null;
  error: string | null;
  onRetry: () => void;
  workflows: WorkflowInfo[] | null;
  now: number;
  onRun: (run: RunInfo) => void;
}) {
  const headingId = useId();
  const shown = runs?.slice(0, RUNS_SHOWN) ?? [];
  return (
    <section aria-labelledby={headingId} className="px-4 pt-4 pb-6">
      <h3 id={headingId} className="flex items-baseline gap-2 text-label text-fg">
        Runs
        {runs && runs.length > 0 && (
          <span className="text-caption font-normal text-fg-tertiary tabular-nums">
            {runs.length > RUNS_SHOWN ? `Latest ${RUNS_SHOWN} of ${formatCount(runs.length)}` : formatCount(runs.length)}
          </span>
        )}
      </h3>
      {!runs ? (
        error ? (
          <Notice tone="failed" className="mt-2" action={<Button size="sm" onClick={onRetry}>Try again</Button>}>
            Couldn’t load the runs: {error}
          </Notice>
        ) : (
          <div aria-busy aria-label="Loading the runs" className="mt-3 flex flex-col gap-1.5 pb-1">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
        )
      ) : runs.length === 0 ? (
        <p className="mt-1 pb-1 text-caption text-fg-tertiary">
          No runs yet. Each run from the dashboard, the chat or a schedule shows here, and what it changed can be undone.
        </p>
      ) : (
        <ol aria-label="Runs" className="mt-1 divide-y divide-border">
          {shown.map((run) => (
            <RunRow key={run.id} suiteId={suiteId} run={run} undoable={run.canUndo} workflows={workflows} now={now} onRun={onRun} />
          ))}
        </ol>
      )}
    </section>
  );
}

function RunRow({
  suiteId,
  run,
  undoable,
  workflows,
  now,
  onRun,
}: {
  suiteId: SuiteId;
  run: RunInfo;
  undoable: boolean;
  workflows: WorkflowInfo[] | null;
  now: number;
  onRun: (run: RunInfo) => void;
}) {
  const mark = runMarkOf(run);
  const title = runTitle(run, workflows);
  const starter = startedByLabel(run.startedBy);
  const undone = run.status === 'undone';
  return (
    <li className="flex min-w-0 items-start gap-2.5 py-2.5">
      <StatusMark mark={mark} className="mt-[3px]" />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-body font-medium text-fg tabular-nums">Run {run.number}</span>
          {title && (
            <span dir="auto" className={cn('min-w-0 flex-1 truncate text-body', undone ? 'text-fg-tertiary' : 'text-fg-secondary')} title={title.text}>
              {title.code ? <span className="font-mono text-mono">{title.text}</span> : title.text}
            </span>
          )}
        </p>
        {/* Wraps rather than truncates: the time comes last, and a held run's "Held until…" is long. */}
        <p className="text-caption text-fg-tertiary">
          <span className="text-fg-secondary">{isHeld(run) ? heldUntil(run.held) : mark.label}</span>
          {starter && ` · ${starter}`}
          {' · '}
          <time dateTime={new Date(run.startedAt).toISOString()} title={new Date(run.startedAt).toLocaleString()}>
            {formatAgo(run.startedAt, now).replace(/^on /, '')}
          </time>
        </p>
        {undone && run.error && <p className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">{run.error}</p>}
        {undoable && <UndoRun className="mt-2" suiteId={suiteId} run={run} onUndone={onRun} />}
      </div>
    </li>
  );
}
