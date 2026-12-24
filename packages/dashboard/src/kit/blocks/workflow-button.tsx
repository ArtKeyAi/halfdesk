import type { InputValue, InputValues, RecordRow, RunInfo } from '@halfdesk/types';
import {
  cn,
  Kbd,
  LoadingButton,
  Notice,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useInstant,
  type ButtonProps,
} from '@halfdesk/ui';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { startRun } from '../../react/actions';
import { useSuite } from '../../react/hooks';
import { PlayIcon } from '../icons';
import { inputsFromRecord } from '../records';
import { draftOf, FieldsForm, toValues, validate, type Draft } from './fields';
import { FIT_LABEL, RunLabel, sameInputs, sameRow, useButtonRun, useRunInPlace } from './task-button';
import { errorMessage, modKey } from './util';

type RowProps = { collection?: undefined; record?: undefined } | { collection: string; record: RecordRow };

/** The values that are there: a row's empty field fills nothing. */
const present = (inputs: Readonly<Record<string, InputValue | null | undefined>> = {}): InputValues =>
  Object.fromEntries(Object.entries(inputs).filter((entry): entry is [string, InputValue] => entry[1] !== null && entry[1] !== undefined));

/**
 * Runs one of the suite's workflows (`useSuite().data.workflows`). With a data row (`collection` and `record`),
 * the row's fields fill the inputs whose ids match, and the run is linked to the row, so its history shows the run.
 * When every required input has a value it starts at once; otherwise it asks for the rest in a small form. While its
 * run goes (one of this workflow, from this row and with its fixed inputs, started here or anywhere else), the button
 * turns into it: "Running", with the stage on hover, or "Waiting for you", which opens the app's approval sheet. When the
 * run ends, the label comes back.
 */
export function WorkflowButton({
  workflow,
  inputs,
  collection,
  record,
  children,
  variant = 'secondary',
  size,
  disabled,
  onStarted,
}: {
  /** The workflow's id, such as `outreach`. */
  workflow: string;
  /**
   * Fixed input values. They win over the row's, so a field named differently fills an input:
   * `inputs={{ keyword: row.fields.term }}`. A missing or null value is left out.
   */
  inputs?: Readonly<Record<string, InputValue | null | undefined>>;
  /** The label. Defaults to the workflow's title. */
  children?: ReactNode;
  variant?: ButtonProps['variant'];
  /** `sm` in table rows: the status beside it shows without the time. */
  size?: ButtonProps['size'];
  disabled?: boolean;
  onStarted?: (run: RunInfo) => void;
} & RowProps) {
  const suite = useSuite().data;
  const instant = useInstant();
  const form = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const going = useButtonRun(
    (run) => run.kind === 'suite' && (run.workflow ?? 'default') === workflow && sameRow(run, collection, record) && sameInputs(run, inputs),
  );
  const info = suite?.workflows.find((item) => item.id === workflow);
  const inPlace = useRunInPlace(going, info?.title ?? (workflow === 'default' ? suite?.name : undefined));
  const fields = info?.inputs ?? [];
  const given: InputValues = { ...(record ? inputsFromRecord(fields, record.fields) : {}), ...present(inputs) };
  const current = draft ?? draftOf(fields, given);
  const errors = validate(fields, current);
  const missing = Object.keys(errors).length > 0;
  const blocked = !suite || !info || suite.needsSetup || disabled;

  const start = async () => {
    if (going) return inPlace.click();
    if (starting || blocked) return;
    if (missing) {
      setShowErrors(open);
      setOpen(true);
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(open ? '[aria-invalid="true"]' : 'input, textarea, button')?.focus());
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const run = await startRun({ workflow, inputs: { ...given, ...toValues(fields, current) }, ...(collection && record ? { record: { collection, id: record.id } } : {}) });
      setOpen(false);
      setDraft(null);
      setShowErrors(false);
      onStarted?.(run);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setStarting(false);
    }
  };

  const onFormKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      instant.setInstant(true);
      void start();
    }
  };

  const why = !suite
    ? 'Loading the suite'
    : !info
      ? `This suite has no workflow “${workflow}”.`
      : suite.needsSetup
        ? 'Finish the suite’s setup to run it.'
        : null;
  const label = children ?? info?.title ?? workflow;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <Popover
          open={open}
          onOpenChange={(next) => {
            if (next) void start();
            else {
              setOpen(false);
              setShowErrors(false);
            }
          }}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A disabled button gets no pointer events, so the wrapper carries the tooltip that says why. */}
              <span className="inline-flex max-w-full shrink-0" tabIndex={blocked && why && !going ? 0 : undefined}>
                <PopoverTrigger asChild>
                  <LoadingButton
                    variant={variant}
                    size={size}
                    loading={starting && !open}
                    disabled={blocked && !going}
                    title={!inPlace.state && typeof label === 'string' ? label : undefined}
                    aria-live="polite"
                    className={cn('max-w-full', FIT_LABEL)}
                    {...instant.trigger}
                  >
                    <RunLabel state={inPlace.state}>
                      <PlayIcon aria-hidden />
                      {/* A long workflow title is cut, never the page: it would scroll sideways at 720px. */}
                      <span className="max-w-60 truncate">{label}</span>
                    </RunLabel>
                  </LoadingButton>
                </PopoverTrigger>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-72">
              {inPlace.state?.detail ?? why ?? info?.description ?? `Run ${info?.title ?? workflow}`}
            </TooltipContent>
          </Tooltip>
          <PopoverContent
            align="start"
            className="flex max-h-[min(560px,calc(100vh-80px))] w-[min(380px,calc(100vw-32px))] flex-col overflow-y-auto p-4"
            instant={instant.instant}
            {...instant.content}
            onKeyDown={onFormKey}
          >
            <h2 className="text-title-sm text-fg [overflow-wrap:anywhere]">{info?.title ?? workflow}</h2>
            {info?.description && <p className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">{info.description}</p>}
            <div ref={form} className="mt-3">
              <FieldsForm
                fields={fields}
                draft={current}
                errors={showErrors ? errors : {}}
                disabled={starting}
                onChange={(id, value) => setDraft({ ...current, [id]: value })}
              />
            </div>
            {error && (
              <Notice tone="failed" className="mt-3">
                Couldn't start the run: {error}
              </Notice>
            )}
            <div className="mt-4 flex items-center justify-end gap-3">
              <span className="text-caption text-fg-tertiary">
                <Kbd>{modKey}</Kbd> <Kbd>Enter</Kbd>
              </span>
              <LoadingButton variant="primary" loading={starting} disabled={blocked} onClick={() => void start()}>
                <PlayIcon aria-hidden />
                Start run
              </LoadingButton>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      {(error ?? inPlace.error) && !open && <Notice tone="failed">{error ?? inPlace.error}</Notice>}
    </div>
  );
}
