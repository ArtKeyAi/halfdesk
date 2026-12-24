import type { DevLogEntry, DevLogType, DevStatus, SuiteId } from '@halfdesk/types';
import { ChevronRight, SquareTerminal } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, cn, EmptyState, LoadingButton, Notice, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, StatusDot } from '@halfdesk/ui';
import { useImportFlow } from '@/imports/import-flow';
import { call, errorMessage } from '@/lib/data';
import { useDevLog, type ShownEntry } from '@/suites/dev-mode';

/**
 * M8b: the Developer panel, a view of the dashboard's side panel while developer mode is on. It shows the developer
 * log as the app writes it into the project (`.halfdesk-dev/app-log.jsonl`): the dashboard's calls, network requests,
 * gates, actions, runs, each pulled-in save and its build, frame errors and console lines. Newest at the bottom, and it
 * follows new entries while you're at the bottom. Clear only clears the view; the file keeps everything.
 */

type Filter = 'all' | 'calls' | 'network' | 'gates' | 'actions' | 'runs' | 'pulls' | 'errors' | 'console';
type Tone = 'failed' | 'waiting' | null;

const FILTERS: Array<{ value: Filter; label: string; types?: DevLogType[] }> = [
  { value: 'all', label: 'All entries' },
  { value: 'calls', label: 'Calls', types: ['call'] },
  { value: 'network', label: 'Network', types: ['net'] },
  { value: 'gates', label: 'Gates', types: ['gate'] },
  { value: 'actions', label: 'Actions', types: ['action'] },
  { value: 'runs', label: 'Runs', types: ['run'] },
  { value: 'pulls', label: 'Saves and builds', types: ['pull', 'build', 'reload'] },
  { value: 'errors', label: 'Errors' },
  { value: 'console', label: 'Console', types: ['console'] },
];

/** Remembered per suite while the app runs, like the panel's scroll. */
const filters = new Map<SuiteId, Filter>();

interface Described {
  what: string;
  meta: string | null;
  line: string | null;
  detail: string | null;
  tone: Tone;
}

