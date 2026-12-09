import { isDeclined, type CollectionInfo, type InputField, type InputValue, type RecordAuthor, type RecordHistoryEntry, type RecordRow, type RecordWhere, type RunInfo } from '@halfdesk/types';
import { Button, cn, formatAgo, formatCount, Notice, Segmented, StatusDot, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, useInstant } from '@halfdesk/ui';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useCollection, useSuite, useRecordHistory, useRuns } from '../../react/hooks';
import { runTitle } from '../format';
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from '../icons';
import { splitRowActions } from '../row-actions';
import { matchesTerms, searchTerms, searchText } from '../search';
import { Sheet } from '../sheet';
import { Table, type Column } from '../table';
import { SearchInput, Toolbar } from '../toolbar';
import { RunProblem } from './run-problem';

/**
 * The run a row stands for (M6b): the newest of the run that last wrote it and the runs started on it. When that run
 * failed, the row says so, so a status the run left behind ("researching") can't read as still working.
 */
export function rowRun(row: RecordRow, collection: string, runs: readonly RunInfo[] | undefined): RunInfo | null {
  let found: RunInfo | null = null;
  for (const run of runs ?? []) {
    const wrote = row.by.runId === run.id;
    const linked = run.record?.collection === collection && run.record.id === row.id;
    if ((wrote || linked) && (!found || run.startedAt > found.startedAt)) found = run;
  }
  return found;
}

/** A failed run's line in a row: its dot and "Didn’t finish", with the failing step and its error on hover. */
function DidntFinish({ run }: { run: RunInfo }) {
  const step = run.steps.find((item) => item.status === 'failed');
  const why = step?.error ?? run.error ?? 'It ended without saying why.';
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-fg-secondary" title={step ? `${step.title}: ${why}` : why}>
      <StatusDot tone="failed" />
      Didn’t finish
    </span>
  );
}

