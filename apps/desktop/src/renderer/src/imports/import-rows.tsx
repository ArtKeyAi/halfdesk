import type { ImportInfo, SuiteSummary } from '@halfdesk/types';
import { X } from 'lucide-react';
import { useState } from 'react';
import { Button, cn, formatAgo, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { call } from '@/lib/data';
import { StatusMark } from '@/suites/status-mark';
import { importMark, isAsking, isOpen, isWorking, shortLabel, sourceKindLabel } from './describe';

// The suite list's columns, so an import's state lines up with the suites' states below it.
const columns = 'grid-cols-[minmax(0,1fr)_minmax(0,9.5rem)_minmax(0,9rem)]';

/**
 * Imports still open, above the suites: working ones (closing the dialog doesn't stop them), ones waiting for an
 * answer or a review, and failed ones until dismissed. A row opens its progress, or its review once ready.
 */
export function ImportRows({
  imports,
  suites,
  now,
  onOpen,
  className,
}: {
  imports: ImportInfo[] | null;
  suites: SuiteSummary[] | null;
  now: number;
  onOpen: (info: ImportInfo, instant: boolean) => void;
  className?: string;
}) {
  const open = (imports ?? []).filter((info) => isOpen(info.status));
  if (open.length === 0) return null;
  return (
    <section aria-labelledby="imports-title" className={className}>
      <h2 id="imports-title" className="text-label text-fg-secondary">
        Imports
      </h2>
      <ul aria-labelledby="imports-title" className="mt-2 border-t border-border">
        {open.map((info) => (
          <ImportRow key={info.id} info={info} suites={suites} now={now} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  );
}

function ImportRow({
  info,
  suites,
  now,
  onOpen,
}: {
  info: ImportInfo;
  suites: SuiteSummary[] | null;
  now: number;
  onOpen: (info: ImportInfo, instant: boolean) => void;
}) {
  const [dismissing, setDismissing] = useState(false);
  const mark = importMark(info.status);
  const updated = info.updateOf ? suites?.find((p) => p.id === info.updateOf)?.name : null;
  const name = updated ? `Update for ${updated}` : (info.review?.name ?? shortLabel(info));
  const detail = [info.kind && sourceKindLabel(info.kind), info.review || updated ? shortLabel(info) : null].filter(Boolean).join(' · ');
  const when = isWorking(info.status) || isAsking(info.status) || !info.endedAt ? `Started ${formatAgo(info.startedAt, now)}` : `Finished ${formatAgo(info.endedAt, now)}`;

  const dismiss = async () => {
    setDismissing(true);
    try {
      await call('imports.discard', { importId: info.id });
    } catch {
      setDismissing(false);
    }
  };

  return (
    <li className={cn('relative border-b border-border transition-opacity duration-180 ease-out', dismissing && 'opacity-60')}>
      <button
        type="button"
        onClick={(event) => onOpen(info, event.detail === 0)}
        className={`-mx-3 grid w-[calc(100%+24px)] ${columns} items-center gap-x-6 px-3 py-2.5 text-left transition-colors duration-120 ease-out hover:bg-bg-muted`}
      >
        <span className="min-w-0">
          <span className="block truncate text-body font-medium text-fg" title={name}>
            {name}
          </span>
          {detail && (
            <span className="block truncate text-caption text-fg-tertiary" title={info.label}>
              {detail}
            </span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-body text-fg-secondary">
          <StatusMark mark={mark} />
          <span className="truncate">{mark.label}</span>
        </span>
        {/* A failed import's last column holds Dismiss instead of the time (the row reads its failure, not its age). */}
        <span className="min-w-0 truncate text-caption text-fg-tertiary tabular-nums">{info.status === 'failed' ? '' : when}</span>
      </button>
      {info.status === 'failed' && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="absolute top-1/2 right-0 -translate-y-1/2"
              aria-label={`Dismiss the failed import of ${name}`}
              disabled={dismissing}
              onClick={() => void dismiss()}
            >
              <X strokeWidth={1.75} aria-hidden />
              Dismiss
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end">
            {when}. Dismiss removes it from this list.
          </TooltipContent>
        </Tooltip>
      )}
    </li>
  );
}
