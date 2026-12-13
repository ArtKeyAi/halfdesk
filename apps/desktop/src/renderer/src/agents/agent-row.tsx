import { AGENT_NAMES, AGENT_PROGRAMS, type AgentInfo, type AgentInstall, type DownloadProgress, type UsageWindow } from '@halfdesk/types';
import { CircleCheck, Ellipsis, KeyRound, Play, RotateCw, SlidersHorizontal, SquareTerminal } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, formatBytes, formatReset, LoadingButton, Meter, Notice, Popover, PopoverContent, StatusDot, Tooltip, TooltipContent, TooltipTrigger, useInstant } from '@halfdesk/ui';
import { call, errorMessage, listen } from '@/lib/data';
import { ConnectForm } from './connect-form';
import { providerName } from '@/providers/names';
import { actionLabel, connectableProviders, type AgentDisplay, type RowAction } from './describe';
import { TestPanel } from './test-panel';
import { AgentModels } from './agent-models';
import { InstallDetails } from './install-details';
import { PENDING_EVERY_MS, pendingState, type Pending } from './pending';

type Panel = 'models' | 'connect';

/** A check that takes longer than this says so: "Still checking…". */
const STILL_CHECKING_MS = 5_000;

type AgentRowProps = {
  agent: AgentInfo;
  display: AgentDisplay;
  download: DownloadProgress | null;
  /** Its in-app install going now, or its last one. */
  install: AgentInstall | null;
  /** This row holds the screen's one primary action (first run, nothing set up yet). */
  primary: boolean;
  testing: boolean;
  onToggleTest: () => void;
  /** A terminal window opened: check again when the user comes back to the app too. */
  onLaunched: () => void;
  onAgents: (agents: AgentInfo[]) => void;
  now: number;
};

