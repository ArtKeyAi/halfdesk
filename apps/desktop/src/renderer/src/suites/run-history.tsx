import { runElapsedMs, type RunId, type RunInfo, type WorkflowInfo } from '@halfdesk/types';
import { useCostRule } from '@/lib/cost';
import { History } from 'lucide-react';
import { useState } from 'react';
import { formatDuration } from '@/lib/format';
import { formatAgo, formatCount, Segmented } from '@halfdesk/ui';
import { cn } from '@halfdesk/ui';
import { groupLabels, heldUntil, isActive, isHeld, runGroup, runMarkOf, runTitle, startedByLabel, usageParts, type RunGroup } from './describe';
import { StatusMark } from './status-mark';

type Filter = 'all' | RunGroup;

const filterLabels: Record<Filter, string> = { all: 'All', workflow: 'Workflows', task: 'Tasks', action: 'Actions' };

/**
 * Every run of the suite, newest first. Picking one shows it in the Run tab. Each row names what the run did (its
 * workflow, task or script) and who started it; once runs of more than one kind exist, a filter narrows the list.
 */
export function RunHistory({
  runs,
  shownId,
  workflows,
  onPick,
}: {
  runs: RunInfo[];
  shownId: RunId | null;
  workflows: WorkflowInfo[] | null;
  onPick: (run: RunInfo, fromKeyboard: boolean) => void;
}) {
  const costShown = useCostRule();
  const [filter, setFilter] = useState<Filter>('all');
  const now = Date.now();
  if (runs.length === 0) {
    return (
      <div className="flex flex-col items-center px-4 py-12 text-center">
        <History className="size-5 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <h3 className="mt-4 text-title-sm text-fg">No runs yet</h3>
        <p className="mt-1 text-body text-balance text-fg-secondary">Each run shows here with its status, time and cost, so you can go back to it.</p>
      </div>
    );
  }
  const groups = (['workflow', 'task', 'action'] as const).filter((group) => runs.some((run) => runGroup(run) === group));
  const active: Filter = filter !== 'all' && !groups.includes(filter) ? 'all' : filter;
  const listed = active === 'all' ? runs : runs.filter((run) => runGroup(run) === active);
  return (
    <>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 pt-3 pb-1">
        <p className="text-caption text-fg-tertiary tabular-nums">
          {formatCount(listed.length)} {listed.length === 1 ? 'run' : 'runs'}
          {active !== 'all' && ` of ${formatCount(runs.length)}`}
        </p>
        {groups.length > 1 && (
          <Segmented
            aria-label="Show runs"
            value={active}
            onValueChange={setFilter}
            options={(['all', ...groups] as Filter[]).map((value) => ({ value, label: filterLabels[value] }))}
            className="h-7 [&>button]:h-5"
          />
        )}
      </div>
      <ul aria-label="Runs" className="px-2 pb-4">
        {listed.map((run) => {
          const mark = runMarkOf(run);
          const cost = usageParts(run.usage, costShown([run.agentId]))[1];
          const elapsed = runElapsedMs(run, now);
          const current = run.id === shownId;
          const title = runTitle(run, workflows);
          const starter = startedByLabel(run.startedBy);
          return (
            <li key={run.id}>
              <button
                type="button"
                aria-current={current || undefined}
                onClick={(event) => onPick(run, event.detail === 0)}
                className={cn(
                  'flex w-full min-w-0 items-start gap-2.5 rounded-sm px-2 py-2 text-left transition-colors duration-120 ease-out',
                  current ? 'bg-bg-emphasis' : 'hover:bg-bg-muted',
                )}
              >
                <StatusMark mark={mark} className="mt-[3px]" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 text-body font-medium text-fg tabular-nums">Run {run.number}</span>
                    <span className="min-w-0 flex-1 truncate text-body text-fg-secondary" title={title?.text}>
                      {title && (title.code ? <span className="font-mono text-mono">{title.text}</span> : title.text)}
                    </span>
                    <span className="shrink-0 text-caption whitespace-nowrap text-fg-tertiary tabular-nums">
                      {[isActive(run) ? null : formatDuration(elapsed), cost].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="block truncate text-caption text-fg-tertiary">
                    <span className="text-fg-secondary">{isHeld(run) ? heldUntil(run.held) : mark.label}</span>
                    {title && active === 'all' && ` · ${groupLabels[title.group]}`}
                    {starter && ` · ${starter}`}
                    {` · ${formatAgo(run.startedAt, now).replace(/^on /, '')}`}
                    {run.feedback.length > 0 && ` · ${feedbackNote(run)}`}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function feedbackNote(run: RunInfo): string {
  const last = run.feedback.at(-1)!;
  return last.verdict === 'approve' ? 'Approved' : last.verdict === 'reject' ? 'Rejected' : 'Commented';
}
