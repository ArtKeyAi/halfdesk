import { AppWindow, Check } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button, cn, Dialog, DialogContent, DialogDescription, DialogTitle } from '@halfdesk/ui';
import { panel } from '@/chat/action-cards';
import { call } from '@/lib/data';
import type { Mark } from '@/suites/describe';
import { StatusMark } from '@/suites/status-mark';
import { BrowserSteps } from './browser-setup';
import { browserConnected, browserName, useBrowser } from './use-browser';

/** The suite's name, for the test's tab group; null for the app chat or while it loads. */
function useSuiteName(suiteId: string | null | undefined): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!suiteId) return;
    let current = true;
    call('suites.get', { suiteId }).then(
      (suite) => current && setName(suite.name),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [suiteId]);
  return name;
}

/**
 * M10: the chat's browser setup card (`browser_setup`): the stepper, live. Its connection code field (the hidden
 * fallback) stores the code itself (`browser.setToken`), so it never passes through the chat or reaches the agent.
 */
export function BrowserSetupCard({ suiteId, className }: { suiteId: string | null; className?: string }) {
  const titleId = useId();
  const browser = useBrowser();
  const suiteName = useSuiteName(suiteId);
  const connected = browserConnected(browser.status);
  const name = browser.status ? browserName(browser.status.browser) : 'your browser';
  // Nothing waits for the person while the store approves the extension.
  const storeWaiting = browser.status?.state === 'install' && browser.status.install.storeWaiting;
  const mark: Mark = connected
    ? { tone: 'idle', done: true, label: 'Connected' }
    : storeWaiting
      ? { tone: 'idle', label: 'Waiting for store approval' }
      : { tone: 'waiting', label: 'Waiting for you' };

  return (
    <section role="group" aria-labelledby={titleId} className={cn(panel, className)}>
      <p className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusMark mark={mark} />
        {mark.label}
      </p>
      <h3 id={titleId} className="mt-2 text-body font-medium text-fg">
        {connected ? 'Your browser' : 'Set up your browser'}
      </h3>
      <p className="text-body text-fg-secondary [overflow-wrap:anywhere]">
        {suiteName ? `${suiteName} works in ${name}, signed in as you.` : `Suites that use your browser work in ${name}, signed in as you.`} Agents get their own tab
        group, and nothing asks per click.
      </p>
      <BrowserSteps browser={browser} suiteId={suiteId} suiteName={suiteName} className="mt-4" />
    </section>
  );
}

/**
 * M12: the browser as a connect card, beside the services' in the just-in-time popup and the setup chat's connect
 * step: its mark, "Your browser", one line (or "Connected" with the check), Later, and the stepper under it. `bare`:
 * inside a surface that already is a card (the popup). `primary`: its waiting step's button is the surface's primary.
 */
export function BrowserConnectCard({
  suiteId,
  bare = false,
  primary = true,
  onLater,
  className,
}: {
  suiteId: string;
  bare?: boolean;
  primary?: boolean;
  /** Later; absent: no Later button (the card isn't asking now). */
  onLater?: () => void;
  className?: string;
}) {
  const browser = useBrowser();
  const suiteName = useSuiteName(suiteId);
  const connected = browserConnected(browser.status);
  const name = browser.status ? browserName(browser.status.browser) : 'your browser';
  // The ✓ line fades in once, when it connects while the card is up.
  const [wasConnected, setWasConnected] = useState<boolean | null>(null);
  useEffect(() => {
    if (browser.status) setWasConnected((before) => (before === null ? connected : before));
  }, [browser.status, connected]);
  const fresh = connected && wasConnected === false;

  return (
    <section aria-label="Your browser" className={cn('flex min-w-0 flex-col', !bare && 'rounded-md border border-border bg-bg p-4', className)}>
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border bg-bg-subtle text-fg-secondary">
          <AppWindow className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-body font-medium text-fg">Your browser</h3>
          {connected ? (
            <p role="status" className={cn('flex min-w-0 items-center gap-1.5 text-caption text-fg-secondary', fresh && 'appear')}>
              <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
              <span className="truncate">Connected</span>
            </p>
          ) : (
            <p className="line-clamp-2 text-caption text-fg-secondary">
              {suiteName ? `${suiteName} works in ${name}, signed in as you, in its own tab group.` : `Agents work in ${name}, signed in as you, in their own tab group.`}
            </p>
          )}
        </div>
        {onLater && !connected && (
          <Button variant="ghost" size="sm" className="-mt-1 -mr-2 shrink-0" onClick={onLater}>
            Later
          </Button>
        )}
      </div>
      <BrowserSteps browser={browser} suiteId={suiteId} suiteName={suiteName} primary={primary} showProfile={false} className="mt-4" />
    </section>
  );
}

/** The same stepper in a dialog, for an older run that failed because its browser stopped connecting. It reads the status only while open. */
export function BrowserSetupDialog({ open, onOpenChange, suiteId }: { open: boolean; onOpenChange: (open: boolean) => void; suiteId: string | null }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[600px]">
        <div className="px-6 pt-6">
          <DialogTitle>Set up your browser</DialogTitle>
          <DialogDescription className="mt-1">Agents work in your own browser, signed in as you, in their own tab group.</DialogDescription>
        </div>
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto border-t border-border px-6 py-5">{open && <DialogSteps suiteId={suiteId} />}</div>
        <div className="flex justify-end gap-2 border-t border-border px-6 py-4">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DialogSteps({ suiteId }: { suiteId: string | null }) {
  const browser = useBrowser();
  const suiteName = useSuiteName(suiteId);
  return <BrowserSteps browser={browser} suiteId={suiteId} suiteName={suiteName} />;
}
