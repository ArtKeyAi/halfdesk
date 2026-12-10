import type { SetupState } from '@halfdesk/types';
import { ListChecks } from 'lucide-react';
import { Button, cn, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { openSuite } from '@/lib/navigate';
import { openSetupChat } from './setup-state';

/** True when the suite has setup left to offer: Continue setup shows. */
export const hasSetupLeft = (setup: SetupState | null): setup is SetupState => !!setup?.has && setup.left.length > 0;

/**
 * M11: "Continue setup", on the suite's tile, in its header and in its chat: opens the setup chat at the next step it
 * hasn't answered. Quiet (no colour): what's left never blocks a run, it's asked for when it's needed.
 */
export function ContinueSetup({ suiteId, setup, size = 'sm', open = false, className }: { suiteId: string; setup: SetupState; size?: 'xs' | 'sm'; open?: boolean; className?: string }) {
  const left = setup.left.length;
  const go = () => {
    if (open) openSuite(suiteId);
    openSetupChat(suiteId);
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn('no-drag shrink-0 gap-1.5 text-fg-secondary', size === 'xs' && 'h-6 px-1.5 text-caption', className)}
          onClick={(event) => {
            event.stopPropagation();
            go();
          }}
        >
          <ListChecks strokeWidth={1.75} aria-hidden />
          Continue setup
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {left} {left === 1 ? 'thing' : 'things'} left · {setup.progress.done} of {setup.progress.total} done
      </TooltipContent>
    </Tooltip>
  );
}
