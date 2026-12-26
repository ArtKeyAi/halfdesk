import { AGENT_PROGRAMS, ToolId, type AgentServerMatch, type KeyInfo, type McpFind, type McpServer, type RequirementFix, type RequirementItem } from '@halfdesk/types';
import { Check, ChevronDown, CircleCheck, Info, Play } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Kbd,
  LoadingButton,
  Notice,
  Skeleton,
  Spinner,
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@halfdesk/ui';
import { BrowserSetup } from '@/browser/browser-setup';
import { ManualServerDialog } from '@/environment/manual-server-dialog';
import { RegistryDialog } from '@/environment/registry-dialog';
import { platform } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';
import { KeychainNotice } from '@/environment/keychain-notice';
import { useMayFocus } from '@/lib/may-focus';
import { useHotkey } from '@/lib/use-hotkey';
import { SetupForm } from '@/suites/setup-form';
import { KeyLink } from '@/suites/setup-keys';
import { initialData, keyNameFor, toValues, type SetupData } from '@/suites/setup-schema';
import { AgentServers, type AgentImport } from './agent-servers';
import { ConnectConfirm, planConnect, plannedRows, stepFor, summaryLine, type ConnectPlan } from './connect-all';
import {
  agentLabel,
  agentOf,
  canSkip,
  isMissing,
  isOpen,
  kindLabels,
  missingLine,
  orderRows,
  sections,
  sentence,
  sourceLabel,
  stateLine,
  type Section,
} from './describe';
import { ImportBanner, type OfferKind } from './import-banner';
import { FindPanel, type FindBusy, type KeysMode } from './find';
import { settled, startFind, updateFind, useFinds } from './finds';
import type { RequirementsState } from './use-requirements';

const RUN_KEY = platform === 'darwin' ? '⌘ Enter' : 'Ctrl Enter';
/** First show: each row settles 30ms after the one above, and the eighth onwards together, so it's done in 450ms. */
const STAGGER_MS = 30;
const STAGGER_ROWS = 8;
/** A sign-in that's still waiting after this long gets a hint: the browser may have opened behind the window. */
const SIGN_IN_HINT_MS = 45_000;

type Editor = 'fill' | 'key' | 'token' | 'source' | 'agents' | 'browser';
type SignIn = { item: RequirementItem; serverId: string };

/** A run of Connect everything: Stop sets `stopped` and settles `stopping`, so a step that waits gives up at once. */
interface RunToken {
  stopped: boolean;
  stopping: Promise<null>;
  stop: () => void;
}

function newRun(): RunToken {
  let settle: () => void = () => {};
  const stopping = new Promise<null>((resolve) => {
    settle = () => resolve(null);
  });
  const token: RunToken = {
    stopped: false,
    stopping,
    stop: () => {
      token.stopped = true;
      settle();
    },
  };
  return token;
}

/**
 * Connect (import gaps, decision 4; Connect round 2): what a suite needs before a run, as one calm checklist.
 * What stops a run comes first ("Needed to run"), then what's optional, then what's done; within each, the plan's order
 * (MCP servers, keys, setup, tools, files), with each row's kind in its caption. A row keeps its place while the
 * checklist is open (see `orderRows`), so one that's met shows its check where it is.
 *
 * Each row has one state, one action from its first fix (the others under its menu) and a quiet "Run without it"; a
 * skipped row says so with Undo. When Halfdesk, the source project or the agents' own config already has some of it,
 * a banner offers to import it first. A row changes only from the orchestrator's answer, in place.
 *
 * Round 2 adds "Look in Claude Code" (the agents' MCP config, names first), "Find it for me" (an agent search and its
 * proposal card), sign-in first for remote servers, and Connect everything: one confirm, then every step in order with
 * each row's progress in place and a summary at the end.
 *
 * The parent gives it its width: the Setup tab's 360px, the dashboard's setup column, or the full review page. Rows
 * put their action under the text when narrow and beside it when wide. ↑/↓ move between rows, Enter runs a row's
 * action, and Ctrl+Enter runs the suite once nothing required is missing (when `onRun` is given), or opens
 * Connect everything before that.
 */