const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`);

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return url;
  }
}

/** One entry in words: a name, a few facts, its key line and (when there's more) the whole of it. */
function describe(entry: DevLogEntry): Described {
  switch (entry.type) {
    case 'call':
      return {
        what: entry.method,
        meta: ms(entry.ms),
        line: entry.ok ? entry.result : entry.error,
        detail: `Params\n${entry.params}\n\n${entry.ok ? `Result\n${entry.result ?? ''}` : `Error\n${entry.error ?? ''}`}`,
        tone: entry.ok ? null : 'failed',
      };
    case 'net':
      return {
        what: `${entry.method} ${shortUrl(entry.url)}`,
        meta: [entry.status === null ? 'No answer' : String(entry.status), ms(entry.ms)].join(' · '),
        line: entry.refused,
        detail: [entry.url, entry.keyHeaders.length > 0 ? `Key headers: ${entry.keyHeaders.join(', ')}` : null, entry.refused].filter(Boolean).join('\n'),
        tone: entry.status === null || entry.status >= 400 || entry.refused ? 'failed' : null,
      };
    case 'gate':
      return {
        what: `${entry.state === 'waiting' ? 'Gate waits' : entry.state === 'approved' ? 'Gate approved' : 'Gate rejected'}: ${entry.label ?? entry.target}`,
        meta: entry.kind,
        line: entry.label ? (entry.target.startsWith('action:') ? `Action ${entry.target.slice(7)}` : `Step ${entry.target}`) : null,
        detail: null,
        tone: entry.state === 'waiting' ? 'waiting' : null,
      };
    case 'action':
      return {
        what: `Action ${entry.name}`,
        meta: [entry.ok ? 'Done' : 'Failed', ms(entry.ms)].join(' · '),
        line: entry.ok ? entry.summary : (entry.stderr ?? entry.summary),
        detail: [`Inputs\n${entry.inputs}`, entry.summary && `Result\n${entry.summary}`, entry.stderr && `Errors\n${entry.stderr}`].filter(Boolean).join('\n\n'),
        tone: entry.ok ? null : 'failed',
      };
    case 'run':
      return {
        what: `Run ${entry.status}`,
        meta: entry.workflow ?? entry.kind,
        line: null,
        detail: null,
        tone: entry.status === 'failed' ? 'failed' : entry.status === 'waiting' ? 'waiting' : null,
      };
    case 'pull': {
      const files = entry.files.length === 1 ? '1 file' : `${entry.files.length} files`;
      return {
        what: entry.applied ? 'Save pulled in' : entry.waiting ? (entry.run ? 'Save waits for a run' : 'Save waits for your review') : 'Save not pulled in',
        meta: entry.files.length > 0 ? files : null,
        line: entry.waiting ?? entry.error ?? (entry.files.length > 0 ? entry.files.join(', ') : null),
        detail: entry.files.length > 0 ? entry.files.join('\n') : null,
        tone: entry.error ? 'failed' : entry.waiting ? 'waiting' : null,
      };
    }
    case 'build': {
      const problems = entry.problems.map((problem) => `${problem.file}${problem.line ? `:${problem.line}` : ''}  ${problem.message}`);
      const warnings = entry.warnings.map((warning) => `${warning.file}${warning.line ? `:${warning.line}` : ''}  ${warning.message}`);
      return {
        what: entry.ok ? 'Dashboard built' : 'Dashboard build failed',
        meta: ms(entry.ms),
        line: problems[0] ?? (warnings.length > 0 ? `${warnings.length === 1 ? '1 warning' : `${warnings.length} warnings`}` : null),
        detail: [...problems, ...warnings].join('\n') || null,
        tone: entry.ok ? null : 'failed',
      };
    }
    case 'reload':
      return { what: 'Dashboard reloaded', meta: entry.reason === 'save' ? 'After a save' : entry.reason, line: entry.files.join(', ') || null, detail: null, tone: null };
    case 'error':
      return {
        what: `Error in the ${entry.where === 'frame' ? 'dashboard' : entry.where}`,
        meta: entry.file ? `${entry.file}${entry.line ? `:${entry.line}` : ''}` : null,
        line: entry.message,
        detail: entry.stack,
        tone: 'failed',
      };
    case 'console':
      return { what: `console.${entry.level}`, meta: null, line: entry.message, detail: null, tone: entry.level === 'error' ? 'failed' : null };
  }
}

function matches(filter: Filter, entry: DevLogEntry, tone: Tone): boolean {
  if (filter === 'all') return true;
  if (filter === 'errors') return tone === 'failed';
  return FILTERS.find((item) => item.value === filter)?.types?.includes(entry.type) ?? false;
}

function clock(t: string): string {
  const date = new Date(t);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function DevPanel({
  suiteId,
  status,
  busy,
  error: failure,
  onTurnOff,
}: {
  suiteId: SuiteId;
  status: DevStatus | null;
  busy: boolean;
  /** Turning developer mode on or off failed: why. */
  error: string | null;
  onTurnOff: () => void;
}) {
  const on = status?.on ?? false;
  const { entries, error, clear, hidden } = useDevLog(suiteId, on);
  const [filter, setFilter] = useState<Filter>(() => filters.get(suiteId) ?? 'all');
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  const shown = useMemo(
    () => (entries ?? []).map((item) => ({ ...item, described: describe(item.entry) })).filter((item) => matches(filter, item.entry, item.described.tone)),
    [entries, filter],
  );

  // Follows new entries while the reader is at the bottom; reading further up stays put.
  useLayoutEffect(() => {
    const element = list.current;
    if (element && atBottom.current) element.scrollTop = element.scrollHeight;
  }, [shown.length, filter]);

  const choose = (next: Filter) => {
    filters.set(suiteId, next);
    atBottom.current = true;
    setFilter(next);
  };
  const toggle = (key: number) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {failure && (
        <div className="shrink-0 border-b border-border px-4 py-3">
          <Notice tone="failed">{failure}</Notice>
        </div>
      )}
      {status?.waiting && <WaitingNotice waiting={status.waiting} />}
      {status?.held && <HeldNotice held={status.held} />}

      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <Select value={filter} onValueChange={(value) => choose(value as Filter)}>
          <SelectTrigger aria-label="Show" className="h-7 w-[168px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTERS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="min-w-0 truncate text-caption text-fg-tertiary tabular-nums" aria-live="polite">
          {entries === null ? '' : shown.length === 1 ? '1 entry' : `${shown.length.toLocaleString()} entries`}
        </span>
        <Button variant="ghost" size="sm" className="ml-auto" disabled={!entries?.length} onClick={clear}>
          Clear
        </Button>
      </div>

      <div
        ref={list}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget;
          atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32;
        }}
      >
        {error && (
          <div className="px-4 pt-4">
            <Notice tone="failed">Couldn’t read the log: {error}</Notice>
          </div>
        )}
        {entries === null ? (
          <div aria-busy aria-label="Loading the log" className="flex flex-col gap-4 px-4 pt-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex flex-col gap-1.5">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-full" />
              </div>
            ))}
          </div>
        ) : shown.length === 0 ? (
          <EmptyState icon={SquareTerminal} title={filter === 'all' ? 'Nothing logged yet' : 'Nothing of that kind yet'} className="py-10">
            {filter === 'all'
              ? hidden > 0
                ? 'Cleared. New calls, network requests, gates, runs and saves show here as they happen.'
                : 'Use the dashboard or save a file in the suite’s folder: calls, network requests, gates, runs and each save show here as they happen.'
              : 'Entries of this kind show here as they happen. Show all entries to see everything else.'}
          </EmptyState>
        ) : (
          <ol aria-label="Developer log" className="flex flex-col py-1">
            {shown.map(({ key, entry, live, described }) => (
              <EntryRow key={key} entry={entry} described={described} live={live} open={open.has(key)} onToggle={() => toggle(key)} />
            ))}
          </ol>
        )}
      </div>

      <footer className="flex shrink-0 items-start gap-3 border-t border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-caption text-fg-secondary">{status?.pulling ? 'Pulling in a save…' : 'Each save in the folder is pulled in.'}</p>
          {status?.logPath && (
            <p className="mt-0.5 truncate font-mono text-caption text-fg-tertiary select-text" title={status.logPath}>
              {status.logPath}
            </p>
          )}
        </div>
        <LoadingButton variant="ghost" size="sm" loading={busy} onClick={onTurnOff}>
          Turn off
        </LoadingButton>
      </footer>
    </div>
  );
}

function EntryRow({ entry, described, live, open, onToggle }: { entry: DevLogEntry; described: Described; live: boolean; open: boolean; onToggle: () => void }) {
  const { what, meta, line, detail, tone } = described;
  const expandable = detail !== null && detail !== '' && detail !== line;
  const head = (
    <>
      <span className="w-[60px] shrink-0 pt-px text-caption text-fg-tertiary tabular-nums">{clock(entry.t)}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          {tone && <StatusDot tone={tone} />}
          <span dir="auto" className={cn('min-w-0 truncate text-label text-fg', (entry.type === 'call' || entry.type === 'net' || entry.type === 'console') && 'font-mono font-normal')} title={what}>
            {what}
          </span>
          {meta && (
            <span className="max-w-[45%] shrink-0 truncate text-caption text-fg-tertiary tabular-nums" title={meta}>
              {meta}
            </span>
          )}
          {expandable && (
            <ChevronRight
              className={cn('ml-auto size-3.5 shrink-0 text-fg-tertiary transition-transform duration-180 ease-out motion-reduce:transition-none', open && 'rotate-90')}
              strokeWidth={1.75}
              aria-hidden
            />
          )}
        </span>
        {line && (
          <span dir="auto" className={cn('mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]', open ? 'hidden' : 'line-clamp-2', entry.type === 'console' && 'font-mono')}>
            {line}
          </span>
        )}
      </span>
    </>
  );
  return (
    <li className={cn('min-w-0', live && 'transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120')}>
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex w-full min-w-0 items-start gap-3 px-4 py-2 text-left transition-colors duration-120 ease-out hover:bg-bg-muted"
        >
          {head}
        </button>
      ) : (
        <div className="flex min-w-0 items-start gap-3 px-4 py-2">{head}</div>
      )}
      {open && expandable && (
        <pre className="mr-4 mb-2 ml-[88px] max-h-64 overflow-auto rounded-sm border border-border bg-bg-subtle px-2.5 py-2 font-mono text-caption whitespace-pre-wrap text-fg-secondary select-text [overflow-wrap:anywhere]">
          {detail}
        </pre>
      )}
    </li>
  );
}

/** Saves that wait for a run to end, and which run: nothing to click here, they come in by themselves. */
function HeldNotice({ held }: { held: NonNullable<DevStatus['held']> }) {
  return (
    <div role="status" className="flex shrink-0 items-start gap-2 border-b border-border px-4 py-3">
      <StatusDot tone="waiting" className="mt-1.5" />
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-fg">Your saves wait for a run</p>
        <p className="mt-0.5 text-caption text-fg-secondary">{held.reason}. Saves are pulled in as soon as it ends.</p>
      </div>
    </div>
  );
}

/** A save that waits for the user's click in the import review: what it changes, and the way there. */
function WaitingNotice({ waiting }: { waiting: NonNullable<DevStatus['waiting']> }) {
  const flow = useImportFlow();
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const review = async (fromKeyboard: boolean) => {
    setOpening(true);
    setError(null);
    try {
      const info = await call('imports.get', { importId: waiting.importId });
      if (info.status === 'ready') flow.review(info.id);
      else flow.follow(info, fromKeyboard);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setOpening(false);
    }
  };
  return (
    <div role="status" className="shrink-0 border-b border-border bg-status-waiting-subtle px-4 py-3">
      <div className="flex items-start gap-2">
        <StatusDot tone="waiting" className="mt-1.5" />
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-fg">A save waits for your review</p>
          <p className="mt-0.5 line-clamp-4 text-caption text-fg-secondary [overflow-wrap:anywhere]" title={waiting.reason}>
            {waiting.reason}. Later saves are pulled in once you apply or discard it.
          </p>
          <LoadingButton size="sm" className="mt-2" loading={opening} onClick={(event) => void review(event.detail === 0)}>
            Review the update
          </LoadingButton>
          {error && (
            <Notice tone="failed" className="mt-2">
              Couldn’t open it: {error}
            </Notice>
          )}
        </div>
      </div>
    </div>
  );
}