/** One agent: who it is, its state, its plan usage, and the one action that moves it forward. */
export function AgentRow({ agent, display, download, install, primary, testing, onToggleTest, onLaunched, onAgents, now }: AgentRowProps) {
  const [busy, setBusy] = useState<RowAction | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const pendingPanel = useRef<Panel | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const menu = useInstant();
  const providers = connectableProviders(agent.id);

  const recheck = async () => {
    setChecking(true);
    setError(null);
    try {
      await call('agents.usage', { agentId: agent.id });
    } catch (cause) {
      setError(`Couldn't check ${AGENT_NAMES[agent.id]}: ${errorMessage(cause)}`);
    } finally {
      setChecking(false);
    }
  };

  // Install runs in the app: its progress arrives as `agents.installChanged` (the private OpenCode's as downloads).
  const installInApp = async () => {
    const result = await call('agents.install', { agentId: agent.id });
    if (!result.started) setError(`The install didn't start. ${result.error ?? ''}`.trim());
  };

  // Sign in, and Run it in Terminal: a terminal window the person finishes in, while the row checks every few seconds.
  const openTerminal = async (action: 'terminal' | 'signIn') => {
    const result = action === 'terminal' ? await call('agents.install', { agentId: agent.id, terminal: true }) : await call('agents.signIn', { agentId: agent.id });
    if (!result.started) {
      setPending(null);
      setError(`The terminal didn't open. ${result.error ?? ''}`.trim());
      return;
    }
    setPending({ goal: action === 'terminal' ? 'installed' : 'signedIn', since: Date.now(), command: result.command, terminal: result.id ?? null, ended: null });
    onLaunched();
  };

  // While a terminal is pending: stop as soon as the agent shows up (from any check), else check it every few seconds.
  const latest = useRef(agent);
  latest.current = agent;
  useEffect(() => {
    if (pending && pendingState(pending, agent, Date.now()) === 'met') setPending(null);
  }, [pending, agent]);
  useEffect(() => {
    if (!pending || pending.ended) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const state = pendingState(pending, latest.current, Date.now());
      if (stopped || state === 'met') return;
      if (state === 'expired') {
        setPending((current) => (current === pending ? { ...current, ended: 'expired' } : current));
        return;
      }
      await call('agents.check', { agentId: latest.current.id }).catch(() => {});
      if (!stopped) timer = setTimeout(() => void tick(), PENDING_EVERY_MS);
    };
    timer = setTimeout(() => void tick(), PENDING_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pending]);
  // Its window closed: one more check (a sign-in finished just before still counts), else the wait ends there.
  useEffect(() => {
    if (!pending?.terminal || pending.ended) return;
    let stopped = false;
    const stop = listen((event) => {
      if (event.name !== 'agents.terminalClosed' || event.payload.id !== pending.terminal) return;
      void call('agents.check', { agentId: latest.current.id })
        .catch(() => latest.current)
        .then((info) => {
          if (stopped || pendingState(pending, info, Date.now(), true) !== 'closed') return;
          setPending((current) => (current === pending ? { ...current, ended: 'closed' } : current));
        });
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [pending]);

  const runAction = async (action: RowAction) => {
    if (action === 'connect') {
      setPanel('connect');
      return;
    }
    if (action === 'recheck') {
      await recheck();
      return;
    }
    setBusy(action);
    setError(null);
    try {
      if (action === 'use') onAgents(await call('agents.setDefault', { agentId: agent.id }));
      else if (action === 'install') await installInApp();
      else await openTerminal(action);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const openFromMenu = (next: Panel) => {
    pendingPanel.current = next;
  };

  // A check going on in the background (`checkingSince`) or the row's own. Until its first check ends, nothing about
  // the agent is known: the row says it's checking and offers nothing yet.
  const stillChecking = useStillChecking(agent.checkingSince);
  const firstCheck = agent.checkedAt === 0 && agent.checkingSince !== null;
  const installing = install?.state === 'running';
  // A pending terminal waits for the person (amber), through the row's own checks every few seconds.
  const waiting = pending !== null && pending.ended === null;
  const status = waiting
    ? { tone: 'waiting' as const, label: pending?.goal === 'installed' ? 'Waiting for the install' : 'Waiting for sign-in', detail: 'Finish in the terminal window' }
    : !installing && (checking || agent.checkingSince !== null)
      ? { tone: 'idle' as const, label: stillChecking ? 'Still checking…' : 'Checking…', detail: firstCheck ? null : display.detail }
      : display;
  const action = firstCheck ? null : display.action;
  const name = AGENT_NAMES[agent.id];
  // The program the subscription runs, so the row still says what to install and sign in to: "Runs Claude Code 2.1.3".
  const program = `Runs ${AGENT_PROGRAMS[agent.id]}${agent.version ? ` ${agent.version}` : ''}`;
  const windows = agent.usage?.windows ?? [];
  const downloadActive = download?.state === 'downloading' || download?.state === 'verifying';
  const showProviders = agent.installed && agent.providers.length > 0;
  // A test needs an installed agent the last check could reach; a signed-out one says so in the transcript.
  const canTest = agent.installed && !agent.error && !downloadActive && !installing && display.action !== 'connect';
  // The install's own lines: while it runs, why it failed (until the agent is installed some other way), or that it
  // worked (until the agent is ready). A terminal opened for it says the rest.
  const showInstall =
    install !== null &&
    pending === null &&
    (installing || (install.state === 'failed' && !agent.installed) || (install.state === 'done' && agent.installed && !display.ready));
  const details =
    downloadActive || (download?.state === 'failed' && !agent.installed) || agent.error || error || pending || showInstall || windows.length > 0 || showProviders;

  return (
    <li className={cn('col-span-3 grid grid-cols-subgrid border-b border-border pt-3', testing ? 'pb-0' : 'pb-3')}>
      <div className="min-w-0 self-center">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-body font-medium text-fg">{name}</span>
          {agent.isDefault && <Badge>Default</Badge>}
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <p className="w-fit max-w-full truncate text-caption text-fg-tertiary tabular-nums">{program}</p>
          </TooltipTrigger>
          {agent.path && (
            <TooltipContent side="bottom" align="start" className="max-w-[min(560px,calc(100vw-32px))] font-mono [overflow-wrap:anywhere]">
              {agent.path}
            </TooltipContent>
          )}
        </Tooltip>
      </div>

      <div className="min-w-0 self-center">
        <p className="flex min-w-0 items-center gap-2 text-body text-fg-secondary">
          <StatusDot tone={status.tone} pulse={installing} />
          <span className="truncate">{status.label}</span>
        </p>
        {status.detail && (
          <p className="truncate pl-4 text-caption text-fg-tertiary" title={status.detail}>
            {status.detail}
          </p>
        )}
      </div>

      <div className="flex items-center justify-end gap-1 self-center">
        {canTest && (
          <Button variant="ghost" size="sm" aria-expanded={testing} onClick={onToggleTest} className="aria-expanded:bg-bg-emphasis aria-expanded:text-fg">
            <Play strokeWidth={1.75} aria-hidden />
            Test
          </Button>
        )}
        {action && (
          <LoadingButton
            ref={actionButton}
            variant={primary ? 'primary' : 'secondary'}
            size="sm"
            // While it works the label gives way to the spinner, so the name is set here (and on the page's own buttons).
            aria-label={actionLabel[action]}
            loading={busy === action || (action === 'recheck' && (checking || agent.checkingSince !== null))}
            disabled={(busy !== null && busy !== action) || downloadActive}
            onClick={() => runAction(action)}
          >
            {actionLabel[action]}
          </LoadingButton>
        )}

        <Popover open={panel !== null} onOpenChange={(open) => !open && setPanel(null)}>
          <PopoverPrimitive.Anchor asChild>
            <span className="inline-flex">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={menuTrigger}
                    variant="ghost"
                    size="sm"
                    className="w-7 px-0 aria-expanded:bg-bg-emphasis aria-expanded:text-fg"
                    aria-label={`More actions for ${name}`}
                    {...menu.trigger}
                  >
                    <Ellipsis strokeWidth={1.75} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  instant={menu.instant}
                  {...menu.content}
                  onCloseAutoFocus={(event) => {
                    // Hand focus to the trigger first, so the popover restores it there when it closes.
                    if (!pendingPanel.current) return;
                    event.preventDefault();
                    menuTrigger.current?.focus();
                    setPanel(pendingPanel.current);
                    pendingPanel.current = null;
                  }}
                >
                  {display.useInMenu && (
                    <DropdownMenuItem disabled={busy !== null} onSelect={() => void runAction('use')}>
                      <CircleCheck strokeWidth={1.75} />
                      Use as default
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem disabled={checking || agent.checkingSince !== null} onSelect={() => void recheck()}>
                    <RotateCw strokeWidth={1.75} />
                    Check again
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={agent.models.length === 0} onSelect={() => openFromMenu('models')}>
                    <SlidersHorizontal strokeWidth={1.75} />
                    Models…
                  </DropdownMenuItem>
                  {providers.length > 0 && agent.installed && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => openFromMenu('connect')}>
                        <KeyRound strokeWidth={1.75} />
                        Use an API key…
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </PopoverPrimitive.Anchor>
          <PopoverContent
            align="end"
            instant={menu.instant}
            className={cn(panel === 'models' ? 'w-[min(440px,calc(100vw-32px))]' : 'w-[min(380px,calc(100vw-32px))]', 'p-4')}
            onEscapeKeyDown={() => menu.setInstant(true)}
          >
            {panel === 'models' && <AgentModels agent={agent} onDone={() => setPanel(null)} />}
            {panel === 'connect' && <ConnectForm agent={agent} onDone={() => setPanel(null)} />}
          </PopoverContent>
        </Popover>
      </div>

      {details && (
        <div className="col-span-3 mt-3 flex min-w-0 flex-col gap-3">
          {downloadActive && download && <DownloadLine download={download} />}
          {download?.state === 'failed' && !agent.installed && (
            <Notice>Couldn't download {name}: {download.error ?? 'no reason given.'}</Notice>
          )}
          {agent.error && <Notice>{agent.error}</Notice>}
          {showInstall && install && (
            <InstallDetails install={install} version={agent.version} signInNext={display.action === 'signIn'} onError={setError} />
          )}
          {error && <Notice tone="failed">{error}</Notice>}
          {pending && (
            <Notice
              icon={SquareTerminal}
              action={
                waiting ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0"
                    onClick={() => {
                      setPending(null);
                      // The button leaves with the notice: focus goes to the row's own action.
                      (actionButton.current ?? menuTrigger.current)?.focus();
                    }}
                  >
                    Stop waiting
                  </Button>
                ) : undefined
              }
            >
              {pendingMessage(pending, action)}
              {pending.command && <span className="mt-0.5 block font-mono text-fg-tertiary">{pending.command}</span>}
            </Notice>
          )}
          {windows.length > 0 && <UsageList windows={windows} now={now} />}
          {showProviders && (
            <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
              <span className="text-fg-tertiary">Providers </span>
              {agent.providers.map(providerName).join(', ')}
            </p>
          )}
        </div>
      )}

      {testing && <TestPanel agent={agent} onClose={onToggleTest} />}
    </li>
  );
}

/** What the terminal notice says: it's waiting, or why it stopped, with the way to try again. */
function pendingMessage(pending: Pending, action: RowAction | null): string {
  const what = pending.goal === 'installed' ? 'install' : 'sign-in';
  if (pending.ended === 'expired') return `Halfdesk stopped checking after 10 minutes. Once the ${what} is done, use Check again.`;
  if (pending.ended === 'closed') {
    const retry = action === 'signIn' || action === 'terminal' || action === 'install' ? ` ${actionLabel[action]} to try again.` : '';
    return `The terminal window closed before the ${what} finished.${retry}`;
  }
  return `A terminal window opened for the ${what}. Finish there: Halfdesk notices by itself when it's done.`;
}

/** True once the check that started at `since` has gone on for `STILL_CHECKING_MS`. */
function useStillChecking(since: number | null): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (since === null) return;
    const left = since + STILL_CHECKING_MS - Date.now();
    setSlow(left <= 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setSlow(true), left);
    return () => clearTimeout(timer);
  }, [since]);
  return since !== null && slow;
}

function DownloadLine({ download }: { download: DownloadProgress }) {
  const total = download.totalBytes;
  const verifying = download.state === 'verifying';
  return (
    <div className="appear flex max-w-[480px] flex-col gap-1.5">
      <Meter
        label={verifying ? 'Verifying the download' : 'Download progress'}
        value={verifying ? 1 : total ? download.receivedBytes / total : null}
      />
      <p className="text-caption text-fg-secondary tabular-nums">
        {verifying
          ? 'Checking the download'
          : total
            ? `${formatBytes(download.receivedBytes)} of ${formatBytes(total)}`
            : `${formatBytes(download.receivedBytes)} downloaded`}
      </p>
    </div>
  );
}

/**
 * Plan windows: a quiet bar each, its percentage and when it resets. A full window turns its bar red. Labels take the
 * room they need ("Claude and GPT models: 5-hour limit"), and wrap rather than hide the window's name.
 */
function UsageList({ windows, now }: { windows: UsageWindow[]; now: number }) {
  return (
    <dl className="grid grid-cols-[fit-content(15rem)_minmax(48px,160px)_auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 text-caption">
      {windows.map((window) => {
        const full = window.usedPercent >= 100;
        const percent = full ? 100 : Math.floor(window.usedPercent);
        const reset = formatReset(window.resetsAt, now);
        return (
          <div key={window.id} className="col-span-4 grid grid-cols-subgrid items-center">
            <dt className="text-fg-secondary [overflow-wrap:anywhere]">{window.label}</dt>
            <dd>
              <Meter value={window.usedPercent / 100} failed={full} label={`${window.label}: ${percent}% used`} />
            </dd>
            <dd className="text-right text-fg tabular-nums">{full ? 'Limit reached' : `${percent}%`}</dd>
            <dd className="truncate text-fg-tertiary tabular-nums" title={reset ?? undefined}>
              {reset}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
