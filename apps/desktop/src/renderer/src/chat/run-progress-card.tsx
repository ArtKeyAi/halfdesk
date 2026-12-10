import { runElapsedMs, type RunId, type RunInfo } from '@halfdesk/types';
import { PanelRightOpen, Square } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Button, cn, LoadingButton, plural, Skeleton, StatusDot } from '@halfdesk/ui';
import { showAgents } from '@/lib/agents-panel';
import { call, errorMessage } from '@/lib/data';
import { formatDuration } from '@/lib/format';
import { heldUntil, isActive, isHeld, runMarkOf, runTitle, startedByLabel } from '@/suites/describe';
import { StatusMark } from '@/suites/status-mark';
import { useNow, useRun } from '@/suites/use-runs';
import { useWorkflows } from '@/suites/use-workflows';

const frame = 'min-w-0 rounded-md border border-border bg-bg px-3 py-2.5';

/**
 * M9: a run the chat started, as a compact live card: its status, the step it's on, steps done, time, and Stop and
 * Open (the Agents panel, where its approvals and messages are answered). It follows `runs.event` by itself, so the
 * chat can carry on while the run works in the background.
 */
export function RunProgressCard({ runId, className }: { runId: RunId; className?: string }) {
  const { run, error, retry, setRun } = useRun(runId);
  if (!run) {
    return (
      <section aria-label="Run" aria-busy={!error} className={cn(frame, className)}>
        {error ? (
          <div className="flex min-h-10 min-w-0 items-center justify-between gap-3">
            <p className="min-w-0 text-caption text-fg-secondary [overflow-wrap:anywhere]">
              <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
              Couldn’t load this run: {error}
            </p>
            <Button size="sm" variant="ghost" onClick={retry}>
              Try again
            </Button>
          </div>
        ) : (
          // The card's own two lines, so nothing moves when the run arrives.
          <div aria-hidden className="flex flex-col justify-center gap-1.5 py-0.5">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
        )}
      </section>
    );
  }
  return <RunProgress run={run} onRun={setRun} className={className} />;
}

function RunProgress({ run, onRun, className }: { run: RunInfo; onRun: (run: RunInfo) => void; className?: string }) {
  const active = isActive(run);
  const now = useNow(active);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = runTitle(run, useWorkflows(run.suiteId, undefined));
  const mark = runMarkOf(run);
  // Older transcripts also hold runs started elsewhere (the dashboard, a schedule); those say who started them.
  const by = run.startedBy && run.startedBy !== 'chat' ? startedByLabel(run.startedBy) : null;
  const done = run.steps.filter((step) => step.status === 'done').length;
  const total = run.steps.length;

  const stop = async () => {
    setStopping(true);
    setError(null);
    try {
      onRun(await call('runs.stop', { runId: run.id }));
    } catch (cause) {
      setError(`Couldn’t stop it: ${errorMessage(cause)}`);
    } finally {
      setStopping(false);
    }
  };

  const parts = [total > 0 && `${done} of ${plural(total, 'step', 'steps')}`, formatDuration(runElapsedMs(run, now))].filter(
    (part): part is string => Boolean(part),
  );

  return (
    <section aria-label={`Run ${run.number}`} className={cn(frame, className)}>
      <div className="flex min-w-0 items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-body text-fg" title={title && title.text.length > 40 ? title.text : undefined}>
            <span className="font-medium tabular-nums">Run {run.number}</span>
            {title && <span className={cn('text-fg-secondary', title.code && 'font-mono text-mono')}> · {title.text}</span>}
            {by && <span className="text-fg-tertiary"> · {by}</span>}
          </p>
          {/* In a narrow chat the step gives way first, then the line clips rather than running under the buttons. */}
          <p className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden text-caption text-fg-secondary tabular-nums">
            <StatusMark mark={mark} />
            <span className="shrink-0 text-fg">{mark.label}</span>
            <StepText run={run} />
            {parts.map((part, index) => (
              <Fragment key={index}>
                <span aria-hidden>·</span>
                <span className="shrink-0 whitespace-nowrap">{part}</span>
              </Fragment>
            ))}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {active && (
            <LoadingButton size="sm" variant="ghost" loading={stopping} onClick={() => void stop()}>
              <Square strokeWidth={1.75} aria-hidden />
              Stop
            </LoadingButton>
          )}
          <Button size="sm" variant="ghost" onClick={(event) => showAgents({ runId: run.id }, { instant: event.detail === 0 })}>
            <PanelRightOpen strokeWidth={1.75} aria-hidden />
            Open
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-1.5 min-w-0 text-caption text-fg-secondary [overflow-wrap:anywhere]">
          <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * The step the run is on, or where it stopped; it gives way first when the line is short. Steps done count the steps
 * known so far: an orchestrated run adds them as it starts them.
 */
function StepText({ run }: { run: RunInfo }) {
  const text = (() => {
    if (isHeld(run)) return heldUntil(run.held);
    if (run.connect && isActive(run)) return run.connect.before ? `before ${run.connect.before}` : null;
    if (run.status === 'failed') return run.steps.find((step) => step.status === 'failed')?.title ?? null;
    if (!isActive(run)) return null;
    const step = run.steps.find((item) => item.status === 'running' || item.status === 'waiting');
    if (step) return step.title;
    if (run.steps.length === 0) return run.kind === 'task' || run.turns ? 'The orchestrator is reading the task' : 'Starting';
    return null;
  })();
  if (!text) return null;
  return (
    <>
      <span aria-hidden>·</span>
      <span className="min-w-0 truncate" title={text.length > 40 ? text : undefined} dir="auto">
        {text}
      </span>
    </>
  );
}
