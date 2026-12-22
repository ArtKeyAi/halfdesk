import type { AttentionItem, SuiteDetail, Schedule } from '@halfdesk/types';
import { X } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Button, cn, formatAgo, formatCount, LoadingButton, Notice, Skeleton, StatusDot, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { call, errorMessage, listen, useDataMode } from '@/lib/data';
import { oneLine, summarize, type Draft } from '@/suites/inputs';
import { capitalize, formatFire, whenText, workflowTitle } from '@/schedules/describe';
import { useRowLabel } from '@/schedules/use-schedules';
import { setAside, useProposalState } from './proposals';
import { useAttention } from './use-attention';

/**
 * A dashboard's or an agent's schedule proposal, as a popup at the bottom right (decision 2): what it wants to run and
 * when, the target and inputs, who asked, and Turn on or Decline. One at a time, oldest first. It doesn't block the
 * window: Later sets it aside, and it stays in the top bar's waiting list, from where it opens again.
 *
 * Not a `role="dialog"`: page shortcuts and Escape stand down while a dialog is open, and this one can stay up.
 */
export function ProposalPopup() {
  const items = useAttention();
  const { later, asked } = useProposalState();
  const proposals = (items ?? []).filter((item) => item.kind === 'proposal' && item.scheduleId);
  const queue = proposals.filter((item) => !later.has(item.scheduleId!));
  const current = queue.find((item) => item.scheduleId === asked) ?? queue[0] ?? null;
  // The card stays while it slides out, showing what it showed last.
  const [shown, setShown] = useState<AttentionItem | null>(current);
  useEffect(() => {
    if (current) setShown(current);
  }, [current?.id]);
  const open = current !== null;
  const position = shown ? queue.findIndex((item) => item.id === shown.id) : -1;
  const card = useRef<HTMLElement>(null);
  const lift = useClearOfSuggestionBar(card);

  return (
    <section
      ref={card}
      aria-label="Schedule proposal"
      inert={!open || undefined}
      style={lift > 0 ? { transform: `translateY(${-lift}px)` } : undefined}
      className={cn(
        'no-drag fixed right-4 bottom-4 z-40 w-[400px] max-w-[calc(100vw-32px)] rounded-md border border-border bg-bg p-4 text-fg shadow-layer select-text',
        'transition-[opacity,transform] duration-240 ease-out motion-reduce:transition-opacity motion-reduce:duration-120',
        'starting:translate-y-2 starting:opacity-0 motion-reduce:starting:translate-y-0',
        !open && 'pointer-events-none translate-y-2 opacity-0 duration-180 motion-reduce:translate-y-0',
        !shown && 'hidden',
      )}
    >
      {shown && <Proposal key={shown.id} item={shown} position={position} total={queue.length} />}
    </section>
  );
}

const EDGE = 16;
const GAP = 8;
// The top bar (44px) and a gap: the card never lifts under it.
const TOP = 52;
const BAR = 'section[data-suggestion-bar]';

/**
 * A dashboard's suggestion bar (M6b, task 7a) floats at the bottom centre of the frame, and at 1280px and below this
 * card would cover its Accept. While a bar shows and the two would overlap, the card rises above it (a transform, so
 * nothing reflows; it eases with the card's own transition, and jumps under reduced motion). The bar is
 * `section[data-suggestion-bar]`, and only counts while its `data-state` is `open`.
 */
