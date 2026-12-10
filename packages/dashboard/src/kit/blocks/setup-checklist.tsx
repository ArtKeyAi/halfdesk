import type { SetupLeft } from '@halfdesk/types';
import { Button, cn, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { useState } from 'react';
import { useSetup } from '../../react/hooks';
import { ChevronRightIcon, GlobeIcon, LinkIcon, MessageIcon, UsersIcon, XIcon } from '../icons';
import { errorMessage } from './util';

const ICONS: Record<SetupLeft['kind'], typeof LinkIcon> = { service: LinkIcon, question: MessageIcon, profile: UsersIcon, browser: GlobeIcon };

/**
 * M11: "Setup · N things left": what the suite's setup still lacks (services to connect, questions, the profile, and
 * M12 "Connect your browser" for a suite with `browser:`), each opening the app's setup chat at its connect card or
 * question, where keys go in (a dashboard never holds one).
 * Continue setup picks up at the next step. It can be dismissed, and renders nothing once nothing is left, so it can
 * sit at the top of a dashboard's first page for good.
 */
export function SetupChecklist({ className }: { className?: string }) {
  const { data: setup, open, dismiss } = useSetup();
  const [error, setError] = useState<string | null>(null);
  if (!setup?.has || setup.left.length === 0 || setup.dismissed) return null;
  const count = setup.left.length;
  const act = (work: Promise<void>) => work.catch((cause: unknown) => setError(errorMessage(cause)));

  return (
    <section aria-label="Setup" className={cn('rounded-md border border-border bg-bg', className)}>
      <div className="flex min-w-0 items-center justify-between gap-3 px-4 pt-3 pb-2">
        <div className="min-w-0">
          <h2 className="text-body font-medium text-fg">
            Setup · {count} {count === 1 ? 'thing' : 'things'} left
          </h2>
          <p className="text-caption text-fg-secondary tabular-nums">
            {setup.progress.done} of {setup.progress.total} done
            {setup.progress.minutesLeft > 0 && ` · about ${setup.progress.minutesLeft} ${setup.progress.minutesLeft === 1 ? 'minute' : 'minutes'} left`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" onClick={() => void act(open())}>
            Continue setup
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="sm" variant="ghost" className="w-7 px-0" aria-label="Hide the checklist" onClick={() => void act(dismiss(true))}>
                <XIcon aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Hide it. Continue setup stays in the suite’s header.</TooltipContent>
          </Tooltip>
        </div>
      </div>
      <ul className="flex flex-col pb-1.5">
        {setup.left.map((item) => {
          const Icon = ICONS[item.kind];
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => void act(open(item.id))}
                className="pressable flex h-9 w-full min-w-0 items-center gap-3 px-4 text-left text-body text-fg hover:bg-bg-muted focus-visible:bg-bg-muted"
              >
                <Icon aria-hidden className="size-4 shrink-0 text-fg-tertiary" />
                <span className="min-w-0 flex-1 truncate" dir="auto">
                  {item.title}
                </span>
                {item.later && <span className="shrink-0 text-caption text-fg-tertiary">Later</span>}
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-fg-tertiary" />
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p className="px-4 pb-3 text-caption text-fg-secondary wrap-anywhere">{error}</p>}
    </section>
  );
}
