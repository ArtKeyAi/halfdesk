import type { CollectionInfo, DeclaredCollection, InputField, SuiteDetail, RecordAuthor, RecordHistoryEntry, RecordRow, RunInfo } from '@halfdesk/types';
import { ArrowRight, ChevronLeft, Database, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  Button,
  cn,
  EmptyState,
  formatAgo,
  formatCount,
  Label,
  LoadingButton,
  Notice,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  useInstant,
} from '@halfdesk/ui';
import { dataCollections } from './data-collections';
import { leadField, recordValue, runMarkOf } from './describe';
import { Folding } from './run-details';
import { StatusMark } from './status-mark';
import { useCollections, useRecord, useRecordPages } from './use-records';

/** Columns beside a row's name: short values (a choice, a number, a toggle) fit the 360px panel. */
const SIDE_COLUMNS = 2;

type View = { row: string | null; direction: 'forward' | 'back'; instant: boolean };

/**
 * The suite's record collections (M5b D7), one at a time: a table of rows, newest change first and paged; a row
 * opens its fields, its history (each field from → to, by whom, when) and the runs started from it. The row view
 * replaces the table in place: forward slides in from the right, back from the left, 180ms, at once from the keyboard.
 */
export function DataTab({
  suite,
  runs,
  scroller,
  onPickRun,
  onNewTask,
}: {
  suite: SuiteDetail;
  runs: RunInfo[] | null;
  /** The panel's scroll area: the table's place is kept while a row is open. */
  scroller: RefObject<HTMLDivElement | null>;
  onPickRun: (run: RunInfo, fromKeyboard: boolean) => void;
  onNewTask: () => void;
}) {
  const declared = dataCollections(suite.declares);
  const { collections, error: listError, retry } = useCollections(suite.id);
  const [name, setName] = useState(declared[0]?.name ?? '');
  const [view, setView] = useState<View>({ row: null, direction: 'forward', instant: false });
  const tableScroll = useRef(0);
  const restore = useRef<number | null>(null);
  const pickerId = useId();
  const instant = useInstant();

  const spec = declared.find((c) => c.name === name) ?? declared[0];
  const info = collections?.find((c) => c.name === spec?.name) ?? null;
  // Held here, not in the table, so a row's view and Back keep the pages loaded so far and the place in them.
  const pages = useRecordPages(suite.id, spec?.name ?? '');

  useLayoutEffect(() => {
    if (restore.current === null || view.row !== null) return;
    scroller.current?.scrollTo({ top: restore.current });
    restore.current = null;
  }, [view, scroller]);

  if (!spec) return null;

  const open = (id: string, fromKeyboard: boolean) => {
    tableScroll.current = scroller.current?.scrollTop ?? 0;
    setView({ row: id, direction: 'forward', instant: fromKeyboard });
    scroller.current?.scrollTo({ top: 0 });
  };
  const back = (fromKeyboard: boolean) => {
    restore.current = tableScroll.current;
    setView({ row: null, direction: 'back', instant: fromKeyboard });
  };

  return (
    <div className="flex flex-col gap-4 px-4 pt-4 pb-8">
      {view.row === null && declared.length > 1 && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={pickerId}>Collection</Label>
          <Select
            value={spec.name}
            onValueChange={(next) => {
              setName(next);
              setView({ row: null, direction: 'forward', instant: instant.instant });
            }}
          >
            <SelectTrigger id={pickerId} {...instant.trigger}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent instant={instant.instant} {...instant.content}>
              {declared.map((collection) => {
                const count = collections?.find((c) => c.name === collection.name)?.count;
                return (
                  <SelectItem key={collection.name} value={collection.name} description={count === undefined ? undefined : `${formatCount(count)} ${count === 1 ? 'row' : 'rows'}`}>
                    {collection.title}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      )}

      {listError && !collections ? (
        <Notice tone="failed" action={<Button size="sm" onClick={retry}>Try again</Button>}>
          Couldn’t load the collections: {listError}
        </Notice>
      ) : (
        <div
          key={`${spec.name}-${view.row ?? ''}`}
          className={cn(
            'min-w-0',
            !view.instant &&
              'transition-[opacity,transform] duration-180 ease-out starting:opacity-0 motion-reduce:transition-opacity motion-reduce:duration-120 motion-reduce:starting:translate-x-0',
            !view.instant && (view.direction === 'forward' ? 'starting:translate-x-2' : 'starting:-translate-x-2'),
          )}
        >
          {view.row === null ? (
            <Table pages={pages} spec={spec} info={info} onOpen={open} onNewTask={onNewTask} />
          ) : (
            <RowView suiteId={suite.id} spec={spec} id={view.row} runs={runs} onBack={back} onPickRun={onPickRun} />
          )}
        </div>
      )}
    </div>
  );
}

// ---- The table ----

function columnsOf(spec: DeclaredCollection): { lead: InputField; side: InputField[] } {
  const lead = leadField(spec)!;
  const side = spec.fields.filter((f) => f !== lead && (f.type === 'choice' || f.type === 'number' || f.type === 'toggle')).slice(0, SIDE_COLUMNS);
  return { lead, side };
}

/** URLs read better without their scheme in a narrow column; the full value is on hover and in the row. */
const bare = (text: string) => text.replace(/^https?:\/\//, '');

function Table({
  pages,
  spec,
  info,
  onOpen,
  onNewTask,
}: {
  pages: ReturnType<typeof useRecordPages>;
  spec: DeclaredCollection;
  info: CollectionInfo | null;
  onOpen: (id: string, fromKeyboard: boolean) => void;
  onNewTask: () => void;
}) {
  const { rows, total, next, more, loadingMore, error, problems, retry } = pages;
  const { lead, side } = columnsOf(spec);

  if (error && !rows) {
    return (
      <Notice tone="failed" action={<Button size="sm" onClick={retry}>Try again</Button>}>
        Couldn’t load {spec.title}: {error}
      </Notice>
    );
  }
  if (!rows) return <TableSkeleton />;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Database}
        title={`No rows in ${spec.title} yet`}
        className="px-2"
        action={
          <Button size="sm" onClick={onNewTask}>
            New task
          </Button>
        }
      >
        {spec.description ? `${spec.description} ` : ''}Rows appear here when a run, a script, the chat or the dashboard adds them.
      </EmptyState>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-caption text-fg-tertiary tabular-nums">
        {formatCount(total)} {total === 1 ? 'row' : 'rows'}
        {info?.updatedAt ? ` · changed ${formatAgo(info.updatedAt)}` : ''}
      </p>
      {problems.length > 0 && <Problems problems={problems} />}
      <table className="w-full table-fixed border-collapse text-left">
        <colgroup>
          <col />
          {side.map((f) => (
            <col key={f.id} className={f.type === 'choice' ? 'w-[76px]' : 'w-[60px]'} />
          ))}
        </colgroup>
        <thead>
          <tr className="h-8 text-label text-fg-tertiary">
            <th scope="col" className="truncate pr-2 font-medium">
              {lead.title}
            </th>
            {side.map((f) => (
              <th key={f.id} scope="col" className={cn('truncate pl-2 font-medium', f.type === 'number' && 'text-right')} title={f.title}>
                {f.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={row.id} row={row} lead={lead} side={side} onOpen={onOpen} />
          ))}
        </tbody>
      </table>
      {next && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-caption text-fg-tertiary tabular-nums">
            {formatCount(rows.length)} of {formatCount(total)}
          </span>
          <LoadingButton size="sm" loading={loadingMore} onClick={() => void more()}>
            Show {formatCount(Math.min(50, total - rows.length))} more
          </LoadingButton>
        </div>
      )}
      {error && <Notice tone="failed">{error}</Notice>}
    </div>
  );
}

function Row({ row, lead, side, onOpen }: { row: RecordRow; lead: InputField; side: InputField[]; onOpen: (id: string, fromKeyboard: boolean) => void }) {
  const name = recordValue(row.fields[lead.id]) ?? row.id;
  return (
    // The name's button covers the row, so the whole row opens it and it stays one tab stop.
    <tr className="relative h-9 border-t border-border transition-colors duration-120 ease-out hover:bg-bg-muted">
      <td className="min-w-0 pr-2">
        <button
          type="button"
          title={name}
          onClick={(event) => onOpen(row.id, event.detail === 0)}
          className="block w-full truncate text-left text-body text-fg outline-none after:absolute after:inset-0 after:rounded-xs focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
        >
          {bare(name)}
        </button>
      </td>
      {side.map((f) => {
        const value = recordValue(row.fields[f.id]);
        return (
          <td key={f.id} className={cn('truncate pl-2 text-caption', f.type === 'number' && 'text-right tabular-nums', value ? 'text-fg-secondary' : 'text-fg-tertiary')} title={value ?? undefined}>
            {value ?? <span aria-label="Not set">–</span>}
          </td>
        );
      })}
    </tr>
  );
}

function TableSkeleton() {
  return (
    <div aria-busy aria-label="Loading rows" className="flex flex-col">
      <Skeleton className="mb-3 h-3 w-24" />
      {[0, 1, 2, 3, 4, 5].map((n) => (
        <div key={n} className="flex h-9 items-center justify-between gap-4 border-t border-border">
          <Skeleton className={cn('h-3.5', n % 2 ? 'w-40' : 'w-52')} />
          <Skeleton className="h-3 w-12" />
        </div>
      ))}
    </div>
  );
}

function Problems({ problems }: { problems: Array<{ file: string; line: number | null; message: string }> }) {
  const [open, setOpen] = useState(false);
  return (
    <Notice
      icon={TriangleAlert}
      action={
        <button type="button" className="shrink-0 text-caption text-fg underline underline-offset-2" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide' : 'Show'}
        </button>
      }
    >
      {problems.length === 1 ? 'Part of the logs couldn’t be used.' : `${formatCount(problems.length)} parts of the logs couldn’t be used.`}
      {open && (
        <ul className="mt-2 flex flex-col gap-2">
          {problems.map((problem, index) => (
            <li key={index} className="min-w-0">
              <span className="block font-mono text-fg [overflow-wrap:anywhere]">
                {problem.file}
                {problem.line !== null && `:${problem.line}`}
              </span>
              {problem.message}
            </li>
          ))}
        </ul>
      )}
    </Notice>
  );
}

// ---- One row ----

function RowView({
  suiteId,
  spec,
  id,
  runs,
  onBack,
  onPickRun,
}: {
  suiteId: string;
  spec: DeclaredCollection;
  id: string;
  runs: RunInfo[] | null;
  onBack: (fromKeyboard: boolean) => void;
  onPickRun: (run: RunInfo, fromKeyboard: boolean) => void;
}) {
  const { row, history, error, gone, retry } = useRecord(suiteId, spec.name, id);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleOf = (field: string) => spec.fields.find((f) => f.id === field)?.title ?? field;
  const started = (runs ?? []).filter((run) => run.record?.collection === spec.name && run.record.id === id);
  const runOf = (runId: string | null) => (runId ? runs?.find((r) => r.id === runId) : undefined);

  // The heading takes focus, so the keyboard continues from the row's top and a screen reader hears where it is.
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  return (
    <article aria-labelledby={`row-${spec.name}`} className="flex min-w-0 flex-col">
      <div className="min-w-0">
        <Button variant="ghost" size="sm" className="-ml-2 max-w-[calc(100%+8px)]" title={spec.title} onClick={(event) => onBack(event.detail === 0)}>
          <ChevronLeft strokeWidth={1.75} aria-hidden />
          <span className="min-w-0 truncate">{spec.title}</span>
        </Button>
      </div>
      <h3 ref={heading} tabIndex={-1} id={`row-${spec.name}`} className="mt-2 text-body font-medium text-fg outline-none select-text [overflow-wrap:anywhere]">
        {id}
      </h3>
      <p className="mt-0.5 text-caption text-fg-tertiary">
        {gone ? 'Deleted. Its history stays.' : row ? `Changed ${formatAgo(row.updatedAt)} ${authorLabel(row.by, runOf(row.by.runId))}` : ' '}
      </p>

      {row && (
        <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-caption">
          {spec.fields.map((f) => {
            const value = recordValue(row.fields[f.id]);
            return (
              <div key={f.id} className="contents">
                <dt className="max-w-[120px] truncate text-fg-tertiary" title={f.title}>
                  {f.title}
                </dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">{value ? <Folding text={value} /> : <span className="text-fg-tertiary">Not set</span>}</dd>
              </div>
            );
          })}
        </dl>
      )}

      <section aria-label="Runs from this row" className="mt-6">
        <h4 className="text-label text-fg">Runs from this row</h4>
        {started.length === 0 ? (
          <p className="mt-1 text-caption text-fg-tertiary">None yet. A dashboard button or the chat can start a workflow or a task with this row’s values.</p>
        ) : (
          <ul className="-mx-2 mt-1">
            {started.map((run) => {
              const mark = runMarkOf(run);
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    onClick={(event) => onPickRun(run, event.detail === 0)}
                    className="flex w-full min-w-0 items-center gap-2.5 rounded-sm px-2 py-1.5 text-left transition-colors duration-120 ease-out hover:bg-bg-muted"
                  >
                    <StatusMark mark={mark} />
                    <span className="shrink-0 text-body font-medium text-fg tabular-nums">Run {run.number}</span>
                    <span className="min-w-0 flex-1 truncate text-caption text-fg-tertiary">
                      {mark.label} · {formatAgo(run.startedAt).replace(/^on /, '')}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="History" className="mt-6">
        <h4 className="flex items-baseline gap-2 text-label text-fg">
          History
          {history && <span className="text-caption font-normal text-fg-tertiary tabular-nums">{formatCount(history.length)}</span>}
        </h4>
        {error ? (
          <Notice tone="failed" className="mt-2" action={<Button size="sm" onClick={retry}>Try again</Button>}>
            Couldn’t load the history: {error}
          </Notice>
        ) : !history ? (
          <div aria-hidden className="mt-2 flex flex-col gap-3">
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-3.5 w-56" />
            <Skeleton className="h-3 w-32" />
          </div>
        ) : (
          <HistoryList entries={history} titleOf={titleOf} runOf={runOf} onPickRun={onPickRun} />
        )}
      </section>
    </article>
  );
}

const HISTORY_SHOWN = 12;

function HistoryList({
  entries,
  titleOf,
  runOf,
  onPickRun,
}: {
  entries: RecordHistoryEntry[];
  titleOf: (field: string) => string;
  runOf: (runId: string | null) => RunInfo | undefined;
  onPickRun: (run: RunInfo, fromKeyboard: boolean) => void;
}) {
  const [all, setAll] = useState(false);
  const newest = [...entries].reverse();
  const folded = !all && newest.length > HISTORY_SHOWN + 2;
  const shown = folded ? newest.slice(0, HISTORY_SHOWN) : newest;
  if (entries.length === 0) return <p className="mt-1 text-caption text-fg-tertiary">No changes recorded.</p>;
  return (
    <>
      <ol className="mt-2 flex flex-col gap-3">
        {shown.map((entry, index) => {
          const run = runOf(entry.by.runId);
          return (
            <li key={`${entry.at}-${index}`} className="min-w-0">
              <p className="text-caption text-fg-tertiary">
                {formatAgo(entry.at)} · {entry.op === 'create' ? 'Created' : entry.op === 'delete' ? 'Deleted' : 'Changed'}{' '}
                {run ? (
                  <>
                    by{' '}
                    <button type="button" className="text-fg-secondary underline underline-offset-2 tabular-nums" onClick={(event) => onPickRun(run, event.detail === 0)}>
                      run {run.number}
                    </button>
                    {partOf(entry.by, run)}
                  </>
                ) : (
                  authorLabel(entry.by, undefined)
                )}
              </p>
              {entry.op !== 'delete' && entry.changes.length > 0 && (
                // Field, then its value (or from → to) as running text, so short values stay on one line and long ones wrap.
                <dl className="mt-0.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-caption">
                  {entry.changes.map((change) => (
                    <div key={change.field} className="contents">
                      <dt className="max-w-[120px] truncate text-fg-secondary" title={titleOf(change.field)}>
                        {titleOf(change.field)}
                      </dt>
                      <dd
                        className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]"
                        title={`${entry.op === 'update' ? `${recordValue(change.from) ?? 'Not set'} → ` : ''}${recordValue(change.to) ?? 'Not set'}`}
                      >
                        {entry.op === 'update' && (
                          <>
                            <span className="text-fg-tertiary">{recordValue(change.from) ?? 'Not set'}</span>
                            <ArrowRight className="mx-1 inline size-3 -translate-y-px text-fg-tertiary" strokeWidth={1.75} aria-label="to" />
                          </>
                        )}
                        <span className="text-fg">{recordValue(change.to) ?? 'Not set'}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          );
        })}
      </ol>
      {folded && (
        <button type="button" onClick={() => setAll(true)} className="mt-3 text-caption text-fg underline underline-offset-2 tabular-nums">
          Show all {formatCount(entries.length)}
        </button>
      )}
    </>
  );
}

/** "by you", "by the dashboard", "by run 8 (Send the pitch)". */
function authorLabel(by: RecordAuthor, run: RunInfo | undefined): string {
  if (by.kind === 'user') return 'by you';
  if (by.kind === 'dashboard') return 'by the dashboard';
  if (by.kind === 'chat') return 'by the chat';
  if (run) return `by run ${run.number}${partOf(by, run)}`;
  if (by.runId) return 'by a run that’s no longer listed';
  return by.kind === 'script' ? 'by a script' : by.kind === 'orchestrator' ? 'by a task' : 'by an agent';
}

/** Which part of the run wrote it: " (Send the pitch)", " (the orchestrator)". */
function partOf(by: RecordAuthor, run: RunInfo): string {
  if (by.kind === 'orchestrator') return ' (the orchestrator)';
  const step = run.steps.find((s) => s.id === by.stepId);
  if (step) return ` (${step.title})`;
  return by.kind === 'script' ? ' (a script)' : '';
}
