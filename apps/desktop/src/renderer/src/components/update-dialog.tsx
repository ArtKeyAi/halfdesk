import { TextMessagePartProvider } from '@assistant-ui/react';
import type { UpdateStatus } from '@halfdesk/types';
import { ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Kbd, LoadingButton, Meter, StatusDot } from '@halfdesk/ui';
import { MarkdownText } from '@/chat/markdown';
import { platform } from '@/lib/api';
import { useHotkey } from '@/lib/use-hotkey';
import { busyText, checkForUpdates, closeUpdateDialog, downloadSize, downloadUpdate, restartToUpdate, useUpdateDialog } from '@/lib/updates';

const ENTER = platform === 'darwin' ? '⌘↵' : 'Ctrl ↵';

/**
 * M8: the Update dialog. What the new version brings (its notes, as Markdown with no raw HTML), its size, and the one
 * next step: Download, then Restart to update. Restart asks first while runs or imports are going. Opened from the
 * sidebar's notice and from Settings → Updates; the chat does the same through its own tools.
 */
export function UpdateDialog({ status }: { status: UpdateStatus | null }) {
  const { open, busy, error } = useUpdateDialog();
  const primary = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  // A new phase settles whatever was pending.
  useEffect(() => setPending(false), [status?.phase, busy]);

  const run = (action: () => Promise<void>) => {
    setPending(true);
    void action().finally(() => setPending(false));
  };
  const step = status && !busy ? nextStep(status) : null;
  const onPrimary = busy ? () => run(() => restartToUpdate(true)) : step?.run ? () => run(step.run!) : null;
  useHotkey('enter', () => onPrimary?.(), { mod: true, enabled: open && !!onPrimary && !pending });

  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeUpdateDialog()}>
      <DialogContent
        className="max-w-[520px] p-6"
        onOpenAutoFocus={(event) => {
          if (!primary.current) return;
          event.preventDefault();
          primary.current.focus();
        }}
      >
        {busy ? (
          <>
            <DialogTitle>Restart while work is going?</DialogTitle>
            <DialogDescription className="mt-1">
              {busyText(busy)} {busy.runs + busy.imports === 1 ? 'is' : 'are'} going. Restarting stops {busy.runs + busy.imports === 1 ? 'it' : 'them'}; a stopped run can be resumed
              from its last finished step.
            </DialogDescription>
          </>
        ) : (
          <>
            <DialogTitle className="tabular-nums [overflow-wrap:anywhere]">{status?.version ? `Halfdesk ${status.version}` : 'Halfdesk updates'}</DialogTitle>
            <DialogDescription className="mt-1 [overflow-wrap:anywhere]">{status ? describe(status) : 'Reading the update status…'}</DialogDescription>
            {status?.version && <Notes notes={status.notes} />}
            {status?.phase === 'downloading' && <Progress status={status} />}
          </>
        )}

        {/* What failed: an action just now, the update itself, or its install (it stays ready). One red dot, and a long reason scrolls in place. */}
        {(error ?? ((status?.phase === 'error' || status?.phase === 'ready') && !busy ? status.message : null)) && (
          <p role="alert" className="appear mt-4 flex items-start gap-2 text-caption text-fg-secondary [overflow-wrap:anywhere]">
            <StatusDot tone="failed" className="mt-1" />
            <span className="max-h-24 min-w-0 overflow-y-auto select-text">{error ?? status?.message}</span>
          </p>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <Button disabled={pending && !!busy} onClick={closeUpdateDialog}>
            {busy ? 'Wait' : onPrimary ? 'Later' : 'Close'}
          </Button>
          {onPrimary && (
            <LoadingButton ref={primary} variant="primary" loading={pending} onClick={onPrimary}>
              {busy ? 'Restart anyway' : step!.label}
              {step?.external && <ExternalLink strokeWidth={1.75} aria-hidden />}
              <Kbd variant="inherit">{ENTER}</Kbd>
            </LoadingButton>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's one action for each phase, or none while there's nothing to do. */
function nextStep(status: UpdateStatus): { label: string; run?: () => Promise<void>; external?: boolean } | null {
  switch (status.phase) {
    case 'available':
      return { label: 'Download', run: downloadUpdate, external: !!status.manualUrl };
    case 'ready':
      return { label: 'Restart to update', run: () => restartToUpdate() };
    case 'error':
      return { label: 'Try again', run: checkForUpdates };
    default:
      return null;
  }
}

function describe(status: UpdateStatus): string {
  const size = status.bytes ? ` The download is ${downloadSize(status.bytes)}.` : '';
  switch (status.phase) {
    case 'available':
      return status.manualUrl
        ? `You have ${status.currentVersion}. This Mac can’t install updates by itself yet, so Download opens the new version in your browser: open it and move Halfdesk to Applications.${size}`
        : `You have ${status.currentVersion}.${size} It downloads in the background, and nothing changes until you restart.`;
    case 'downloading':
      return 'Downloading in the background. You can close this and keep working.';
    case 'ready':
      return 'Downloaded and checked. Restart Halfdesk to finish; it opens again by itself.';
    case 'checking':
      return 'Checking for a new version…';
    case 'idle':
      return `You have the latest version, ${status.currentVersion}.`;
    case 'error':
      return status.version ? 'The download didn’t finish. Try again checks for the update once more.' : 'The check for updates didn’t finish.';
    case 'unsupported':
      return status.message ?? 'This build doesn’t update itself.';
  }
}

/** The release notes: Markdown, links open in the browser, images and raw HTML aren't loaded. */
function Notes({ notes }: { notes: string | null }) {
  return (
    <div className="mt-5 border-t border-border pt-4">
      <p className="text-label text-fg">What’s new</p>
      {notes ? (
        <div tabIndex={0} aria-label="Release notes" className="mt-2 max-h-[min(320px,40vh)] overflow-y-auto rounded-xs pr-2">
          <TextMessagePartProvider text={notes}>
            <MarkdownText />
          </TextMessagePartProvider>
        </div>
      ) : (
        <p className="mt-1 text-body text-fg-secondary">This version came with no notes.</p>
      )}
    </div>
  );
}

function Progress({ status }: { status: UpdateStatus }) {
  const percent = status.percent ?? 0;
  return (
    <div className="mt-4">
      <Meter value={percent / 100} label="Download progress" />
      <p className="mt-1.5 text-caption text-fg-tertiary tabular-nums">
        {percent}%{status.bytes ? ` of ${downloadSize(status.bytes)}` : ''}
      </p>
    </div>
  );
}
