import type { InputField, RecordAuthor, RecordFields } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import {
  checkFields,
  editedRows,
  editsLogPath,
  foldLogs,
  historyOf,
  logLine,
  changesNote,
  parseRecordsOut,
  queryRows,
  recordsInText,
  rowId,
  runLogPath,
  snapshotLines,
  undoneRunLog,
  type CollectionSpec,
  type LogFile,
} from '.';

const field = (id: string, type: InputField['type'], extra: Partial<InputField> = {}): InputField => ({
  id,
  type,
  title: id[0]!.toUpperCase() + id.slice(1),
  description: null,
  required: false,
  default: null,
  options: [],
  ...extra,
});

const keywords: CollectionSpec = {
  name: 'keywords',
  title: 'Keywords',
  key: null,
  fields: [
    field('term', 'text', { required: true }),
    field('rank', 'number'),
    field('status', 'choice', { options: ['new', 'done'], default: 'new' }),
    field('live', 'toggle'),
  ],
};

const user: RecordAuthor = { kind: 'user', runId: null, stepId: null };
const step = (runId: string): RecordAuthor => ({ kind: 'step', runId, stepId: 'rank' });

const upsert = (at: number, id: string, fields: RecordFields, by = user) => logLine('upsert', id, fields, by, at);
const remove = (at: number, id: string, by = user) => logLine('delete', id, undefined, by, at);
const file = (path: string, ...lines: string[]): LogFile => ({ path, text: lines.join('') });
const edits = (...lines: string[]) => file(editsLogPath('keywords', 0), ...lines);

