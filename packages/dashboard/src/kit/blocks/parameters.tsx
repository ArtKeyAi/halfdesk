import type { EditJob, SuiteChange } from '@halfdesk/types';
import { Button, EmptyState, Kbd, LoadingButton, Meter, Notice, plural, Skeleton, Spinner } from '@halfdesk/ui';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { saveParameters } from '../../react/actions';
import { useChanges, useJob, useParameters } from '../../react/hooks';
import { CheckIcon, SlidersIcon } from '../icons';
import { UndoChangeButton } from './changes';
import { draftOf, FieldsForm, toValues, validate, type Draft } from './fields';
import { errorMessage, modKey } from './util';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The unsaved form, kept for as long as the dashboard is open: switching pages unmounts this block, not the draft. */
let keptDraft: Draft | null = null;

/**
 * The suite's parameters as a form. Save (Ctrl+Enter) stores the values, as one change with Undo. Only when a file of
 * the suite still states an old value does an agent reword those lines; its progress shows here.
 */
export function Parameters() {
  const parameters = useParameters();
  const job = useJob();
  const form = useRef<HTMLDivElement>(null);
  const [draft, setDraftState] = useState<Draft | null>(() => keptDraft);
  const setDraft = (next: Draft | null) => {
    keptDraft = next;
    setDraftState(next);
  };
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saved = parameters.data;
  const fields = saved?.fields ?? [];
  const base = useMemo(() => (saved ? draftOf(saved.fields, saved.values) : {}), [saved]);
  const current = draft ?? base;
  const errors = validate(fields, current);
  const dirty = !same(toValues(fields, current), toValues(fields, base));
  const working = job?.status === 'working';
  const ours = job?.kind === 'parameters' ? job : null;

  // Once the saved values catch up with the form, the form follows the saved values again.
  useEffect(() => {
    if (draft && same(toValues(fields, draft), toValues(fields, base))) setDraft(null);
  }, [base]);

  if (!saved) {
    if (parameters.error) {
      return (
        <Notice tone="failed" action={<Button size="sm" onClick={parameters.refresh}>Try again</Button>}>
          Couldn't load the parameters: {parameters.error}
        </Notice>
      );
    }
    return (
      <div aria-hidden className="flex max-w-[640px] flex-col gap-4">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex flex-col gap-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
      </div>
    );
  }

  if (fields.length === 0) {
    return (
      <EmptyState icon={SlidersIcon} title="No parameters">
        This suite has no settings to tune yet. Ask for some in the Edit box, for example “add a parameter for the tone”.
      </EmptyState>
    );
  }

  const save = async () => {
    if (saving || working || !dirty) return;
    if (Object.keys(errors).length > 0) {
      setShowErrors(true);
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await saveParameters({ values: toValues(fields, current) });
      setShowErrors(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void save();
    }
  };

  return (
    <div className="flex max-w-[640px] flex-col gap-6" onKeyDown={onKey}>
      <div ref={form}>
        <FieldsForm
          fields={fields}
          draft={current}
          errors={showErrors ? errors : {}}
          disabled={saving || working}
          onChange={(id, value) => setDraft({ ...current, [id]: value })}
        />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <p className="mr-auto text-caption text-fg-tertiary">
          {working && !ours
            ? 'Another change to this suite is being made. Save once it’s done.'
            : 'Every run follows the saved values. You can undo a save.'}
        </p>
        {dirty && !working && (
          <Button variant="ghost" onClick={() => setDraft(null)}>
            Reset
          </Button>
        )}
        <LoadingButton variant="primary" loading={saving} disabled={!dirty || working} onClick={() => void save()}>
          Save
          <Kbd variant="inherit">{modKey}</Kbd>
          <Kbd variant="inherit">Enter</Kbd>
        </LoadingButton>
      </div>
      {error && <Notice tone="failed">Couldn't save the parameters: {error}</Notice>}
      {ours && <JobStatus job={ours} />}
    </div>
  );
}

/** A parameter save at work (an agent, when lines of the suite still state an old value), then its change (with Undo), or why it failed. */
function JobStatus({ job }: { job: EditJob }) {
  const changes = useChanges();
  const change: SuiteChange | undefined = job.changeId ? changes.data?.find((item) => item.id === job.changeId) : undefined;

  if (job.status === 'working') {
    const line = job.progress.at(-1);
    return (
      <section aria-live="polite" className="appear flex flex-col gap-2 border-t border-border pt-4">
        <p className="flex items-center gap-2 text-body text-fg">
          <Spinner className="text-fg-tertiary" />
          {job.updating ?? 'Saving'}
        </p>
        <Meter value={null} label={job.updating ?? 'Saving'} />
        {line && <p className="line-clamp-2 text-caption text-fg-tertiary [overflow-wrap:anywhere]">{line}</p>}
      </section>
    );
  }
  if (job.status === 'failed' || job.status === 'stopped') {
    return (
      <Notice tone={job.status === 'failed' ? 'failed' : 'neutral'}>
        {job.status === 'failed' ? `Couldn't save the new values: ${job.error ?? 'no reason given'}` : 'The save was stopped. Nothing changed.'}
      </Notice>
    );
  }
  return (
    <section aria-live="polite" className="appear flex min-w-0 items-start gap-3 border-t border-border pt-4">
      <CheckIcon className="mt-0.5 size-4 shrink-0 text-status-running" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-body text-fg">Saved</p>
        <p className="text-body text-fg-secondary [overflow-wrap:anywhere]">{change?.summary ?? 'Every run now follows the new values.'}</p>
        {change && change.files.length > 0 && (
          <p className="mt-0.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
            {plural(change.files.length, 'file', 'files')} changed: {change.files.map((file) => file.path).join(', ')}
          </p>
        )}
      </div>
      {change?.canUndo && <UndoChangeButton change={change} />}
    </section>
  );
}
