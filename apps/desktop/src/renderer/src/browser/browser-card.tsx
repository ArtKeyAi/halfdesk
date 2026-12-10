import { useEffect, useId, useState } from 'react';
import { Button, cn, Dialog, DialogContent, DialogDescription, DialogTitle } from '@halfdesk/ui';
import { panel } from '@/chat/action-cards';
import { call } from '@/lib/data';
import { StatusMark } from '@/suites/status-mark';
import { BrowserSteps } from './browser-setup';
import { browserName, useBrowser } from './use-browser';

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
 * M10: the chat's browser setup card (`browser_setup`): the stepper, live. Its token field stores the token itself
 * (`browser.setToken`), so the token never passes through the chat or reaches the agent.
 */
export function BrowserSetupCard({ suiteId, className }: { suiteId: string | null; className?: string }) {
  const titleId = useId();
  const browser = useBrowser();
  const suiteName = useSuiteName(suiteId);
  const ready = browser.status?.state === 'ready';
  const name = browser.status ? browserName(browser.status.browser) : 'your browser';

  return (
    <section role="group" aria-labelledby={titleId} className={cn(panel, className)}>
      <p className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusMark mark={ready ? { tone: 'idle', done: true, label: 'Connected' } : { tone: 'waiting', label: 'Waiting for you' }} />
        {ready ? 'Connected' : 'Waiting for you'}
      </p>
      <h3 id={titleId} className="mt-2 text-body font-medium text-fg">
        {ready ? 'Your browser' : 'Set up your browser'}
      </h3>
      <p className="text-body text-fg-secondary [overflow-wrap:anywhere]">
        {suiteName ? `${suiteName} works in ${name}, signed in as you.` : `Suites that use your browser work in ${name}, signed in as you.`} Agents get their own tab
        group, and nothing asks per click.
      </p>
      <BrowserSteps browser={browser} suiteId={suiteId} suiteName={suiteName} className="mt-4" />
    </section>
  );
}

/** The same stepper in a dialog, for a run card whose browser stopped connecting. It reads the status only while open. */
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
