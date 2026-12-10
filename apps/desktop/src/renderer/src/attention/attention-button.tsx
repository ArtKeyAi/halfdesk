import { AGENT_NAMES, type AttentionItem, type AttentionKind, type RouteNudge } from '@halfdesk/types';
import { CalendarClock, Check, Eye, FileDiff, KeyRound, MessageCircleQuestion, Plug, ShieldAlert, Stamp, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, cn, formatAgo, formatCount, LoadingButton, Popover, PopoverContent, PopoverTrigger, StatusDot, useInstant } from '@halfdesk/ui';
import { useModels } from '@/agents/use-models';
import { gateStep } from '@/components/use-activity';
import { showAgents } from '@/lib/agents-panel';
import { call, errorMessage } from '@/lib/data';
import { openSuite, showReview } from '@/lib/navigate';
import { formatUntil } from '@/schedules/describe';
import { showConnect } from '@/connect/popup-state';
import { showProposal } from './proposals';
import { useAttention } from './use-attention';

/** Each kind's icon, and a label when the title doesn't already say what it is. */
const kinds: Record<AttentionKind, { label: string | null; icon: LucideIcon | null }> = {
  gate: { label: 'Approval', icon: Stamp },
  request: { label: 'An agent asks', icon: MessageCircleQuestion },
  safety: { label: null, icon: ShieldAlert },
  proposal: { label: 'Schedule proposal', icon: CalendarClock },
  // A fire that couldn't start failed: the red dot, not an icon.
  fireFailed: { label: null, icon: null },
  review: { label: 'Chat edit to review', icon: FileDiff },
  agentAsk: { label: 'Another agent asks', icon: Plug },
  // M11: the title says what ("Needs ElevenLabs to continue · Run 3").
  connect: { label: null, icon: KeyRound },
};

/** How long a Move's confirmation stays in the list before it goes. */
const SETTLED_MS = 2400;

type Settled = { id: string; since: number; text: string };
type Row =
  | { type: 'item'; since: number; item: AttentionItem }
  | { type: 'nudge'; since: number; nudge: RouteNudge }
  | { type: 'settled'; since: number; settled: Settled };

/**
 * The top bar's waiting count: everything across the suites that waits for the user (gates, step cards, safety
 * changes, schedule proposals, fires that couldn't start, chat edits to review), with the amber dot. Hidden at zero.
 * Its list opens a run's approval or card in the Agents panel, where it's answered, a suite, or a proposal's popup.
 * A chat change is decided in place (Preview for a dashboard change, Discard, Keep), and its row opens its card.
 *
 * M6b adds the 80% nudges from `models.get`: "Claude Code is at 82% of its weekly window", answered in place with Move
 * or Not now. A nudge never notifies the OS, and it has no suite to open. After Move, its row says where the work
 * goes for a moment before it leaves.
 */
