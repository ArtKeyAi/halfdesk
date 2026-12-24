import type { InputValue, RecordRow } from '@halfdesk/types';
import { Button, cn, LoadingButton, Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger, type ButtonProps } from '@halfdesk/ui';
import { useState, type ReactNode } from 'react';
import { useRun } from '../../react/hooks';
import { XIcon } from '../icons';
import { ActionFormBody, ActionOutcome, useActionCall } from './action-form';
import { KeyNeeded } from './run-problem';
import { draftOf, validate } from './fields';
import { FIT_LABEL, RunLabel, sameInputs, sameRow, useButtonRun, useRunInPlace } from './task-button';

/**
 * M6d: runs a declared action, as your click: an ungated one runs at once, in any mode, and a gated one waits at its
 * gate in the app. Inputs come from `inputs`, or a row's fields matched by name; when some are still missing, a click
 * opens the action's form in a popover. A quick action's result shows under the button. A tracked one turns the
 * button into its run ("Running", or "Waiting for you", which opens the approval sheet) until it ends: any
 * going run of this action from this row and with its fixed inputs, so it's the same after a page switch or a reload.
 */
export function ActionButton({
  name,
  inputs,
  collection,
  record,
  children,
  variant,
  size,
}: {
  /** The action's name in `suite.yaml`, such as `check-post`. */
  name: string;
  /** Fixed input values; they win over the row's. A missing or null value is left out. */
  inputs?: Readonly<Record<string, InputValue | null | undefined>>;
  /** The collection `record` belongs to. */
  collection?: string;
  record?: RecordRow;
  /** The label, in the field's words. Defaults to the action's title. */
  children?: ReactNode;
  /** A 28px ghost in a table row, secondary elsewhere. */
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
}) {
  const call = useActionCall(name, { inputs, collection, record });
  const { info, fields, given, why, busy, quick, error, run, dismiss } = call;
  // The run this click started: when it failed for a key, the key and the way to add it show under the button.
  const started = useRun(call.runId).data;
  const [cleared, setCleared] = useState<string | null>(null);
  const keyRun = started?.status === 'failed' && started.needsKey && started.id !== cleared ? started : null;
  const going = useButtonRun(
    (item) => item.kind === 'action' && item.action?.name === name && sameRow(item, collection, record) && sameInputs(item, inputs),
  );
  const label = children ?? info?.title ?? name;
  const inPlace = useRunInPlace(going, info?.title ?? label);
  const [open, setOpen] = useState(false);
  const inRow = !!record;
  const needsForm = Object.keys(validate(fields, draftOf(fields, given))).length > 0;

  const click = async () => {
    // Waiting at its gate, a click opens the app's approval sheet on it; the button itself never approves.
    if (going) return inPlace.click();
    if (needsForm) {
      setOpen(true);
      return;
    }
    await run();
  };

  const state = inPlace.state;
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <Popover open={open} onOpenChange={(next) => (next ? void click() : setOpen(false))}>
        <Tooltip>
          <TooltipTrigger asChild>
            {/* A disabled button gets no pointer events, so the wrapper carries the tooltip that says why. */}
            <span className="inline-flex max-w-full shrink-0" tabIndex={why ? 0 : undefined}>
              <PopoverTrigger asChild>
                <LoadingButton
                  variant={variant ?? (inRow ? 'ghost' : 'secondary')}
                  size={size ?? (inRow ? 'sm' : 'md')}
                  loading={busy && !open}
                  disabled={!!why && !going}
                  aria-live="polite"
                  className={cn('max-w-full', FIT_LABEL)}
                  onClick={(event) => {
                    // The popover opens only for the form; a click with nothing to fill runs it here.
                    if (!needsForm || going) {
                      event.preventDefault();
                      void click();
                    }
                  }}
                >
                  <RunLabel state={state} runs={!info?.quick}>
                    <span className="max-w-60 truncate">{label}</span>
                  </RunLabel>
                </LoadingButton>
              </PopoverTrigger>
            </span>
          </TooltipTrigger>
          {/* Above the button: below it, the tooltip of a pointer still resting there would cover the result (QA). */}
          <TooltipContent side="top" className="max-w-72">
            {why ?? state?.detail ?? info?.description ?? (typeof label === 'string' ? label : name)}
          </TooltipContent>
        </Tooltip>
        <PopoverContent align="start" className="flex max-h-[min(560px,calc(100vh-80px))] w-[min(380px,calc(100vw-32px))] flex-col overflow-y-auto p-4">
          <h2 className="mb-2 text-title-sm text-fg [overflow-wrap:anywhere]">{info?.title ?? name}</h2>
          <ActionFormBody
            call={call}
            name={name}
            outcome={false}
            onDone={() => setOpen(false)}
          />
        </PopoverContent>
      </Popover>
      <ActionOutcome title={info?.title ?? name} quick={quick} error={error ?? inPlace.error} onDismiss={dismiss} />
      {keyRun && !going && (
        <div className="flex w-full min-w-0 max-w-96 items-start gap-2">
          <div className="min-w-0 flex-1">
            <KeyNeeded run={keyRun} />
          </div>
          <Button variant="ghost" size="sm" className="size-7 shrink-0 p-0" aria-label="Dismiss the result" onClick={() => setCleared(keyRun.id)}>
            <XIcon aria-hidden className="size-3.5" />
          </Button>
        </div>
      )}
    </div>
  );
}