function useClearOfSuggestionBar(card: RefObject<HTMLElement | null>): number {
  const [lift, setLift] = useState(0);
  useEffect(() => {
    // Measured as the DOM changes, not on the next frame: a window behind others gets no frames, and the card must
    // already be clear when it's brought forward. With no open bar it reads no layout at all.
    const measure = () => {
      const own = card.current;
      const bar = document.querySelector<HTMLElement>(`${BAR}[data-state="open"]`);
      if (!own || !bar || bar.getClientRects().length === 0) {
        setLift(0);
        return;
      }
      // Its resting top: its holder's bottom less its height, so an entry still easing in doesn't count.
      const box = bar.getBoundingClientRect();
      const top = (bar.parentElement?.getBoundingClientRect().bottom ?? box.bottom) - bar.offsetHeight;
      const right = window.innerWidth - EDGE;
      const left = right - own.offsetWidth;
      const overlaps = box.width > 0 && box.right > left && box.left < right;
      const wanted = overlaps ? Math.max(0, window.innerHeight - EDGE - (top - GAP)) : 0;
      const room = Math.max(0, window.innerHeight - EDGE - own.offsetHeight - TOP);
      setLift(Math.round(Math.min(wanted, room)));
    };
    // The bar comes and goes with the dashboard, its suggestions and the side panel. Only changes to a bar, its holder
    // (which slides aside for the side panel) or this card count, so a streaming chat never makes it read layout.
    const isBar = (node: Node) => node instanceof Element && (node.matches(BAR) || node.querySelector(BAR) !== null);
    const touches = (node: Node | EventTarget | null) =>
      node instanceof Element && (node === card.current || node.matches(BAR) || node.firstElementChild?.matches(BAR) === true);
    const observer = new MutationObserver((records) => {
      const relevant = records.some((record) =>
        record.type === 'attributes' ? touches(record.target) : [...record.addedNodes, ...record.removedNodes].some(isBar),
      );
      if (relevant) measure();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'data-state'] });
    const onTransition = (event: TransitionEvent) => touches(event.target) && measure();
    window.addEventListener('resize', measure);
    document.addEventListener('transitionend', onTransition, true);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      document.removeEventListener('transitionend', onTransition, true);
    };
  }, [card]);
  return lift;
}

