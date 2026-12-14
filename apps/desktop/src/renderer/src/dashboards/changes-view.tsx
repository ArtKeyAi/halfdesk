import type { ChangeAuthor, ChangedPath, FileDiff, SuiteChange, SuiteId } from '@halfdesk/types';
import { ChevronRight, FileMinus, FilePen, FilePlus, History, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
  Badge,
  Button,
  cn,
  EmptyState,
  formatAgo,
  LoadingButton,
  Notice,
  Skeleton,
  Spinner,
  useInstant,
} from '@halfdesk/ui';
import { call, errorMessage, listen } from '@/lib/data';
import { useCostRule } from '@/lib/cost';
import { labelOn } from '@/agents/models';
import { usageParts } from '@/suites/describe';
import { FileDiffView } from '@/suites/review-card';
import { changeKindLabel, undoQuestion } from './describe';

const authors: Record<ChangeAuthor, string> = {
  you: 'by you',
  chat: 'by the chat',
  dashboard: 'by the dashboard',
  learned: 'learned',
  agent: 'by an agent',
};

/**
 * History: every change to this suite's folder, newest first (M6: Create, dashboard and parameter changes, rules
 * learned or edited, editor saves, chat edits you kept, a dashboard's own writes). Each says what it was, who made it
 * and which files it touched; each file opens its before and after. Any change not undone has Undo, behind a confirm;
 * one that clashes with a later change is refused, and the confirm shows why. Reloads on `history.changed`.
 * `wide` is the editor page's Changes; the default fits the 400px History panel.
 */
export function ChangesView({
  suiteId,
  version,
  now,
  wide = false,
  onUndone,
}: {
  suiteId: SuiteId;
  version: string;
  now: number;
  wide?: boolean;
  onUndone?: (change: SuiteChange) => void;
}) {
  const [changes, setChanges] = useState<SuiteChange[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(
    () =>
      call('suites.changes', { suiteId }).then(
        (next) => {
          setChanges(next);
          setError(null);
        },
        (cause: unknown) => setError(errorMessage(cause)),
      ),
    [suiteId],
  );

  useEffect(() => {
    let live = true;
    setError(null);
    call('suites.changes', { suiteId }).then(
      (next) => live && setChanges(next),
      (cause: unknown) => live && setError(errorMessage(cause)),
    );
    const stop = listen((event) => {
      if (event.name === 'history.changed' && event.payload.suiteId === suiteId) void load();
    });
    return () => {
      live = false;
      stop();
    };
  }, [suiteId, version, attempt, load]);

  if (!changes) {
    return error ? (
      <div className="px-4 pt-4">
        <Notice tone="failed" action={<Button size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}>
          Couldn’t load the history: {error}
        </Notice>
      </div>
    ) : (
      <div aria-busy aria-label="Loading the history" className="flex flex-col gap-5 px-4 pt-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col gap-1.5">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ))}
      </div>
    );
  }

  if (changes.length === 0) {
    return (
      <EmptyState icon={History} title="No changes yet">
        Every change to this suite shows here: your edits, the chat’s once you keep them, rules it learns and the dashboard’s own writes. Each can be undone.
      </EmptyState>
    );
  }

  return (
    <ol aria-label="Changes" className="flex flex-col px-4 pb-8">
      {changes.map((change) => (
        <ChangeRow
          key={change.id}
          suiteId={suiteId}
          change={change}
          now={now}
          wide={wide}
          onUndone={(undone) => {
            // Others may become undoable (or not) once this one is undone: read the list again.
            setChanges((current) => current?.map((c) => (c.id === undone.id ? undone : c)) ?? null);
            void load();
            onUndone?.(undone);
          }}
        />
      ))}
    </ol>
  );
}

function ChangeRow({
  suiteId,
  change,
  now,
  wide,
  onUndone,
}: {
  suiteId: SuiteId;
  change: SuiteChange;
  now: number;
  wide: boolean;
  onUndone: (change: SuiteChange) => void;
}) {
  const costShown = useCostRule();
  const [filesOpen, setFilesOpen] = useState(false);
  const facts = [
    // M6b: the model's name, never the tier it was asked for.
    change.agentId ? labelOn(change.agentId, change.modelLabel, change.model) : null,
    ...usageParts(change.usage, costShown([change.agentId])),
  ].filter((fact): fact is string => Boolean(fact));

  return (
    <li className="min-w-0 border-b border-border py-4 last:border-b-0">
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-label text-fg">{changeKindLabel(change.kind)}</span>
        <span className="min-w-0 truncate text-caption text-fg-tertiary">
          {change.by && `${authors[change.by]} · `}
          <time dateTime={new Date(change.at).toISOString()} title={new Date(change.at).toLocaleString()}>
            {formatAgo(change.at, now)}
          </time>
        </span>
        {change.undone && <Badge className="shrink-0">Undone</Badge>}
        {change.canUndo && !change.undone && (
          <span className="ml-auto shrink-0">
            <UndoChange suiteId={suiteId} change={change} onUndone={onUndone} />
          </span>
        )}
      </div>
      <p dir="auto" className={cn('mt-1 line-clamp-4 text-body [overflow-wrap:anywhere]', change.undone ? 'text-fg-tertiary' : 'text-fg')} title={change.summary}>
        {change.summary}
      </p>
      {change.request && (
        <p dir="auto" className="mt-1 line-clamp-2 text-caption text-fg-secondary [overflow-wrap:anywhere]" title={change.request}>
          {/* A suggestion's request is its drafting agent's why, not something you asked. */}
          {change.kind === 'suggestion' ? 'Why: ' : 'You asked: '}
          {change.request}
        </p>
      )}
      {change.files.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            aria-expanded={filesOpen}
            onClick={() => setFilesOpen((open) => !open)}
            className="-ml-1 flex items-center gap-1 rounded-xs px-1 text-caption text-fg-secondary transition-colors duration-120 ease-out hover:text-fg"
          >
            <ChevronRight className={cn('size-3.5 transition-transform duration-180 ease-out motion-reduce:transition-none', filesOpen && 'rotate-90')} strokeWidth={1.75} aria-hidden />
            {change.files.length === 1 ? '1 file' : `${change.files.length} files`}
            <span className="text-fg-tertiary">· before and after</span>
          </button>
          {filesOpen && <ChangeFiles suiteId={suiteId} change={change} wide={wide} />}
        </div>
      )}
      {facts.length > 0 && <p className="mt-2 text-caption text-fg-tertiary tabular-nums">{facts.join(' · ')}</p>}
    </li>
  );
}

