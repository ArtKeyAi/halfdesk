import type { InputField, InputValues, RecordFields } from '@halfdesk/types';

/** The run form's values while the user edits them: numbers stay text until the run starts. */
export type Draft = Record<string, string | boolean>;

export function initialDraft(fields: InputField[]): Draft {
  return Object.fromEntries(
    fields.map((field) => {
      if (field.type === 'toggle') return [field.id, field.default === true];
      return [field.id, field.default === null || typeof field.default === 'boolean' ? '' : String(field.default)];
    }),
  );
}

/** The field rules, checked before Run so the user sees what to fix. The orchestrator checks again. */
export function validate(fields: InputField[], draft: Draft): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const value = draft[field.id];
    if (field.type === 'toggle' || typeof value !== 'string') continue;
    const empty = value.trim() === '';
    if (empty) {
      if (field.required) errors[field.id] = field.type === 'choice' ? 'Required. Choose one to run.' : 'Required. Fill this in to run.';
      continue;
    }
    if (field.type === 'number' && !Number.isFinite(Number(value))) {
      errors[field.id] = 'Enter a number, such as 300.';
    }
    if (field.type === 'choice' && !field.options.includes(value)) {
      errors[field.id] = 'Choose one of the options.';
    }
  }
  return errors;
}

/** What `runs.start` gets. Optional fields left empty are left out. */
export function toValues(fields: InputField[], draft: Draft): InputValues {
  const values: InputValues = {};
  for (const field of fields) {
    const value = draft[field.id];
    if (typeof value === 'boolean') values[field.id] = value;
    else if (value === undefined || value.trim() === '') continue;
    else values[field.id] = field.type === 'number' ? Number(value) : value;
  }
  return values;
}

/**
 * `draft` with the inputs a data row fills: each input whose id matches one of the row's fields and whose value fits
 * its type, the way the dashboard kit's `inputsFromRecord` fills a run's. The rest keep their value.
 */
export function fillFromRow(fields: InputField[], row: RecordFields, draft: Draft): Draft {
  const next = { ...draft };
  for (const field of fields) {
    const value = row[field.id];
    if (value === null || value === undefined) continue;
    if (field.type === 'toggle') {
      if (typeof value === 'boolean') next[field.id] = value;
    } else if (field.type === 'choice') {
      if (typeof value === 'string' && field.options.includes(value)) next[field.id] = value;
    } else if (field.type === 'number') {
      if (typeof value !== 'boolean' && String(value).trim() !== '' && Number.isFinite(Number(value))) next[field.id] = String(value);
    } else if (typeof value !== 'boolean') {
      next[field.id] = String(value);
    }
  }
  return next;
}

/** A value on one line, cut to what a line can show: an input can be megabytes. */
export const oneLine = (value: string): string => {
  const text = value.trim();
  return `${text.slice(0, 200).replace(/\s+/g, ' ')}${text.length > 200 ? '…' : ''}`;
};

/** "Topic: Tea · Links: On", for the folded form. */
export function summarize(fields: InputField[], draft: Draft): string {
  return fields
    .map((field) => {
      const value = draft[field.id];
      const shown = typeof value === 'boolean' ? (value ? 'On' : 'Off') : value?.trim() ? oneLine(value) : 'not set';
      return `${field.title}: ${shown}`;
    })
    .join(' · ');
}
