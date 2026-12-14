import { useLayoutEffect, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AttentionButton } from '@/attention/attention-button';
import { AgentActivity } from '@/components/agent-activity';
import { OrchestratorStatus } from '@/components/orchestrator-status';
import { platform } from '@/lib/api';
import { openAppPage } from '@/lib/navigate';
import { useOpenDashboard } from '@/lib/rail';
import { useAsk } from '@/settings/ask';
import { cn, StatusDot, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';

// On Windows and Linux the OS draws the window controls over the right end of the bar. The Window Controls Overlay
// env() values give the free area; without an overlay (macOS) they fall back to the full width, so nothing is reserved.
const clearWindowControls: CSSProperties = {
  paddingRight: 'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 8px)',
};

/**
 * A Created dashboard's bar is this one (DESIGN.md "Dashboards"): the dashboard page puts its request box in the middle
 * and its buttons before the app's own, through `TopBarPortal`. One bar per window, so the slots live here.
 */
type Slot = 'middle' | 'actions';
const slots: Record<Slot, HTMLElement | null> = { middle: null, actions: null };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const slotRef = (slot: Slot) => (element: HTMLElement | null) => {
  if (slots[slot] === element) return;
  slots[slot] = element;
  for (const listener of listeners) listener();
};
const middleRef = slotRef('middle');
const actionsRef = slotRef('actions');

/** Renders `children` in the top bar: `middle` for the request box, `actions` for buttons before the app's own. */
export function TopBarPortal({ slot, children }: { slot: Slot; children: ReactNode }) {
  const element = useSyncExternalStore(subscribe, () => slots[slot]);
  return element ? createPortal(children, element) : null;
}

/**
 * The integrated top bar over the work area: page title on the left; on the right, "Never asks" while Halfdesk asks
 * before nothing (M9), the orchestrator when it's in trouble, what waits for you, and the Agents button.
 * While a dashboard is open it's that dashboard's bar too: its request box in the middle, its buttons before the app's.
 */
export function TopBar({
  title,
  leading,
  windowEdge = false,
}: {
  title: ReactNode;
  /** Before the title: the sidebar toggle while a dashboard is open. */
  leading?: ReactNode;
  /** M6e: the bar starts at the window's left edge (Full window, a suite's own window): on macOS it clears the traffic lights. */
  windowEdge?: boolean;
}) {
  const centered = useOpenDashboard() !== null;
  const bar = useCenteredBar(centered);
  return (
    <header
      ref={bar.header}
      className={cn(
        // `group/bar`: while `data-compact` is set, the dashboard's buttons drop their labels (see useCenteredBar).
        'group/bar drag h-11 min-w-0 items-center',
        centered ? 'grid gap-3' : 'flex justify-between gap-4',
        windowEdge && platform === 'darwin' ? 'pl-20' : 'pl-6',
      )}
      style={{ ...clearWindowControls, gridTemplateColumns: centered ? BAR_COLUMNS : undefined }}
    >
      {/* Centred, it's clipped at its right edge only (the toggles sit in its left padding), so in a bar too narrow for it nothing spills onto the box or the buttons. */}
      <div ref={bar.left} className={cn('flex max-w-full min-w-0 items-center gap-3 justify-self-start', centered && '[clip-path:inset(-8px_0_-8px_-24px)]')}>
        {leading}
        {typeof title === 'string' ? <h1 className="truncate text-body font-medium text-fg">{title}</h1> : title}
      </div>
      {/* Clipped (keeping room for a focus ring) so a squeezed box never spills over the title or buttons; a size container, so the box can leave when there's no room for it at all. */}
      <div ref={middleRef} className={centered ? 'no-drag @container flex min-w-0 overflow-clip [overflow-clip-margin:4px]' : 'hidden'} />
      {/* At its natural width, so a count or label that grows is measured rather than squeezed. */}
      <div ref={bar.right} className="flex w-max shrink-0 items-center gap-4 justify-self-end">
        <div ref={actionsRef} className="no-drag flex items-center gap-0.5 empty:hidden" />
        {/* First of the app's own: it comes and goes without moving what waits or Agents. */}
        <FullAuto />
        {/* Shown only when it isn't simply running, and before what waits and Agents, so they never move when it comes and goes. */}
        <OrchestratorStatus />
        <AttentionButton />
        {/* At the right end: the Agents panel slides in under it. */}
        <AgentActivity />
      </div>
    </header>
  );
}

/**
 * M9: the app asks before nothing ("How much should it check with you?" is Never). A quiet badge with the waiting dot,
 * since nothing will wait for you; it opens Settings, where the level is changed.
 */
function FullAuto() {
  const { ask } = useAsk();
  if (ask?.level !== 'nothing') return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => openAppPage('settings')}
          className="pressable no-drag inline-flex h-6 items-center gap-1.5 rounded-xs bg-bg-muted px-2 text-caption text-fg-secondary transition-[opacity,background-color] duration-180 ease-out hover:bg-bg-emphasis hover:text-fg starting:opacity-0 motion-reduce:duration-120"
        >
          <StatusDot tone="waiting" />
          Never asks
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-[280px]">Halfdesk never checks with you, paying and deleting included. Change it in Settings.</TooltipContent>
    </Tooltip>
  );
}