function Proposal({ item, position, total }: { item: AttentionItem; position: number; total: number }) {
  const mode = useDataMode();
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [suite, setSuite] = useState<SuiteDetail | null>(null);
  const [firstFire, setFirstFire] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scheduleId = item.scheduleId!;

  useEffect(() => {
    let live = true;
    const load = () =>
      call('schedules.list', { suiteId: item.suiteId }).then(
        (list) => {
          if (!live) return;
          setSchedule(list.find((s) => s.id === scheduleId) ?? null);
          setError(null);
        },
        (cause: unknown) => live && setError(errorMessage(cause)),
      );
    void load();
    call('suites.get', { suiteId: item.suiteId }).then((detail) => live && setSuite(detail), () => {});
    const stop = listen((event) => {
      if (event.name === 'schedules.changed' && (event.payload.suiteId === null || event.payload.suiteId === item.suiteId)) void load();
    });
    return () => {
      live = false;
      stop();
    };
  }, [item.suiteId, scheduleId, mode]);

  // A proposal is off until accepted, so it has no next fire yet: ask what its first would be.
  useEffect(() => {
    if (!schedule) return;
    let live = true;
    call('schedules.preview', { cron: schedule.cron, timezone: schedule.timezone, count: 1 }).then(
      (preview) => live && setFirstFire(preview.valid ? (preview.next[0] ?? null) : null),
      () => live && setFirstFire(null),
    );
    return () => {
      live = false;
    };
  }, [schedule?.cron, schedule?.timezone]);

  const decide = async (accept: boolean) => {
    setBusy(accept ? 'accept' : 'decline');
    setError(null);
    try {
      await call(accept ? 'schedules.accept' : 'schedules.decline', { scheduleId });
      // The attention list moves on to the next proposal by itself.
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(null);
    }
  };

  const who = schedule?.createdBy === 'agent' ? 'An agent' : 'The dashboard';
  const when = schedule ? whenText(schedule.cron) : null;
  // Only a suite with named workflows has one to name.
  const target = schedule?.target;
  const workflowId = target && target.kind !== 'action' ? target.workflow : null;
  // An action is named by its title, as the Schedules list names it.
  const action = target?.kind === 'action' ? (suite?.declares.actions?.find((declared) => declared.name === target.name)?.title ?? target.name) : null;
  const workflow = action ?? (schedule && workflowId && (suite?.workflows?.length ?? 0) > 1 ? workflowTitle(workflowId, suite?.workflows) : null);
  const fields = schedule && workflowId ? (suite?.workflows?.find((w) => w.id === workflowId)?.inputs ?? suite?.inputs ?? []) : [];
  const values = schedule?.target.inputs ?? {};
  const row = useRowLabel(item.suiteId, schedule?.target.record ?? null, suite?.declares.collections);
  const inputs =
    Object.keys(values).length === 0
      ? 'None'
      : fields.length > 0
        ? summarize(
            fields.filter((f) => f.id in values),
            Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)])) as Draft,
          )
        : Object.entries(values)
            .map(([k, v]) => `${k}: ${oneLine(String(v))}`)
            .join(' · ');

  return (
    <div className="flex flex-col transition-opacity duration-180 ease-out starting:opacity-0">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-2 pt-0.5 text-caption text-fg-secondary tabular-nums">
          <StatusDot tone="waiting" />
          Schedule proposal{total > 1 && position >= 0 ? ` · ${formatCount(position + 1)} of ${formatCount(total)}` : ''}
        </p>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="sm" className="-mt-1 -mr-1.5 h-6 w-6 shrink-0 px-0" aria-label="Later" onClick={() => setAside(scheduleId)}>
              <X strokeWidth={1.75} aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" align="end" className="max-w-56">
            Later. It stays in the waiting list at the top.
          </TooltipContent>
        </Tooltip>
      </div>

      {schedule ? (
        <>
          <h2 className="mt-2 line-clamp-4 text-body font-medium text-fg [overflow-wrap:anywhere]" title={schedule.title.length > 80 ? schedule.title : undefined}>
            {who} wants to run “{schedule.title}”{' '}
            {when?.custom ? (
              <>
                on the schedule <span className="font-mono text-mono">{when.text}</span>
              </>
            ) : (
              when?.text
            )}
          </h2>
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption">
            <dt className="text-fg-tertiary">Suite</dt>
            <dd className="truncate text-fg" title={item.suiteName}>
              {item.suiteName}
            </dd>
            {workflow && workflow !== schedule.title && (
              <>
                <dt className="text-fg-tertiary">{action ? 'Action' : 'Workflow'}</dt>
                <dd className="truncate text-fg" title={workflow}>
                  {workflow}
                </dd>
              </>
            )}
            <dt className="text-fg-tertiary">Inputs</dt>
            <dd className="line-clamp-3 text-fg [overflow-wrap:anywhere]" title={inputs.length > 120 ? inputs : undefined}>
              {inputs}
            </dd>
            {row && (
              <>
                <dt className="text-fg-tertiary">Data row</dt>
                <dd className="line-clamp-2 text-fg [overflow-wrap:anywhere]" title={`${row.collection} · ${row.name}`}>
                  {row.name} <span className="text-fg-tertiary">in {row.collection}</span>
                </dd>
              </>
            )}
            <dt className="text-fg-tertiary">First run</dt>
            <dd className="text-fg tabular-nums">
              {firstFire === undefined ? <Skeleton className="mt-0.5 h-3 w-24" /> : firstFire === null ? 'Never: no date matches this schedule' : formatFire(firstFire)}
            </dd>
            <dt className="text-fg-tertiary">Asked</dt>
            <dd className="text-fg">{capitalize(formatAgo(schedule.createdAt))}</dd>
          </dl>
          <p className="mt-3 text-caption text-fg-tertiary">Its runs get no reserved keys, and every gate waits for your approval.</p>
        </>
      ) : (
        <div aria-hidden className="mt-3 flex flex-col gap-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="mt-2 h-3 w-48" />
          <Skeleton className="h-3 w-40" />
        </div>
      )}

      {error && (
        <Notice tone="failed" className="mt-3">
          {error}
        </Notice>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <LoadingButton loading={busy === 'decline'} disabled={!schedule || (busy !== null && busy !== 'decline')} onClick={() => void decide(false)}>
          Decline
        </LoadingButton>
        <LoadingButton variant="primary" loading={busy === 'accept'} disabled={!schedule || (busy !== null && busy !== 'accept')} onClick={() => void decide(true)}>
          Turn on
        </LoadingButton>
      </div>
    </div>
  );
}
