import type { PermissionMode } from '@halfdesk/types';
import { Check, ChevronDown } from 'lucide-react';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger, useInstant } from '@halfdesk/ui';
import { modeLabel, modes } from '@/suites/describe';

/**
 * The chat's mode in the composer bar (M9): Manual, Accept edits or Auto. In a suite's chat it's the suite's mode.
 * Your own pick never asks; `/mode` does the same from the chat.
 */
export function ModeMenu({ mode, onChange }: { mode: PermissionMode; onChange: (mode: PermissionMode) => void }) {
  const { instant, trigger, content } = useInstant();
  const label = modeLabel(mode);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="min-w-0 shrink gap-1" aria-label={`Mode: ${label}. Change the mode`} {...trigger}>
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3.5! text-fg-tertiary @max-[26rem]:hidden" strokeWidth={1.75} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" instant={instant} {...content} className="w-72">
        <DropdownMenuLabel>Mode</DropdownMenuLabel>
        {modes.map((option) => (
          <DropdownMenuItem key={option.value} onSelect={() => option.value !== mode && onChange(option.value)} className="h-auto min-h-12 items-start py-1.5">
            <span className="min-w-0 flex-1">
              <span className="block">{option.label}</span>
              <span className="block text-caption text-fg-tertiary">{option.hint}</span>
            </span>
            {option.value === mode && (
              <>
                <Check className="mt-0.5" strokeWidth={2} aria-hidden />
                <span className="sr-only">Selected</span>
              </>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
