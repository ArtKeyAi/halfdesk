import { AGENT_NAMES, type ImportInfo, type ImportStatus, type MarketplaceChoice, type SourceKind } from '@halfdesk/types';
import { Check } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@halfdesk/ui';
import { DialogTitle } from '@halfdesk/ui';
import { Notice } from '@halfdesk/ui';
import { LoadingButton } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { formatDuration } from '@/lib/format';
import { cn } from '@halfdesk/ui';
import type { Mark } from '@/suites/describe';
import { StatusMark } from '@/suites/status-mark';
import { isAsking, isWorking, kindInWords, shortLabel, sourceKindLabel } from './describe';
import { useImport } from './use-imports';
import { useReaderLine } from './use-reader';

type StageId = 'fetching' | 'reading' | 'needsAgent' | 'choosing' | 'importing' | 'building';
type StageState = 'done' | 'active' | 'pending' | 'failed' | 'skipped';

const FLOW: ImportStatus[] = ['fetching', 'reading', 'needsAgent', 'choosing', 'importing', 'building', 'ready'];
const READY_PAUSE_MS = 450;

/**
 * An import working in the dialog: its stages, what the import agent says it's doing, and the decisions it may need
 * (a marketplace's plugin; whether an agent may turn what Import found into a suite). The layout holds still: the stages keep their rows, and the log fills the rest.
 * Ready opens the review after a short beat, so the last check is seen.
 */
