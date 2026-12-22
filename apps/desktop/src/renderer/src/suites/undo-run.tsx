import { ALLOWED_ACTION_PREFIX, undoState } from '@halfdesk/types';
import type { SuiteId, RunInfo } from '@halfdesk/types';
import { Undo2 } from 'lucide-react';
import { useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger, Button, cn, LoadingButton, Notice, useInstant } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';

/**
 * Undoes a run after a confirm that says what it reverts and what it can't. When the run can't be undone, one quiet
 * line says why where the button would be (M6e QA), with the way to the run that can be (`runs` and `onShow` given).
 * Nothing shows for a run that's going or already undone.
 */
export function UndoRun({
  suiteId,
  run,
  runs,
  onUndone,
  onShow,
  className,
}: {
  suiteId: SuiteId;
  run: RunInfo;
  /** The suite's runs, for the reason undo isn't available. Without them, only an undoable run shows anything. */
  runs?: RunInfo[] | null;
  onUndone: (run: RunInfo) => void;
  onShow?: (run: RunInfo, fromKeyboard: boolean) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const instant = useInstant();

  if (!run.canUndo) {
    const note = runs ? undoState(run, runs).note : null;
    if (!note) return null;
    const next = runs?.find((other) => other.canUndo && other.id !== run.id);
    return (
      <p className={cn('flex items-start justify-between gap-3 text-caption text-fg-tertiary', className)}>
        <span className="min-w-0 [overflow-wrap:anywhere]">{note}</span>
        {next && onShow && (
          <button type="button" onClick={(event) => onShow(next, event.detail === 0)} className="shrink-0 text-fg underline underline-offset-2">
            Show run {next.number}
          </button>
        )}
      </p>
    );
  }

  const undo = async () => {
    setUndoing(true);
    setError(null);
    try {
      // Named, so the run undone is the one the dialog asked about.
      onUndone(await call('runs.undo', { suiteId, runId: run.id }));
      setOpen(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className={className}>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setError(null);
        }}
      >
        <AlertDialogTrigger asChild>
          <Button size="sm" className="text-status-failed" {...instant.trigger}>
            <Undo2 strokeWidth={1.75} aria-hidden />
            Undo run {run.number}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent instant={instant.instant} onEscapeKeyDown={() => instant.setInstant(true)}>
          <AlertDialogTitle>{run.overlapped ? `Undo run ${run.number}'s records?` : `Undo run ${run.number}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {run.overlapped
              ? `Run ${run.number} ran at the same time as another run, so its file changes can't be told apart and stay as they are. This undoes only the records it wrote.`
              : `This puts back the files run ${run.number} changed in the suite's folder, as they were before it ran, and the records it wrote.`}{' '}
            What you changed yourself stays.{' '}
            {gatedActions(run).length > 0
              ? `It already ran ${gatedActions(run).map((action) => action.label ?? action.target.replace(/^\w+:/, '')).join(', ')}; undo can't take that back.`
              : "Anything the run sent or published, such as emails or posts, can't be undone."}{' '}
            The run stays in history, marked undone.
          </AlertDialogDescription>
          {error && (
            <Notice tone="failed" className="mt-3">
              Couldn't undo it: {error}
            </Notice>
          )}
          <div className="mt-6 flex justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button>Cancel</Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <LoadingButton
                loading={undoing}
                className="text-status-failed"
                onClick={(event) => {
                  event.preventDefault();
                  void undo();
                }}
              >
                <Undo2 strokeWidth={1.75} aria-hidden />
                Undo run
              </LoadingButton>
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The gated actions a run already did (a publish, a send). Cards "Approve everything" answered aren't listed: undo reverts their file changes. */
function gatedActions(run: RunInfo) {
  return (run.actions ?? []).filter((action) => !action.gateId.startsWith(ALLOWED_ACTION_PREFIX));
}