export function Connect({
  suiteId,
  suiteName,
  data,
  focus,
  reason,
  instant = false,
  onRun,
  runBusy = false,
}: {
  suiteId: string;
  suiteName: string;
  data: RequirementsState;
  /**
   * A row to focus, with a sequence number so the same row can be asked for twice; null id means the first missing row.
   * `open`: a key a run failed for. Its field opens at once, focused, and the row stays marked until the next click.
   */
  focus?: { id: string | null; seq: number; open?: boolean } | null;
  /** Why it opened, shown above the checklist ("The run didn't start…", "SEO Studio needs your Ahrefs API key…"). */
  reason?: string | null;
  /** Opened from the keyboard: no first-show stagger. */
  instant?: boolean;
  /** Starts a run; when absent, the host draws its own Run. */
  onRun?: (fromKeyboard: boolean) => void;
  runBusy?: boolean;
}) {
  const { items, error, ready } = data;
  const mayFocus = useMayFocus();
  // An editor opened from the keyboard appears at once (DESIGN.md: keyboard actions don't animate).
  // `again`: "Import again" on a met row, whose confirm stays open when the rows are read again.
  const [expanded, setExpanded] = useState<{ id: string; editor: Editor; instant?: boolean; again?: boolean } | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [rowNotes, setRowNotes] = useState<Record<string, string>>({});
  const [signing, setSigning] = useState<Record<string, { serverId: string; since: number }>>({});
  const [offerBusy, setOfferBusy] = useState<OfferKind | null>(null);
  const [confirmingSource, setConfirmingSource] = useState(false);
  const [offerNote, setOfferNote] = useState<{ text: string; failed: boolean } | null>(null);
  const [stored, setStored] = useState<KeyInfo[] | null>(null);
  const [servers, setServers] = useState<McpServer[]>([]);
  const [dialog, setDialog] = useState<{ which: 'registry' | 'manual'; need: string; instant: boolean } | null>(null);
  const [active, setActive] = useState(0);
  // Only the first show staggers: opening the Setup tab again, with the rows already read, shows them at once.
  const [stagger, setStagger] = useState(!instant && data.items === null);
  // Round 2: the agents' config, the agent search, and Connect everything.
  const finds = useFinds(suiteId);
  const [notInAgents, setNotInAgents] = useState<Set<string>>(new Set());
  // Each need's agent servers as last read: one whose servers can't fill its keys isn't Connect everything's to do.
  const [agentMatches, setAgentMatches] = useState<Map<string, AgentServerMatch[]>>(new Map());
  // The rows the agents' list was opened for, kept while it's open: a need found missing there still shows as missing.
  const [agentsOpen, setAgentsOpen] = useState<RequirementItem[] | null>(null);
  const [findBusy, setFindBusy] = useState<Record<string, FindBusy>>({});
  const [findErrors, setFindErrors] = useState<Record<string, string>>({});
  const [keysMode, setKeysMode] = useState<Record<string, { mode: Exclude<KeysMode, null>; instant: boolean }>>({});
  const [confirmAll, setConfirmAll] = useState<{ plan: ConnectPlan; instant: boolean } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [autoAccept, setAutoAccept] = useState(true);
  const [running, setRunning] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<{ text: string; needYou: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const sectionsId = useId();
  const dialogFrom = useRef<HTMLElement | null>(null);
  const run = useRef<RunToken | null>(null);
  const signWaiters = useRef(new Map<string, () => void>());
  const itemsNow = useRef(items);
  itemsNow.current = items;

  const loadKeys = () => call('keys.list', {}).then(setStored, () => setStored((current) => current ?? []));
  useEffect(() => {
    void loadKeys();
  }, []);

  // A run of Connect everything stops when Connect closes; nothing waits for a row that's gone.
  useEffect(
    () => () => {
      run.current?.stop();
      releaseAll();
    },
    [],
  );

  // The stagger runs once, on the first rows; later changes happen in place.
  const shown = items !== null;
  useEffect(() => {
    if (!shown || !stagger) return;
    const timer = setTimeout(() => setStagger(false), STAGGER_MS * STAGGER_ROWS + 240);
    return () => clearTimeout(timer);
  }, [shown, stagger]);

  // A row that's met by the server's answer stops waiting for a sign-in and closes its editor.
  useEffect(() => {
    if (!items) return;
    const met = new Set(items.filter((item) => !isOpen(item)).map((item) => item.id));
    setSigning((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([id]) => !met.has(id)));
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
    for (const id of met) release(id);
    // The browser's stepper stays open once met, so its last step (Test it) can still run.
    if (expanded && met.has(expanded.id) && expanded.editor !== 'fill' && expanded.editor !== 'key' && expanded.editor !== 'browser' && !expanded.again) setExpanded(null);
  }, [items]);

  /**
   * The row's fixes as Connect offers them now: "Look in…" drops away once that config was read without a match, and
   * "Find it for me" once its search found nothing or was turned down (the panel offers Search again).
   */
  const fixesOf = (item: RequirementItem): RequirementFix[] =>
    item.fixes.filter((fix) => {
      if (fix.action === 'importAgent') return !notInAgents.has(item.name);
      if (fix.action === 'find') return !['failed', 'discarded'].includes(finds[item.name]?.status ?? '');
      return true;
    });
  const primaryFixOf = (item: RequirementItem) => fixesOf(item).find((fix) => fix.action !== 'skip') ?? null;
  /** A search going on or a proposal waiting: the row waits for it, and Connect everything leaves it alone. */
  const waitingOnFind = (item: RequirementItem) => ['searching', 'proposed'].includes(finds[item.name]?.status ?? '') || Boolean(keysMode[item.id]);

  // The one order the keys, the focus, the stagger and the sections all read. Each row keeps the section it got when
  // first seen (per suite), so a row that's met doesn't jump away while the checklist is open (see `orderRows`).
  const placed = useRef({ suiteId, map: new Map<string, Section>() });
  const rows = useMemo(() => {
    if (placed.current.suiteId !== suiteId) placed.current = { suiteId, map: new Map() };
    return items ? orderRows(items, placed.current.map) : [];
  }, [items, suiteId]);
  const ordered = useMemo(() => rows.map((row) => row.item), [rows]);
  const skipList = data.setup?.skip ?? (items ?? []).filter((item) => item.state === 'skipped').map((item) => item.id);
  const sharedRows = (items ?? []).filter((item) => isOpen(item) && item.fixes.some((fix) => fix.action === 'useShared'));
  const sourceRows = (items ?? []).filter((item) => isOpen(item) && item.fixes.some((fix) => fix.action === 'importSource'));
  const agentRows = (items ?? []).filter((item) => isOpen(item) && fixesOf(item).some((fix) => fix.action === 'importAgent'));
  const actionable = (items ?? []).filter((item) => isOpen(item) && !waitingOnFind(item) && stepFor(item, fixesOf(item), agentMatches.get(item.name) ?? null) !== null);
  const canConnectAll = actionable.length >= 2 && !running;
  const firstMissing = ordered.find(isMissing) ?? null;
  // One primary on the screen: an open confirm, then Connect everything, then the import offers, then the first row
  // to fix, then Run.
  const primary = confirmAll
    ? 'all-confirm'
    : running
      ? null
      : confirmingSource
        ? 'source-confirm'
        : agentsOpen
          ? 'agents-import'
          : canConnectAll && !ready
            ? 'connect-all'
            : sharedRows.length > 0
              ? 'offer-halfdesk'
              : sourceRows.length > 0
                ? 'offer-source'
                : agentRows.length > 0
                  ? 'offer-agents'
                  : (firstMissing?.id ?? (ready ? 'run' : null));

  // Focus a row when asked (a refused run opens here at the first missing row).
  useEffect(() => {
    if (!focus || !items) return;
    const id = focus.id ?? firstMissing?.id ?? null;
    const index = ordered.findIndex((item) => item.id === id);
    if (index < 0) return;
    setActive(index);
    const item = ordered[index]!;
    const open = focus.open && (item.kind === 'key' || item.kind === 'browser') && item.state !== 'met';
    if (open) setExpanded({ id: item.id, editor: item.kind === 'browser' ? 'browser' : 'key', instant: true });
    let frames = 0;
    const settle = () => {
      const row = list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id!)}"]`);
      // The field renders a frame after the editor opens: wait for it, a few frames at most.
      const field = open ? row?.querySelector<HTMLElement>('[data-editor] input:not([type=hidden]), [data-editor] button') : null;
      if (open && !field && ++frames < 6) return void requestAnimationFrame(settle);
      row?.scrollIntoView({ block: focus.open ? 'center' : 'nearest' });
      if (row && focus.open) {
        row.dataset['marked'] = '';
        window.addEventListener('pointerdown', () => delete row.dataset['marked'], { once: true, capture: true });
      }
      if (mayFocus()) (field ?? row)?.focus({ preventScroll: true });
    };
    requestAnimationFrame(settle);
  }, [focus?.seq, shown]);

  // Ctrl+Enter: Run once nothing required is missing; before that, Connect everything (and Start in its confirm).
  useHotkey(
    'enter',
    () => {
      if (document.querySelector('[role="dialog"],[role="alertdialog"]') || root.current?.offsetParent === null) return;
      if (confirmAll) void runAll(confirmAll.plan);
      else if (ready && onRun) onRun(true);
      else if (canConnectAll && !ready) void prepareAll(true);
    },
    { mod: true, enabled: confirmAll !== null || (Boolean(onRun) && ready && !runBusy) || (!ready && canConnectAll) },
  );

  const mark = (map: 'busy' | 'error' | 'note', id: string, value: string | null) => {
    const set = map === 'busy' ? setBusy : map === 'error' ? setRowErrors : setRowNotes;
    set((current) => {
      const next = { ...current };
      if (value === null) delete next[id];
      else next[id] = value;
      return next;
    });
  };

  /** Runs one call for a row: the button waits, a failure stays under the row, the rows are read again either way. */
  const act = async (item: RequirementItem, action: string, work: () => Promise<void>) => {
    if (busy[item.id]) return;
    setSummary(null);
    mark('busy', item.id, action);
    mark('error', item.id, null);
    mark('note', item.id, null);
    try {
      await work();
    } catch (cause) {
      mark('error', item.id, errorMessage(cause));
    } finally {
      mark('busy', item.id, null);
    }
  };

  const openDialog = async (which: 'registry' | 'manual', need: string, fromKeyboard: boolean) => {
    const current = document.activeElement;
    dialogFrom.current = current instanceof HTMLElement && current !== document.body ? current : null;
    setDialog({ which, need, instant: fromKeyboard });
    call('mcp.list', {}).then(setServers, () => {});
  };

  const runFix = (item: RequirementItem, fix: RequirementFix, fromKeyboard: boolean) => {
    switch (fix.action) {
      case 'useShared':
        return act(item, fix.action, async () => {
          if (!fix.target) throw new Error('Nothing in Halfdesk to link.');
          await data.save(item.kind === 'mcp' ? { mcp: { [item.name]: fix.target } } : { keys: { [item.name]: fix.target } });
          if (item.kind === 'key') void loadKeys();
        });
      case 'signIn':
        return act(item, fix.action, async () => {
          if (!fix.target) throw new Error('This server has nothing to sign in to yet. Add it first.');
          // Main opens the browser (`mcp.openUrl`); the row waits for `mcp.changed` to say it's signed in.
          await call('mcp.signIn', { id: fix.target });
          setSigning((current) => ({ ...current, [item.id]: { serverId: fix.target!, since: Date.now() } }));
        });
      case 'registry':
        return openDialog('registry', item.name, fromKeyboard);
      case 'install':
        return act(item, fix.action, async () => {
          const launch =
            item.kind === 'deps'
              ? await call('suites.installDeps', { suiteId, folder: fix.target ?? item.name })
              : ToolId.safeParse(fix.target ?? item.name).success
                ? await call('tools.install', { id: ToolId.parse(fix.target ?? item.name) })
                : null;
          if (!launch) throw new Error(`Halfdesk has no installer for ${item.title}. Install it yourself, then come back: this list checks again.`);
          if (!launch.started) throw new Error(launch.error ?? 'The terminal didn’t open.');
          mark('note', item.id, `A terminal opened and runs ${launch.command}. Come back when it’s done.`);
        });
      case 'include':
        return act(item, fix.action, async () => {
          const result = await call('imports.includeFromSource', { suiteId, paths: [fix.target ?? item.name] });
          await data.settle();
          if (result.missing.length > 0) throw new Error(`Not at the source any more: ${result.missing.join(', ')}.`);
        });
      case 'importSource':
        setExpanded({ id: item.id, editor: 'source', instant: fromKeyboard, again: item.state === 'met' });
        return;
      case 'importAgent':
        setExpanded({ id: item.id, editor: 'agents', instant: fromKeyboard });
        return;
      case 'find':
        return act(item, fix.action, async () => {
          setFindErrors((current) => without(current, item.id));
          await startFind(suiteId, item.name);
        });
      case 'pasteKey':
        setExpanded({ id: item.id, editor: item.kind === 'key' ? 'key' : 'token', instant: fromKeyboard });
        return;
      case 'fill':
        setExpanded({ id: item.id, editor: 'fill', instant: fromKeyboard });
        return;
      case 'browser':
        setExpanded({ id: item.id, editor: 'browser', instant: fromKeyboard });
        return;
      case 'skip':
        return act(item, 'skip', async () => {
          await data.save({ skip: [...new Set([...skipList, item.id])] });
        });
    }
  };

  const undoSkip = (item: RequirementItem) =>
    act(item, 'undo', async () => {
      await data.save({ skip: skipList.filter((id) => id !== item.id) });
    });

  const cancelSignIn = (item: RequirementItem) =>
    act(item, 'cancel', async () => {
      const waiting = signing[item.id];
      setSigning((current) => without(current, item.id));
      // Connect everything moves on to the next sign-in.
      release(item.id);
      if (waiting) await call('mcp.signInCancel', { id: waiting.serverId });
    });

  /** Wakes whatever waits for this row's sign-in: it's met, cancelled, or the run stopped. */
  function release(id: string) {
    signWaiters.current.get(id)?.();
    signWaiters.current.delete(id);
  }
  function releaseAll() {
    for (const wake of signWaiters.current.values()) wake();
    signWaiters.current.clear();
  }

  /** Opens each sign-in in turn and waits for it: the browser answers through `mcp.changed`, or the user cancels. */
  const signInInTurn = async (queue: SignIn[], token: RunToken | null) => {
    for (const [index, { item, serverId }] of queue.entries()) {
      if (token?.stopped) break;
      // The count first, so a long title can't truncate it away.
      if (token) setRunning(`Waiting for your sign-in${queue.length > 1 ? ` (${index + 1} of ${queue.length})` : ''}: ${item.title}`);
      try {
        await call('mcp.signIn', { id: serverId });
        // Stop pressed while this one was starting: let it go rather than wait for it.
        if (token?.stopped) {
          void call('mcp.signInCancel', { id: serverId }).catch(() => {});
          break;
        }
        setSigning((current) => ({ ...current, [item.id]: { serverId, since: Date.now() } }));
        await new Promise<void>((resolve) => {
          signWaiters.current.set(item.id, resolve);
          const now = itemsNow.current?.find((each) => each.id === item.id);
          if ((now && !isOpen(now)) || token?.stopped) release(item.id);
        });
      } catch (cause) {
        mark('error', item.id, `Couldn’t start the sign-in: ${errorMessage(cause)}`);
      }
    }
  };

  /** The rows that ask for a sign-in now, among these needs (after an import or an accept linked them). */
  const signInsFor = async (needs: string[]): Promise<SignIn[]> => {
    const fresh = await call('suites.requirements', { suiteId }).catch(() => null);
    return (fresh ?? []).flatMap((row) => {
      const fix = row.fixes.find((each) => each.action === 'signIn' && each.target);
      return row.kind === 'mcp' && needs.includes(row.name) && isOpen(row) && fix ? [{ item: row, serverId: fix.target! }] : [];
    });
  };

  const importFromHalfdesk = async () => {
    if (offerBusy) return;
    setOfferBusy('halfdesk');
    setOfferNote(null);
    const before = sharedRows.length;
    try {
      await call('env.importFromHalfdesk', { suiteId });
      await data.settle();
      void loadKeys();
      setOfferNote({ text: `Linked ${before === 1 ? 'it' : 'them'} from Halfdesk. A new value on the Environment page reaches this suite too.`, failed: false });
    } catch (cause) {
      setOfferNote({ text: `Couldn’t import from Halfdesk: ${errorMessage(cause)}`, failed: true });
    } finally {
      setOfferBusy(null);
    }
  };

  const importFromSource = async (rows: RequirementItem[]) => {
    const ids = rows.map((item) => item.id);
    if (ids.length === 0) return;
    const result = await call('env.importFromSource', { suiteId, items: ids });
    await data.settle();
    void loadKeys();
    return result;
  };

  const confirmSource = async () => {
    if (offerBusy) return;
    setOfferBusy('source');
    setOfferNote(null);
    try {
      const result = await importFromSource(sourceRows);
      setConfirmingSource(false);
      if (result) setOfferNote(sourceNote(result.imported, result.missing));
    } catch (cause) {
      setOfferNote({ text: `Couldn’t import from the project: ${errorMessage(cause)}`, failed: true });
    } finally {
      setOfferBusy(null);
    }
  };

  /** Needs whose config was read without a match stop offering "Look in…". */
  const agentsRead = (looked: RequirementItem[], matches: AgentServerMatch[]) => {
    const absent = looked.filter((item) => !matches.some((match) => match.need === item.name)).map((item) => item.name);
    if (absent.length > 0) setNotInAgents((current) => new Set([...current, ...absent]));
    setAgentMatches((current) => new Map([...current, ...looked.map((item) => [item.name, matches.filter((match) => match.need === item.name)] as const)]));
  };

  /** After "Import N": the rows read again, a note says what came in, and servers that sign in open one at a time. */
  const agentsImported = async ({ imported, missing, chosen }: AgentImport): Promise<string> => {
    await data.settle();
    void loadKeys();
    const from = sentence([...new Set(chosen.map((match) => AGENT_PROGRAMS[match.agent]))]);
    const keys = chosen.some((match) => match.slots.length > 0 && !match.signIn);
    const text = `Imported ${sentence(chosen.filter((match) => !missing.includes(match.name)).map((match) => match.name)) || 'nothing'} from ${from}.${keys ? ' Its values are in your keychain.' : ''}${missing.length > 0 ? ` Not there any more: ${missing.join(', ')}.` : ''}`;
    void imported;
    const signIns = chosen.filter((match) => match.signIn).map((match) => match.need);
    if (signIns.length > 0) void signInInTurn(await signInsFor(signIns), null);
    return text;
  };

  // ---- Find it for me ----

  const onFind = async (item: RequirementItem, kind: Exclude<FindBusy, null>, work: () => Promise<void>) => {
    if (findBusy[item.id]) return;
    setFindBusy((current) => ({ ...current, [item.id]: kind }));
    setFindErrors((current) => without(current, item.id));
    try {
      await work();
    } catch (cause) {
      setFindErrors((current) => ({ ...current, [item.id]: errorMessage(cause) }));
    } finally {
      setFindBusy((current) => without(current, item.id));
    }
  };

  /** Add: the proposal joins Halfdesk and is linked. One that offers sign-in goes straight into it; else its keys. */
  const acceptFind = (item: RequirementItem, find: McpFind) =>
    onFind(item, find.proposal?.signIn ? 'signIn' : 'add', async () => {
      const { server } = await call('mcp.findAccept', { findId: find.id });
      updateFind(find, { status: 'accepted' });
      if (find.proposal?.signIn) {
        try {
          await call('mcp.signIn', { id: server.id });
          setSigning((current) => ({ ...current, [item.id]: { serverId: server.id, since: Date.now() } }));
        } catch (cause) {
          mark('error', item.id, `Added ${find.proposal.title ?? find.proposal.name}, but the sign-in didn’t start: ${errorMessage(cause)}`);
        }
      } else if (find.proposal && find.proposal.slots.length > 0) {
        setKeysMode((current) => ({ ...current, [item.id]: { mode: 'keys', instant: false } }));
      }
      // Not awaited: the key fields are usable at once, and the rows catch up on their own.
      void data.settle();
    });

  const discardFind = (item: RequirementItem, find: McpFind) =>
    onFind(item, 'discard', async () => {
      await call('mcp.findDiscard', { findId: find.id });
      updateFind(find, { status: 'discarded' });
      setKeysMode((current) => without(current, item.id));
    });

  const searchAgain = (item: RequirementItem) =>
    onFind(item, 'again', async () => {
      setKeysMode((current) => without(current, item.id));
      await startFind(suiteId, item.name);
    });

  /**
   * The key fields under a proposal. After Add they fill the slots of the server just added. For "Use an API key
   * instead" the server is added here with its key bindings and no sign-in: `mcp.findAccept` would add it as `oauth`.
   */
  const saveFoundKeys = (item: RequirementItem, find: McpFind, values: Record<string, string>) =>
    onFind(item, 'keys', async () => {
      const proposal = find.proposal!;
      const label = `${proposal.title ?? proposal.name} MCP server`;
      for (const [name, value] of Object.entries(values)) await call('keys.set', { name, value, label });
      if (keysMode[item.id]?.mode === 'instead') {
        const server = await call('mcp.add', { name: proposal.name, title: proposal.title, registryName: proposal.source.registryName, transport: proposal.transport, auth: 'none' });
        await data.save({ mcp: { [item.name]: server.id } });
        updateFind(find, { status: 'accepted' });
      } else {
        await data.settle();
      }
      void loadKeys();
      setKeysMode((current) => without(current, item.id));
    });

  // ---- Connect everything ----

  /**
   * The confirm names servers from the agents' config by name and file, so the click reads those names now (values
   * only on import). Always fresh: a row's own "Look in…" read only its need.
   */
  const prepareAll = async (fromKeyboard: boolean) => {
    if (preparing || running || !items) return;
    setPreparing(true);
    setSummary(null);
    setOfferNote(null);
    let matches: AgentServerMatch[] = [];
    let agentsError: string | null = null;
    const looking = actionable.filter((item) => fixesOf(item).some((fix) => fix.action === 'importAgent'));
    if (looking.length > 0) {
      try {
        const found = await call('env.agentServers', { suiteId, agent: agentOf(looking.flatMap((item) => item.fixes)) ?? undefined });
        matches = found.filter((match) => looking.some((item) => item.name === match.need));
        agentsRead(looking, matches);
      } catch (cause) {
        agentsError = errorMessage(cause);
      }
    }
    const plan = planConnect(actionable, fixesOf, matches, agentsError);
    // The agents' servers can't fill what was left: nothing to confirm, every row needs you.
    if (plannedRows(plan).length === 0 && !agentsError) setSummary({ text: summaryLine(0, actionable.length, false), needYou: actionable.length });
    else setConfirmAll({ plan, instant: fromKeyboard });
    setPreparing(false);
  };

  /** Runs the confirmed plan in its order. A step that fails leaves its error under its rows and the run goes on. */
  const runAll = async (plan: ConnectPlan) => {
    if (run.current) return;
    const token = newRun();
    run.current = token;
    setConfirmAll(null);
    setAgentsOpen(null);
    setConfirmingSource(false);
    const rows = plannedRows(plan);
    const ids = new Set(rows.map((item) => item.id));
    const say = (list: RequirementItem[], line: string | null) =>
      setProgress((current) => {
        const next = { ...current };
        for (const item of list) {
          if (line === null) delete next[item.id];
          else next[item.id] = line;
        }
        return next;
      });
    const failed = (list: RequirementItem[], cause: unknown) => {
      for (const item of list) mark('error', item.id, errorMessage(cause));
    };
    const project = sourceLabel(sourceRows.flatMap((item) => item.fixes)).replace(/^import from /i, '');
    for (const item of rows) {
      mark('error', item.id, null);
      mark('note', item.id, null);
    }
    say(rows, 'Waiting its turn');
    setRunning('Starting');

    try {
      if (plan.shared.length > 0 && !token.stopped) {
        setRunning('Linking from Halfdesk');
        say(plan.shared, 'Linking from Halfdesk');
        await call('env.importFromHalfdesk', { suiteId }).catch((cause: unknown) => failed(plan.shared, cause));
        say(plan.shared, null);
      }
      if (plan.source.length > 0 && !token.stopped) {
        setRunning(`Importing from ${project}`);
        say(plan.source, `Reading from ${project}`);
        try {
          const result = await call('env.importFromSource', { suiteId, items: plan.source.map((item) => item.id) });
          for (const item of plan.source) if (result.missing.includes(item.name)) mark('error', item.id, `${project} doesn’t have it. Connect it another way.`);
        } catch (cause) {
          failed(plan.source, cause);
        }
        say(plan.source, null);
      }
      if (plan.agents.length > 0 && !token.stopped) {
        const list = plan.agents.map((each) => each.item);
        setRunning('Importing from your agents’ config');
        for (const { item, match } of plan.agents) say([item], `Importing from ${AGENT_PROGRAMS[match.agent]}`);
        try {
          const result = await call('env.importFromAgents', {
            suiteId,
            items: plan.agents.map(({ match }) => ({ agent: match.agent, name: match.name, need: match.need })),
          });
          for (const { item, match } of plan.agents) if (result.missing.includes(match.name)) mark('error', item.id, `${match.name} isn’t in ${AGENT_PROGRAMS[match.agent]}’s config any more.`);
        } catch (cause) {
          failed(list, cause);
        }
        say(list, null);
      }

      const found: SignIn[] = [];
      if (plan.finds.length > 0 && !token.stopped) {
        setRunning(`Searching for ${sentence(plan.finds.map((item) => item.title))}`);
        say(plan.finds, 'Starting the search');
        await Promise.all(
          plan.finds.map(async (item) => {
            try {
              const started = await startFind(suiteId, item.name);
              // From here the row shows the search itself.
              say([item], null);
              const done = await Promise.race([settled(started), token.stopping]);
              if (!done || token.stopped || done.status !== 'proposed' || !done.proposal || !autoAccept) return;
              say([item], 'Adding what the search found');
              const { server } = await call('mcp.findAccept', { findId: done.id });
              updateFind(done, { status: 'accepted' });
              if (done.proposal.signIn) found.push({ item, serverId: server.id });
              else if (done.proposal.slots.length > 0) setKeysMode((current) => ({ ...current, [item.id]: { mode: 'keys', instant: false } }));
            } catch (cause) {
              mark('error', item.id, errorMessage(cause));
            } finally {
              say([item], null);
            }
          }),
        );
      }

      if (plan.deps.length > 0 && !token.stopped) {
        setRunning('Installing dependencies');
        for (const item of plan.deps) {
          if (token.stopped) break;
          say([item], 'Opening a terminal');
          try {
            const folder = item.fixes.find((fix) => fix.action === 'install')?.target ?? item.name;
            const launch = await call('suites.installDeps', { suiteId, folder });
            if (!launch.started) throw new Error(launch.error ?? 'The terminal didn’t open.');
            mark('note', item.id, `A terminal opened and runs ${launch.command}. Come back when it’s done.`);
          } catch (cause) {
            mark('error', item.id, errorMessage(cause));
          }
          say([item], null);
        }
      }

      if (!token.stopped) {
        // Sign-ins last, one at a time: the ones planned, and the servers the imports and the search just linked.
        await data.settle();
        const queue = new Map(found.map((each) => [each.item.id, each]));
        const fresh = await call('suites.requirements', { suiteId }).catch(() => null);
        for (const row of fresh ?? []) {
          const fix = row.fixes.find((each) => each.action === 'signIn' && each.target);
          if (ids.has(row.id) && isOpen(row) && fix && !queue.has(row.id)) queue.set(row.id, { item: row, serverId: fix.target! });
        }
        if (queue.size > 0) await signInInTurn([...queue.values()], token);
      }
    } finally {
      setProgress({});
      const final = await call('suites.requirements', { suiteId }).catch(() => null);
      await data.settle();
      void loadKeys();
      if (run.current === token) {
        const connected = final ? final.filter((row) => ids.has(row.id) && !isOpen(row)).length : 0;
        const needYou = final ? final.filter(isOpen).length : rows.length;
        setSummary({ text: summaryLine(connected, needYou, token.stopped), needYou });
        setRunning(null);
        run.current = null;
      }
    }
  };

  /** Stop: no new step starts, the sign-in that's waiting is cancelled, and the summary says where it got to. */
  const stopAll = () => {
    run.current?.stop();
    for (const [id, waiting] of Object.entries(signing)) {
      void call('mcp.signInCancel', { id: waiting.serverId }).catch(() => {});
      setSigning((current) => without(current, id));
    }
    releaseAll();
  };

  const onRowKey = (event: KeyboardEvent<HTMLLIElement>, index: number) => {
    // Only the row itself: keys typed into a field inside it stay the field's.
    if (event.target !== event.currentTarget) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(0, Math.min(ordered.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      setActive(next);
      list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(ordered[next]!.id)}"]`)?.focus();
    } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
      const item = ordered[index]!;
      const fix = primaryFixOf(item);
      if (fix && isOpen(item) && !progress[item.id] && !waitingOnFind(item)) {
        event.preventDefault();
        void runFix(item, fix, true);
      }
    }
  };

  if (!items) {
    return error ? (
      <Notice tone="failed" action={<Button size="sm" onClick={data.retry}>Try again</Button>}>
        Couldn’t check what it needs: {error}
      </Notice>
    ) : (
      <div aria-busy aria-label="Checking what it needs" className="flex flex-col gap-3">
        <Skeleton className="h-4 w-56" />
        <Skeleton className="mt-4 h-3.5 w-24" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="mt-4 h-3.5 w-16" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        icon={CircleCheck}
        title="Everything this suite needs is connected"
        className="py-8"
        action={onRun && <RunButton primary onRun={onRun} busy={runBusy} withKey />}
      >
        It declares no MCP servers, keys, tools or files to set up, so a run can start straight away.
      </EmptyState>
    );
  }

  const missingText = missingLine(items);
  const showBanner = !confirmAll && !running && (sharedRows.length > 0 || sourceRows.length > 0 || agentRows.length > 0 || agentsOpen !== null);

  return (
    <div ref={root} className="@container flex min-w-0 flex-col gap-6">
      {/* Opened on one key, the reason sits in its row, above its field, where the user lands. */}
      {reason && !ready && !focus?.open && <Notice icon={Info}>{reason}</Notice>}

      <div className={cn('flex min-h-8 min-w-0 items-center justify-between gap-x-3 gap-y-2', running ? 'flex-nowrap' : 'flex-wrap')}>
        {running ? (
          <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-body text-fg">
            <Spinner className="shrink-0 text-fg-tertiary" />
            <span className="min-w-0 truncate" title={running}>
              {running}
            </span>
          </p>
        ) : summary && !confirmAll ? (
          <p role="status" className="flex min-w-0 items-center gap-2 text-body text-fg tabular-nums">
            {summary.needYou === 0 ? <Check className="size-4 shrink-0 text-status-running" strokeWidth={1.75} aria-hidden /> : <StatusDot tone="waiting" />}
            <span className="min-w-0">
              {summary.text}
              {missingText ? '' : ' Ready to run.'}
            </span>
          </p>
        ) : missingText ? (
          <p className="flex min-w-0 items-center gap-2 text-body text-fg tabular-nums">
            <StatusDot tone="waiting" />
            <span className="min-w-0">{missingText}</span>
          </p>
        ) : (
          <p className="flex min-w-0 items-center gap-2 text-body text-fg">
            <Check className="size-4 shrink-0 text-status-running" strokeWidth={1.75} aria-hidden />
            <span className="min-w-0">Everything it needs is connected</span>
          </p>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {running ? (
            <Button onClick={stopAll}>Stop</Button>
          ) : (
            canConnectAll &&
            !confirmAll && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <LoadingButton variant={primary === 'connect-all' ? 'primary' : 'secondary'} loading={preparing} onClick={(event) => void prepareAll(event.detail === 0)}>
                    Connect everything
                  </LoadingButton>
                </TooltipTrigger>
                <TooltipContent side="bottom" align="end" className="flex max-w-72 items-center gap-2">
                  {ready ? (
                    `Connect the ${actionable.length} optional things it can, after one confirm`
                  ) : (
                    <>
                      Connect what it can, after one confirm <Kbd variant="inverse">{RUN_KEY}</Kbd>
                    </>
                  )}
                </TooltipContent>
              </Tooltip>
            )
          )}
          {onRun && ready && !running && <RunButton primary={primary === 'run'} onRun={onRun} busy={runBusy} />}
        </div>
      </div>

      {confirmAll && (
        <ConnectConfirm
          plan={confirmAll.plan}
          sourceName={sourceLabel(sourceRows.flatMap((item) => item.fixes)).replace(/^import from /i, '')}
          autoAccept={autoAccept}
          instant={confirmAll.instant}
          onAutoAccept={setAutoAccept}
          onStart={() => void runAll(confirmAll.plan)}
          onCancel={() => setConfirmAll(null)}
        />
      )}

      {showBanner && (
        <ImportBanner
          shared={sharedRows}
          source={sourceRows}
          agents={agentsOpen ?? agentRows}
          agentLabel={agentLabel((agentsOpen ?? agentRows).flatMap((item) => item.fixes))}
          primary={primary}
          busy={offerBusy}
          confirming={confirmingSource}
          agentsOpen={agentsOpen !== null}
          onHalfdesk={() => void importFromHalfdesk()}
          onSource={() => setConfirmingSource(true)}
          onConfirm={() => void confirmSource()}
          onCancel={() => setConfirmingSource(false)}
          onAgents={() => {
            setOfferNote(null);
            setAgentsOpen(agentRows);
          }}
        >
          {agentsOpen && (
            <AgentServers
              suiteId={suiteId}
              agent={agentOf(agentsOpen.flatMap((item) => item.fixes))}
              needs={agentsOpen}
              intro={false}
              primary={primary === 'agents-import'}
              onLoaded={(matches) => agentsRead(agentsOpen, matches)}
              onImported={async (result) => {
                const text = await agentsImported(result);
                setAgentsOpen(null);
                setOfferNote({ text, failed: false });
              }}
              onCancel={() => setAgentsOpen(null)}
            />
          )}
        </ImportBanner>
      )}
      {offerNote && !confirmAll && (
        <Notice tone={offerNote.failed ? 'failed' : 'neutral'} icon={offerNote.failed ? undefined : Check}>
          {offerNote.text}
        </Notice>
      )}

      <div ref={list} className="flex min-w-0 flex-col gap-6">
        {sections.map((section) => {
          // Each row's index is its place in `ordered`: the sections are slices of it, in its order.
          const slice = rows.flatMap((row, at) => (row.section === section.id ? [{ item: row.item, at }] : []));
          if (slice.length === 0) return null;
          const headingId = `${sectionsId}-${section.id}`;
          return (
            <section key={section.id} aria-labelledby={headingId} className="min-w-0">
              <h3 id={headingId} className="flex items-baseline gap-2 text-label text-fg">
                {section.label}
                <SectionCount section={section.id} items={slice.map((row) => row.item)} />
              </h3>
              <ul aria-labelledby={headingId} className="mt-2 border-t border-border">
                {slice.map(({ item, at }) => {
                  const find = item.kind === 'mcp' && isOpen(item) ? (finds[item.name] ?? null) : null;
                  const keys = keysMode[item.id] ?? null;
                  const showFind = find && (find.status === 'proposed' || find.status === 'failed' || find.status === 'discarded' || (find.status === 'accepted' && keys));
                  return (
                    <Row
                      key={item.id}
                      item={item}
                      fixes={fixesOf(item)}
                      tabIndex={at === active ? 0 : -1}
                      delay={stagger ? Math.min(at, STAGGER_ROWS) * STAGGER_MS : null}
                      primary={primary === item.id}
                      busy={busy[item.id] ?? null}
                      error={rowErrors[item.id] ?? null}
                      note={rowNotes[item.id] ?? null}
                      signing={signing[item.id] ?? null}
                      progress={progress[item.id] ?? null}
                      find={find}
                      waiting={waitingOnFind(item)}
                      editor={expanded?.id === item.id ? expanded.editor : null}
                      onFocus={() => setActive(at)}
                      onKeyDown={(event) => onRowKey(event, at)}
                      onFix={(fix, fromKeyboard) => void runFix(item, fix, fromKeyboard)}
                      onSkip={() => {
                        const fix = item.fixes.find((each) => each.action === 'skip');
                        if (fix) void runFix(item, fix, false);
                      }}
                      onUndo={() => void undoSkip(item)}
                      onCancelSignIn={() => void cancelSignIn(item)}
                      onStopFind={() => find && void discardFind(item, find)}
                      onChange={() => setExpanded({ id: item.id, editor: item.kind === 'key' ? 'key' : 'fill' })}
                      onClose={() => setExpanded(null)}
                    >
                      {expanded?.id === item.id ? (
                        <div data-editor className={cn(!expanded.instant && 'appear')}>
                          {reason && focus?.open && focus.id === item.id && (
                            <Notice icon={Info} className="mt-3">
                              {reason}
                            </Notice>
                          )}
                          {expanded.editor === 'agents' ? (
                            <div className="mt-3 rounded-sm border border-border bg-bg-subtle px-3 py-2.5">
                              <AgentServers
                                suiteId={suiteId}
                                agent={agentOf(item.fixes)}
                                needs={[item]}
                                primary={primary === item.id}
                                onLoaded={(matches) => agentsRead([item], matches)}
                                onImported={async (result) => {
                                  const text = await agentsImported(result);
                                  setExpanded(null);
                                  mark('note', item.id, text);
                                }}
                                onCancel={() => setExpanded(null)}
                              />
                            </div>
                          ) : (
                            <EditorFor
                              item={item}
                              editor={expanded.editor}
                              data={data}
                              stored={stored}
                              suiteId={suiteId}
                              suiteName={suiteName}
                              primary={primary === item.id}
                              onKeys={() => void loadKeys()}
                              onSource={async () => {
                                const result = await importFromSource([item]);
                                if (result) {
                                  const note = sourceNote(result.imported, result.missing);
                                  mark(note.failed ? 'error' : 'note', item.id, note.text);
                                }
                                setExpanded(null);
                              }}
                              onClose={() => setExpanded(null)}
                            />
                          )}
                        </div>
                      ) : (
                        showFind && (
                          <FindPanel
                            find={find}
                            title={item.title}
                            primary={primary === item.id}
                            busy={findBusy[item.id] ?? null}
                            error={findErrors[item.id] ?? null}
                            keysMode={keys?.mode ?? null}
                            instant={keys?.instant ?? false}
                            onAdd={() => void acceptFind(item, find)}
                            onSignIn={() => void acceptFind(item, find)}
                            onKeysInstead={() => setKeysMode((current) => ({ ...current, [item.id]: { mode: 'instead', instant: false } }))}
                            onDiscard={() => void discardFind(item, find)}
                            onSearchAgain={() => void searchAgain(item)}
                            onSaveKeys={(values) => saveFoundKeys(item, find, values)}
                            onCloseKeys={() => setKeysMode((current) => without(current, item.id))}
                          />
                        )
                      )}
                    </Row>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      {dialog?.which === 'registry' && (
        <RegistryDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          instant={dialog.instant}
          returnFocus={() => dialogFrom.current?.isConnected && dialogFrom.current.focus()}
          existing={servers}
          initialQuery={dialog.need}
          onManual={() => setDialog({ which: 'manual', need: dialog.need, instant: dialog.instant })}
          onAdded={(server, signIn) => void linkAdded(dialog.need, server, signIn)}
        />
      )}
      {dialog?.which === 'manual' && (
        <ManualServerDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          instant={dialog.instant}
          returnFocus={() => dialogFrom.current?.isConnected && dialogFrom.current.focus()}
          existing={servers}
          initialName={/^[a-z0-9][a-z0-9_-]{0,63}$/.test(dialog.need) && !servers.some((s) => s.name === dialog.need) ? dialog.need : ''}
          onAdded={(server) => void linkAdded(dialog.need, server, false)}
        />
      )}
    </div>
  );

  /**
   * A server added from the registry or by hand meets the need it was added for. One added for its sign-in (the
   * registry's sign-in first) opens the sign-in at once, and the row waits for it.
   */
  async function linkAdded(need: string, server: McpServer, signIn: boolean) {
    const item = items?.find((each) => each.kind === 'mcp' && each.name === need);
    if (!item) return;
    await act(item, 'registry', async () => {
      await data.save({ mcp: { [need]: server.id } });
      if (!signIn) return;
      await call('mcp.signIn', { id: server.id });
      setSigning((current) => ({ ...current, [item.id]: { serverId: server.id, since: Date.now() } }));
    });
  }
}

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  if (!(id in record)) return record;
  const next = { ...record };
  delete next[id];
  return next;
}

function sourceNote(imported: string[], missing: string[]): { text: string; failed: boolean } {
  // Nothing read and nothing missing: what's stored already met it, and stays.
  if (imported.length === 0 && missing.length === 0) return { text: 'Nothing was imported: the value already in your keychain is kept.', failed: false };
  if (imported.length === 0) return { text: `The project doesn’t have ${missing.join(', ') || 'them'}. Connect ${missing.length === 1 ? 'it' : 'them'} another way.`, failed: true };
  const got = `Imported ${imported.join(', ')} into your keychain.`;
  return { text: missing.length > 0 ? `${got} Not in the project: ${missing.join(', ')}.` : got, failed: false };
}

/**
 * A section's count, live: what's left before a run, how many optional ones are in, and nothing on Done. A row that's
 * met stays in its section while the checklist is open, so the count is what changes.
 */
function SectionCount({ section, items }: { section: Section; items: RequirementItem[] }) {
  if (section === 'done') return null;
  const left = items.filter(section === 'needed' ? isMissing : isOpen).length;
  const text = left === 0 ? 'All set' : section === 'needed' ? `${left} left` : `${items.length - left} of ${items.length}`;
  return <span className="text-caption font-normal text-fg-tertiary tabular-nums">{text}</span>;
}

function RunButton({ primary, onRun, busy, withKey = false }: { primary: boolean; onRun: (fromKeyboard: boolean) => void; busy: boolean; withKey?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <LoadingButton variant={primary ? 'primary' : 'secondary'} loading={busy} className="shrink-0" onClick={(event) => onRun(event.detail === 0)}>
          <Play strokeWidth={1.75} aria-hidden />
          Run
          {withKey && (
            <Kbd variant="inherit" className="ml-1">
              {RUN_KEY}
            </Kbd>
          )}
        </LoadingButton>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="flex items-center gap-2">
        Run the suite <Kbd variant="inverse">{RUN_KEY}</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * One requirement. The mark (dot, check or spinner) cross-fades when the state changes; the words swap at once and the
 * row keeps its height, because the action area always holds one 28px control.
 *
 * Round 2: a row that's searching or in a run of Connect everything shows a spinner and what it's doing; a row whose
 * primary is Sign in offers "Use an API key instead" when it takes a key too; other ways to connect sit under a menu.
 * A met key or server the source project has offers a quiet "Import again from …", which replaces the stored value.
 */
function Row({
  item,
  fixes,
  tabIndex,
  delay,
  primary,
  busy,
  error,
  note,
  signing,
  progress,
  find,
  waiting,
  editor,
  onFocus,
  onKeyDown,
  onFix,
  onSkip,
  onUndo,
  onCancelSignIn,
  onStopFind,
  onChange,
  onClose,
  children,
}: {
  item: RequirementItem;
  /** The fixes Connect offers now (see `fixesOf`). */
  fixes: RequirementFix[];
  tabIndex: number;
  delay: number | null;
  primary: boolean;
  busy: string | null;
  error: string | null;
  note: string | null;
  signing: { serverId: string; since: number } | null;
  /** What Connect everything is doing for it, while it does. */
  progress: string | null;
  find: McpFind | null;
  /** A search or a proposal card has the row's attention: its own action steps aside. */
  waiting: boolean;
  editor: Editor | null;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => void;
  onFix: (fix: RequirementFix, fromKeyboard: boolean) => void;
  onSkip: () => void;
  onUndo: () => void;
  onCancelSignIn: () => void;
  onStopFind: () => void;
  onChange: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const fix = fixes.find((each) => each.action !== 'skip') ?? null;
  const open = isOpen(item);
  // The browser's row has no name of its own to show (its MCP server name is the app's business).
  const showName = item.kind !== 'browser' && item.name.toLowerCase() !== item.title.toLowerCase();
  const changeable = item.state === 'met' && (item.kind === 'setup' || item.kind === 'key');
  const waitingTooLong = useElapsed(signing?.since ?? null, SIGN_IN_HINT_MS);
  const tone = item.state === 'missing' ? 'waiting' : 'idle';
  const searching = find?.status === 'searching';
  const working = Boolean(signing) || searching || (progress !== null && progress !== 'Waiting its turn');
  // Sign in first: a key is the quiet way round, when the row takes one.
  const keyInstead = fix?.action === 'signIn' ? (fixes.find((each) => each.action === 'pasteKey') ?? null) : null;
  const others = fixes.filter((each) => each !== fix && each !== keyInstead && each.action !== 'skip');
  const again = item.state === 'met' ? (fixes.find((each) => each.action === 'importSource') ?? null) : null;
  const line = signing
    ? 'Waiting for your browser sign-in'
    : progress
      ? progress
      : searching
        ? `Searching with ${find.modelLabel ?? 'a fast model'}`
        : find?.status === 'proposed'
          ? 'Found one: check it below'
          : stateLine(item);
  const lastStep = searching ? (find.progress.at(-1) ?? null) : null;

  return (
    <li
      data-row={item.id}
      tabIndex={tabIndex}
      aria-labelledby={titleId}
      aria-describedby={`${titleId}-state`}
      aria-busy={working || undefined}
      onFocus={(event) => event.target === event.currentTarget && onFocus()}
      onKeyDown={onKeyDown}
      style={delay !== null ? { transitionDelay: `${delay}ms` } : undefined}
      className={cn(
        'grid min-w-0 grid-cols-[16px_minmax(0,1fr)] gap-x-3 border-b border-border py-3 focus-visible:rounded-xs focus-visible:outline-offset-[-2px]',
        // Opened on this row for a run that failed for it: the focus ring marks it until the next click.
        'data-marked:rounded-xs data-marked:outline-2 data-marked:outline-offset-[-2px] data-marked:outline-solid data-marked:outline-focus',
        // The action column keeps one width, so a row's text doesn't reflow when its action changes.
        '@min-[520px]:grid-cols-[16px_minmax(0,1fr)_minmax(13rem,auto)]',
        delay !== null &&
          'transition-[opacity,transform] duration-240 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:duration-120 motion-reduce:starting:translate-y-0',
      )}
    >
      <span className="relative mt-0.5 size-4" aria-hidden>
        <span className={cn('absolute inset-0 flex items-center justify-center transition-opacity duration-180 ease-out', (item.state !== 'met' || working) && 'opacity-0')}>
          <Check className="size-4 text-status-running" strokeWidth={1.75} />
        </span>
        <span className={cn('absolute inset-0 flex items-center justify-center transition-opacity duration-180 ease-out', (item.state === 'met' || working) && 'opacity-0')}>
          <StatusDot tone={tone} />
        </span>
        <span className={cn('absolute inset-0 flex items-center justify-center transition-opacity duration-180 ease-out', !working && 'opacity-0')}>
          {working && <Spinner className="text-fg-tertiary" />}
        </span>
      </span>

      <div className="min-w-0">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span id={titleId} dir="auto" className="line-clamp-2 min-w-0 text-body font-medium text-fg [overflow-wrap:anywhere]" title={item.title}>
            {item.title}
          </span>
          {showName && (
            <span className="max-w-full min-w-0 truncate font-mono text-caption text-fg-tertiary" title={item.name}>
              {item.name}
            </span>
          )}
        </p>
        {/*
          One line, so a state that swaps never changes the row's height; the whole of it is in the title. The kind
          leads and keeps its width: only the state truncates.
        */}
        <p id={`${titleId}-state`} className="mt-0.5 flex min-w-0 gap-1 text-caption text-fg-secondary" title={`${kindLabels[item.kind]} · ${line}`}>
          <span className="shrink-0 text-fg-tertiary">{kindLabels[item.kind]} ·</span>
          <span className="min-w-0 truncate">{line}</span>
        </p>
        {lastStep ? (
          <p className="mt-0.5 truncate text-caption text-fg-tertiary" title={find!.progress.join('\n')}>
            {lastStep}
          </p>
        ) : (
          item.why && (
            // Whole while its field is open: it says where to get the key.
            <p dir="auto" className={cn('mt-0.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]', editor !== 'key' && 'line-clamp-2')} title={item.why}>
              {item.why}
            </p>
          )
        )}
        {signing && waitingTooLong && (
          <p className="appear mt-1 text-caption text-fg-tertiary">Still waiting. The browser may have opened behind this window; if it didn’t open, cancel and try again.</p>
        )}
      </div>

      {/* Wide: one line, capped, so a long label truncates in its button instead of squeezing the row's text. */}
      <div className="col-start-2 mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @min-[520px]:col-start-3 @min-[520px]:row-start-1 @min-[520px]:mt-0 @min-[520px]:max-w-[22rem] @min-[520px]:flex-nowrap @min-[520px]:justify-end">
        {signing ? (
          <LoadingButton size="sm" loading={busy === 'cancel'} onClick={onCancelSignIn}>
            Cancel
          </LoadingButton>
        ) : progress !== null ? null : searching ? (
          <Button size="sm" variant="ghost" className="-ml-2 @min-[520px]:-mr-2 @min-[520px]:ml-0" onClick={onStopFind}>
            Stop
          </Button>
        ) : item.state === 'skipped' ? (
          <LoadingButton size="sm" variant="ghost" className="-ml-2 @min-[520px]:-mr-2 @min-[520px]:ml-0" loading={busy === 'undo'} onClick={onUndo}>
            Undo
          </LoadingButton>
        ) : open && (fix || canSkip(item)) && !editor ? (
          <>
            {fix && !waiting && (
              <span className="flex min-w-0 max-w-full items-center gap-1">
                <RowButton primary={primary} loading={busy === fix.action} onClick={(fromKeyboard) => onFix(fix, fromKeyboard)}>
                  {fix.label}
                </RowButton>
                {others.length > 0 && (
                  <DropdownMenu>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <DropdownMenuTrigger asChild>
                          <Button size="sm" variant="ghost" className="w-7 px-0" aria-label={`Other ways to connect ${item.title}`} disabled={busy !== null}>
                            <ChevronDown strokeWidth={1.75} />
                          </Button>
                        </DropdownMenuTrigger>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">Other ways</TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent align="end">
                      {others.map((each) => (
                        <DropdownMenuItem key={`${each.action}-${each.label}`} onSelect={() => onFix(each, false)}>
                          {each.label}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </span>
            )}
            {keyInstead && !waiting && (
              <QuietLink disabled={busy !== null} onClick={() => onFix(keyInstead, false)}>
                Use an API key instead
              </QuietLink>
            )}
            {canSkip(item) && item.required && (
              <QuietLink disabled={busy !== null} onClick={onSkip}>
                {busy === 'skip' ? 'Saving…' : 'Run without it'}
              </QuietLink>
            )}
          </>
        ) : (changeable || again) && !editor ? (
          <>
            {changeable && (
              <Button size="sm" variant="ghost" className="-ml-2 @min-[520px]:-mr-2 @min-[520px]:ml-0" onClick={onChange}>
                Change
              </Button>
            )}
            {again && (
              <QuietLink className="min-w-0 shrink truncate" title={again.label} disabled={busy !== null} onClick={() => onFix(again, false)}>
                {again.label}
              </QuietLink>
            )}
          </>
        ) : editor === 'fill' || editor === 'token' || editor === 'browser' ? (
          <Button size="sm" variant="ghost" className="-ml-2 @min-[520px]:-mr-2 @min-[520px]:ml-0" onClick={onClose}>
            Close
          </Button>
        ) : null}
      </div>

      {(children || error || note) && (
        <div className="col-start-2 col-end-[-1] min-w-0">
          {children}
          {note && (
            <Notice className="mt-2" icon={Check}>
              {note}
            </Notice>
          )}
          {error && (
            <Notice tone="failed" className="mt-2">
              {error}
            </Notice>
          )}
        </div>
      )}
    </li>
  );
}

/** A row's quiet secondary: an underlined caption link, never a button (DESIGN.md, Connect rows). */
function QuietLink({ disabled, onClick, className, title, children }: { disabled: boolean; onClick: () => void; className?: string; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        'shrink-0 text-caption text-fg-secondary underline decoration-border-strong underline-offset-2 transition-colors duration-120 ease-out hover:text-fg disabled:text-fg-disabled',
        className,
      )}
    >
      {children}
    </button>
  );
}

/** A row's action. Long labels truncate inside the button; loading keeps the width and swaps in the spinner. */
function RowButton({ primary, loading, onClick, children }: { primary: boolean; loading: boolean; onClick: (fromKeyboard: boolean) => void; children: string }) {
  return (
    <Button
      size="sm"
      variant={primary ? 'primary' : 'secondary'}
      aria-busy={loading || undefined}
      title={children.length > 32 ? children : undefined}
      className={cn('relative max-w-full min-w-0 shrink', loading && 'pointer-events-none')}
      onClick={(event) => onClick(event.detail === 0)}
    >
      <span className={cn('min-w-0 truncate', loading && 'invisible')}>{children}</span>
      {loading && <Spinner className="absolute inset-0 m-auto" />}
    </Button>
  );
}

/** What opens inside a row: a setup field, a key link, a token field, or the confirm for reading from the project. */
function EditorFor({
  item,
  editor,
  data,
  stored,
  suiteId,
  suiteName,
  primary,
  onKeys,
  onSource,
  onClose,
}: {
  item: RequirementItem;
  editor: Editor;
  data: RequirementsState;
  stored: KeyInfo[] | null;
  suiteId: string;
  suiteName: string;
  primary: boolean;
  onKeys: () => void;
  onSource: () => Promise<void>;
  onClose: () => void;
}) {
  const setup = data.setup;
  if (editor === 'fill') {
    const field = setup?.fields.find((each) => each.id === item.name || `setup:${each.id}` === item.id) ?? null;
    if (!field || !setup) return <p className="mt-2 text-caption text-fg-tertiary">This field isn’t in the suite’s setup any more.</p>;
    return <FieldEditor key={field.id} field={field} data={data} primary={primary} onDone={onClose} />;
  }
  if (editor === 'key') {
    const entry = setup?.keys.find((key) => key.name === item.name) ?? null;
    if (entry) {
      return (
        <div className="mt-3">
          <KeyLink
            entry={entry}
            stored={stored}
            suiteId={suiteId}
            suiteName={suiteName}
            startChanging={item.state === 'met'}
            onCancel={onClose}
            onBind={async (name, keyName) => {
              await data.save({ keys: { [name]: keyName } });
              onKeys();
              onClose();
            }}
          />
        </div>
      );
    }
  }
  if (editor === 'source') return <SourceConfirm item={item} primary={primary} onConfirm={onSource} onCancel={onClose} />;
  if (editor === 'browser') return <BrowserSetup className="mt-3" suiteId={suiteId} suiteName={suiteName} primary={primary} onChange={() => void data.settle()} />;
  const target = item.fixes.find((fix) => fix.action === 'pasteKey')?.target ?? keyNameFor(item.name);
  return <TokenField item={item} keyName={target} suiteName={suiteName} primary={primary} data={data} onKeys={onKeys} onDone={onClose} />;
}

function FieldEditor({ field, data, primary, onDone }: { field: NonNullable<RequirementsState['setup']>['fields'][number]; data: RequirementsState; primary: boolean; onDone: () => void }) {
  const setup = data.setup!;
  const [draft, setDraft] = useState<SetupData>(() => initialData([field], setup.values));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (next: SetupData) => {
    setSaving(true);
    setError(null);
    try {
      await data.save({ values: { ...withoutField(setup.values, field.id), ...toValues([field], next) } });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3">
      <SetupForm fields={[field]} data={draft} disabled={saving} onChange={setDraft} onSubmit={(next) => void submit(next)}>
        <div className="flex justify-end">
          <LoadingButton type="submit" size="sm" variant={primary ? 'primary' : 'secondary'} loading={saving}>
            Save
          </LoadingButton>
        </div>
        {error && <Notice tone="failed">Couldn’t save: {error}</Notice>}
      </SetupForm>
    </div>
  );
}

/** A bearer token or key an MCP server takes: straight to the keychain under its slot's name, never shown again. */
function TokenField({
  item,
  keyName,
  suiteName,
  primary,
  data,
  onKeys,
  onDone,
}: {
  item: RequirementItem;
  keyName: string;
  suiteName: string;
  primary: boolean;
  data: RequirementsState;
  onKeys: () => void;
  onDone: () => void;
}) {
  const fieldId = useId();
  const mayFocus = useMayFocus();
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value || saving) return;
    setSaving(true);
    setError(null);
    try {
      await call('keys.set', { name: keyName, value, label: `${suiteName}: ${item.title}`.slice(0, 200) });
      setValue('');
      onKeys();
      await data.settle();
      onDone();
    } catch (cause) {
      setError(`Couldn’t save it: ${errorMessage(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="mt-3 flex flex-col gap-1.5">
      <label htmlFor={fieldId} className="sr-only">
        Key for {item.title}
      </label>
      <div className="flex gap-2">
        <Input
          id={fieldId}
          type="password"
          autoComplete="off"
          autoFocus={mayFocus()}
          value={value}
          maxLength={4096}
          placeholder="Paste the key or token"
          disabled={saving}
          invalid={Boolean(error)}
          onChange={(event) => setValue(event.target.value)}
        />
        <LoadingButton type="submit" variant={primary ? 'primary' : 'secondary'} loading={saving} disabled={!value}>
          Save
        </LoadingButton>
      </div>
      <p className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">
        It goes straight to your keychain as <span className="font-mono">{keyName}</span>. Agents get it only while a run is going.
      </p>
      <KeychainNotice error={error} />
    </form>
  );
}

function SourceConfirm({ item, primary, onConfirm, onCancel }: { item: RequirementItem; primary: boolean; onConfirm: () => Promise<void>; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A met row imports again: the project's value replaces the one stored now.
  const again = item.state === 'met';
  return (
    <div className="mt-3 rounded-sm border border-border bg-bg-subtle px-3 py-2.5">
      <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
        Halfdesk reads what <span className="text-fg">{item.title}</span> (<span className="font-mono">{item.name}</span>) needs from the project’s{' '}
        <span className="font-mono text-fg">.env</span> and <span className="font-mono text-fg">.mcp.json</span>, once,{' '}
        {again ? 'and replaces the value in your keychain with it' : 'and keeps it in your keychain'}. Values are never shown.
      </p>
      {error && (
        <Notice tone="failed" className="mt-2">
          {error}
        </Notice>
      )}
      <div className="mt-2.5 flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <LoadingButton
          size="sm"
          variant={primary ? 'primary' : 'secondary'}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onConfirm();
            } catch (cause) {
              setError(errorMessage(cause));
              setBusy(false);
            }
          }}
        >
          {again ? 'Read and replace' : 'Read and import'}
        </LoadingButton>
      </div>
    </div>
  );
}

/** True once `ms` have passed since `since` (null: never). */
function useElapsed(since: number | null, ms: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    setElapsed(false);
    if (since === null) return;
    const left = since + ms - Date.now();
    if (left <= 0) {
      setElapsed(true);
      return;
    }
    const timer = setTimeout(() => setElapsed(true), left);
    return () => clearTimeout(timer);
  }, [since, ms]);
  return elapsed;
}

/** The values without one field, so saving it empty clears it instead of keeping the old value. */
function withoutField(values: Record<string, unknown>, id: string) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => key !== id)) as NonNullable<RequirementsState['setup']>['values'];
}