export function ImportProgress({
  initial,
  instant,
  onRestart,
  onClose,
  onReady,
}: {
  initial: ImportInfo;
  instant: boolean;
  onRestart: (info: ImportInfo) => void;
  onClose: () => void;
  onReady: (info: ImportInfo) => void;
}) {
  const { info: live } = useImport(initial.id, initial);
  const info = live ?? initial;
  const [busy, setBusy] = useState<'cancel' | 'convert' | 'choose' | 'retry' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plugin, setPlugin] = useState<string | null>(null);
  const failedAt = useFailedStage(info);
  const working = isWorking(info.status);
  const update = info.updateOf !== null;
  const asking = isAsking(info.status);
  const now = useTicker(working || asking);

  useEffect(() => {
    if (info.status !== 'ready') return;
    const timer = setTimeout(() => onReady(info), READY_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [info.status]);

  const act = async (what: 'cancel' | 'convert' | 'choose' | 'retry', run: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await run();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const cancel = () =>
    act('cancel', async () => {
      await call('imports.discard', { importId: info.id });
      onClose();
    });
  const convert = () =>
    act('convert', async () => {
      await call('imports.convert', { importId: info.id });
    });
  const choose = () =>
    act('choose', async () => {
      if (plugin) await call('imports.choose', { importId: info.id, plugin });
    });
  const retry = () =>
    act('retry', async () => {
      const options = { agentId: info.agentId, tier: info.tier };
      const next = info.updateOf
        ? await call('imports.update', { suiteId: info.updateOf, ...options })
        : await call('imports.start', { source: info.source, intent: info.intent ?? 'convert', ...options });
      void call('imports.discard', { importId: info.id }).catch(() => {});
      onRestart(next);
    });

  // Skill to a suite, until it turns out to be a ready one.
  const converts = info.intent === 'convert' && info.kind !== 'suite';
  const title =
    info.status === 'failed'
      ? update
        ? 'Couldn’t update from source'
        : converts
          ? 'Couldn’t turn it into a suite'
          : 'Couldn’t import'
      : info.status === 'needsAgent'
        ? 'Not a suite yet'
      : info.status === 'upToDate'
        ? 'Already up to date'
        : info.status === 'ready'
          ? 'Ready to review'
          : info.status === 'discarded'
            ? 'Import thrown away'
            : info.status === 'accepted'
              ? 'Added'
              : update
                ? 'Updating from source'
                : converts
                  ? 'Turning it into a suite'
                  : 'Importing';
  const elapsed = formatDuration((info.endedAt ?? now) - info.startedAt);

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', !instant && 'appear')}>
      <div className="px-6 pt-6">
        <div className="flex items-baseline justify-between gap-4">
          <DialogTitle>{title}</DialogTitle>
          <span className="shrink-0 text-caption text-fg-tertiary tabular-nums" aria-label={`Started ${elapsed} ago`}>
            {elapsed}
          </span>
        </div>
        <p className="mt-1 flex min-w-0 items-baseline gap-2 text-caption text-fg-secondary">
          {info.kind && <span className="shrink-0">{sourceKindLabel(info.kind)}</span>}
          <span className="min-w-0 truncate font-mono text-fg-tertiary" title={info.label}>
            {shortLabel(info)}
          </span>
        </p>
      </div>

      <Stages info={info} failedAt={failedAt} />

      <div className="mx-6 mb-4 flex min-h-0 flex-1 flex-col">
        {info.status === 'needsAgent' && info.kind ? (
          <NotASuite kind={info.kind} />
        ) : info.status === 'choosing' ? (
          <Choices choices={info.choices} value={plugin} disabled={busy !== null} onChange={setPlugin} />
        ) : (
          <Log info={info} />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-6 py-4">
        {error ? (
          <Notice tone="failed" className="mr-auto min-w-0 flex-1">
            {error}
          </Notice>
        ) : (
          (working || asking) && (
            <p className="mr-auto min-w-0 text-caption text-fg-tertiary">{info.status === 'needsAgent' ? 'It waits here if you close this.' : 'It keeps going if you close this.'}</p>
          )
        )}
        {(working || asking) && (
          <LoadingButton loading={busy === 'cancel'} disabled={busy !== null && busy !== 'cancel'} onClick={() => void cancel()}>
            Cancel import
          </LoadingButton>
        )}
        {info.status === 'needsAgent' && (
          <LoadingButton variant="primary" loading={busy === 'convert'} disabled={busy !== null && busy !== 'convert'} onClick={() => void convert()}>
            Turn it into a suite
          </LoadingButton>
        )}
        {info.status === 'choosing' && (
          <LoadingButton
            variant="primary"
            loading={busy === 'choose'}
            disabled={plugin === null || (busy !== null && busy !== 'choose')}
            onClick={() => void choose()}
          >
            Import plugin
          </LoadingButton>
        )}
        {info.status === 'failed' && (
          <>
            <Button onClick={onClose}>Close</Button>
            <LoadingButton variant="primary" loading={busy === 'retry'} onClick={() => void retry()}>
              Try again
            </LoadingButton>
          </>
        )}
        {info.status === 'ready' && (
          <Button variant="primary" onClick={() => onReady(info)}>
            Review
          </Button>
        )}
        {(info.status === 'upToDate' || info.status === 'discarded' || info.status === 'accepted') && (
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        )}
      </div>
    </div>
  );
}

/** A `.dsuite` file holds a suite already: it's checked and written, and never goes to an agent. */
const isDsuite = (info: ImportInfo) => info.source.type === 'file' && /\.dsuite$/i.test(info.source.path);

/** The stage a failed import stopped at: the last one seen working, or a guess from what it got to. */
function useFailedStage(info: ImportInfo): StageId {
  const last = useRef<StageId | null>(null);
  if (info.status !== 'failed' && FLOW.includes(info.status) && info.status !== 'ready') last.current = info.status as StageId;
  if (last.current) return last.current;
  if (info.review || info.agentId) return 'importing';
  // A suite needs no agent: once it was read, only writing it was left.
  if (info.kind) return info.kind === 'suite' || isDsuite(info) ? 'building' : 'importing';
  return info.progress.length > 1 ? 'reading' : 'fetching';
}

function stageStates(info: ImportInfo, failedAt: StageId, stages: StageId[]): Record<StageId, StageState> {
  const states = {} as Record<StageId, StageState>;
  const noAgent = info.kind === 'suite';
  for (const stage of stages) {
    const at = FLOW.indexOf(stage);
    let state: StageState;
    if (info.status === 'upToDate') state = at <= FLOW.indexOf('reading') ? 'done' : 'skipped';
    else if (info.status === 'failed') {
      const failed = FLOW.indexOf(failedAt);
      state = at < failed ? 'done' : at === failed ? 'failed' : 'pending';
    } else {
      const current = FLOW.indexOf(info.status === 'accepted' || info.status === 'discarded' ? 'ready' : info.status);
      state = at < current ? 'done' : at === current ? 'active' : 'pending';
    }
    if (stage === 'importing' && noAgent && (state === 'done' || state === 'pending')) state = 'skipped';
    states[stage] = state;
  }
  return states;
}

function Stages({ info, failedAt }: { info: ImportInfo; failedAt: StageId }) {
  const update = info.updateOf !== null;
  const agent = info.agentId ? AGENT_NAMES[info.agentId] : null;
  const dsuite = isDsuite(info);
  const asks = info.status === 'needsAgent';
  // Import reads a ready suite with no agent, so it has no such stage until someone asks for one.
  const noAgent = dsuite || (info.intent === 'import' && !info.agentId);
  const stages: Array<{ id: StageId; label: string; meta: string | null }> = [
    { id: 'fetching', label: dsuite ? 'Check the .dsuite file' : info.source.type === 'github' ? 'Fetch the repository' : 'Make a safe copy', meta: null },
    { id: 'reading', label: update ? 'Compare with the last import' : dsuite ? 'Read the suite' : 'Read the files', meta: null },
    ...(asks && info.kind ? [{ id: 'needsAgent' as const, label: `Found ${kindInWords(info.kind)}`, meta: null }] : []),
    ...(info.choices.length > 0 ? [{ id: 'choosing' as const, label: 'Choose a plugin', meta: null }] : []),
    ...(noAgent
      ? []
      : [
          {
            id: 'importing' as const,
            label: info.kind === 'suite' ? 'No agent needed: it’s already a suite' : `Turn it into a suite with ${agent ?? 'your default agent'}`,
            meta: agent ? (info.route?.modelLabel ?? null) : null,
          },
        ]),
    { id: 'building', label: update ? 'Merge with your edits' : 'Write the suite', meta: null },
  ];
  const states = stageStates(
    info,
    failedAt,
    stages.map((stage) => stage.id),
  );

  return (
    <ol aria-label="Import stages" className="mt-5 flex flex-col gap-0.5 px-6 pb-4">
      {stages.map((stage) => {
        const state = states[stage.id];
        const mark: Mark =
          state === 'done'
            ? { tone: 'running', done: true, label: 'Done' }
            : state === 'active'
              ? stage.id === 'choosing' || stage.id === 'needsAgent'
                ? { tone: 'waiting', label: 'Waiting for you' }
                : { tone: 'running', pulse: true, label: 'Working' }
              : state === 'failed'
                ? { tone: 'failed', label: 'Failed' }
                : { tone: 'idle', label: state === 'skipped' ? 'Not needed' : 'Not started' };
        return (
          <li key={stage.id} className="flex h-7 min-w-0 items-center gap-2.5">
            <StatusMark mark={mark} />
            <span
              className={cn(
                'min-w-0 truncate text-body transition-colors duration-180 ease-out',
                state === 'pending' || state === 'skipped' ? 'text-fg-tertiary' : 'text-fg',
              )}
            >
              {stage.label}
            </span>
            <span className="sr-only">: {mark.label}</span>
            {stage.meta && <span className="ml-auto shrink-0 text-caption text-fg-tertiary">{stage.meta}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** What the import says it's doing, newest last. It follows the newest line unless the user scrolled up to read. */
function Log({ info }: { info: ImportInfo }) {
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const count = info.progress.length;

  useLayoutEffect(() => {
    const el = box.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [count, info.error]);

  return (
    <div
      ref={box}
      role="log"
      aria-label="What the import is doing"
      onScroll={(event) => {
        const el = event.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}
      className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-bg-subtle px-3 py-2.5 select-text"
    >
      {count === 0 && !info.error && <p className="text-caption text-fg-tertiary">Starting…</p>}
      <ol className="flex flex-col gap-1">
        {info.progress.map((line, index) => (
          <li
            key={index}
            className={cn(
              'appear text-caption [overflow-wrap:anywhere] whitespace-pre-line transition-colors duration-180 ease-out',
              index === count - 1 && isWorking(info.status) ? 'text-fg' : 'text-fg-secondary',
            )}
          >
            {line}
          </li>
        ))}
      </ol>
      {/* Neutral: the failed stage's dot already carries the red (DESIGN.md, the One Red Thing Rule). */}
      {info.status === 'failed' && info.error && (
        <p role="alert" className="appear mt-3 border-t border-border pt-3 text-caption whitespace-pre-line text-fg [overflow-wrap:anywhere]">
          {info.error}
        </p>
      )}
      {info.status === 'upToDate' && (
        <p className="appear mt-3 flex items-start gap-2 border-t border-border pt-3 text-caption text-fg-secondary">
          <Check className="mt-px size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
          The source hasn’t changed since the last import, so there’s nothing to review.
        </p>
      )}
    </div>
  );
}

/** Import found something that isn't a ready suite: what it is, and what an agent turning it into one takes. */
function NotASuite({ kind }: { kind: SourceKind }) {
  const reader = useReaderLine();
  return (
    <div role="status" className="appear flex flex-col gap-2 border-t border-border pt-4 text-body">
      <p className="text-fg">This is {kindInWords(kind)}, not a suite that’s ready to import. An agent can turn it into one.</p>
      <p className="text-fg-secondary">{reader} You review the suite before it’s added.</p>
    </div>
  );
}

/** A marketplace's plugins. Ones the importer refuses stay listed, disabled, with the reason. */
function Choices({
  choices,
  value,
  disabled,
  onChange,
}: {
  choices: MarketplaceChoice[];
  value: string | null;
  disabled: boolean;
  onChange: (plugin: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p id="choices-label" className="mb-2 text-body text-fg-secondary">
        This is a marketplace. Choose the plugin to import.
      </p>
      <RadioGroup.Root
        aria-labelledby="choices-label"
        value={value ?? ''}
        disabled={disabled}
        onValueChange={onChange}
        className="-mx-1 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1 pb-1"
      >
        {choices.map((choice) => (
          <RadioGroup.Item
            key={choice.name}
            value={choice.name}
            disabled={!choice.supported || disabled}
            className="flex w-full min-w-0 shrink-0 items-start gap-3 rounded-sm border border-border px-3 py-2 text-left transition-colors duration-120 ease-out enabled:hover:bg-bg-muted data-[state=checked]:border-border-strong data-[state=checked]:bg-bg-emphasis"
          >
            <span className="min-w-0 flex-1">
              <span className={cn('block text-body [overflow-wrap:anywhere]', choice.supported ? 'text-fg' : 'text-fg-tertiary')}>{choice.name}</span>
              {choice.description && (
                <span className="line-clamp-2 block text-caption text-fg-secondary [overflow-wrap:anywhere]">{choice.description}</span>
              )}
              <span className="block truncate text-caption text-fg-tertiary" title={choice.where}>
                {choice.where}
              </span>
              {!choice.supported && choice.reason && (
                <span className="mt-1 block text-caption text-fg-secondary [overflow-wrap:anywhere]">Can’t import: {choice.reason}</span>
              )}
            </span>
            <Check
              className={cn('mt-0.5 size-4 shrink-0 text-fg transition-opacity duration-120 ease-out', choice.name !== value && 'opacity-0')}
              strokeWidth={1.75}
              aria-hidden
            />
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    </div>
  );
}

/** The current time, every second while `running`: the import's elapsed time. */
function useTicker(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}
