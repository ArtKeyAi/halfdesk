import type { LucideIcon } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '@halfdesk/ui';

/**
 * The list that opens above the message box while typing `/` or `@`. Focus stays in the box: the box's keys move
 * through the list (`active`) and pick from it, and the box points at the active option for screen readers. It opens
 * and closes at once, since typing opened it (DESIGN.md: keyboard actions don't animate).
 */

export interface SuggestItem {
  key: string;
  /** The group it's listed under; a new group starts where this changes. */
  group?: string;
  icon?: LucideIcon;
  title: ReactNode;
  /** A second line, in caption size. */
  detail?: ReactNode;
  /** A quiet value at the row's end. */
  hint?: ReactNode;
  onPick: () => void;
}

export const optionId = (listId: string, index: number) => `${listId}-${index}`;

export function SuggestRoot({ open, onDismiss, children }: { open: boolean; onDismiss: () => void; children: ReactNode }) {
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(next) => !next && onDismiss()}>
      {children}
    </PopoverPrimitive.Root>
  );
}

export const SuggestAnchor = PopoverPrimitive.Anchor;

/** The floating layer, as wide as the composer, above it. `within`: the composer, where a click doesn't close it. */
export function SuggestLayer({ label, within, children }: { label: string; within: () => HTMLElement | null; children: ReactNode }) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        side="top"
        align="start"
        sideOffset={6}
        collisionPadding={8}
        data-instant
        aria-label={label}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (event.target instanceof Node && within()?.contains(event.target)) event.preventDefault();
        }}
        className="layer no-drag z-50 flex max-h-[min(320px,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) origin-(--radix-popover-content-transform-origin) flex-col overflow-hidden rounded-md border border-border bg-bg text-fg shadow-layer outline-none"
      >
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}

/** Options with an active one, grouped. Hovering makes an option active; a click picks it. */
export function SuggestList({
  id,
  label,
  items,
  active,
  onActive,
  footer,
}: {
  id: string;
  label: string;
  items: SuggestItem[];
  active: number;
  onActive: (index: number) => void;
  footer?: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);

  // The active option stays in view while the arrows move it.
  useEffect(() => {
    list.current?.querySelector(`#${CSS.escape(optionId(id, active))}`)?.scrollIntoView({ block: 'nearest' });
  }, [id, active]);

  return (
    <div ref={list} id={id} role="listbox" aria-label={label} className="min-h-0 overflow-y-auto overscroll-contain p-1">
      {items.map((item, index) => {
        const Icon = item.icon;
        const heading = item.group && item.group !== items[index - 1]?.group ? item.group : null;
        return (
          <div key={item.key} role="presentation">
            {heading && (
              <div role="presentation" className={cn('px-2 pb-1 text-caption text-fg-tertiary', index > 0 ? 'pt-2.5' : 'pt-1.5')}>
                {heading}
              </div>
            )}
            <div
              id={optionId(id, index)}
              role="option"
              aria-selected={index === active}
              // Focus stays in the message box.
              onMouseDown={(event) => event.preventDefault()}
              onPointerMove={() => index !== active && onActive(index)}
              onClick={item.onPick}
              className={cn(
                'flex min-h-8 cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-body text-fg select-none',
                index === active && 'bg-bg-muted',
              )}
            >
              {Icon && <Icon className="mt-0.5 size-4 shrink-0 self-start text-fg-secondary" strokeWidth={1.75} aria-hidden />}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.title}</span>
                {item.detail && <span className="block truncate text-caption text-fg-tertiary">{item.detail}</span>}
              </span>
              {item.hint && <span className="max-w-[40%] shrink-0 truncate self-start pt-0.5 text-caption text-fg-tertiary">{item.hint}</span>}
            </div>
          </div>
        );
      })}
      {footer}
    </div>
  );
}
