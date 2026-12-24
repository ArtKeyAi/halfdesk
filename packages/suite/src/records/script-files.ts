import { RecordId, type RecordFields, type RecordRow } from '@halfdesk/types';
import { z } from 'zod';
import type { UnknownField } from './changes';
import { checkFields, knownFields, type CollectionSpec } from './fields';
import { issueText, textLines } from './lines';

/**
 * A script run reads and changes records through two files named by environment variables.
 *
 * `HALFDESK_RECORDS_IN` is a JSON file with the current rows of each collection:
 *
 *     { "keywords": [ { "id": "seo-tools", "term": "seo tools", "rank": 4 } ] }
 *
 * `HALFDESK_RECORDS_OUT` is a JSONL file the script appends its changes to, one JSON object per line:
 *
 *     {"collection": "keywords", "op": "upsert", "id": "seo-tools", "fields": {"rank": 3}}
 *     {"collection": "keywords", "op": "delete", "id": "old-term"}
 *
 * An upsert merges `fields` into the row, creating it when it's new; `null` clears a field. Its `id` is optional: a
 * keyed collection takes it from the key field, and otherwise the app makes one. A delete needs its `id`. A field the
 * collection doesn't declare is left out, and the rest of the line goes in; the run's note names it. Lines that can't
 * be used are skipped and reported with their line number.
 */

export function recordsInText(collections: Array<{ name: string; rows: RecordRow[] }>): string {
  const out: Record<string, Array<Record<string, unknown>>> = {};
  for (const { name, rows } of collections) out[name] = rows.map((row) => ({ ...row.fields, id: row.id }));
  return JSON.stringify(out);
}

/** A change a script asked for. The records service checks it again when it applies it. */
export interface RecordChange {
  collection: string;
  op: 'upsert' | 'delete';
  id?: string;
  fields?: RecordFields;
}

export interface LineProblem {
  line: number;
  message: string;
}

const OutLine = z.object({
  collection: z.string(),
  op: z.enum(['upsert', 'delete']),
  id: RecordId.optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});

export function parseRecordsOut(text: string, specs: CollectionSpec[]): { changes: RecordChange[]; problems: LineProblem[]; unknown: UnknownField[] } {
  const changes: RecordChange[] = [];
  const problems: LineProblem[] = [];
  const unknown = new Map<string, UnknownField>();

  for (const { line, text: lineText } of textLines(text)) {
    const skip = (message: string) => problems.push({ line, message });
    let json: unknown;
    try {
      json = JSON.parse(lineText);
    } catch {
      skip('Not JSON.');
      continue;
    }
    const parsed = OutLine.safeParse(json);
    if (!parsed.success) {
      skip(issueText(parsed.error));
      continue;
    }

    const { collection, op, id, fields } = parsed.data;
    const spec = specs.find((candidate) => candidate.name === collection);
    if (!spec) {
      skip(`Unknown collection "${collection}".`);
      continue;
    }
    if (op === 'delete') {
      if (id === undefined) skip('A delete needs an id.');
      else changes.push({ collection, op, id });
      continue;
    }
    const given = knownFields(spec, fields ?? {});
    const check = checkFields(spec, given.known, { creating: false });
    if (!check.ok) {
      skip(check.problems.join(' '));
      continue;
    }
    for (const field of given.unknown) {
      const name = `${collection}\u0000${field}`;
      unknown.set(name, { collection, field, rows: (unknown.get(name)?.rows ?? 0) + 1 });
    }
    changes.push(id === undefined ? { collection, op, fields: check.fields } : { collection, op, id, fields: check.fields });
  }

  return { changes, problems, unknown: [...unknown.values()] };
}
