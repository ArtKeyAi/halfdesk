import type { ChatRef, CollectionInfo, EditableFile, RecordRow, RunInfo, SuiteId, SuiteSummary } from '@halfdesk/types';
import { FileText, Play, Rows3, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatAgo } from '@halfdesk/ui';
import { call } from '@/lib/data';
import type { SuggestItem } from './composer-suggest';

/**
 * @mentions in the message box (M9). Typing `@` after a space opens a picker: suites, the chat's suite's files, records
 * and runs ("Last run" first). A pick takes the typed `@query` out and adds a chip; the chips go with the message as
 * `refs`, and the app tells the agent exactly what each one is. In the app chat, records and runs come from the
 * suite mentioned first (else "Last run" is the latest run of any suite).
 */

/** The `@query` the caret is in: `@` at the start or after a space, then no space. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|\s)@([^\s@]{0,40})$/.exec(text.slice(0, caret));
  return match ? { start: caret - match[2]!.length - 1, query: match[2]! } : null;
}

interface Sources {
  suites: SuiteSummary[] | null;
  /** The chat's suite's files, newest change first. */
  files: EditableFile[] | null;
  records: Array<{ collection: CollectionInfo; row: RecordRow }> | null;
  /** Newest first. */
  runs: RunInfo[] | null;
}

const NOTHING: Sources = { suites: null, files: null, records: null, runs: null };

/** Rows read per collection, from the collections changed last. */
const RECORDS_PER_COLLECTION = 20;
const COLLECTIONS = 4;

/** What can be mentioned, read each time the picker opens. A source that fails is left out. */
export function useMentionSources(open: boolean, chatSuiteId: SuiteId | null, chosenSuiteId: SuiteId | null): Sources {
  const [sources, setSources] = useState<Sources>(NOTHING);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setSources(NOTHING);
    const set = (patch: Partial<Sources>) => live && setSources((current) => ({ ...current, ...patch }));
    const scope = chatSuiteId ?? chosenSuiteId;

    const suites = call('suites.list', {});
    suites.then((list) => set({ suites: list }), () => set({ suites: [] }));

    if (chatSuiteId) {
      call('suites.files', { suiteId: chatSuiteId }).then(
        (list) => set({ files: [...list].sort((a, b) => b.modifiedAt - a.modifiedAt) }),
        () => set({ files: [] }),
      );
    } else set({ files: [] });

    if (scope) {
      readRecords(scope).then((records) => set({ records }), () => set({ records: [] }));
      call('runs.list', { suiteId: scope }).then((list) => set({ runs: newestFirst(list) }), () => set({ runs: [] }));
    } else {
      set({ records: [] });
      // The latest run anywhere: the suite that ran last, then its newest run.
      suites
        .then((list) => {
          const latest = list.reduce<SuiteSummary | null>((best, suite) => ((suite.lastRunAt ?? 0) > (best?.lastRunAt ?? 0) ? suite : best), null);
          return latest ? call('runs.list', { suiteId: latest.id }).then((runs) => newestFirst(runs).slice(0, 1)) : [];
        })
        .then((runs) => set({ runs }), () => set({ runs: [] }));
    }
    return () => {
      live = false;
    };
  }, [open, chatSuiteId, chosenSuiteId]);
  return sources;
}

const newestFirst = (runs: RunInfo[]) => [...runs].sort((a, b) => b.startedAt - a.startedAt);

async function readRecords(suiteId: SuiteId): Promise<NonNullable<Sources['records']>> {
  const collections = (await call('records.collections', { suiteId }))
    .filter((collection) => collection.count > 0)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, COLLECTIONS);
  const pages = await Promise.all(
    collections.map((collection) =>
      call('records.list', { suiteId, collection: collection.name, limit: RECORDS_PER_COLLECTION }).then(
        (page) => page.rows.map((row) => ({ collection, row })),
        () => [],
      ),
    ),
  );
  return pages.flat();
}

