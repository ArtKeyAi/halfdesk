import { ComposerPrimitive } from '@assistant-ui/react';
import { ArrowUp, Square } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@halfdesk/ui';
import { Kbd } from '@halfdesk/ui';
import { LoadingButton } from '@halfdesk/ui';
import { Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { cn } from '@halfdesk/ui';

type ComposerProps = {
  busy: boolean;
  stopping: boolean;
  /** Why the user can't send right now, shown in place of the hint. Null when they can. */
  reason: ReactNode | null;
  placeholder: string;
  /**
   * Whether the box takes focus when it opens (and again when it's enabled, a run starts or the transcript jumps to
   * the latest). Off on a suite's page, so its single-key shortcuts work; once the user has been in the box, it's on.
   */
  autoFocus: boolean;
};

/**
 * The message box: Enter sends, Shift+Enter starts a new line. While the agent works, Send becomes Stop (Escape).
 * New chat lives in the chat's header, with the conversations.
 */
export function Composer({ busy, stopping, reason, placeholder, autoFocus }: ComposerProps) {
  const disabled = reason !== null;
  const [focusing, setFocusing] = useState(autoFocus);
  return (
    <ComposerPrimitive.Root
      data-chat-composer
      className={cn(
        // The message box is focused nearly all the time, so focus shows as a darker border rather than the ring.
        'rounded-md border border-border-strong bg-bg transition-colors duration-120 ease-out has-[textarea:focus]:border-focus',
        disabled && 'bg-bg-subtle',
      )}
    >
      <ComposerPrimitive.Input
        autoFocus={focusing}
        onFocus={() => setFocusing(true)}
        rows={1}
        maxRows={12}
        submitMode="enter"
        addAttachmentOnPaste={false}
        placeholder={placeholder}
        aria-label="Message"
        className="block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-body text-fg select-text placeholder:text-fg-tertiary focus-visible:outline-none disabled:text-fg-disabled"
      />
      <div className="flex min-h-10 items-center gap-2 px-1.5 pb-1.5">
        {/* Lines up with the message's text above. */}
        <div className="min-w-0 flex-1 pl-1.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">{reason}</div>
        {busy ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <ComposerPrimitive.Cancel asChild>
                <LoadingButton size="sm" loading={stopping}>
                  <Square className="size-3! fill-current" strokeWidth={1.75} aria-hidden />
                  Stop
                </LoadingButton>
              </ComposerPrimitive.Cancel>
            </TooltipTrigger>
            <TooltipContent className="flex items-center gap-2">
              Stop the agent <Kbd variant="inverse">Esc</Kbd>
            </TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <ComposerPrimitive.Send asChild>
                <Button variant="primary" size="sm">
                  <ArrowUp strokeWidth={1.75} aria-hidden />
                  Send
                </Button>
              </ComposerPrimitive.Send>
            </TooltipTrigger>
            <TooltipContent className="flex items-center gap-2">
              Send <Kbd variant="inverse">Enter</Kbd>
              <span className="text-inverse-fg/70">New line</span> <Kbd variant="inverse">Shift+Enter</Kbd>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </ComposerPrimitive.Root>
  );
}
