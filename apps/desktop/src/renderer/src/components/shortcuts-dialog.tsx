import { ListChecks, X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, Kbd } from '@halfdesk/ui';
import { pages, settingsPage } from '@/components/sidebar';
import { windowSuite } from '@/lib/suite-window';
import { platform } from '@/lib/api';
import { onShortcutsAsked, openAppPage } from '@/lib/navigate';
import { isTyping } from '@/lib/use-hotkey';

const mac = platform === 'darwin';
const MOD = mac ? '⌘' : 'Ctrl';
const ALT = mac ? '⌥' : 'Alt';
const SHIFT = mac ? '⇧' : 'Shift';
const ENTER = 'Enter';

/** One shortcut: what it does, and its keys (each alternative a list of keys pressed together). */
type Row = { label: string; keys: string[][] };

/**
 * Every shortcut the app answers to, where it works. Kept by hand next to the code that binds each one (`useHotkey`,
 * the pages' own keydown handlers, and the keys a dashboard passes on in dashboards/wire.ts): change both together.
 */
const groups: Array<{ title: string; rows: Row[] }> = [
  {
    title: 'Anywhere',
    rows: [
      ...pages.map((page, index) => ({ label: page.label, keys: [[MOD, String(index + 1)]] })),
      { label: settingsPage.label, keys: [[MOD, ',']] },
      { label: 'Show or hide the Agents panel', keys: [[MOD, 'J']] },
      { label: 'Close the Agents panel', keys: [['Esc']] },
      { label: 'Keyboard shortcuts', keys: [['?'], [MOD, '/']] },
    ],
  },
  {
    title: 'Getting started',
    rows: [
      { label: 'Open Agents, to choose one', keys: [['A']] },
      { label: 'Import an AI Suite', keys: [['I']] },
      { label: 'Open a suite, to run it', keys: [['R']] },
    ],
  },
  {
    title: 'AI Suites',
    rows: [
      { label: 'Import an AI Suite', keys: [['I']] },
      { label: 'Skill to a suite', keys: [['S']] },
      { label: 'Filter the list, from 6 suites', keys: [[MOD, 'F']] },
      { label: 'Export, in the export dialog', keys: [[MOD, ENTER]] },
    ],
  },
  {
    title: 'A suite',
    rows: [
      { label: 'Run it, or open Setup while something is missing', keys: [['R']] },
      { label: 'Schedule it, with the inputs filled in', keys: [['S']] },
      { label: 'Edit the suite', keys: [['P']] },
      { label: 'Write in its chat', keys: [['C']] },
      { label: 'Start a task, in the Task tab', keys: [[MOD, ENTER]] },
      { label: 'Connect what’s missing, or run, in Setup', keys: [[MOD, ENTER]] },
      { label: 'Back to AI Suites', keys: [['Esc']] },
    ],
  },
  {
    title: 'A suite’s dashboard',
    rows: [
      { label: 'Approvals', keys: [['A']] },
      { label: 'History', keys: [['H']] },
      { label: 'Chat', keys: [['C']] },
      { label: 'Describe a change', keys: [['E']] },
      { label: 'Edit the suite', keys: [['P']] },
      { label: 'Full window', keys: [['F']] },
      { label: 'Expand or collapse the sidebar', keys: [[MOD, 'B']] },
      { label: 'Close the side panel', keys: [['Esc']] },
    ],
  },
  {
    title: 'Chat',
    rows: [
      { label: 'Send', keys: [[ENTER]] },
      { label: 'New line', keys: [[SHIFT, ENTER]] },
      { label: 'Stop the agent', keys: [['Esc']] },
      { label: 'New chat, while in the chat', keys: [[MOD, 'N']] },
    ],
  },
  {
    title: 'Suite editor',
    rows: [
      { label: 'Go to a section', keys: [['1–9']] },
      { label: 'Add to the section', keys: [['N']] },
      { label: 'Save', keys: [[MOD, 'S']] },
      { label: 'Move a rule or a part', keys: [[ALT, '↑'], [ALT, '↓']] },
      { label: 'Create a subagent, from its instructions', keys: [[MOD, ENTER]] },
      { label: 'Leave a field, then back to the suite', keys: [['Esc']] },
    ],
  },
  {
    title: 'Import review',
    rows: [
      { label: 'Add it to your suites, or apply the update', keys: [[MOD, ENTER]] },
      { label: 'Back, and review it later', keys: [['Esc']] },
    ],
  },
  {
    title: 'Agents',
    rows: [
      { label: 'Check every agent and provider again', keys: [['R']] },
      { label: 'Search the model providers', keys: [[MOD, 'F']] },
      { label: 'Add a provider', keys: [['N']] },
      { label: 'Save a provider, in its form', keys: [[MOD, ENTER]] },
    ],
  },
  {
    title: 'Schedules',
    rows: [
      { label: 'New schedule, here and in a suite', keys: [['N']] },
      { label: 'Save the schedule', keys: [[MOD, ENTER]] },
    ],
  },
  {
    title: 'Environment',
    rows: [
      { label: 'Add a key, in Keys', keys: [['N']] },
      { label: 'Save, in Company', keys: [[MOD, 'S']] },
      { label: 'Search the MCP Registry, in MCP servers', keys: [['N']] },
      { label: 'Check every tool, in Tools', keys: [['R']] },
    ],
  },
  {
    title: 'Context',
    rows: [
      { label: 'Add a file', keys: [['F']] },
      { label: 'Add a web page', keys: [['W']] },
      { label: 'Save the notes', keys: [[MOD, 'S']] },
    ],
  },
  {
    title: 'Marketplace',
    rows: [
      { label: 'Search', keys: [['/']] },
      { label: 'Install, on a suite’s page', keys: [['I']] },
      { label: 'Update, on an installed suite’s page', keys: [['U']] },
      { label: 'Back, or clear the search', keys: [['Esc']] },
      { label: 'Publish, in the Publish dialog', keys: [[MOD, ENTER]] },
    ],
  },
];

