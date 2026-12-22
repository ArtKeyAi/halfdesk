import { connectNames, type AttentionItem, type ConnectNeed } from '@halfdesk/types';
import { AppWindow, Check, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, cn, LoadingButton, Skeleton, StatusDot, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { useAttention } from '@/attention/use-attention';
import { BrowserConnectCard } from '@/browser/browser-card';
import { browserName, useBrowser } from '@/browser/use-browser';
import { call } from '@/lib/data';
import { MayFocusProvider, useMayFocus, usePopupFocus } from '@/lib/may-focus';
import { Connect } from '@/onboarding/connect';
import { useRequirements } from '@/onboarding/use-requirements';
import { ConnectCard } from './connect-card';
import { setConnectAside, useConnectPopupState } from './popup-state';
import { useServices } from './use-services';

/** How long "Connected · it goes on" stays before the popup leaves. */
const DONE_MS = 1600;
/** Items whose run was told to go on without the service, so the last word says so rather than "Connected". */
const wentOn = new Set<string>();
/** browser-ready: items the person answered with Done (they did what the agent asked in their browser). */
const doneAsks = new Set<string>();

/**
 * M11 just in time: a run waiting for the person to connect what it needs, as a popup at the bottom right, like the
 * schedule proposal's: the connect card for each need, at once (M12: the browser's stepper card for `browser`). It
 * doesn't block the window: Later sets it aside, and it stays in the top bar's waiting list ("Needs ElevenLabs to
 * continue", "Needs your browser to continue"), from where it opens again. Once everything is
 * connected the run goes on by itself, and the popup says so for a moment before it leaves. The OS notification for
 * the same item comes from main, while the window isn't in front.
 *
 * It comes by itself, so it never takes the keyboard from what the person is typing in (`usePopupFocus`): it's said to
 * a screen reader instead, and Tab reaches it.
 */
export function ConnectPopup() {
  const items = useAttention();
  const { later, asked } = useConnectPopupState();
  const waiting = (items ?? []).filter((item) => item.kind === 'connect' && (item.connect?.length ?? 0) > 0);
  const queue = waiting.filter((item) => !later.has(item.id));
  const current = queue.find((item) => item.id === asked) ?? queue[0] ?? null;
  const [shown, setShown] = useState<AttentionItem | null>(current);
  const [done, setDone] = useState(false);
  const card = useRef<HTMLElement>(null);
  const mayFocus = usePopupFocus(card, { open: current !== null, asked: asked !== null && asked === current?.id });

  useEffect(() => {
    if (current) {
      setShown(current);
      setDone(false);
      return;
    }
    // The shown one left the list without Later: it was connected, so say so for a moment.
    if (shown && items && !later.has(shown.id) && !items.some((item) => item.id === shown.id)) {
      setDone(true);
      const timer = setTimeout(() => {
        setDone(false);
        setShown(null);
      }, DONE_MS);
      return () => clearTimeout(timer);
    }
  }, [current?.id, items]);

  const open = current !== null || done;
  return (
    <>
      <p role="status" className="sr-only">
        {current && titleOf(current)}
      </p>
      <section
        ref={card}
        aria-label="Connect to continue"
        inert={!open || undefined}
        className={cn(
          'no-drag fixed right-4 bottom-4 z-40 flex max-h-[calc(100vh-72px)] w-[400px] max-w-[calc(100vw-32px)] flex-col rounded-md border border-border bg-bg text-fg shadow-layer select-text',
          'transition-[opacity,transform] duration-240 ease-out motion-reduce:transition-opacity motion-reduce:duration-120',
          'starting:translate-y-2 starting:opacity-0 motion-reduce:starting:translate-y-0',
          !open && 'pointer-events-none translate-y-2 opacity-0 duration-180 motion-reduce:translate-y-0',
          !shown && 'hidden',
        )}
      >
        <MayFocusProvider value={mayFocus}>
          {shown && (done ? <Connected item={shown} /> : <Waiting key={shown.id} item={shown} position={queue.findIndex((item) => item.id === shown.id)} total={queue.length} />)}
        </MayFocusProvider>
      </section>
    </>
  );
}

function Connected({ item }: { item: AttentionItem }) {
  return (
    <p role="status" className="appear flex min-w-0 items-center gap-2 p-4 text-body text-fg">
      <Check className="size-4 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
      <span className="min-w-0 truncate">
        {wentOn.has(item.id) ? `${runOf(item)} goes on without it.` : doneAsks.has(item.id) ? `Thanks. ${runOf(item)} goes on.` : `Connected. ${runOf(item)} goes on.`}
      </span>
    </p>
  );
}

/** What the run needs, in one line. */
function titleOf(item: AttentionItem): string {
  const needs = item.connect ?? [];
  if (needs.some((need) => need.ask)) return `${item.suiteName} needs you in your browser`;
  return `${item.suiteName} needs ${connectNames(needs)} to continue`;
}

const runOf = (item: AttentionItem) => /· (Run \d+)$/.exec(item.title)?.[1] ?? 'The run';

function Waiting({ item, position, total }: { item: AttentionItem; position: number; total: number }) {
  const needs = item.connect ?? [];
  const ask = needs.find((need) => need.ask)?.ask;
  if (ask) return <AskWaiting item={item} ask={ask} position={position} total={total} />;
  return <ConnectWaiting item={item} needs={needs} position={position} total={total} />;
}

/** The popup's top: the run, and what it needs in one line. */
function Head({ item, position, total }: { item: AttentionItem; position: number; total: number }) {
  return (
    <div className="flex shrink-0 items-start justify-between gap-3 px-4 pt-4">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-caption text-fg-secondary tabular-nums">
          <StatusDot tone="waiting" />
          <span className="truncate">
            {item.suiteName} · {runOf(item)}
            {total > 1 && position >= 0 ? ` · ${position + 1} of ${total}` : ''}
          </span>
        </p>
        <h2 className="mt-1.5 text-body font-medium text-fg [overflow-wrap:anywhere]">{titleOf(item)}</h2>
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="sm" className="-mt-1 -mr-1.5 h-6 w-6 shrink-0 px-0" aria-label="Later" onClick={() => setConnectAside(item.id)}>
            <X strokeWidth={1.75} aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" align="end" className="max-w-56">
          Later. The run keeps waiting, and this stays in the waiting list at the top.
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * browser-ready: the agent asks the person to do something themselves in their browser (sign in, a CAPTCHA, a code).
 * What to do and where (the suite's tab group), then Done, which lets the run go on; or Run without it.
 */
function AskWaiting({ item, ask, position, total }: { item: AttentionItem; ask: NonNullable<ConnectNeed['ask']>; position: number; total: number }) {
  const { status } = useBrowser();
  const mayFocus = useMayFocus();
  const [busy, setBusy] = useState<'done' | 'without' | null>(null);
  const answer = async (what: 'done' | 'without') => {
    if (!item.runId) return;
    setBusy(what);
    (what === 'done' ? doneAsks : wentOn).add(item.id);
    await call(what === 'done' ? 'runs.browserDone' : 'runs.withoutBrowser', { runId: item.runId }).catch(() => setBusy(null));
  };
  return (
    <div className="flex min-h-0 flex-col transition-opacity duration-180 ease-out starting:opacity-0">
      <Head item={item} position={position} total={total} />
      <div className="mt-3 flex min-w-0 items-start gap-3 px-4 pb-3">
        <AppWindow className="mt-0.5 size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <div className="min-w-0">
          <p className="text-body text-fg [overflow-wrap:anywhere]">{ask.task}</p>
          <p className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
            In {status ? browserName(status.browser) : 'your browser'}, in the “{ask.group}” tab group. Press Done when it’s done.
          </p>
        </div>
      </div>
      <div className="mt-1 flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-3">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="sm" variant="ghost" className="-ml-2 shrink-0" disabled={busy !== null} onClick={() => void answer('without')}>
              Run without it
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" align="start" className="max-w-56">
            This run does that part another way. The next run asks again when it needs your browser.
          </TooltipContent>
        </Tooltip>
        <LoadingButton size="sm" variant="primary" autoFocus={mayFocus()} loading={busy === 'done'} disabled={busy === 'without'} onClick={() => void answer('done')}>
          Done
        </LoadingButton>
      </div>
    </div>
  );
}

function ConnectWaiting({ item, needs, position, total }: { item: AttentionItem; needs: ConnectNeed[]; position: number; total: number }) {
  const services = needs.filter((need) => need.kind === 'service');
  const browser = needs.some((need) => need.kind === 'browser');
  const own = needs.filter((need) => need.kind === 'key' || need.kind === 'mcp');
  const { services: listed, put } = useServices(services.length > 0 ? item.suiteId : null);
  // Shown in the order the run named them; one already connected leaves with its own ✓.
  const cards = useMemo(() => services.map((need) => listed?.find((service) => service.id === need.name)).filter((service) => service !== undefined), [services, listed]);
  // Services an action or a script asked for, and the browser, are optional: the run can't go on without its own keys.
  const optional = own.length === 0;
  const [skipping, setSkipping] = useState(false);

  // Optional needs can be skipped: the run goes on without them. The browser for this run only; a service until it's connected.
  const goOn = async () => {
    setSkipping(true);
    wentOn.add(item.id);
    await Promise.all([
      ...services.map((need) => call('services.later', { suiteId: item.suiteId, service: need.name, later: true }).catch(() => null)),
      ...(browser && item.runId ? [call('runs.withoutBrowser', { runId: item.runId }).catch(() => null)] : []),
    ]);
  };

  return (
    <div className="flex min-h-0 flex-col transition-opacity duration-180 ease-out starting:opacity-0">
      <Head item={item} position={position} total={total} />

      <div className="mt-3 min-h-0 overflow-y-auto px-4">
        {services.length > 0 &&
          (listed === null ? (
            <div aria-hidden className="flex flex-col gap-2 pb-1">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-8 w-44" />
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-border">
              {cards.map((service, index) => (
                <div key={service.id} className="py-3 first:pt-0">
                  <ConnectCard suiteId={item.suiteId} service={service} bare primary={index === 0} autoFocus={index === 0} onSaved={put} />
                </div>
              ))}
            </div>
          ))}
        {browser && (
          <div className={cn('pb-3', services.length > 0 && 'border-t border-border pt-3')}>
            <BrowserConnectCard suiteId={item.suiteId} bare primary={services.length === 0} />
          </div>
        )}
        {own.length > 0 && <OwnNeeds suiteId={item.suiteId} suiteName={item.suiteName} needs={own} />}
      </div>

      <div className="mt-1 flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-3">
        <p className="min-w-0 text-caption text-fg-tertiary">It goes on by itself once it’s connected.</p>
        {optional && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="sm" variant="ghost" className="shrink-0" disabled={skipping} onClick={() => void goOn()}>
                {browser && services.length === 0 ? 'Run without it' : 'Go on without it'}
              </Button>
            </TooltipTrigger>
            {browser && (
              <TooltipContent side="top" align="end" className="max-w-56">
                This run does that part another way. The next run asks again when it needs your browser.
              </TooltipContent>
            )}
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/** A key or an MCP server of the suite's own (no catalog service): the Connect rows, just for these. */
function OwnNeeds({ suiteId, suiteName, needs }: { suiteId: string; suiteName: string; needs: ConnectNeed[] }) {
  const data = useRequirements(suiteId);
  const ids = new Set(needs.map((need) => need.id));
  const items = data.items?.filter((item) => ids.has(item.id)) ?? null;
  return (
    <div className="pb-3">
      <Connect suiteId={suiteId} suiteName={suiteName} data={{ ...data, items }} focus={{ id: needs[0]?.id ?? null, seq: 1, open: true }} instant />
    </div>
  );
}