export function AttentionButton() {
  const items = useAttention();
  const { models, setModels } = useModels();
  const [open, setOpen] = useState(false);
  const [settled, setSettled] = useState<Settled[]>([]);
  const instant = useInstant();
  const nudges = models?.nudges ?? [];
  const count = (items?.length ?? 0) + nudges.length + settled.length;
  const shown = useLinger(count > 0, 200);

  // The last one answered: close first, so the list leaves with its exit instead of vanishing.
  useEffect(() => {
    if (count === 0) setOpen(false);
  }, [count]);

  if (!shown) return null;
  const now = Date.now();
  const rows: Row[] = [
    ...(items ?? []).map((item): Row => ({ type: 'item', since: item.since, item })),
    ...nudges.map((nudge): Row => ({ type: 'nudge', since: nudge.since, nudge })),
    // A Move's confirmation keeps the nudge's place in the list until it goes.
    ...settled.map((row): Row => ({ type: 'settled', since: row.since, settled: row })),
  ].sort((a, b) => a.since - b.since);

  const go = (item: AttentionItem, fromKeyboard: boolean) => {
    setOpen(false);
    if (item.kind === 'proposal' && item.scheduleId) showProposal(item.scheduleId);
    else if (item.kind === 'connect') showConnect(item.id);
    else if ((item.kind === 'gate' || item.kind === 'request') && item.runId) showAgents({ runId: item.runId, stepId: gateStep(item) }, { instant: fromKeyboard });
    // A chat change: its card, in the suite's chat (or History), scrolled to and marked.
    else if (item.kind === 'review' && item.review) showReview(item.suiteId, item.review.id, 'card');
    else openSuite(item.suiteId);
  };

  const moved = (nudge: RouteNudge) => {
    if (!nudge.to) return;
    const until = nudge.resetsAt === null ? 'its window resets' : formatUntil(nudge.resetsAt);
    const id = `settled-${nudge.id}`;
    setSettled((current) => [...current, { id, since: nudge.since, text: `Movable work goes to ${AGENT_NAMES[nudge.to!]} until ${until}.` }]);
    setTimeout(() => setSettled((current) => current.filter((row) => row.id !== id)), SETTLED_MS);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${formatCount(count)} waiting for you`}
          className={cn(
            'pressable no-drag flex h-7 items-center gap-2 rounded-sm px-2 text-body text-fg-secondary tabular-nums transition-opacity duration-180 ease-out hover:bg-bg-muted hover:text-fg aria-expanded:bg-bg-emphasis aria-expanded:text-fg starting:opacity-0',
            count === 0 && 'opacity-0',
          )}
          {...instant.trigger}
        >
          <StatusDot tone="waiting" />
          {formatCount(count)} waiting
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" instant={instant.instant} {...instant.content} className="flex max-h-[min(480px,calc(100vh-72px))] w-96 flex-col p-1">
        <p className="px-2 pt-1.5 pb-1 text-caption text-fg-tertiary">Waiting for you, oldest first</p>
        <ul aria-label="Waiting for you" className="min-h-0 overflow-y-auto">
          {rows.map((row) => {
            if (row.type === 'nudge') {
              return <NudgeRow key={row.nudge.id} nudge={row.nudge} now={now} onAnswered={setModels} onMoved={moved} />;
            }
            if (row.type === 'settled') {
              return (
                <li key={row.settled.id} role="status" className="appear flex min-w-0 items-start gap-2.5 rounded-sm px-2 py-1.5">
                  <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                    <Check className="size-4 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1 text-body text-fg [overflow-wrap:anywhere]">{row.settled.text}</span>
                </li>
              );
            }
            const { item } = row;
            if (item.kind === 'review' && item.review) {
              const { id, dashboard } = item.review;
              return (
                <ReviewRow
                  key={item.id}
                  item={item}
                  reviewId={id}
                  dashboard={dashboard}
                  now={now}
                  onOpen={(fromKeyboard) => go(item, fromKeyboard)}
                  onPreview={() => {
                    setOpen(false);
                    showReview(item.suiteId, id, 'preview');
                  }}
                />
              );
            }
            if (item.kind === 'agentAsk' && item.ask) return <AskRow key={item.id} item={item} askId={item.ask.id} verb={item.ask.verb} now={now} />;
            const { label, icon: Icon } = kinds[item.kind];
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={(event) => go(item, event.detail === 0)}
                  className="flex w-full min-w-0 items-start gap-2.5 rounded-sm px-2 py-1.5 text-left transition-colors duration-120 ease-out hover:bg-bg-muted focus-visible:bg-bg-muted"
                >
                  <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                    {Icon ? <Icon className="size-4 text-fg-tertiary" strokeWidth={1.75} aria-hidden /> : <StatusDot tone="failed" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-body text-fg [overflow-wrap:anywhere]" title={item.title.length > 70 ? item.title : undefined}>
                      {item.title}
                    </span>
                    <span className={cn('block truncate text-caption text-fg-tertiary')} title={item.suiteName}>
                      {label && `${label} · `}
                      {item.suiteName}
                      {item.scheduled && item.kind !== 'proposal' && item.kind !== 'fireFailed' ? ' · on a schedule' : ''}
                    </span>
                  </span>
                  <span className="shrink-0 pt-0.5 text-caption whitespace-nowrap text-fg-tertiary tabular-nums">{formatAgo(item.since, now).replace(/^on /, '')}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A chat change waiting for Keep or Discard, decided in place: Preview (a dashboard change only) shows the dashboard
 * with it, Discard and Keep decide it here. The row itself opens its card. Once decided it leaves with the next list,
 * so its button keeps its spinner until then.
 */
function ReviewRow({
  item,
  reviewId,
  dashboard,
  now,
  onOpen,
  onPreview,
}: {
  item: AttentionItem;
  reviewId: string;
  dashboard: boolean;
  now: number;
  onOpen: (fromKeyboard: boolean) => void;
  onPreview: () => void;
}) {
  const [busy, setBusy] = useState<'keep' | 'discard' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (keep: boolean) => {
    setBusy(keep ? 'keep' : 'discard');
    setError(null);
    try {
      await call('suites.review', { reviewId, keep });
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(null);
    }
  };

  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={(event) => onOpen(event.detail === 0)}
        className="flex w-full min-w-0 items-start gap-2.5 rounded-sm px-2 py-1.5 text-left transition-colors duration-120 ease-out hover:bg-bg-muted focus-visible:bg-bg-muted"
      >
        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          <FileDiff className="size-4 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-body text-fg [overflow-wrap:anywhere]" title={item.title.length > 70 ? item.title : undefined}>
            {item.title}
          </span>
          <span className="block truncate text-caption text-fg-tertiary" title={item.suiteName}>
            {dashboard ? 'Dashboard change' : 'Chat edit to review'} · {item.suiteName}
          </span>
        </span>
        <span className="shrink-0 pt-0.5 text-caption whitespace-nowrap text-fg-tertiary tabular-nums">{formatAgo(item.since, now).replace(/^on /, '')}</span>
      </button>
      {error && <p className="pr-2 pl-[34px] text-caption text-fg [overflow-wrap:anywhere]">Couldn’t decide it: {error}</p>}
      <div className="flex items-center gap-1.5 pt-0.5 pr-2 pb-1.5 pl-[34px]">
        {dashboard && (
          <Button variant="ghost" size="sm" disabled={busy !== null} onClick={onPreview}>
            <Eye strokeWidth={1.75} aria-hidden />
            Preview
          </Button>
        )}
        <span className="flex-1" />
        <LoadingButton variant="ghost" size="sm" loading={busy === 'discard'} disabled={busy === 'keep'} onClick={() => void decide(false)}>
          Discard
        </LoadingButton>
        <LoadingButton size="sm" loading={busy === 'keep'} disabled={busy === 'discard'} onClick={() => void decide(true)}>
          Keep
        </LoadingButton>
      </div>
    </li>
  );
}

/**
 * Another agent's request that waits for your click (deleting a record), decided in place: Decline, or its verb
 * ("Delete"), which runs it as yours. Once decided it leaves with the next list, so its button keeps its spinner.
 */
function AskRow({ item, askId, verb, now }: { item: AttentionItem; askId: string; verb: string; now: number }) {
  const [busy, setBusy] = useState<'approve' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (approve: boolean) => {
    setBusy(approve ? 'approve' : 'decline');
    setError(null);
    try {
      const ask = await call('agentAccess.decide', { askId, approve });
      if (ask.state === 'failed') {
        setError(ask.error ?? 'It failed.');
        setBusy(null);
      }
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(null);
    }
  };

  return (
    <li className="flex min-w-0 items-start gap-2.5 rounded-sm px-2 py-1.5">
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        <Plug className="size-4 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="line-clamp-3 text-body text-fg [overflow-wrap:anywhere]" title={item.title.length > 100 ? item.title : undefined}>
          {item.title}
        </p>
        <p className="truncate text-caption text-fg-tertiary" title={item.suiteName}>
          Another agent asks · {item.suiteName}
        </p>
        {error && <p className="mt-1 text-caption text-fg [overflow-wrap:anywhere]">Couldn’t do it: {error}</p>}
        <div className="mt-2 flex items-center gap-1.5">
          <span className="flex-1" />
          <LoadingButton variant="ghost" size="sm" loading={busy === 'decline'} disabled={busy === 'approve'} onClick={() => void decide(false)}>
            Decline
          </LoadingButton>
          <LoadingButton size="sm" loading={busy === 'approve'} disabled={busy === 'decline'} onClick={() => void decide(true)}>
            {verb}
          </LoadingButton>
        </div>
      </div>
      <span className="shrink-0 pt-0.5 text-caption whitespace-nowrap text-fg-tertiary tabular-nums">{formatAgo(item.since, now).replace(/^on /, '')}</span>
    </li>
  );
}

/**
 * One 80% nudge, answered in place. Move sends movable work to the agent the orchestrator named until the window
 * resets; Not now stays quiet until then. With no agent to move to, only Not now is offered, and the row says why.
 */
function NudgeRow({
  nudge,
  now,
  onAnswered,
  onMoved,
}: {
  nudge: RouteNudge;
  now: number;
  onAnswered: (state: NonNullable<ReturnType<typeof useModels>['models']>) => void;
  onMoved: (nudge: RouteNudge) => void;
}) {
  const [busy, setBusy] = useState<'move' | 'later' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const from = AGENT_NAMES[nudge.agentId];
  const percent = Math.min(100, Math.floor(nudge.usedPercent));

  const answer = async (accept: boolean) => {
    setBusy(accept ? 'move' : 'later');
    setError(null);
    try {
      const state = await call('models.move', { agentId: nudge.agentId, accept });
      if (accept) onMoved(nudge);
      onAnswered(state);
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(null);
    }
  };

  return (
    <li className="flex min-w-0 items-start gap-2.5 rounded-sm px-2 py-1.5" aria-label={`${from} is at ${percent}% of its ${nudge.windowLabel}`}>
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        <StatusDot tone="waiting" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 text-body text-fg [overflow-wrap:anywhere]">
          {from} is at {percent}% of its {nudge.windowLabel}.
        </p>
        <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
          {nudge.to ? `Move movable work to ${AGENT_NAMES[nudge.to]} until it resets?` : 'No other signed-in agent can take its movable work now, so it stays.'}
        </p>
        {error && <p className="mt-1 text-caption text-fg [overflow-wrap:anywhere]">Couldn’t answer: {error}</p>}
        <div className="mt-2 flex items-center gap-1.5">
          {nudge.to && (
            <LoadingButton size="sm" loading={busy === 'move'} disabled={busy === 'later'} onClick={() => void answer(true)}>
              Move
            </LoadingButton>
          )}
          <LoadingButton variant="ghost" size="sm" loading={busy === 'later'} disabled={busy === 'move'} onClick={() => void answer(false)}>
            Not now
          </LoadingButton>
        </div>
      </div>
      <span className="shrink-0 pt-0.5 text-caption whitespace-nowrap text-fg-tertiary tabular-nums">{formatAgo(Math.min(nudge.since, now), now).replace(/^on /, '')}</span>
    </li>
  );
}

/** True while `on`, and for `ms` after it turns off, so a closing layer can finish its exit. */
function useLinger(on: boolean, ms: number): boolean {
  const [shown, setShown] = useState(on);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (on) setShown(true);
    else timer.current = setTimeout(() => setShown(false), ms);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [on, ms]);
  return on || shown;
}
