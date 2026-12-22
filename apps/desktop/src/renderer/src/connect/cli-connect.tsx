import { cliStep, type CliStatus } from '@halfdesk/types';
import { Check, ExternalLink } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, LoadingButton, Meter, Notice } from '@halfdesk/ui';
import { InstallLog, lastLines } from '@/agents/install-details';
import { PENDING_EVERY_MS, PENDING_FOR_MS } from '@/agents/pending';
import { CopyButton } from '@/browser/browser-setup';
import { call, errorMessage, listen } from '@/lib/data';
import { useMayFocus } from '@/lib/may-focus';
import { useOnWindowFocus } from '@/lib/use-hotkey';

/**
 * A service's command-line tool in the connect card (`cli: official`): Install (its official installer, with no
 * window), then Sign in (its own sign-in, which opens the browser or shows a page and a code), then "Signed in as …".
 * Halfdesk only reads what the tool prints. When either step can't finish here, Run it in Terminal runs the same
 * command where it can ask, and the card checks the tool every few seconds until it's done.
 */
export function CliConnect({ status: given, primary, autoFocus }: { status: CliStatus; primary: boolean; autoFocus: boolean }) {
  const status = useCli(given);
  const mayFocus = useMayFocus();
  const step = cliStep(status);
  const run = status.run;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [waiting, setWaiting] = useState<{ goal: 'installed' | 'signedIn'; since: number; expired: boolean } | null>(null);
  const logId = useId();

  // A tool that came back from a terminal or its install page: checked again, so the card moves on by itself.
  useOnWindowFocus(() => void call('clis.check', { command: status.command }).catch(() => {}), step === 'installPage' || waiting !== null);
  useEffect(() => {
    if (!waiting || waiting.expired) return;
    const met = waiting.goal === 'installed' ? status.installed : status.installed && status.signedIn;
    if (met) return setWaiting(null);
    const timer = window.setInterval(() => {
      if (Date.now() - waiting.since >= PENDING_FOR_MS) setWaiting({ ...waiting, expired: true });
      else void call('clis.check', { command: status.command }).catch(() => {});
    }, PENDING_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [waiting, status.installed, status.signedIn, status.command]);

  const act = async (method: 'clis.install' | 'clis.signIn', terminal = false) => {
    setBusy(true);
    setError(null);
    try {
      const launched = await call(method, { command: status.command, terminal });
      // A tool that signs in only in a terminal gets one either way.
      const inTerminal = terminal || (method === 'clis.signIn' && status.signInTerminal);
      if (!launched.started) setError(launched.error ?? 'It couldn’t start.');
      else if (inTerminal) setWaiting({ goal: method === 'clis.install' ? 'installed' : 'signedIn', since: Date.now(), expired: false });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const stop = () => void call('clis.stop', { command: status.command }).catch((cause: unknown) => setError(errorMessage(cause)));

  const failed = run?.state === 'failed' && run.reason !== 'stopped' && !(run.kind === 'install' ? status.installed : status.signedIn) ? run : null;
  const detailsToggle = run && (
    <Button variant="ghost" size="sm" aria-expanded={details} aria-controls={logId} className="shrink-0" onClick={() => setDetails((open) => !open)}>
      {details ? 'Hide details' : 'Show details'}
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {step === 'install' && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <LoadingButton variant={primary ? 'primary' : 'secondary'} size="sm" className="self-start" loading={busy} autoFocus={autoFocus && mayFocus()} onClick={() => void act('clis.install')}>
            Install {status.title}
          </LoadingButton>
          <p className="text-caption text-fg-tertiary">
            Runs its official installer here, with no window.{status.note && ` ${status.note}`}
          </p>
        </div>
      )}

      {step === 'installPage' && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Button variant={primary ? 'primary' : 'secondary'} size="sm" className="self-start" autoFocus={autoFocus && mayFocus()} onClick={() => window.open(status.docs, '_blank')}>
            How to install {status.title}
            <ExternalLink className="text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          </Button>
          <p className="text-caption text-fg-tertiary">
            {status.note ?? 'There’s no installer Halfdesk can run on this computer.'} Once it’s installed, this card moves on by itself.
          </p>
        </div>
      )}

      {step === 'installing' && (
        <div className="appear flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-3">
            <Meter value={null} label={`Installing ${status.title}`} className="flex-1" />
            <div className="-my-1 flex shrink-0 items-center gap-1">
              {detailsToggle}
              <Button variant="ghost" size="sm" aria-label="Stop the install" onClick={stop}>
                Stop
              </Button>
            </div>
          </div>
          <p role="status" className="truncate text-caption text-fg-secondary">
            Installing {status.title}
            {lastLines(run?.output ?? '', 1) && <span className="text-fg-tertiary"> · {lastLines(run?.output ?? '', 1)}</span>}
          </p>
        </div>
      )}

      {step === 'signIn' && (
        <div className="flex min-w-0 flex-col gap-1.5">
          {status.version && (
            <p className="flex min-w-0 items-center gap-1.5 text-caption text-fg-secondary">
              <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
              <span className="truncate">
                {status.title} {status.version} is installed
              </span>
            </p>
          )}
          <LoadingButton variant={primary ? 'primary' : 'secondary'} size="sm" className="self-start" loading={busy} autoFocus={autoFocus && mayFocus()} onClick={() => void act('clis.signIn')}>
            Sign in
          </LoadingButton>
          <p className="text-caption text-fg-tertiary">
            {status.signInTerminal ? 'Opens a terminal with ' : 'Starts '}
            <span className="font-mono text-fg-secondary">{status.signInCommand}</span>
            {status.signInTerminal ? ', where you finish signing in.' : ', which opens your browser.'} Halfdesk never sees your password or token.
          </p>
        </div>
      )}

      {step === 'signedIn' && (
        <p role="status" className="appear flex min-w-0 items-center gap-1.5 text-caption text-fg-secondary">
          <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
          <span className="truncate">{status.account ? `Signed in as ${status.account}` : 'Signed in'}</span>
        </p>
      )}

      {step === 'signingIn' && run && <SigningIn status={status} onStop={stop} detailsToggle={detailsToggle} />}

      {waiting && !failed && step !== 'installing' && step !== 'signingIn' && (
        <Notice>
          {waiting.expired
            ? `Halfdesk stopped checking after 10 minutes. Once it’s ${waiting.goal === 'installed' ? 'installed' : 'signed in'} in the terminal, come back here and the card updates.`
            : `Finish in the terminal window. This card updates once ${status.command} is ${waiting.goal === 'installed' ? 'installed' : 'signed in'}.`}
        </Notice>
      )}

      {failed && (
        <Notice tone="failed">
          {failed.kind === 'install' ? `Couldn’t install ${status.title}.` : `Couldn’t sign in to ${status.title}.`} {failed.error}
          {!details && lastLines(failed.output, 3) && <span className="mt-1 block font-mono [overflow-wrap:anywhere] text-fg-tertiary">{lastLines(failed.output, 3)}</span>}
        </Notice>
      )}
      {failed && (
        // Under the notice, not in it: the card is often in a narrow panel.
        <div className="flex flex-wrap items-center gap-1">
          <LoadingButton variant="secondary" size="sm" loading={busy} onClick={() => void act(failed.kind === 'install' ? 'clis.install' : 'clis.signIn', true)}>
            Run it in Terminal
          </LoadingButton>
          {detailsToggle}
        </div>
      )}
      {run?.state === 'failed' && run.reason === 'stopped' && step !== 'signedIn' && (
        <p className="text-caption text-fg-tertiary">{run.kind === 'install' ? 'You stopped the install.' : 'You stopped the sign-in.'}</p>
      )}

      {details && run && <InstallLog id={logId} install={run} label={run.kind === 'install' ? 'Installer output' : 'Sign-in output'} />}
      {error && <Notice tone="failed">{error}</Notice>}
    </div>
  );
}

/** While its sign-in runs: finish it in the browser, with the code it asks for (Copy) and its page, should the browser not have opened. */
function SigningIn({ status, onStop, detailsToggle }: { status: CliStatus; onStop: () => void; detailsToggle: ReactNode }) {
  const run = status.run!;
  return (
    <div className="appear flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <p role="status" className="min-w-0 text-caption text-fg-secondary">
          {run.code ? 'Enter this code on the sign-in page. This card updates once you’re signed in.' : 'Finish signing in in your browser. This card updates by itself.'}
        </p>
        <div className="-my-1 flex shrink-0 items-center gap-1">
          {detailsToggle}
          <Button variant="ghost" size="sm" onClick={onStop}>
            Cancel
          </Button>
        </div>
      </div>
      {run.code && (
        <div className="appear flex min-w-0 items-center gap-1 self-start rounded-sm border border-border bg-bg-subtle py-1 pr-1 pl-3">
          <span className="font-mono text-body font-medium tracking-wide text-fg select-all">{run.code}</span>
          <CopyButton text={run.code} what="the code" />
        </div>
      )}
      {run.url && (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => {
            // The page asks for the code: it's on the clipboard when the page opens.
            if (run.code) void navigator.clipboard.writeText(run.code).catch(() => {});
            window.open(run.url!, '_blank');
          }}
        >
          {run.code ? `Copy code and open ${hostOf(run.url)}` : `Open ${hostOf(run.url)}`}
          <ExternalLink className="text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** `https://github.com/login/device` → github.com. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'the page';
  }
}

/** The tool as the orchestrator says now: the card's copy, then each `clis.changed` for it (install output, a sign-in's code, a check). */
function useCli(given: CliStatus): CliStatus {
  const [live, setLive] = useState(given);
  const newest = useRef(given);
  useEffect(() => {
    // A newer read of the services wins over an older event, and the other way round.
    if ((given.checkedAt ?? 0) >= (newest.current.checkedAt ?? 0) && given.run?.output === newest.current.run?.output) {
      newest.current = given;
      setLive(given);
    }
  }, [given]);
  useEffect(
    () =>
      listen((event) => {
        if (event.name !== 'clis.changed' || event.payload.command !== given.command) return;
        newest.current = event.payload;
        setLive(event.payload);
      }),
    [given.command],
  );
  return live;
}
