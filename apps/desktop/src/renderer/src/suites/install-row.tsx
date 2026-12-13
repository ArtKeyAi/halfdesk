import type { ImportInfo, InstallPhase } from '@halfdesk/types';
import { Check, RotateCw, X } from 'lucide-react';
import { useState } from 'react';
import { Button, cn, LoadingButton, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { MarketIcon } from '@/market/parts';

// The suite list's columns, so a tile's name and caption sit exactly where its suite's row will.
const columns = 'grid-cols-[minmax(0,1fr)_minmax(0,9.5rem)_minmax(0,9rem)]';

/**
 * A ring around a 24px list icon, drawn 5px outside it, so the row lays out as if it weren't there. Grey, and red only
 * when failed: Downloading fills it to the percent, Checking and Setting up turn a quarter arc, Ready completes it.
 * The whole ring turns (the track is even), so the motion is a transform. Under reduced motion nothing turns: the arc
 * hides while the phase has no percent, and the caption says the phase.
 */
export function ProgressRing({ state, percent, className }: { state: InstallPhase | 'failed'; percent: number | null; className?: string }) {
  const indeterminate = state === 'checking' || state === 'settingUp' || (state === 'downloading' && percent === null);
  const filled = state === 'ready' || state === 'failed' ? 100 : indeterminate ? 25 : (percent ?? 0);
  return (
    <svg
      viewBox="0 0 34 34"
      aria-hidden
      className={cn(
        'pointer-events-none absolute -top-[5px] -left-[5px] size-[34px] -rotate-90',
        // Ready keeps turning while the arc closes, so it never snaps back to the top first.
        (indeterminate || state === 'ready') && 'animate-spin motion-reduce:animate-none',
        className,
      )}
    >
      <circle cx="17" cy="17" r="16" fill="none" strokeWidth="1.5" className="stroke-bg-emphasis" />
      <circle
        cx="17"
        cy="17"
        r="16"
        fill="none"
        strokeWidth="1.5"
        pathLength={100}
        strokeDasharray="100"
        strokeDashoffset={100 - filled}
        className={cn(
          'transition-[stroke-dashoffset,stroke] duration-240 ease-out motion-reduce:transition-none',
          state === 'failed' ? 'stroke-status-failed' : 'stroke-fg-tertiary',
          indeterminate && 'motion-reduce:opacity-0',
        )}
      />
    </svg>
  );
}

const phaseWords: Record<Exclude<InstallPhase, 'downloading'>, string> = { checking: 'Checking', settingUp: 'Setting up', ready: 'Ready' };

/**
 * M11: a Marketplace install on the AI Suites list, laid out as the suite's row will be: its listing icon inside the
 * progress ring, its name, and the phase in words. Hover or keyboard focus shows Cancel. A failure turns the ring red
 * (the row's one red thing) and the caption into the reason, with Try again and Dismiss.
 */
export function InstallRow({ info }: { info: ImportInfo }) {
  const install = info.install!;
  const slug = info.market?.slug ?? '';
  const failed = info.status === 'failed';
  const [busy, setBusy] = useState<'cancel' | 'retry' | 'dismiss' | null>(null);
  // Try again refused before a new job started (the marketplace unreachable, say): said for this job only.
  const [refused, setRefused] = useState<{ id: string; text: string } | null>(null);

  const discard = (action: 'cancel' | 'dismiss') => {
    setBusy(action);
    // Gone once the orchestrator says so (`imports.changed`); a job already adding itself finishes.
    call('imports.discard', { importId: info.id }).catch(() => setBusy(null));
  };
  const retry = () => {
    setBusy('retry');
    setRefused(null);
    // The new job takes this tile's place, in the mode picked with Install.
    call('market.install', { slug, ...(install.mode ? { mode: install.mode } : {}) }).then(
      () => setBusy(null),
      (cause: unknown) => {
        setBusy(null);
        setRefused({ id: info.id, text: errorMessage(cause) });
      },
    );
  };

  const reason = refused?.id === info.id ? refused.text : (info.error ?? 'The install stopped.');
  const caption = failed
    ? reason
    : install.phase === 'downloading'
      ? install.percent === null
        ? 'Downloading'
        : `Downloading ${install.percent}%`
      : phaseWords[install.phase];

  return (
    // `appear` fades it in where it joins the list, and fades it to 60% while it goes.
    <li className={cn('appear border-b border-border', (busy === 'cancel' || busy === 'dismiss') && 'opacity-60')}>
      <div className="group relative -mx-3">
        <div className={`grid ${columns} items-center gap-x-6 py-2.5 pr-16 pl-3`}>
          <span className="flex min-w-0 items-center gap-3">
            <span
              role="progressbar"
              aria-label={`Installing ${install.name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={!failed && install.phase === 'downloading' && install.percent !== null ? install.percent : undefined}
              aria-valuetext={failed ? `Failed: ${reason}` : caption}
              className="relative shrink-0"
            >
              <MarketIcon slug={slug} name={install.name} icon={install.icon} size={24} />
              <ProgressRing state={failed ? 'failed' : install.phase} percent={install.percent} />
            </span>
            <span className="min-w-0">
              <span dir="auto" className="block truncate text-left text-body font-medium text-fg" title={install.name}>
                {install.name}
              </span>
              {failed ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} className="block truncate rounded-xs text-caption text-fg-secondary">
                      {reason}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="start" className="max-w-[360px] [overflow-wrap:anywhere]">
                    {reason}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <span className="flex min-w-0 items-center gap-1 text-caption text-fg-tertiary tabular-nums">
                  {install.phase === 'ready' && <Check className="size-3 shrink-0 text-fg-secondary" strokeWidth={2} aria-hidden />}
                  <span className="truncate">{caption}</span>
                </span>
              )}
            </span>
          </span>
        </div>
        {failed ? (
          <div className="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-1">
            <LoadingButton size="sm" loading={busy === 'retry'} disabled={busy === 'dismiss'} onClick={retry}>
              <RotateCw strokeWidth={1.75} aria-hidden />
              Try again
            </LoadingButton>
            <Button variant="ghost" size="sm" aria-label={`Dismiss the failed install of ${install.name}`} disabled={busy !== null} onClick={() => discard('dismiss')}>
              <X strokeWidth={1.75} aria-hidden />
              Dismiss
            </Button>
          </div>
        ) : (
          install.phase !== 'ready' && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Cancel installing ${install.name}`}
              disabled={busy === 'cancel'}
              onClick={() => discard('cancel')}
              className="absolute top-1/2 right-3 -translate-y-1/2 opacity-0 transition-opacity duration-120 ease-out group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 motion-reduce:transition-none"
            >
              Cancel
            </Button>
          )
        )}
      </div>
    </li>
  );
}
