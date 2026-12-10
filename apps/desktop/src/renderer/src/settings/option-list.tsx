import { Check } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { useId } from 'react';
import { cn } from '@halfdesk/ui';

/**
 * One of a few options, each with a line on what it means, as full-width rows (DESIGN.md: choices in settings). The
 * chosen one shows a check at its end, never a radio circle. Arrow keys move between them.
 */
export function OptionList<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; hint: string }>;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <RadioGroup.Root
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => next !== value && onChange(next as T)}
      className="flex flex-col gap-1.5"
    >
      {options.map((option) => (
        <RadioGroup.Item
          key={option.value}
          value={option.value}
          aria-describedby={`${id}-${option.value}`}
          className="flex w-full min-w-0 items-start gap-3 rounded-sm border border-border px-3 py-2 text-left transition-colors duration-120 ease-out enabled:hover:bg-bg-muted data-[state=checked]:border-border-strong data-[state=checked]:bg-bg-emphasis"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-body text-fg [overflow-wrap:anywhere]">{option.label}</span>
            <span id={`${id}-${option.value}`} className="block text-caption text-fg-secondary [overflow-wrap:anywhere]">
              {option.hint}
            </span>
          </span>
          <Check
            className={cn('mt-0.5 size-4 shrink-0 text-fg transition-opacity duration-120 ease-out', option.value !== value && 'opacity-0')}
            strokeWidth={1.75}
            aria-hidden
          />
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}
