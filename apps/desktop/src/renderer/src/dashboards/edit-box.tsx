import type { EditJob, SuiteId } from '@halfdesk/types';
import { Check, Pencil, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Button,
  cn,
  Input,
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useInstant,
} from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { formatDuration } from '@/lib/format';
import { useNow } from '@/suites/use-runs';
import { jobDoneLabel, jobWorkingLabel } from './describe';

/** A finished or stopped job's note fades back to the box after this long. */
const NOTE_FOR = 5000;
/** A job that ended this long ago, when the page opened, isn't news any more. */
const STALE_AFTER = 60_000;

/**
 * The dashboard's request box, in the middle of the top bar: "Describe a change…", Enter sends it as a dashboard change. While any edit job works
 * (a change, a parameter save from the dashboard, one the chat started) the box shows its progress in place, with
 * Stop; the job's lines open in a popover. A finished job leaves a short note, a failed one stays until dismissed.
 */
export function EditBox({
  suiteId,
  job,
  inputRef,
  buildFailed,
  onShowHistory,
  onLayer,
}: {
  suiteId: SuiteId;
  job: EditJob | null;
  /** The build after the job failed: the page says so, so the box doesn't claim success. */
  buildFailed: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onShowHistory: () => void;
  /** A popover opened or closed, so the page can catch clicks that land on the frame. */
  onLayer: (open: boolean) => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<{ request: string; message: string } | null>(null);
  const [sent, setSent] = useState<EditJob | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  // The job this box sent shows at once, until the page's own copy of it (or a newer job) arrives. After that only the
  // page's job counts, so a job the orchestrator stops keeping doesn't come back from this snapshot.
  const current = sent && (!job || (job.id !== sent.id && job.startedAt < sent.startedAt)) ? sent : job;
  useEffect(() => {
    if (sent && job && (job.id === sent.id || job.startedAt >= sent.startedAt)) setSent(null);
  }, [sent, job]);
  const stale = current?.endedAt != null && current.status !== 'failed' && Date.now() - current.endedAt > STALE_AFTER;
  const shown = current && current.id !== dismissed && !stale ? current : null;
  // A Create that fell back, or a change whose build failed, has its own notice on the page.
  const quietDone = shown?.status === 'done' && ((shown.kind === 'create' && shown.fellBack) || buildFailed);

  useEffect(() => {
    if (!shown || (shown.status !== 'done' && shown.status !== 'stopped')) return;
    const timer = window.setTimeout(() => setDismissed(shown.id), NOTE_FOR);
    return () => window.clearTimeout(timer);
  }, [shown?.id, shown?.status]);

  const send = async (request: string) => {
    const trimmed = request.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const next = await call('dashboards.change', { suiteId, request: trimmed });
      setSent(next);
      setText('');
      inputRef.current?.blur();
    } catch (cause) {
      setSendError({ request: trimmed, message: errorMessage(cause) });
    } finally {
      setSending(false);
    }
  };

  if (sendError) {
    return (
      <Note state="failed" label="Couldn’t send the change" detail={sendError.message} onDismiss={() => setSendError(null)}>
        <Button variant="ghost" size="sm" className="h-6" onClick={() => void send(sendError.request)}>
          Try again
        </Button>
      </Note>
    );
  }
  if (shown?.status === 'working') return <Progress job={shown} suiteId={suiteId} onLayer={onLayer} />;
  if (shown?.status === 'failed') {
    const request = shown.kind === 'dashboard' ? shown.request : null;
    return (
      <Note
        state="failed"
        label={shown.kind === 'dashboard' ? 'Couldn’t make the change' : `${jobWorkingLabel(shown)} failed`}
        detail={shown.error ?? 'The agent stopped without saying why.'}
        raw={shown.errorDetail}
        onLayer={onLayer}
        onDismiss={() => setDismissed(shown.id)}
      >
        {request && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6"
            onClick={() => {
              setDismissed(shown.id);
              void send(request);
            }}
          >
            Try again
          </Button>
        )}
      </Note>
    );
  }
  if (shown?.status === 'stopped') {
    return <Note state="idle" label="Stopped. Nothing was changed." onDismiss={() => setDismissed(shown.id)} />;
  }
  if (shown?.status === 'done' && !quietDone) {
    return (
      <Note state="done" label={jobDoneLabel(shown)} onDismiss={() => setDismissed(shown.id)}>
        <button type="button" onClick={onShowHistory} className="shrink-0 text-caption text-fg underline underline-offset-2">
          See History
        </button>
      </Note>
    );
  }

  return (
    // A size container: in a bar short of room the key hint goes first, so the field never spills over its neighbours.
    <form
      className="appear @container relative min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        void send(text);
      }}
    >
      <Pencil className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <Input
        ref={inputRef}
        value={text}
        maxLength={4000}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Escape clears a draft first; an empty box lets the page have it (blur, then back).
          if (event.key === 'Escape' && text) {
            event.preventDefault();
            setText('');
          }
        }}
        placeholder="Describe a change…"
        aria-label="Describe a change to this dashboard"
        className="peer pr-16 pl-8 @max-[200px]:pr-2.5"
        aria-busy={sending || undefined}
        readOnly={sending}
      />
      <span className="pointer-events-none absolute top-1/2 right-2 flex -translate-y-1/2 items-center @max-[200px]:hidden">
        {sending ? (
          <Spinner className="text-fg-tertiary" />
        ) : text.trim() ? (
          <Kbd>Enter</Kbd>
        ) : (
          <Kbd className="transition-opacity duration-120 ease-out peer-focus:opacity-0">E</Kbd>
        )}
      </span>
    </form>
  );
}