/** How much of a long title marked `data-bar-shrink` (a suite's name) the bar keeps before it truncates. */
const SHRINK_ROOM = 120;
/** Under this, the request box is barely a field: the name then truncates further, down to NAME_FLOOR. */
const USABLE_BOX = 160;
const NAME_FLOOR = 64;
/** The narrowest request box the dashboard's buttons keep their labels for; below it they're icons. */
const LABELLED_BOX = 260;
/** What a label adds to its button besides its text: the icon gap, and the padding a square icon button doesn't have. */
const LABEL_EXTRA = 10;

/**
 * The centred bar's columns, in the header's content box (the window controls are outside it). Both sides reserve the
 * right-hand buttons' width (--bar-right), so the request box sits in the middle of the bar, up to 560px, and shrinks
 * as the window narrows. Below a 240px box the left side gives way instead, down to the title's width (--bar-left), so
 * the box moves left rather than vanish; then the box gives way. A long name truncates on the way (useCenteredBar). It
 * never covers the title or the buttons.
 */
const BAR_COLUMNS =
  'minmax(max(min(var(--bar-left, 0px), 100% - var(--bar-right, 0px) - 24px), min(var(--bar-right, 0px), 100% - var(--bar-right, 0px) - 264px)), 1fr) minmax(0, 560px) minmax(var(--bar-right, 0px), 1fr)';

/** The request box's width for a content width, a left reservation and a right one, as BAR_COLUMNS lays it out. */
function boxWidth(width: number, left: number, right: number): number {
  const start = Math.max(Math.min(left, width - right - 24), Math.min(right, width - right - 264));
  return Math.min(560, width - start - right - 24);
}

/**
 * While the bar is centred, keeps --bar-left and --bar-right at the title's and the buttons' widths, and sets
 * `data-compact` when the dashboard's labelled buttons would leave the request box under LABELLED_BOX. The labels'
 * width is known from the last labelled layout, so the choice doesn't depend on the current one and never flickers.
 */
function useCenteredBar(centered: boolean) {
  const header = useRef<HTMLElement>(null);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const labelRoom = useRef(0);
  useLayoutEffect(() => {
    const [bar, start, end] = [header.current, left.current, right.current];
    if (!centered || !bar || !start || !end) return;
    const measure = () => {
      // A name that truncates holds at most SHRINK_ROOM of the left side, so it gives way before the box goes under
      // 240px, and at most NAME_FLOOR once the box would be under USABLE_BOX.
      // Fractional widths, rounded up with a pixel to spare: when the box takes all the free space, the left column is
      // exactly this wide, and a rounded-down reservation cut "SEO Studio" to "SEO Stu…" by a fraction of a pixel.
      const name = start.querySelector<HTMLElement>('[data-bar-shrink]');
      const width = (element: HTMLElement) => element.getBoundingClientRect().width;
      const rest = name ? width(start) - width(name) : width(start);
      const room = (most: number) => Math.ceil(rest + (name ? Math.min(name.scrollWidth + 1, most) : 0)) + 1;
      const labels = [...end.querySelectorAll<HTMLElement>('[data-bar-label]')];
      const compact = bar.hasAttribute('data-compact');
      if (!compact) labelRoom.current = labels.reduce((sum, label) => sum + label.offsetWidth + LABEL_EXTRA, 0);
      const labelled = Math.ceil(width(end)) + (compact ? labelRoom.current : 0);
      const style = getComputedStyle(bar);
      const content = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const next = labels.length > 0 && boxWidth(content, room(SHRINK_ROOM), labelled) < LABELLED_BOX;
      // The width the buttons will have once the labels follow `next`, so the columns are right in this frame.
      const buttons = next ? labelled - labelRoom.current : labelled;
      const reserved = boxWidth(content, room(SHRINK_ROOM), buttons) < USABLE_BOX ? room(NAME_FLOOR) : room(SHRINK_ROOM);
      bar.toggleAttribute('data-compact', next);
      bar.style.setProperty('--bar-left', `${reserved}px`);
      bar.style.setProperty('--bar-right', `${buttons}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    observer.observe(start);
    observer.observe(end);
    // A title part that arrives or changes later (Continue setup once setup loads, Rebuilding, the name or the mode's
    // text) overflows the capped left side without resizing it, so it measures again too, as does a font that finishes
    // loading after the first measure.
    const mutations = new MutationObserver(measure);
    mutations.observe(start, { childList: true, subtree: true, characterData: true });
    const fonts = document.fonts;
    fonts.addEventListener('loadingdone', measure);
    void fonts.ready.then(measure);
    return () => {
      observer.disconnect();
      mutations.disconnect();
      fonts.removeEventListener('loadingdone', measure);
      bar.removeAttribute('data-compact');
    };
  }, [centered]);
  return { header, left, right };
}
