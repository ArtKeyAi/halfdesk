import { effectiveAsk, type AskLevel, type PermissionMode, type SuiteDetail, type SuiteId } from '@halfdesk/types';
import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn, Notice, Popover, PopoverContent, PopoverTrigger, Segmented, Tooltip, TooltipContent, TooltipTrigger, useInstant } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { useAsk } from '@/settings/ask';
import { modeLabel, modes } from './describe';

/** A new suite's mode unless the user picks another (the owner's call, 2026-12-13). An update keeps the suite's own. */
export const DEFAULT_MODE: PermissionMode = 'auto';

/** The modes, with hints short enough for one line beside the review's buttons and under Install. */
const hints: Record<PermissionMode, string> = {
  manual: 'Asks before every change and command.',
  acceptEdits: 'Edits its folder freely; asks before commands.',
  auto: 'Runs without asking. Gates still wait.',
};

const options = modes.map(({ value, label }) => ({ value, label }));

/**
 * The one mode chooser: Manual, Accept edits or Auto as a segmented control, with the picked mode's hint under it. The
 * import review's footer, a Marketplace Install, the chat's folder add and the suite header's mode button use it.
 * `aside` sits on the control's line (Install beside it), so the hint runs under both. A null value picks nothing (an
 * update's mode still loading). `adding`: a suite is being added, so the app's "Never" rule is said under it.
 */
export function ModeChooser({
  value,
  onChange,
  disabled,
  aside,
  adding = false,
  className,
}: {
  value: PermissionMode | null;
  onChange: (mode: PermissionMode) => void;
  disabled?: boolean;
  aside?: ReactNode;
  adding?: boolean;
  className?: string;
}) {
  const hint = value ? hints[value] : '';
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className="flex max-w-full items-center gap-2">
        {/* An empty value leaves every option off (Radix's toggle group), so nothing reads as chosen before it's known. */}
        <Segmented aria-label="Mode" value={(value ?? '') as PermissionMode} onValueChange={onChange} options={options} disabled={disabled} className="shrink-0" />
        {aside}
      </div>
      {/* One line, held while empty, so the footer and the header around it never move. */}
      <p aria-live="polite" className="h-4 max-w-full truncate text-caption text-fg-tertiary" title={hint || undefined}>
        {hint}
      </p>
      {adding && <NeverNote />}
    </div>
  );
}

/**
 * Said, not applied silently (the owner, 2026-12-13): when the app's "How much should it check with you?" is Never, a
 * suite being added keeps "Only for important things" as its own (`addedSuite`), so its risky steps still ask.
 */
function NeverNote() {
  const { ask } = useAsk();
  if (ask?.level !== 'nothing') return null;
  return <p className="appear max-w-full text-caption text-fg-tertiary">Risky steps still ask you. You can change this later.</p>;
}

/**
 * The suite header's mode: a quiet button with the mode's name that opens the chooser. A pick saves at once through
 * `suites.update`, as Settings → Mode does, so the list, the chat's composer and the next run follow it.
 */
export function ModeButton({ suiteId, mode, ask, onSuite }: { suiteId: SuiteId; mode: PermissionMode; ask: AskLevel | undefined; onSuite: (suite: SuiteDetail) => void }) {
  const [open, setOpen] = useState(false);
  const instant = useInstant();
  const label = modeLabel(mode);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`Mode: ${label}. Change the mode`}
              className="pressable no-drag inline-flex h-6 shrink-0 items-center gap-1 rounded-xs bg-bg-muted pr-1 pl-1.5 text-caption whitespace-nowrap text-fg-secondary transition-colors duration-120 ease-out hover:bg-bg-emphasis hover:text-fg data-[state=open]:bg-bg-emphasis data-[state=open]:text-fg"
              {...instant.trigger}
            >
              {label}
              <ChevronDown className="size-3 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start">
          Change the mode
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="start" instant={instant.instant} {...instant.content} className="w-[19rem] p-3">
        <ModePicker suiteId={suiteId} mode={mode} ask={ask} onSuite={onSuite} />
      </PopoverContent>
    </Popover>
  );
}

/** The header popover's inside, mounted while it's open: the chooser, and why runs go in Auto anyway under Never asks. */
function ModePicker({ suiteId, mode, ask, onSuite }: { suiteId: SuiteId; mode: PermissionMode; ask: AskLevel | undefined; onSuite: (suite: SuiteDetail) => void }) {
  // The pick shows at once; the suite's own mode takes over once it's saved, or again if saving fails.
  const [picked, setPicked] = useState<PermissionMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ask: app } = useAsk();
  const neverAsks = (app ? effectiveAsk(app.level, ask) : ask) === 'nothing';

  const pick = (next: PermissionMode) => {
    if (next === mode && picked === null) return;
    setPicked(next);
    setError(null);
    call('suites.update', { suiteId, mode: next }).then(
      (suite) => {
        onSuite(suite);
        setPicked((current) => (current === next ? null : current));
      },
      (cause: unknown) => {
        setPicked((current) => (current === next ? null : current));
        setError(errorMessage(cause));
      },
    );
  };

  return (
    <>
      <p className="mb-2 text-label text-fg">Mode</p>
      <ModeChooser value={picked ?? mode} onChange={pick} />
      {neverAsks && (
        <p className="mt-2 text-caption text-fg-secondary">How much it checks with you is Never, so its runs go in Auto whatever the mode.</p>
      )}
      {error && (
        <Notice tone="failed" className="mt-2">
          Couldn’t change the mode: {error}
        </Notice>
      )}
    </>
  );
}