/** A suite's own window has no sidebar, pages or suite list: it lists only the keys that work there. */
const SUITE_WINDOW_GROUPS = new Set(['Anywhere', 'A suite', 'A suite’s dashboard', 'Chat']);
const NOT_IN_SUITE_WINDOW = new Set([...pages.map((page) => page.label), settingsPage.label, 'Back to AI Suites', 'Full window', 'Expand or collapse the sidebar']);
const shownGroups = windowSuite
  ? groups.filter((group) => SUITE_WINDOW_GROUPS.has(group.title)).map((group) => ({ ...group, rows: group.rows.filter((row) => !NOT_IN_SUITE_WINDOW.has(row.label)) }))
  : groups;

const listeners = new Set<(instant: boolean) => void>();

/** Opens the shortcuts dialog from anywhere (Settings, the Welcome page); `instant` when asked from the keyboard. */
export function openShortcuts(instant: boolean): void {
  for (const listener of listeners) listener(instant);
}

/**
 * The keyboard shortcuts, grouped by where they work, for the platform's keys. `?` opens it while no field has focus,
 * and Ctrl+/ (⌘/) opens or closes it from anywhere; App and a suite's own window mount it once.
 */
export function ShortcutsDialog() {
  const [state, setState] = useState({ open: false, instant: false });
  const open = useRef(false);
  open.current = state.open;
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const show = (instant: boolean) => setState({ open: true, instant });
    listeners.add(show);
    const offAsked = onShortcutsAsked(() => show(false));
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || event.altKey) return;
      const mod = event.ctrlKey || event.metaKey;
      // Another dialog or a menu keeps the keyboard; this one closes again with the same keys.
      const layer = document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]');
      if (mod && event.key === '/') {
        if (layer && !open.current) return;
        event.preventDefault();
        setState({ open: !open.current, instant: true });
      } else if (!mod && event.key === '?' && !isTyping(event.target) && !layer) {
        event.preventDefault();
        show(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      listeners.delete(show);
      offAsked();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <Dialog open={state.open} onOpenChange={(next) => setState((current) => ({ ...current, open: next }))}>
      <DialogContent
        instant={state.instant}
        className="max-w-[760px]"
        onEscapeKeyDown={() => setState((current) => ({ ...current, instant: true }))}
        onPointerDownOutside={() => setState((current) => ({ ...current, instant: false }))}
        // Focus goes to the list, so the arrow keys and Page Down scroll it.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          body.current?.focus();
        }}
      >
        <div className="flex items-start gap-3 border-b border-border px-6 pt-5 pb-4">
          <div className="min-w-0 flex-1">
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription className="mt-0.5 text-caption text-fg-tertiary">
              Keys without {MOD} work while no field has focus.
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button variant="ghost" size="sm" className="-mr-2 w-7 shrink-0 px-0" aria-label="Close">
              <X strokeWidth={1.75} />
            </Button>
          </DialogClose>
        </div>
        <div ref={body} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6 outline-none">
          <div className="columns-2 gap-10">
            {shownGroups.map((group) => (
              <section key={group.title} aria-label={group.title} className="mb-5 break-inside-avoid">
                <h3 className="text-label text-fg">{group.title}</h3>
                <dl className="mt-1.5">
                  {group.rows.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-4 border-t border-border py-1.5 first:border-t-0">
                      <dt className="min-w-0 text-body text-fg-secondary">{row.label}</dt>
                      <dd className="flex shrink-0 items-center gap-1 text-caption text-fg-tertiary">
                        {row.keys.map((keys, index) => (
                          <Fragment key={keys.join(' ')}>
                            {index > 0 && <span className="px-0.5">or</span>}
                            {keys.map((key) => (
                              <Kbd key={key}>{key}</Kbd>
                            ))}
                          </Fragment>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-border px-6 py-3">
          <p className="min-w-0 text-caption text-fg-tertiary">New here? Getting started has the steps to a first run and the app’s words.</p>
          <Button
            size="sm"
            className="shrink-0"
            onClick={() => {
              setState((current) => ({ ...current, open: false }));
              openAppPage('welcome');
            }}
          >
            <ListChecks strokeWidth={1.75} aria-hidden />
            Getting started
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
