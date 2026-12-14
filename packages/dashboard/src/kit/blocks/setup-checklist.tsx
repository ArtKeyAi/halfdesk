import type { SetupLeft } from '@halfdesk/types';
import { Button, cn, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { useSetup } from '../../react/hooks';
import { ChevronRightIcon, GlobeIcon, LinkIcon, MessageIcon, UsersIcon } from '../icons';
import { errorMessage } from './util';

const ICONS: Record<SetupLeft['kind'], typeof LinkIcon> = { service: LinkIcon, question: MessageIcon, profile: UsersIcon, browser: GlobeIcon };

/** How long a fold or a dismiss takes to leave (the exit's 150ms; reduced motion's is 120ms). */
const LEAVE_MS = 150;

/** A click from the keyboard (Enter or Space) has no pointer behind it: keyboard actions don't animate. */
const fromKeyboard = (event: MouseEvent) => event.detail === 0;

/**
 * M11: "Setup · N things left": what the suite's setup still lacks (services to connect, questions, the profile, and
 * M12 "Connect your browser" for a suite with `browser:`), each opening the app's setup chat at its connect card or
 * question, where keys go in (a dashboard never holds one).
 * It starts folded to one line; opening it shows the list, Continue setup, Collapse and Dismiss, and each suite keeps
 * it open or folded (`setup.expand`). Dismissed, it leaves the dashboard (Continue setup stays in the suite's header,
 * on its row and in its chat). It renders nothing once nothing is left, so it can sit at the top of a first page.
 */
export function SetupChecklist({ className }: { className?: string }) {
  const { data: setup, open, dismiss, expand } = useSetup();
  const [error, setError] = useState<string | null>(null);
  // Open or folded: the suite's own choice, until this frame changes it (then at once, without waiting for the save).
  const [chosen, setChosen] = useState<boolean | null>(null);
  // The list still on screen while it folds away, and whether it came in from a click (it animates only then).
  const [folding, setFolding] = useState(false);
  const [entering, setEntering] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [gone, setGone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const bodyId = useId();
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  if (!setup?.has || setup.left.length === 0 || setup.dismissed || gone) return null;
  const count = setup.left.length;
  const expanded = chosen ?? setup.expanded === true;
  const act = (work: Promise<void>) => work.catch((cause: unknown) => setError(errorMessage(cause)));
  const later = (done: () => void, instant: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (instant) return done();
    timer.current = setTimeout(done, LEAVE_MS);
  };

  const setExpanded = (next: boolean, instant: boolean) => {
    setChosen(next);
    setEntering(next && !instant);
    // Folding leaves the list up for its exit; opening again mid-way turns that exit around.
    setFolding(!next && !instant);
    later(() => setFolding(false), next || instant);
    void act(expand(next));
  };

  const hide = (instant: boolean) => {
    setLeaving(!instant);
    later(() => setGone(true), instant);
    void dismiss(true).catch((cause: unknown) => {
      if (timer.current) clearTimeout(timer.current);
      setLeaving(false);
      setGone(false);
      setError(errorMessage(cause));
    });
  };

  const body = expanded || folding;
  const progress = `${setup.progress.done} of ${setup.progress.total} done${
    expanded && setup.progress.minutesLeft > 0 ? ` · about ${setup.progress.minutesLeft} ${setup.progress.minutesLeft === 1 ? 'minute' : 'minutes'} left` : ''
  }`;

  return (
    <section
      aria-label="Setup"
      data-leaving={leaving || undefined}
      className={cn(
        'rounded-md border border-border bg-bg transition-[opacity,translate] duration-150 ease-out motion-reduce:transition-opacity motion-reduce:duration-120',
        'data-leaving:pointer-events-none data-leaving:-translate-y-1 data-leaving:opacity-0 motion-reduce:data-leaving:translate-y-0',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2 pr-2">
        <h2 className="min-w-0 flex-1">
          <button
            ref={toggle}
            type="button"
            aria-expanded={expanded}
            aria-controls={body ? bodyId : undefined}
            onClick={(event) => setExpanded(!expanded, fromKeyboard(event))}
            className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md py-2 pr-2 pl-4 text-left hover:bg-bg-subtle focus-visible:bg-bg-subtle"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn('size-4 shrink-0 text-fg-tertiary transition-transform duration-180 ease-out motion-reduce:transition-none', expanded && 'rotate-90')}
            />
            <span className="shrink-0 text-body font-medium text-fg">
              Setup · {count} {count === 1 ? 'thing' : 'things'} left
            </span>
            <span className="min-w-0 truncate text-caption text-fg-secondary tabular-nums">{progress}</span>
          </button>
        </h2>
        {expanded && (
          <Button size="sm" className="shrink-0" onClick={() => void act(open())}>
            Continue setup
          </Button>
        )}
      </div>
      {body && (
        <div
          id={bodyId}
          data-leaving={!expanded || undefined}
          className={cn(
            'transition-[opacity,translate] duration-200 ease-out motion-reduce:transition-opacity motion-reduce:duration-120',
            entering && 'starting:-translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0',
            'data-leaving:pointer-events-none data-leaving:-translate-y-1 data-leaving:opacity-0 data-leaving:duration-150 motion-reduce:data-leaving:translate-y-0 motion-reduce:data-leaving:duration-120',
          )}
        >
          <ul className="flex flex-col">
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
          <div className="flex items-center gap-1 px-2 pt-1 pb-2">
            <Button
              size="sm"
              variant="ghost"
              className="text-fg-secondary"
              onClick={(event) => {
                setExpanded(false, fromKeyboard(event));
                toggle.current?.focus();
              }}
            >
              Collapse
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="sm" variant="ghost" className="text-fg-secondary" onClick={(event) => hide(fromKeyboard(event))}>
                  Dismiss
                </Button>
              </TooltipTrigger>
              <TooltipContent>Removes it from the dashboard. Continue setup stays in the suite’s header.</TooltipContent>
            </Tooltip>
          </div>
        </div>
      )}
      {error && <p className="px-4 pb-3 text-caption text-fg-secondary wrap-anywhere">{error}</p>}
    </section>
  );
}
