import { submissionState, type MarketSubmission } from '@halfdesk/types';
import { ChevronRight } from 'lucide-react';
import { cn, StatusDot, type StatusTone } from '@halfdesk/ui';
import { openAppPage } from '@/lib/navigate';
import { requestMarketSuite } from './store';

const tones: Record<ReturnType<typeof submissionState>['label'], StatusTone> = {
  // Nothing waits on the user while the team reviews it: grey, not amber.
  'In review': 'idle',
  Published: 'running',
  'Not accepted': 'failed',
};

const sentOn = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/**
 * A suite's last submission, as the status indicator reads (DESIGN.md): the dot, "In review", "Published" or "Not
 * accepted", the version and when it was sent. Published links to its Marketplace page; Not accepted gives the reason
 * under it, in the team's words.
 */
export function SubmissionStatus({ submission, onLeave, className }: { submission: MarketSubmission; onLeave?: () => void; className?: string }) {
  const { receipt } = submission;
  const state = submissionState(receipt);
  return (
    <div className={cn('min-w-0 text-caption', className)}>
      <p className="flex min-w-0 items-center gap-2">
        <StatusDot tone={tones[state.label]} />
        <span className="shrink-0 text-body text-fg-secondary">{state.label}</span>
        <span className="min-w-0 truncate text-fg-tertiary tabular-nums">
          {receipt.version} · Sent {sentOn.format(receipt.createdAt)}
        </span>
        {state.label === 'Published' && (
          <button
            type="button"
            className="pressable ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-xs text-body text-fg hover:underline"
            onClick={() => {
              onLeave?.();
              // The owner may change the slug when approving: the published one is the page.
              requestMarketSuite(receipt.published?.slug ?? receipt.slug);
              openAppPage('market');
            }}
          >
            View its page
            <ChevronRight className="size-3.5 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </p>
      {state.reason && (
        <p dir="auto" className="mt-1 pl-4 text-body text-fg [overflow-wrap:anywhere]">
          {state.reason}
        </p>
      )}
    </div>
  );
}