// On `bg`, as the field it replaces, since the top bar around it is `bg-subtle`.
const boxClass = 'appear flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm border border-border bg-bg px-2.5';

/** A one-line state in place of the box: done, stopped or failed, with its actions and a dismiss. */
function Note({
  state,
  label,
  detail,
  raw,
  onLayer,
  onDismiss,
  children,
}: {
  state: 'done' | 'failed' | 'idle';
  label: string;
  /** In plain words. */
  detail?: string;
  /** The system's own text behind `detail`, behind Details. */
  raw?: string | null;
  onLayer?: (open: boolean) => void;
  onDismiss: () => void;
  children?: ReactNode;
}) {
  return (
    <div role={state === 'failed' ? 'alert' : 'status'} className={boxClass}>
      {state === 'done' ? (
        <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
      ) : (
        <StatusDot tone={state === 'failed' ? 'failed' : 'idle'} />
      )}
      <span className="shrink-0 text-body text-fg">{label}</span>
      {detail ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="min-w-0 flex-1 truncate text-caption text-fg-secondary" tabIndex={0}>
              {detail}
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" className="max-w-96 whitespace-pre-line [overflow-wrap:anywhere]">
            {detail}
          </TooltipContent>
        </Tooltip>
      ) : (
        <span className="flex-1" />
      )}
      {raw && <RawDetail words={detail} raw={raw} onLayer={onLayer} />}
      {children}
      <Button variant="ghost" size="sm" className="-mr-1.5 h-6 w-6 px-0" aria-label="Dismiss" onClick={onDismiss}>
        <X strokeWidth={1.75} aria-hidden />
      </Button>
    </div>
  );
}

/** A job at work: what it's doing now, how long it's taken, and Stop. The whole log opens in a popover. */
function Progress({ job, suiteId, onLayer }: { job: EditJob; suiteId: SuiteId; onLayer: (open: boolean) => void }) {
  const now = useNow(true);
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  const instant = useInstant();
  const last = job.progress.at(-1) ?? 'Starting the agent';
  const layer = useRef(onLayer);
  layer.current = onLayer;
  // The job can end while its log is open: the page mustn't keep catching clicks for a popover that's gone.
  useEffect(() => () => layer.current(false), []);

  const stop = async () => {
    setStopping(true);
    setStopError(null);
    try {
      await call('dashboards.stop', { suiteId });
    } catch (cause) {
      setStopError(errorMessage(cause));
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className={boxClass} role="status" aria-label={`${jobWorkingLabel(job)}: ${last}`}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          onLayer(next);
        }}
      >
        <PopoverTrigger asChild>
          <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left outline-offset-4" {...instant.trigger}>
            <StatusDot tone="running" pulse />
            <span className="shrink-0 text-body text-fg">{jobWorkingLabel(job)}</span>
            {/* Each new line fades in over the last. */}
            <span key={last} className="min-w-0 flex-1 truncate text-caption text-fg-tertiary transition-opacity duration-180 ease-out starting:opacity-0">
              {last}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent instant={instant.instant} align="start" className="w-[min(480px,calc(100vw-48px))] p-0" {...instant.content}>
          <JobLog job={job} />
        </PopoverContent>
      </Popover>
      <span className="shrink-0 text-caption text-fg-tertiary tabular-nums">{formatDuration(now - job.startedAt)}</span>
      <Button
        variant="ghost"
        size="sm"
        className={cn('-mr-1.5 h-6', stopError && 'text-status-failed')}
        onClick={() => void stop()}
        aria-busy={stopping || undefined}
        title={stopError ?? undefined}
      >
        {stopping ? <Spinner /> : 'Stop'}
      </Button>
    </div>
  );
}

/**
 * Details on a failed job: the plain words in full (the bar may have no room for them), then the system's own error
 * behind them, to read or copy.
 */
function RawDetail({ words, raw, onLayer }: { words?: string; raw: string; onLayer?: (open: boolean) => void }) {
  const instant = useInstant();
  return (
    <Popover onOpenChange={(open) => onLayer?.(open)}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-6 shrink-0 px-1.5 text-caption text-fg-secondary" {...instant.trigger}>
          Details
        </Button>
      </PopoverTrigger>
      <PopoverContent instant={instant.instant} align="end" className="w-[min(480px,calc(100vw-48px))] p-3" {...instant.content}>
        {words && <p className="text-body text-fg select-text [overflow-wrap:anywhere]">{words}</p>}
        <p className={cn('font-mono text-caption whitespace-pre-wrap text-fg-secondary select-text [overflow-wrap:anywhere]', words && 'mt-2')}>{raw}</p>
      </PopoverContent>
    </Popover>
  );
}

/** The job's request and every progress line so far, newest last. */
export function JobLog({ job }: { job: EditJob }) {
  return (
    <div className="flex max-h-[min(420px,calc(100vh-160px))] flex-col">
      {job.request && (
        <p dir="auto" className="border-b border-border px-4 py-3 text-body text-fg [overflow-wrap:anywhere]">
          {job.request}
        </p>
      )}
      <ol aria-label="Progress" className="min-h-0 flex-1 overflow-y-auto px-4 py-3 select-text">
        {job.progress.length === 0 && <li className="text-caption text-fg-tertiary">Starting the agent.</li>}
        {job.progress.map((line, index) => (
          <li
            key={`${index}-${line}`}
            className={cn(
              'text-caption [overflow-wrap:anywhere] not-last:mb-1.5',
              index === job.progress.length - 1 ? 'text-fg' : 'text-fg-secondary',
            )}
          >
            {line}
          </li>
        ))}
      </ol>
    </div>
  );
}
