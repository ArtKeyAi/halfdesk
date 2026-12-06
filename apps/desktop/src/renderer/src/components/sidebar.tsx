import { BookOpenText, CalendarClock, Layers, ListChecks, MessageSquare, Plus, Settings, SquareTerminal, Store, Workflow, X, type LucideIcon } from 'lucide-react';
import { HalfdeskMark } from '@/components/halfdesk-mark';
import { UpdateNotice } from '@/components/update-notice';
import type { ReactElement } from 'react';
import { platform } from '@/lib/api';
import { cn, Kbd, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';

export type Page = 'suites' | 'schedules' | 'chat' | 'agents' | 'environment' | 'context' | 'market' | 'settings' | 'welcome';

/**
 * The main pages, in order: Ctrl+1 to Ctrl+7 (⌘ on macOS). Context (M6c) and the Marketplace (M8) come last, so the
 * earlier shortcuts keep their keys.
 */
export const pages: Array<{ id: Page; label: string; icon: LucideIcon }> = [
  { id: 'suites', label: 'AI Suites', icon: Workflow },
  { id: 'schedules', label: 'Schedules', icon: CalendarClock },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'agents', label: 'Agents', icon: SquareTerminal },
  { id: 'environment', label: 'Environment', icon: Layers },
  { id: 'context', label: 'Context', icon: BookOpenText },
  { id: 'market', label: 'Marketplace', icon: Store },
];

/** The app's own settings sit at the bottom of the sidebar, apart from the pages: Ctrl+, (⌘, on macOS). */
export const settingsPage = { id: 'settings' as const, label: 'Settings', icon: Settings };

/** The Welcome page, above Settings while setup isn't finished. No Ctrl+number, so Ctrl+1–6 keep their pages. */
export const welcomePage = { id: 'welcome' as const, label: 'Getting started', icon: ListChecks };

export const shortcutKey = platform === 'darwin' ? '⌘' : 'Ctrl+';

/** The sidebar's two widths: the full list, and the rail it narrows to while a suite's dashboard is open. */
export const SIDEBAR_WIDTH = 240;
export const RAIL_WIDTH = 88;

/**
 * The sidebar. Its top row is part of the integrated top bar, so it drags the window too. While a dashboard is open it
 * shows as a rail (`rail`): each page as its icon over a short label, with Import on top (secondary: the dashboard keeps the screen's one primary). Both layers stay mounted and
 * cross-fade, so switching never re-renders the list; the hidden one is inert. The column's width changes once, in
 * App, and the work area slides over the fading layer.
 */
