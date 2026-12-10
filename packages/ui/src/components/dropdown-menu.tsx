import { ChevronRight } from 'lucide-react';
import { DropdownMenu as MenuPrimitive } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/utils';

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;
export const DropdownMenuSub = MenuPrimitive.Sub;

const layerClass =
  'layer no-drag z-50 min-w-48 rounded-md border border-border bg-bg p-1 text-fg shadow-layer outline-none origin-(--radix-dropdown-menu-content-transform-origin)';

const itemClass =
  'flex h-8 items-center gap-2 rounded-sm px-2 text-body text-fg outline-none select-none data-disabled:text-fg-disabled data-highlighted:bg-bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-secondary';

export function DropdownMenuContent({
  className,
  instant,
  sideOffset = 4,
  ...props
}: ComponentProps<typeof MenuPrimitive.Content> & { instant?: boolean }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        sideOffset={sideOffset}
        collisionPadding={8}
        data-instant={instant || undefined}
        className={cn(layerClass, className)}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof MenuPrimitive.Item>) {
  return <MenuPrimitive.Item className={cn(itemClass, className)} {...props} />;
}

export function DropdownMenuSeparator() {
  return <MenuPrimitive.Separator className="-mx-1 my-1 h-px bg-border" />;
}

/** A group's name inside a menu, in caption size. */
export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof MenuPrimitive.Label>) {
  return <MenuPrimitive.Label className={cn('px-2 pt-1.5 pb-1 text-caption text-fg-tertiary', className)} {...props} />;
}

/** A quiet value or key hint at an item's end ("2", "High"). */
export function DropdownMenuShortcut({ className, ...props }: ComponentProps<'span'>) {
  return <span className={cn('ml-auto shrink-0 pl-3 text-caption whitespace-nowrap text-fg-tertiary tabular-nums', className)} {...props} />;
}

/**
 * The item that opens a submenu: its label, an optional value on the right ("Effort   High ›"), and the chevron. It
 * stays filled while its submenu is open.
 */
export function DropdownMenuSubTrigger({
  className,
  children,
  hint,
  ...props
}: ComponentProps<typeof MenuPrimitive.SubTrigger> & { hint?: ReactNode }) {
  return (
    <MenuPrimitive.SubTrigger className={cn(itemClass, 'data-[state=open]:bg-bg-muted', className)} {...props}>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint !== undefined && hint !== null && <span className="max-w-[50%] shrink-0 truncate pl-3 text-caption text-fg-tertiary">{hint}</span>}
      <ChevronRight className="size-3.5! text-fg-tertiary!" strokeWidth={1.75} aria-hidden />
    </MenuPrimitive.SubTrigger>
  );
}

/**
 * A submenu's layer: the menu's look and motion, beside its trigger with its first item level with it. `instant` as on
 * `DropdownMenuContent`: opened from the keyboard, it appears at once.
 */
export function DropdownMenuSubContent({
  className,
  instant,
  sideOffset = 8,
  alignOffset = -5,
  ...props
}: ComponentProps<typeof MenuPrimitive.SubContent> & { instant?: boolean }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.SubContent
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={8}
        data-instant={instant || undefined}
        className={cn(layerClass, className)}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}