/** Options per group: a few while nothing is typed, more once the query narrows them. */
const SHOWN = { idle: 5, query: 8 };

/** The picker's options for a query, and whether anything is still being read. */
export function mentionItems(
  sources: Sources,
  query: string,
  chatSuiteId: SuiteId | null,
  chosenSuiteId: SuiteId | null,
  onPick: (ref: ChatRef) => void,
): { items: SuggestItem[]; loading: boolean } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (...texts: Array<string | null | undefined>) => {
    const haystack = texts.filter(Boolean).join(' ').toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  const cap = words.length ? SHOWN.query : SHOWN.idle;
  const scope = chatSuiteId ?? chosenSuiteId;
  const suiteName = (id: SuiteId) => sources.suites?.find((suite) => suite.id === id)?.name ?? null;
  const items: SuggestItem[] = [];

  for (const suite of (sources.suites ?? []).filter((suite) => fits(suite.name)).slice(0, cap)) {
    const label = clip(suite.name);
    items.push({ key: `s:${suite.id}`, group: 'Suites', icon: Workflow, title: suite.name, hint: suite.id === chatSuiteId ? 'This suite' : undefined, onPick: () => onPick({ type: 'suite', suiteId: suite.id, label }) });
  }

  if (chatSuiteId) {
    for (const file of (sources.files ?? []).filter((file) => file.path.length <= 1000 && fits(file.path)).slice(0, cap)) {
      const name = file.path.split('/').at(-1) ?? file.path;
      const folder = file.path.slice(0, -name.length).replace(/\/$/, '');
      items.push({
        key: `f:${file.path}`,
        group: 'Files',
        icon: FileText,
        title: name,
        hint: folder || undefined,
        onPick: () => onPick({ type: 'file', suiteId: chatSuiteId, path: file.path, label: clip(name) }),
      });
    }
  }

  if (scope) {
    for (const { collection, row } of (sources.records ?? []).filter(({ collection, row }) => row.id.length <= 200 && fits(recordName(row, collection), collection.title)).slice(0, cap)) {
      const name = recordName(row, collection);
      items.push({
        key: `r:${collection.name}:${row.id}`,
        group: 'Records',
        icon: Rows3,
        title: name,
        hint: collection.title,
        onPick: () => onPick({ type: 'record', suiteId: scope, collection: collection.name, id: row.id, label: clip(name) }),
      });
    }
  }

  const runs = sources.runs ?? [];
  runs.forEach((run, index) => {
    const label = runLabel(run, chatSuiteId ? null : suiteName(run.suiteId));
    const last = index === 0;
    if (!fits(label, last ? 'last run' : null)) return;
    if (items.filter((item) => item.group === 'Runs').length >= cap) return;
    items.push({
      key: `u:${run.id}`,
      group: 'Runs',
      icon: Play,
      title: last ? 'Last run' : label,
      detail: last ? label : undefined,
      hint: formatAgo(run.startedAt),
      onPick: () => onPick({ type: 'run', runId: run.id, label: clip(label) }),
    });
  });

  const loading = Object.values(sources).some((source) => source === null);
  return { items, loading };
}

/** "Run 12 · Weekly post", with the suite's name first in the app chat: "Blog · Run 12". */
function runLabel(run: RunInfo, suite: string | null): string {
  const what = run.task?.title ?? run.action?.title ?? run.action?.name ?? null;
  return [suite, `Run ${run.number}`, what].filter(Boolean).join(' · ');
}

/** What a record is called: its key field, a title or name, its first text field, else its id. */
function recordName(row: RecordRow, collection: CollectionInfo): string {
  const text = (field: string | null | undefined) => {
    const value = field ? row.fields[field] : undefined;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  };
  return (
    text(collection.key) ??
    text('title') ??
    text('name') ??
    collection.fields.map((field) => text(field.id)).find((value) => value !== null) ??
    row.id
  );
}

const clip = (label: string) => (label.length > 200 ? `${label.slice(0, 199)}…` : label);