describe('records', () => {
  it('folds upserts, a delete and a recreate into the current rows, newest first', () => {
    const log = edits(
      upsert(1, 'a', { term: 'seo', rank: 4 }),
      upsert(2, 'b', { term: 'ads' }),
      upsert(3, 'a', { rank: 3 }, step('run00001')),
      remove(4, 'b'),
      upsert(5, 'b', { term: 'ads again' }),
    );

    const { rows, problems } = foldLogs(keywords, [log]);

    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { id: 'b', fields: { term: 'ads again' }, createdAt: 5, updatedAt: 5, by: user },
      { id: 'a', fields: { term: 'seo', rank: 3 }, createdAt: 1, updatedAt: 3, by: step('run00001') },
    ]);
  });

  it('orders lines with the same time by file name, whatever order the files come in', () => {
    const first = file(runLogPath('keywords', 1, 'aaaaaaaa'), upsert(10, 'a', { term: 'seo', rank: 1 }));
    const second = file(runLogPath('keywords', 2, 'bbbbbbbb'), upsert(10, 'a', { rank: 2 }));

    expect(foldLogs(keywords, [first, second]).rows[0]!.fields.rank).toBe(2);
    expect(foldLogs(keywords, [second, first]).rows[0]!.fields.rank).toBe(2);
  });

  it('skips and reports bad lines with their file and line, and reads a BOM and CRLF', () => {
    const text = [
      `﻿${upsert(1, 'a', { term: 'seo' }).trim()}`,
      'not json',
      '',
      '{"v":1,"op":"upsert"}',
      upsert(2, 'a', { rank: 'high' } as unknown as RecordFields).trim(),
      upsert(3, 'b', { term: 'ads', colour: 'red' } as RecordFields).trim(),
      upsert(4, 'a', { rank: 7 }).trim(),
    ].join('\r\n');
    const path = editsLogPath('keywords', 0);

    const { rows, problems } = foldLogs(keywords, [{ path, text }]);

    // Line 6 sets a field the collection doesn't have: it's reported, and the rest of the row stays.
    expect(rows.map((row) => [row.id, row.fields])).toEqual([
      ['a', { term: 'seo', rank: 7 }],
      ['b', { term: 'ads' }],
    ]);
    expect(problems.map((problem) => [problem.file, problem.line])).toEqual([
      [path, 2],
      [path, 4],
      [path, 5],
      [path, 6],
    ]);
  });

  it('checks field values, refuses unknown fields and fills defaults on create', () => {
    const bad = checkFields(keywords, { rank: 'high', colour: 'red', status: 'maybe' }, { creating: true });
    expect(bad).toEqual({
      ok: false,
      problems: ['Rank must be a number.', 'Unknown field "colour".', 'Status must be one of: new, done.', 'Term is required.'],
    });

    expect(checkFields(keywords, { term: 'seo', rank: null }, { creating: true })).toEqual({
      ok: true,
      fields: { term: 'seo', rank: null, status: 'new' },
    });
    expect(checkFields(keywords, { rank: 3 }, { creating: false })).toEqual({ ok: true, fields: { rank: 3 } });
  });

  it('gives a field’s history over time, skipping writes that change nothing', () => {
    const day = 86_400_000;
    const log = edits(
      upsert(1 * day, 'a', { term: 'seo', rank: 9 }),
      upsert(2 * day, 'a', { rank: 5 }),
      upsert(2 * day + 1, 'a', { rank: 5 }),
      upsert(3 * day, 'a', { rank: 2 }),
      upsert(3 * day + 1, 'a', { term: 'seo tools' }),
      upsert(3 * day + 2, 'b', { term: 'ads', rank: 1 }),
    );

    const history = historyOf(keywords, [log], { id: 'a', field: 'rank' });

    expect(history.map((entry) => [entry.at, entry.op, entry.changes])).toEqual([
      [1 * day, 'create', [{ field: 'rank', from: null, to: 9 }]],
      [2 * day, 'update', [{ field: 'rank', from: 9, to: 5 }]],
      [3 * day, 'update', [{ field: 'rank', from: 5, to: 2 }]],
    ]);
  });

  it('reverts exactly one run when its log is left out', () => {
    const before = edits(upsert(1, 'a', { term: 'seo', rank: 9 }));
    const run1 = file(runLogPath('keywords', 1, 'run00001'), upsert(2, 'a', { rank: 5 }), upsert(4, 'b', { term: 'ads' }));
    const run2 = file(runLogPath('keywords', 2, 'run00002'), upsert(3, 'a', { live: true }));

    const all = foldLogs(keywords, [before, run1, run2]).rows;
    const withoutRun1 = foldLogs(keywords, [before, run2]).rows;

    expect(all.map((row) => [row.id, row.fields])).toEqual([
      ['b', { term: 'ads' }],
      ['a', { term: 'seo', rank: 5, live: true }],
    ]);
    expect(withoutRun1.map((row) => [row.id, row.fields])).toEqual([['a', { term: 'seo', rank: 9, live: true }]]);
  });

  it('leaves nothing of an undone run’s log, except the lines a row it made needs because you changed it since', () => {
    const lines = {
      made: upsert(2, 'made', { term: 'seo', rank: 1 }, step('run00001')),
      again: upsert(4, 'made', { rank: 2 }, step('run00001')),
      late: upsert(8, 'made', { rank: 9 }, step('run00001')),
      other: upsert(3, 'other', { term: 'ads' }, step('run00001')),
      mine: upsert(5, 'mine', { rank: 5 }, step('run00001')),
      removed: upsert(5, 'removed', { term: 'gone' }, step('run00001')),
    };
    const run = file(runLogPath('keywords', 1, 'run00001'), ...Object.values(lines));
    const yours = edits(upsert(1, 'mine', { term: 'maps', rank: 1 }), upsert(6, 'mine', { live: true }), upsert(6, 'made', { live: true }), upsert(6, 'removed', { rank: 3 }), remove(7, 'removed'));
    const { text, rows } = undoneRunLog(run, [yours]);
    expect(rows).toEqual(['made']);
    expect(text).toBe(lines.made + lines.again);
    const after = foldLogs(keywords, [yours, { path: run.path, text: text! }]).rows;
    expect(Object.fromEntries(after.map((row) => [row.id, row.fields]))).toEqual({
      made: { term: 'seo', rank: 2, live: true },
      mine: { term: 'maps', rank: 1, live: true },
    });
    expect(undoneRunLog(run, [])).toEqual({ text: null, rows: [] });
    expect(editedRows([run, yours], 6, 6)).toEqual(['mine', 'made', 'removed']);
  });

  it('takes a keyed row’s id from its key field', () => {
    const pages: CollectionSpec = { name: 'pages', title: 'Pages', key: 'url', fields: [field('url', 'text'), field('title', 'text')] };
    const makeId = () => 'made0001';

    expect(rowId(pages, undefined, { url: 'a.com' }, makeId)).toEqual({ ok: true, id: 'a.com' });
    expect(rowId(pages, 'a.com', { title: 'A' }, makeId)).toEqual({ ok: true, id: 'a.com' });
    expect(rowId(pages, 'b.com', { url: 'a.com' }, makeId).ok).toBe(false);
    expect(rowId(pages, undefined, { title: 'A' }, makeId).ok).toBe(false);
    expect(rowId(keywords, undefined, {}, makeId)).toEqual({ ok: true, id: 'made0001' });
    expect(checkFields(pages, { title: 'A' }, { creating: true }).ok).toBe(false);
  });

  it('turns an M5 data file into a first snapshot', () => {
    const json = JSON.stringify([
      { id: 'a', term: 'seo', rank: 3, updatedAt: '2026-01-02T00:00:00.000Z', notes: 'dropped' },
      { id: 'b', term: 'ads', updatedAt: 5 },
      { term: 'no id' },
      { id: 'c', term: 'maps', rank: 'high' },
    ]);

    const { lines, problems } = snapshotLines(keywords, json, user);
    const { rows } = foldLogs(keywords, [{ path: 'data/keywords.json', text: lines }]);

    expect(rows.map((row) => [row.id, row.fields, row.updatedAt])).toEqual([
      ['a', { term: 'seo', rank: 3 }, Date.parse('2026-01-02T00:00:00.000Z')],
      ['b', { term: 'ads' }, 5],
      ['c', { term: 'maps' }, 0],
    ]);
    expect(problems).toHaveLength(3);
    expect(problems.every((problem) => problem.file === 'data/keywords.json')).toBe(true);
  });

  it('writes rows for a script and reads its changes back, skipping bad lines', () => {
    const { rows } = foldLogs(keywords, [edits(upsert(1, 'a', { term: 'seo', rank: 3 }))]);
    expect(JSON.parse(recordsInText([{ name: 'keywords', rows }]))).toEqual({ keywords: [{ id: 'a', term: 'seo', rank: 3 }] });

    const out = [
      '{"collection":"keywords","op":"upsert","fields":{"term":"new"}}',
      '{"collection":"keywords","op":"upsert","id":"a","fields":{"rank":2}}',
      '{"collection":"pages","op":"upsert","fields":{}}',
      '{"collection":"keywords","op":"delete"}',
      '{"collection":"keywords","op":"upsert","id":"a","fields":{"rank":"x"}}',
      'oops',
      '{"collection":"keywords","op":"delete","id":"b"}',
      '{"collection":"keywords","op":"upsert","fields":{"term":"tea","colour":"green"}}',
      '{"collection":"keywords","op":"upsert","fields":{"term":"mint","colour":"green"}}',
    ].join('\n');

    const { changes, problems, unknown } = parseRecordsOut(out, [keywords]);

    expect(changes).toEqual([
      { collection: 'keywords', op: 'upsert', fields: { term: 'new' } },
      { collection: 'keywords', op: 'upsert', id: 'a', fields: { rank: 2 } },
      { collection: 'keywords', op: 'delete', id: 'b' },
      // A field suite.yaml doesn't declare is left out and named; its row stays.
      { collection: 'keywords', op: 'upsert', fields: { term: 'tea' } },
      { collection: 'keywords', op: 'upsert', fields: { term: 'mint' } },
    ]);
    expect(problems.map((problem) => problem.line)).toEqual([3, 4, 5, 6]);
    expect(unknown).toEqual([{ collection: 'keywords', field: 'colour', rows: 2 }]);
    expect(changesNote(unknown, ['a', 'b', 'c', 'd', 'e', 'f'])).toBe(
      'Left out, because suite.yaml doesn\'t declare it: the field "colour" of keywords (2 rows). 6 record changes skipped: a; b; c; d; e; and 1 more',
    );
    expect(changesNote([], [])).toBeNull();
  });

  it('keeps the rows of a field removed from the suite, and reports the field once', () => {
    const before = { ...keywords, fields: [...keywords.fields, { ...keywords.fields[0]!, id: 'colour', title: 'Colour', required: false }] };
    const log = edits(upsert(1, 'a', { term: 'seo', colour: 'red' }), upsert(2, 'b', { term: 'ads', colour: 'blue' }));
    expect(foldLogs(before, [log]).problems).toEqual([]);
    const { rows, problems } = foldLogs(keywords, [log]);
    expect(rows.map((row) => [row.id, row.fields])).toEqual([['b', { term: 'ads' }], ['a', { term: 'seo' }]]);
    expect(problems).toEqual([{ file: log.path, line: 1, message: expect.stringContaining('"colour" isn\'t a field of') }]);
  });

  it('filters rows and pages through them with a cursor', () => {
    const log = edits(
      upsert(1, 'a', { term: 'a', status: 'done' }),
      upsert(2, 'b', { term: 'b', status: 'new' }),
      upsert(3, 'c', { term: 'c', status: 'done' }),
      upsert(4, 'd', { term: 'd', status: 'done' }),
    );
    const { rows } = foldLogs(keywords, [log]);

    const first = queryRows(rows, { where: { status: 'done' }, limit: 2 });
    expect(first.rows.map((row) => row.id)).toEqual(['d', 'c']);
    expect(first).toMatchObject({ next: 'c', total: 3 });

    const second = queryRows(rows, { where: { status: 'done' }, limit: 2, cursor: first.next! });
    expect(second.rows.map((row) => row.id)).toEqual(['a']);
    expect(second).toMatchObject({ next: null, total: 3 });
  });
});