const fileIcons = { added: FilePlus, modified: FilePen, deleted: FileMinus } as const;
const fileWords = { added: 'Added', modified: 'Changed', deleted: 'Deleted' } as const;
/** Files listed before "Show all", so a change of hundreds of files stays short. */
const FILES_SHOWN = 8;

/** A change's files, each opening its line diff. `suites.changeDiff` is read once, on the first open. */
function ChangeFiles({ suiteId, change, wide }: { suiteId: SuiteId; change: SuiteChange; wide: boolean }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(change.files.length === 1 ? [change.files[0]!.path] : []));
  const [diffs, setDiffs] = useState<FileDiff[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const wanted = open.size > 0;

  useEffect(() => {
    if (!wanted || diffs) return;
    let live = true;
    call('suites.changeDiff', { suiteId, changeId: change.id }).then(
      (next) => live && setDiffs(next),
      (cause: unknown) => live && setError(errorMessage(cause)),
    );
    return () => {
      live = false;
    };
  }, [wanted, diffs, suiteId, change.id]);

  const folded = !all && change.files.length > FILES_SHOWN + 1;
  const files = folded ? change.files.slice(0, FILES_SHOWN) : change.files;
  const toggle = (path: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  return (
    <div className="appear mt-1.5">
      <ul aria-label="Files" className="flex flex-col select-text">
        {files.map((file) => (
          <ChangeFile key={file.path} file={file} open={open.has(file.path)} onToggle={() => toggle(file.path)} diff={diffs?.find((d) => d.path === file.path) ?? null} loaded={diffs !== null} error={error} wide={wide} />
        ))}
      </ul>
      {folded && (
        <button type="button" onClick={() => setAll(true)} className="mt-1 ml-1 text-caption text-fg underline underline-offset-2 tabular-nums">
          Show all {change.files.length} files
        </button>
      )}
    </div>
  );
}

function ChangeFile({
  file,
  open,
  onToggle,
  diff,
  loaded,
  error,
  wide,
}: {
  file: ChangedPath;
  open: boolean;
  onToggle: () => void;
  diff: FileDiff | null;
  loaded: boolean;
  error: string | null;
  wide: boolean;
}) {
  const Icon = fileIcons[file.change];
  const cut = file.path.lastIndexOf('/') + 1;
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-sm px-1 text-left transition-colors duration-120 ease-out hover:bg-bg-muted"
      >
        <ChevronRight className={cn('size-3.5 shrink-0 text-fg-tertiary transition-transform duration-180 ease-out motion-reduce:transition-none', open && 'rotate-90')} strokeWidth={1.75} aria-hidden />
        <Icon className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono text-caption" title={file.path}>
          <span className="text-fg-tertiary">{file.path.slice(0, cut)}</span>
          <span className="text-fg">{file.path.slice(cut)}</span>
        </span>
        <span className="shrink-0 text-caption text-fg-tertiary">{fileWords[file.change]}</span>
      </button>
      {open && (
        <div className={cn('appear mt-1 mb-2', wide ? 'pl-6' : 'pl-1')}>
          {diff ? (
            <FileDiffView diff={diff} />
          ) : error ? (
            <Notice tone="failed">Couldn’t load the before and after: {error}</Notice>
          ) : loaded ? (
            <p className="text-caption text-fg-tertiary">The app kept no before and after for this file.</p>
          ) : (
            <p className="flex items-center gap-2 text-caption text-fg-tertiary">
              <Spinner />
              Loading the before and after
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function UndoChange({
  suiteId,
  change,
  onUndone,
}: {
  suiteId: SuiteId;
  change: SuiteChange;
  onUndone: (change: SuiteChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const instant = useInstant();
  const question = undoQuestion(change);

  const undo = async () => {
    setBusy(true);
    setError(null);
    try {
      onUndone(await call('suites.undoChange', { suiteId, changeId: change.id }));
      setOpen(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button size="sm" {...instant.trigger}>
          <Undo2 strokeWidth={1.75} aria-hidden />
          Undo
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent instant={instant.instant} onEscapeKeyDown={() => instant.setInstant(true)}>
        <AlertDialogTitle>{question.title}</AlertDialogTitle>
        <AlertDialogDescription>{question.body}</AlertDialogDescription>
        <p dir="auto" className="mt-3 line-clamp-3 text-caption text-fg-secondary [overflow-wrap:anywhere]">
          {change.summary}
        </p>
        {error && (
          <Notice tone="failed" className="mt-3">
            Not undone: {error}
          </Notice>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button>Keep it</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <LoadingButton
              variant="primary"
              loading={busy}
              onClick={(event) => {
                event.preventDefault();
                void undo();
              }}
            >
              <Undo2 strokeWidth={1.75} aria-hidden />
              Undo change
            </LoadingButton>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