export function Sidebar({
  page,
  onNavigate,
  rail,
  hidden = false,
  instant,
  onImport,
  welcome,
  onHideWelcome,
}: {
  page: Page;
  onNavigate: (page: Page) => void;
  rail: boolean;
  /** M6e: Full window. Both layers fade out under the work area, which slides over the column it gave up. */
  hidden?: boolean;
  /** Switched from the keyboard: no fade. */
  instant: boolean;
  onImport: (fromKeyboard: boolean) => void;
  /** Getting started shows in the full list (not the rail): while setup isn't finished and not hidden, or while open. */
  welcome: boolean;
  onHideWelcome: () => void;
}) {
  const layer = cn(
    'absolute inset-y-0 left-0 flex flex-col',
    !instant && 'transition-opacity duration-180 ease-out motion-reduce:duration-120',
  );
  return (
    <aside className="relative row-span-2 min-h-0">
      <div className={cn(layer, rail || hidden ? 'pointer-events-none opacity-0' : 'opacity-100')} style={{ width: SIDEBAR_WIDTH }} inert={rail || hidden}>
        {/* On macOS the traffic lights sit at the left of this row. */}
        <div className={cn('drag flex h-11 shrink-0 items-center pr-4', platform === 'darwin' ? 'pl-20' : 'pl-4')}>
          <span className="flex items-center gap-2 text-body font-semibold tracking-[-0.01em] text-fg">
            <HalfdeskMark className="size-4 shrink-0" />
            Halfdesk
          </span>
        </div>
        <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col gap-0.5 px-2 pt-2 pb-2">
          {pages.map(({ id, label, icon }, index) => (
            <NavItem key={id} label={label} icon={icon} current={id === page} shortcut={`${shortcutKey}${index + 1}`} onClick={() => onNavigate(id)} />
          ))}
          <div className="mt-auto flex flex-col gap-0.5">
            {welcome && (
              <div className="group/welcome relative transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120">
                <NavItem label={welcomePage.label} icon={welcomePage.icon} current={page === 'welcome'} onClick={() => onNavigate('welcome')} />
                {page !== 'welcome' && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label="Hide Getting started"
                        onClick={onHideWelcome}
                        className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-xs text-fg-tertiary opacity-0 transition-opacity duration-120 ease-out group-hover/welcome:opacity-100 hover:bg-bg-emphasis hover:text-fg focus-visible:opacity-100"
                      >
                        <X className="size-3.5" strokeWidth={1.75} aria-hidden />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="right">Hide from the sidebar. Settings → Help still opens it.</TooltipContent>
                  </Tooltip>
                )}
              </div>
            )}
            <UpdateNotice rail={false} />
            <NavItem
              label={settingsPage.label}
              icon={settingsPage.icon}
              current={page === 'settings'}
              shortcut={`${shortcutKey},`}
              onClick={() => onNavigate('settings')}
            />
          </div>
        </nav>
      </div>

      <div className={cn(layer, rail && !hidden ? 'opacity-100' : 'pointer-events-none opacity-0')} style={{ width: RAIL_WIDTH }} inert={!rail || hidden}>
        {/* The window's drag row; on macOS the traffic lights sit in it. */}
        <div className="drag h-11 shrink-0" />
        <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col items-stretch gap-0.5 px-1 pt-1 pb-2">
          <RailTip label="Import an AI Suite">
            <button
              type="button"
              aria-label="Import an AI Suite"
              onClick={(event) => onImport(event.detail === 0)}
              className="mx-auto mb-2 flex size-9 items-center justify-center rounded-md border border-border-strong bg-bg text-fg transition-colors duration-150 ease-out hover:bg-bg-muted"
            >
              <Plus className="size-4" strokeWidth={2} aria-hidden />
            </button>
          </RailTip>
          {pages.map(({ id, label, icon }, index) => (
            <RailItem key={id} label={label} icon={icon} current={id === page} shortcut={`${shortcutKey}${index + 1}`} onClick={() => onNavigate(id)} />
          ))}
          <div className="mt-auto">
            <UpdateNotice rail />
            <RailItem
              label={settingsPage.label}
              icon={settingsPage.icon}
              current={page === 'settings'}
              shortcut={`${shortcutKey},`}
              onClick={() => onNavigate('settings')}
            />
          </div>
        </nav>
      </div>
    </aside>
  );
}

function NavItem({ label, icon: Icon, current, shortcut, onClick }: { label: string; icon: LucideIcon; current: boolean; shortcut?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      title={shortcut ? `${label} (${shortcut})` : undefined}
      onClick={onClick}
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-sm px-2 text-body font-medium transition-colors duration-150 ease-out',
        current ? 'bg-bg-emphasis text-fg' : 'text-fg-secondary hover:bg-bg-muted hover:text-fg',
      )}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      {label}
    </button>
  );
}

/** A rail entry: the icon over a short label, the page's name and shortcut in a tooltip on the right. */
function RailItem({ label, icon: Icon, current, shortcut, onClick }: { label: string; icon: LucideIcon; current: boolean; shortcut: string; onClick: () => void }) {
  return (
    <RailTip label={label} shortcut={shortcut}>
      <button
        type="button"
        aria-current={current ? 'page' : undefined}
        aria-label={label}
        onClick={onClick}
        className={cn(
          'flex w-full flex-col items-center gap-1 rounded-sm px-0.5 pt-2 pb-1.5 transition-colors duration-150 ease-out',
          current ? 'bg-bg-emphasis text-fg' : 'text-fg-secondary hover:bg-bg-muted hover:text-fg',
        )}
      >
        <Icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden />
        <span className="w-full truncate text-center text-caption font-medium">{label}</span>
      </button>
    </RailTip>
  );
}

function RailTip({ label, shortcut, children }: { label: string; shortcut?: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" className="flex items-center gap-2">
        {label} {shortcut && <Kbd variant="inverse">{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
