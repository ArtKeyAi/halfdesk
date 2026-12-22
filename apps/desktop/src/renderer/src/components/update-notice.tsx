import type { UpdateStatus } from '@halfdesk/types';
import { Download, RotateCw, type LucideIcon } from 'lucide-react';
import { Meter, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { UpdateDialog } from '@/components/update-dialog';
import { openUpdateDialog, restartToUpdate, useUpdateStatus } from '@/lib/updates';

/**
 * M8: the quiet notice above Settings in the sidebar. It shows only while there's something to act on: "Update
 * available · 0.9.1", the download's progress, then "Restart to update". Grey like the rest of the sidebar: an update
 * isn't a state that needs the user. The rail shows its icon, with the words in a tooltip. The full list's notice also
 * holds the one Update dialog (it stays mounted while the rail shows).
 */
export function UpdateNotice({ rail }: { rail: boolean }) {
  const status = useUpdateStatus();
  const notice = status ? noticeFor(status) : null;
  return (
    <>
      {!rail && <UpdateDialog status={status} />}
      {notice && (rail ? <RailNotice {...notice} /> : <FullNotice {...notice} />)}
    </>
  );
}

type Notice = { label: string; detail: string; icon: LucideIcon; percent: number | null; onClick: () => void };

function noticeFor(status: UpdateStatus): Notice | null {
  const version = status.version ?? '';
  switch (status.phase) {
    case 'available':
      return { label: 'Update available', detail: version, icon: Download, percent: null, onClick: openUpdateDialog };
    case 'downloading':
      return { label: 'Downloading update', detail: `${status.percent ?? 0}%`, icon: Download, percent: status.percent ?? 0, onClick: openUpdateDialog };
    case 'ready':
      // After an install that failed, the dialog says why before it's tried again.
      return { label: 'Restart to update', detail: version, icon: RotateCw, percent: null, onClick: status.message ? openUpdateDialog : () => void restartToUpdate() };
    default:
      return null;
  }
}

/** A sidebar row (32px, like the pages above it); the download's bar runs along its foot, so nothing moves. */
function FullNotice({ label, detail, icon: Icon, percent, onClick }: Notice) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${label} · ${detail}`}
      className="appear relative flex h-8 w-full items-center gap-2 rounded-sm px-2 text-body font-medium text-fg-secondary transition-colors duration-150 ease-out hover:bg-bg-muted hover:text-fg"
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      {/* The words come first; a long version gives way. */}
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 flex-1 truncate text-right text-caption font-normal text-fg-tertiary tabular-nums">{detail}</span>
      {percent !== null && <Meter value={percent / 100} label="Download progress" className="absolute inset-x-2 bottom-0.5 h-0.5" />}
    </button>
  );
}

function RailNotice({ label, detail, icon: Icon, percent, onClick }: Notice) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${label} · ${detail}`}
          onClick={onClick}
          className="appear relative mx-auto mb-1 flex size-9 items-center justify-center rounded-md text-fg-secondary transition-colors duration-150 ease-out hover:bg-bg-muted hover:text-fg"
        >
          <Icon className="size-[18px]" strokeWidth={1.75} aria-hidden />
          {percent !== null && <Meter value={percent / 100} label="Download progress" className="absolute inset-x-1.5 bottom-0.5 h-0.5" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-[280px] tabular-nums [overflow-wrap:anywhere]">
        {label} · {detail}
      </TooltipContent>
    </Tooltip>
  );
}
