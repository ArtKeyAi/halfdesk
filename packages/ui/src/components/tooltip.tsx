import { Tooltip as TooltipPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/utils';

export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
/**
 * Opens on hover, and on focus only from the keyboard. When the window comes back to the front (a deep link, a tray
 * click), the browser focuses the last-clicked button again; a tooltip opened by that would float over the page.
 */
export function TooltipTrigger({ onFocus, ...props }: ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      onFocus={(event) => {
        onFocus?.(event);
        // Radix skips its own handler (which opens the tooltip) for a prevented event.
        if (!event.currentTarget.matches(':focus-visible')) event.preventDefault();
      }}
      {...props}
    />
  );
}

export function TooltipContent({ className, sideOffset = 6, ...props }: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn(
          'layer z-50 origin-(--radix-tooltip-content-transform-origin) rounded-xs bg-inverse-bg px-2 py-1 text-caption text-inverse-fg shadow-layer',
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}
