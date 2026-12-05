import { submissionState, type ImportInfo, type SuiteId } from '@halfdesk/types';
import { CircleArrowUp, Send, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DropdownMenuItem, DropdownMenuSeparator, Spinner, StatusDot } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { openAppPage } from '@/lib/navigate';
import { requestImportFollow } from '@/lib/rail';
import { windowSuite } from '@/lib/suite-window';
import { refreshSubmissions, useMarketSetup, useMarketUpdate, useSubmission } from './store';
import { SubmitDialog } from './submit-dialog';

/**
 * An install or update the orchestrator has downloaded and checked: its import shows on the Suites page, in the same
 * progress dialog and review as any import, so the user picks the mode there (Manual for a new suite).
 */
export function showMarketImport(info: ImportInfo): void {
  requestImportFollow(info);
  openAppPage('suites');
}

/**
 * The marketplace's items in a suite's More menu (the AI Suites list's row menu and a dashboard's More): "Update
 * available · 1.0.1" when a newer version is listed, and "Send for review…" in a build with a marketplace, with the
 * last submission's status at its right. `opened`: the suite itself is open (its dashboard), so a receipt still in
 * review is read again. `items` go inside the menu; `layers` (the dialog and a failed update's notice) go outside it,
 * because the menu's content unmounts when it closes.
 */
export function useMarketMenu(suite: { id: SuiteId; name: string }, opened = false): { items: ReactNode; layers: ReactNode } {
  const setup = useMarketSetup();
  const listed = useMarketUpdate(suite.id);
  const submission = useSubmission(suite.id);
  const update = windowSuite ? null : listed;
  const [sending, setSending] = useState<{ open: boolean; instant: boolean } | null>(null);
  const [updating, setUpdating] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // A suite's own window has no Marketplace or AI Suites page to show the review on, so these stay in the main window.
  const canSend = Boolean(setup?.serverUrl) && !windowSuite;

  useEffect(() => {
    if (opened && canSend) refreshSubmissions(suite.id);
  }, [opened, canSend, suite.id]);

  const startUpdate = () => {
    setUpdating(true);
    setFailed(null);
    call('market.update', { suiteId: suite.id }).then(
      (info) => {
        setUpdating(false);
        showMarketImport(info);
      },
      (cause: unknown) => {
        setUpdating(false);
        setFailed(errorMessage(cause));
      },
    );
  };

  const items =
    update || canSend ? (
      <>
        <DropdownMenuSeparator />
        {update && (
          <DropdownMenuItem onSelect={startUpdate}>
            <CircleArrowUp strokeWidth={1.75} aria-hidden />
            Update available · {update.latest}
          </DropdownMenuItem>
        )}
        {canSend && (
          <DropdownMenuItem onSelect={() => setSending({ open: true, instant: false })}>
            <Send strokeWidth={1.75} aria-hidden />
            Send for review…
            {submission && <span className="ml-auto pl-4 text-caption text-fg-tertiary">{submissionState(submission.receipt).label}</span>}
          </DropdownMenuItem>
        )}
      </>
    ) : null;

  // Events from the dialog bubble through the React tree; a right-click in it must not open the list row's menu.
  const layers = (
    <span className="contents" onContextMenu={(event) => event.stopPropagation()}>
      {sending && (
        <SubmitDialog
          suiteId={suite.id}
          open={sending.open}
          instant={sending.instant}
          onOpenChange={(open) => setSending((current) => current && { ...current, open })}
        />
      )}
      {(updating || failed) && (
        <FloatingNotice onDismiss={failed ? () => setFailed(null) : undefined}>
          {failed ? (
            <>
              <StatusDot tone="failed" className="mt-1.5" />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{failed}</span>
            </>
          ) : (
            <>
              <Spinner className="mt-0.5" />
              <span className="min-w-0 flex-1">Downloading {suite.name} {update ? update.latest : ''} and checking its signature…</span>
            </>
          )}
        </FloatingNotice>
      )}
    </span>
  );

  return { items, layers };
}

/** A notice at the bottom left of the window (DESIGN.md "Notices"), for a menu action that has no row of its own to speak in. */
function FloatingNotice({ children, onDismiss }: { children: ReactNode; onDismiss?: () => void }) {
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (!onDismiss || hovered) return;
    const timer = setTimeout(onDismiss, 8000);
    return () => clearTimeout(timer);
  }, [onDismiss, hovered]);
  return createPortal(
    <div
      role={onDismiss ? 'alert' : 'status'}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="appear fixed bottom-4 left-4 z-40 flex w-[min(440px,calc(100vw-32px))] items-start gap-2.5 rounded-md border border-border bg-bg py-2.5 pr-2 pl-3 text-body text-fg shadow-layer"
    >
      {children}
      {onDismiss && (
        <button type="button" aria-label="Dismiss" onClick={onDismiss} className="pressable -my-0.5 flex size-6 shrink-0 items-center justify-center rounded-xs text-fg-tertiary hover:bg-bg-muted hover:text-fg">
          <X className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
      )}
    </div>,
    document.body,
  );
}