/** A field's value as a cell shows it. */
export function formatValue(value: InputValue | null | undefined, field?: InputField): string {
  if (value === null || value === undefined || value === '') return '–';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return field?.type === 'number' || !field ? value.toLocaleString() : String(value);
  // A choice is a word from a list: shown in sentence case, as the rest of the app's labels are.
  return field?.type === 'choice' ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

const authors: Record<RecordAuthor['kind'], string> = {
  step: 'A step',
  script: 'A script',
  orchestrator: 'The orchestrator',
  dashboard: 'The dashboard',
  user: 'You',
  chat: 'The chat',
  agent: 'Another agent',
};

/** Who made a change: the step or script, and the run it was part of. */
function authorText(by: RecordAuthor, runs: RunInfo[] | undefined): string {
  const who = by.kind === 'step' && by.stepId ? `The step ${by.stepId}` : by.kind === 'script' && by.stepId ? `The script ${by.stepId}` : authors[by.kind];
  if (!by.runId) return who;
  const run = runs?.find((item) => item.id === by.runId);
  return `${who}, in ${run ? runTitle(run) : 'a run'}`;
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

/** A horizontal ellipsis, drawn like the kit's icons (`icons.tsx`), for a row's More. */
const EllipsisIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="5" cy="12" r="1" />
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
  </svg>
);

/** How many history entries show before "Show all". */
const HISTORY_SHOWN = 12;

/** One row's changes, newest first: when, who (and in which run), and each field from → to. */
export function RecordHistory({ collection, id }: { collection: string; id: string }) {
  const history = useRecordHistory(collection, { id });
  const info = useSuite().data?.collections.find((item) => item.name === collection);
  const runs = useRuns().data;
  const [all, setAll] = useState(false);

  if (history.error) return <Notice tone="failed">{history.error}</Notice>;
  if (!history.data) {
    return (
      <div aria-hidden className="flex flex-col gap-2">
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-4 w-40" />
      </div>
    );
  }
  if (history.data.length === 0) return <p className="text-body text-fg-secondary">No changes recorded yet.</p>;

  const entries = [...history.data].reverse();
  const shown = all ? entries : entries.slice(0, HISTORY_SHOWN);
  const fieldOf = (name: string) => info?.fields.find((field) => field.id === name);
  return (
    <div className="min-w-0">
      <ol className="flex flex-col gap-3" aria-label="Changes, newest first">
        {shown.map((entry, index) => (
          <HistoryItem key={`${entry.at}-${index}`} entry={entry} author={authorText(entry.by, runs)} fieldOf={fieldOf} />
        ))}
      </ol>
      {entries.length > HISTORY_SHOWN && (
        <Button variant="ghost" size="sm" className="-ml-2 mt-2" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${entries.length.toLocaleString()} changes`}
        </Button>
      )}
    </div>
  );
}

function HistoryItem({ entry, author, fieldOf }: { entry: RecordHistoryEntry; author: string; fieldOf: (name: string) => InputField | undefined }) {
  const what = entry.op === 'create' ? 'Created' : entry.op === 'delete' ? 'Deleted' : 'Changed';
  const changes = entry.op === 'create' ? entry.changes.filter((change) => change.to !== null) : entry.changes;
  return (
    <li className="min-w-0">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-caption text-fg-secondary">
        <span className="font-medium text-fg">{what}</span>
        <span className="min-w-0 [overflow-wrap:break-word]">{author}</span>
        <time dateTime={new Date(entry.at).toISOString()} title={new Date(entry.at).toLocaleString()} className="text-fg-tertiary tabular-nums">
          {formatAgo(entry.at)}
        </time>
      </p>
      {entry.op !== 'delete' && changes.length > 0 && (
        <dl className="mt-1 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-caption">
          {changes.map((change) => {
            const field = fieldOf(change.field);
            return (
              <div key={change.field} className="contents">
                <dt className="max-w-40 truncate text-fg-tertiary" title={field?.title ?? change.field}>
                  {field?.title ?? change.field}
                </dt>
                <dd className="line-clamp-2 min-w-0 text-fg tabular-nums [overflow-wrap:break-word]">
                  {entry.op === 'create' ? formatValue(change.to, field) : `${formatValue(change.from, field)} → ${formatValue(change.to, field)}`}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </li>
  );
}

/** A row's name: its key field's value, or its id. */
const rowName = (info: CollectionInfo, row: RecordRow) => (info.key ? formatValue(row.fields[info.key] ?? row.id) : row.id);

/** A row's fields, then its history: beside each other in the inline panel, one under the other in a sheet. */
function RecordBody({ info, row, render, stacked }: { info: CollectionInfo; row: RecordRow; render: Record<string, (row: RecordRow) => ReactNode>; stacked: boolean }) {
  const runs = useRuns().data;
  const run = rowRun(row, info.name, runs);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* M6b: the run behind this row failed: say which step and why, with Try again, above the fields it left. */}
      {run && <RunProblem run={run} />}
      <div className={cn('grid min-w-0 grid-cols-1 gap-6', !stacked && 'lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]')}>
        <dl className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] content-start gap-x-4 gap-y-1.5 text-body">
          {info.fields.map((field) => (
            <div key={field.id} className="contents">
              <dt className="max-w-48 truncate text-fg-secondary" title={field.title}>
                {field.title}
              </dt>
              <dd className="min-w-0 text-fg tabular-nums whitespace-pre-wrap select-text [overflow-wrap:break-word]">{render[field.id]?.(row) ?? formatValue(row.fields[field.id], field)}</dd>
            </div>
          ))}
        </dl>
        <div className="min-w-0">
          <h4 className="mb-2 text-label font-medium text-fg-secondary">History</h4>
          <RecordHistory collection={info.name} id={row.id} />
        </div>
      </div>
    </div>
  );
}

/** The row a details panel shows under the table, with its fields and history. */
function RecordDetails({ info, row, render, onClose }: { info: CollectionInfo; row: RecordRow; render: Record<string, (row: RecordRow) => ReactNode>; onClose: () => void }) {
  const name = rowName(info, row);
  const panel = useRef<HTMLElement>(null);
  // Under a long page of rows the panel would open out of sight: bring it into view (no smooth scroll if motion is reduced).
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.current?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, []);
  return (
    <section ref={panel} aria-label={`${info.title}: ${name}`} className="appear mt-4 min-w-0 scroll-mt-16 rounded-md border border-border bg-bg p-4">
      <header className="flex min-w-0 items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-title-sm text-fg [overflow-wrap:break-word]">{name}</h3>
          <p className="text-caption text-fg-tertiary">
            Added {formatAgo(row.createdAt)} · changed {formatAgo(row.updatedAt)}
          </p>
        </div>
        <Button variant="ghost" size="sm" aria-label="Close the details" onClick={onClose}>
          <XIcon aria-hidden />
        </Button>
      </header>
      <div className="mt-4">
        <RecordBody info={info} row={row} render={render} stacked={false} />
      </div>
    </section>
  );
}

const PAGE = 25;
/** What a search looks through: the newest rows, at most this many (one read). */
const SEARCHED = 1000;
/** A filter's "All" (Segmented and Select can't take an empty value). */
const ALL = '__all';

type Filter = { field: string; label?: string };

/** The rows that match a filter value: a choice's option, or a toggle's yes or no. */
function filterValue(field: InputField, value: string): InputValue {
  return field.type === 'toggle' ? value === 'yes' : value;
}

/** One filter: a segmented control for up to four options, else a select. Choice and toggle fields only. */
function FilterControl({ field, label, value, onChange }: { field: InputField; label: string; value: string; onChange: (value: string) => void }) {
  const instant = useInstant();
  const options = [
    { value: ALL, label: 'All' },
    ...(field.type === 'toggle'
      ? [
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ]
      : field.options.map((option) => ({ value: option, label: formatValue(option, field) }))),
  ];
  if (options.length <= 5) return <Segmented aria-label={label} value={value} onValueChange={onChange} options={options} className="max-w-full overflow-x-auto" />;
  const chosen = options.find((option) => option.value === value)?.label ?? 'All';
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="w-auto max-w-64 min-w-36" {...instant.trigger}>
        <SelectValue>
          <span className="text-fg-secondary">{label}:</span> {chosen}
        </SelectValue>
      </SelectTrigger>
      <SelectContent instant={instant.instant} {...instant.content}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * A record collection as a table: a column per field (or the `fields` you name, in order), newest change first, in
 * pages. `render` replaces a field's cell; `rowActions` adds buttons at the end of each row, such as a
 * `WorkflowButton` on the row: the first two, then More, which opens the row's sheet with all of them. Clicking a row
 * opens its fields and history under the table, or in a sheet (`details="sheet"`). `search` adds a search field over
 * the newest 1,000 rows; `filters` adds a control per choice or toggle field, with All. Live.
 */
export function RecordTable({
  collection,
  fields: only,
  render = {},
  rowActions,
  where,
  pageSize = PAGE,
  empty,
  caption,
  search,
  filters,
  details = 'inline',
}: {
  /** The collection's name in `suite.yaml`. */
  collection: string;
  /** Which fields to show, in order. Default: all of them. */
  fields?: string[];
  /** A cell of your own for a field, by field id. */
  render?: Record<string, (row: RecordRow) => ReactNode>;
  /** Buttons at the end of each row: the first two, then More, which opens the row's sheet with all of them. */
  rowActions?: (row: RecordRow) => ReactNode;
  /** Only rows whose fields equal these values. */
  where?: RecordWhere;
  /** Rows per page, up to 1,000. Default 25. */
  pageSize?: number;
  /** What an empty collection says: what belongs here and how it fills. */
  empty?: ReactNode;
  caption?: string;
  /**
   * A search field above the table, over the newest 1,000 rows (matching `where` and the filters). `true` searches
   * every text and choice field; `fields` names them.
   */
  search?: boolean | { fields: string[]; placeholder?: string };
  /** A control per field above the table: a choice's options (or a toggle's Yes and No), with All. */
  filters?: Filter[];
  /** Where a clicked row's fields and history open: under the table (default) or in a sheet over the page. */
  details?: 'inline' | 'sheet';
}) {
  const suite = useSuite().data;
  const info = suite?.collections.find((item) => item.name === collection);
  // Pages are reached by cursor: each page's cursor is the last row id of the one before it.
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [selected, setSelected] = useState<RecordRow | null>(null);
  // A sheet keeps showing its row while it slides out.
  const [sheetRow, setSheetRow] = useState<RecordRow | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The recent runs, so a row whose run failed says so (M6b).
  const runs = useRuns({ limit: 50 }).data;
  const [query, setQuery] = useState('');
  const [searchPage, setSearchPage] = useState(0);
  const [chosen, setChosen] = useState<Record<string, string>>({});

  // The filters' fields that exist and can filter, with the value chosen for each.
  const filterFields = (filters ?? []).flatMap((filter) => {
    const field = info?.fields.find((item) => item.id === filter.field && (item.type === 'choice' || item.type === 'toggle'));
    return field ? [{ field, label: filter.label ?? field.title }] : [];
  });
  const filtered: RecordWhere = { ...where };
  for (const { field } of filterFields) {
    const value = chosen[field.id];
    if (value && value !== ALL) filtered[field.id] = filterValue(field, value);
  }
  const hasWhere = Object.keys(filtered).length > 0;
  const filter = JSON.stringify(hasWhere ? filtered : null);
  useEffect(() => {
    setCursors([undefined]);
    setSelected(null);
    setSheetOpen(false);
    setSearchPage(0);
  }, [collection, filter, pageSize]);

  const pageIndex = cursors.length - 1;
  const page = useCollection(info ? collection : null, { ...(hasWhere ? { where: filtered } : {}), limit: pageSize, ...(cursors[pageIndex] ? { cursor: cursors[pageIndex] } : {}) });

  // Searching reads the newest rows once (from the field's first focus) and filters them here.
  const [searchOpened, setSearchOpened] = useState(false);
  const termKey = searchTerms(query).join(' ');
  const searching = Boolean(search) && termKey !== '';
  const pool = useCollection(info && search && (searchOpened || searching) ? collection : null, { ...(hasWhere ? { where: filtered } : {}), limit: SEARCHED });
  const searchFields = info
    ? typeof search === 'object'
      ? search.fields
      : [...new Set([...(info.key ? [info.key] : []), ...info.fields.filter((field) => field.type === 'text' || field.type === 'longText' || field.type === 'choice').map((field) => field.id)])]
    : [];
  const fieldsKey = searchFields.join('\n');
  const index = useMemo(
    () => (pool.data ?? []).map((row) => ({ row, text: searchText([row.id, ...fieldsKey.split('\n').map((id) => row.fields[id])]) })),
    [pool.data, fieldsKey],
  );
  const matches = useMemo(() => {
    const terms = termKey ? termKey.split(' ') : [];
    return index.filter((item) => matchesTerms(item.text, terms)).map((item) => item.row);
  }, [index, termKey]);
  useEffect(() => setSearchPage(0), [termKey]);

  if (suite && !info) return <Notice tone="failed">This suite has no collection “{collection}”. Declare it under collections: in suite.yaml.</Notice>;
  const error = page.error ?? (searching ? pool.error : null);
  if (error) return <Notice tone="failed">Couldn't read {info?.title ?? collection}: {error}</Notice>;

  const rows = searching ? (pool.data ? matches.slice(searchPage * pageSize, (searchPage + 1) * pageSize) : undefined) : page.data;
  // A selected row shows its latest fields while it's loaded.
  const latest = (row: RecordRow | null) => (row ? (page.data?.find((item) => item.id === row.id) ?? pool.data?.find((item) => item.id === row.id) ?? row) : null);
  const current = latest(selected);
  const sheet = details === 'sheet';
  /** The row's sheet: its fields, history and every action. A table in inline mode opens it only from More. */
  const showSheet = (row: RecordRow) => {
    setSheetRow(row);
    setSheetOpen(true);
  };
  const open = (row: RecordRow) => {
    if (current?.id === row.id && !sheet) {
      setSelected(null);
      return;
    }
    setSelected(row);
    if (sheet) showSheet(row);
  };
  const sheetShown = latest(sheetRow);
  const fields = info ? (only ? only.flatMap((id) => info.fields.filter((field) => field.id === id)) : info.fields) : [];
  const columns: Column<RecordRow>[] = [
    ...fields.map(
      (field): Column<RecordRow> => ({
        key: field.id,
        title: field.title,
        numeric: field.type === 'number',
        sortable: false,
        // The cell's text, for its tooltip and to tell a long URL (which truncates) from words (which wrap).
        value: (row) => (field.type === 'text' || field.type === 'longText' ? formatValue(row.fields[field.id], field) : undefined),
        render:
          render[field.id] ??
          ((row) =>
            row.fields[field.id] === undefined || row.fields[field.id] === null ? (
              <span className="text-fg-tertiary">–</span>
            ) : field.type === 'choice' || field.type === 'toggle' ? (
              // A one-word value never breaks mid-word in a squeezed column.
              <span className="whitespace-nowrap">{formatValue(row.fields[field.id], field)}</span>
            ) : (
              formatValue(row.fields[field.id], field)
            )),
      }),
    ),
    {
      key: '__updated',
      title: 'Changed',
      sortable: false,
      width: '128px',
      render: (row) => {
        // M6b: a row whose run failed says so here, next to the status that run left behind.
        const run = rowRun(row, collection, runs);
        if (run?.status === 'failed' && !isDeclined(run)) return <DidntFinish run={run} />;
        return (
          <span className="whitespace-nowrap text-fg-secondary tabular-nums" title={new Date(row.updatedAt).toLocaleString()}>
            {formatAgo(row.updatedAt)}
          </span>
        );
      },
    },
    ...(rowActions
      ? [
          {
            key: '__actions',
            title: '',
            sortable: false,
            // The row buttons' column, at the table's end; it never covers data columns.
            sticky: true,
            render: (row: RecordRow) => {
              // Two actions at most, then More: five labelled buttons would take most of a 935px frame.
              const actions = rowActions(row);
              const { shown, more } = splitRowActions(actions);
              return (
                // A click or Enter on a button in the row is the button's, not the row's.
                // -my-1 keeps a row with a 28px button as tall as a row of text (36px). w-max sizes the pinned column to
                // the buttons' full labels on one line: run buttons may shrink their label, which would leave bare icons.
                <div className="-my-1 flex w-max items-center justify-end gap-2 text-left" onClick={stop} onKeyDown={stop}>
                  {more ? shown.map((action, index) => <Fragment key={index}>{action}</Fragment>) : actions}
                  {more && (
                    <Button variant="secondary" size="sm" className="w-7 px-0" aria-label="More" onClick={() => (sheet ? open(row) : showSheet(row))}>
                      <EllipsisIcon />
                    </Button>
                  )}
                </div>
              );
            },
          } satisfies Column<RecordRow>,
        ]
      : []),
  ];

  // Paging: by cursor over the collection, or over the search's matches.
  const total = searching ? matches.length : (page.total ?? 0);
  const at = searching ? searchPage : pageIndex;
  const from = at * pageSize;
  const shownTo = from + (rows?.length ?? 0);
  const hasOlder = searching ? shownTo < matches.length : Boolean(page.next);
  const older = () => (searching ? setSearchPage(searchPage + 1) : page.next && setCursors([...cursors, page.next]));
  const newer = () => (searching ? setSearchPage(searchPage - 1) : setCursors(cursors.slice(0, -1)));
  const capped = searching && pool.total !== undefined && pool.total > (pool.data?.length ?? 0);
  const title = info?.title.toLowerCase() ?? 'rows';
  const filtering = filterFields.some(({ field }) => (chosen[field.id] ?? ALL) !== ALL);
  const clear = (what: 'search' | 'filters') => (what === 'search' ? setQuery('') : setChosen({}));

  return (
    <div className="min-w-0">
      {/* An empty collection has nothing to search or filter: the table's empty state speaks instead. */}
      {(search || filterFields.length > 0) && (info?.count !== 0 || searching || filtering) && (
        <Toolbar
          className="mb-3"
          end={
            info &&
            (searching || filtering) && (
              <span className="text-caption text-fg-tertiary tabular-nums" aria-live="polite">
                {searching && !pool.data
                  ? 'Searching…'
                  : `${formatCount(total)} ${total === 1 ? 'match' : 'matches'}${capped ? ` in the newest ${formatCount(pool.data?.length ?? 0)} of ${formatCount(pool.total ?? 0)}` : ''}`}
              </span>
            )
          }
        >
          {search && (
            <div className="contents" onFocus={() => setSearchOpened(true)}>
              <SearchInput value={query} onChange={setQuery} placeholder={(typeof search === 'object' && search.placeholder) || `Search ${title}`} />
            </div>
          )}
          {filterFields.map(({ field, label }) => (
            <FilterControl
              key={field.id}
              field={field}
              label={label}
              value={chosen[field.id] ?? ALL}
              onChange={(value) => setChosen((before) => ({ ...before, [field.id]: value }))}
            />
          ))}
        </Toolbar>
      )}
      <Table<RecordRow>
        rows={rows}
        loading={!info || (searching ? !pool.data : page.loading)}
        columns={columns}
        rowKey={(row) => row.id}
        caption={caption ?? info?.title}
        // Columns keep their least widths (the Table's); a narrower frame scrolls the table sideways under the actions.
        selectedKey={current?.id ?? null}
        onRowClick={open}
        empty={
          searching || filtering ? (
            <span>
              {searching ? `No ${title} match “${query.trim()}”${filtering ? ' with these filters' : ''}.` : 'No rows match these filters.'}{' '}
              <button type="button" className="text-fg underline underline-offset-2" onClick={() => clear(searching ? 'search' : 'filters')}>
                {searching ? 'Clear the search' : 'Clear the filters'}
              </button>
            </span>
          ) : (
            (empty ?? (where ? 'No rows match.' : `No ${title} yet. Steps, scripts and agents add them as they work.`))
          )
        }
      />
      {total > pageSize && (
        <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p className="text-caption text-fg-tertiary tabular-nums" aria-live="polite">
            {formatCount(from + 1)}–{formatCount(shownTo)} of {formatCount(total)}
          </p>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" disabled={at === 0} onClick={newer}>
              <ChevronLeftIcon aria-hidden />
              Newer
            </Button>
            <Button variant="ghost" size="sm" disabled={!hasOlder} onClick={older}>
              Older
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
        </div>
      )}
      {info && !sheet && current && <RecordDetails key={current.id} info={info} row={current} render={render} onClose={() => setSelected(null)} />}
      {info && sheetShown && (
        <Sheet
          open={sheetOpen}
          onOpenChange={(next) => {
            if (next) return;
            setSheetOpen(false);
            if (sheet) setSelected(null);
          }}
          title={rowName(info, sheetShown)}
          description={`Added ${formatAgo(sheetShown.createdAt)} · changed ${formatAgo(sheetShown.updatedAt)}`}
          actions={rowActions?.(sheetShown) ?? undefined}
        >
          <RecordBody key={sheetShown.id} info={info} row={sheetShown} render={render} stacked />
        </Sheet>
      )}
    </div>
  );
}
