import { RecordId, type InputField, type InputValue, type RecordFields } from '@halfdesk/types';

/** A collection as the loader declares it. `key` names the field whose value is a row's id, or null when the app makes ids. */
export interface CollectionSpec {
  name: string;
  title: string;
  key: string | null;
  fields: InputField[];
}

/** The longest text a field may hold. */
export const TEXT_MAX = 100_000;

export type FieldCheck = { ok: true; fields: RecordFields } | { ok: false; problems: string[] };

/**
 * Checks values against the collection's fields. Unknown fields are refused, `null` clears a field, and a required
 * field (the key always is) can't be cleared. When `creating`, required fields must be present unless they have a
 * default, and defaults fill the fields left out.
 */
export function checkFields(spec: CollectionSpec, given: Record<string, unknown>, { creating }: { creating: boolean }): FieldCheck {
  const fields: RecordFields = {};
  const problems: string[] = [];

  for (const [name, value] of Object.entries(given)) {
    const field = spec.fields.find((candidate) => candidate.id === name);
    if (!field) {
      problems.push(`Unknown field "${name}".`);
      continue;
    }
    if (value === null) {
      if (isRequired(spec, field)) problems.push(`${field.title} is required.`);
      else fields[name] = null;
      continue;
    }
    const problem = checkValue(field, value);
    if (problem) problems.push(problem);
    else fields[name] = value as string | number | boolean;
  }

  if (creating) {
    for (const field of spec.fields) {
      if (Object.hasOwn(given, field.id)) continue;
      if (field.default !== null) fields[field.id] = field.default;
      else if (isRequired(spec, field)) problems.push(`${field.title} is required.`);
    }
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, fields };
}

/** The given fields the collection has, and the names of the ones it doesn't. */
export function knownFields(spec: CollectionSpec, given: Record<string, unknown>): { known: Record<string, unknown>; unknown: string[] } {
  const names = new Set(spec.fields.map((field) => field.id));
  const unknown = Object.keys(given).filter((name) => !names.has(name));
  return { known: unknown.length === 0 ? given : Object.fromEntries(Object.entries(given).filter(([name]) => names.has(name))), unknown };
}

function isRequired(spec: CollectionSpec, field: InputField): boolean {
  return field.required || field.id === spec.key;
}

function checkValue(field: InputField, value: unknown): string | null {
  switch (field.type) {
    case 'text':
    case 'longText':
      if (typeof value !== 'string') return `${field.title} must be text.`;
      return value.length > TEXT_MAX ? `${field.title} is longer than ${TEXT_MAX} characters.` : null;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : `${field.title} must be a number.`;
    case 'toggle':
      return typeof value === 'boolean' ? null : `${field.title} must be true or false.`;
    case 'choice':
      return typeof value === 'string' && field.options.includes(value)
        ? null
        : `${field.title} must be one of: ${field.options.join(', ')}.`;
  }
}

/** A field's value, or null when it's absent. Only the row's own properties count. */
export function fieldValue(fields: RecordFields, name: string): InputValue | null {
  return Object.hasOwn(fields, name) ? (fields[name] ?? null) : null;
}

export type RowIdResult ={ ok: true; id: string } | { ok: false; problem: string };

/**
 * A row's id. In a keyed collection it is the key field's value; a given id must match it, and without a key value
 * the given id names an existing row. Otherwise the given id, else a new one from `makeId`.
 */
export function rowId(spec: CollectionSpec, id: string | undefined, fields: RecordFields, makeId: () => string): RowIdResult {
  if (spec.key === null) return validId(id ?? makeId());

  const keyValue = fieldValue(fields, spec.key);
  if (keyValue === null) {
    return id === undefined ? { ok: false, problem: `"${spec.key}" is needed: its value names the row.` } : validId(id);
  }
  const fromKey = String(keyValue);
  if (id !== undefined && id !== fromKey) {
    return { ok: false, problem: `The id "${id}" doesn't match "${spec.key}", which is "${fromKey}".` };
  }
  return validId(fromKey);
}

function validId(id: string): RowIdResult {
  return RecordId.safeParse(id).success ? { ok: true, id } : { ok: false, problem: 'An id must be 1 to 500 characters.' };
}
