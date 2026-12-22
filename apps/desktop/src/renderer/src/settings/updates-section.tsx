import type { UpdateChannel, UpdateSettings, UpdateStatus } from '@halfdesk/types';
import { useId, useState } from 'react';
import {
  Button,
  formatAgo,
  LoadingButton,
  Meter,
  Notice,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  StatusDot,
  Switch,
  useInstant,
} from '@halfdesk/ui';
import { errorMessage } from '@/lib/data';
import { changeUpdateSettings, checkForUpdates, downloadSize, openUpdateDialog, restartToUpdate, useUpdateStatus } from '@/lib/updates';

const channels: Array<{ value: UpdateChannel; label: string; hint: string }> = [
  { value: 'stable', label: 'Stable', hint: 'Releases once they’ve been tried for a while.' },
  { value: 'beta', label: 'Beta', hint: 'New versions first, with the odd rough edge. A newer Stable release reaches Beta too.' },
];

/**
 * M8: Settings → Updates. The version and where its update stands, with the one next step; automatic checks (on by
 * default) and the channel. Main answers all of it, so it works while the orchestrator is down. The chat does the same
 * with its `updates_*` tools.
 */
export function UpdatesSection() {
  const id = useId();
  const status = useUpdateStatus();
  const channelMenu = useInstant();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = status?.phase === 'unsupported';

  const change = (patch: Partial<UpdateSettings>) => {
    setError(null);
    changeUpdateSettings(patch).catch((cause: unknown) => setError(errorMessage(cause)));
  };
  const check = () => {
    setChecking(true);
    void checkForUpdates().finally(() => setChecking(false));
  };

  return (
    <section aria-labelledby={`${id}-updates`}>
      <h2 id={`${id}-updates`} className="text-title-sm text-fg">
        Updates
      </h2>
      {status ? (
        <p className="mt-0.5 text-body text-fg-secondary tabular-nums">Halfdesk {status.currentVersion}</p>
      ) : (
        <Skeleton className="mt-1.5 h-3.5 w-28" />
      )}

      <div className="mt-5 flex items-start justify-between gap-6 border-t border-border pt-4">
        {status ? <Standing status={status} /> : <Skeleton className="h-9 w-56" />}
        {status && <NextStep status={status} checking={checking} onCheck={check} />}
      </div>

      <div className="mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <label htmlFor={`${id}-auto`} className="text-body font-medium text-fg">
            Check automatically
          </label>
          <p id={`${id}-auto-hint`} className="mt-0.5 text-caption text-fg-secondary">
            Looks for a new version 30 seconds after Halfdesk starts, then every 4 hours. Nothing downloads until you choose to. A check sends only the version,
            your system and the channel.
          </p>
        </div>
        {status ? (
          <Switch
            id={`${id}-auto`}
            aria-describedby={`${id}-auto-hint`}
            className="mt-1"
            checked={status.settings.autoCheck}
            disabled={off}
            onCheckedChange={(autoCheck) => change({ autoCheck })}
          />
        ) : (
          <Skeleton className="mt-1 h-4 w-7" />
        )}
      </div>

      <div className="mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <label htmlFor={`${id}-channel`} className="text-body font-medium text-fg">
            Channel
          </label>
          <p id={`${id}-channel-hint`} className="mt-0.5 text-caption text-fg-secondary">
            {channels.find((channel) => channel.value === (status?.settings.channel ?? 'stable'))?.hint}
          </p>
        </div>
        {status ? (
          <Select value={status.settings.channel} disabled={off} onValueChange={(next) => next !== status.settings.channel && change({ channel: next as UpdateChannel })}>
            <SelectTrigger id={`${id}-channel`} aria-describedby={`${id}-channel-hint`} className="w-36 shrink-0" {...channelMenu.trigger}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent instant={channelMenu.instant} {...channelMenu.content}>
              {channels.map((channel) => (
                <SelectItem key={channel.value} value={channel.value}>
                  {channel.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Skeleton className="h-8 w-36 shrink-0" />
        )}
      </div>
      {error && (
        <Notice tone="failed" className="mt-3">
          Couldn’t change the update settings: {error}
        </Notice>
      )}
    </section>
  );
}

/** Where the update stands, in a line and a caption. */
function Standing({ status }: { status: UpdateStatus }) {
  const { title, detail } = standing(status);
  return (
    <div className="min-w-0 flex-1">
      <p className="flex items-center gap-2 text-body font-medium text-fg tabular-nums">
        {(status.phase === 'error' || (status.phase === 'ready' && status.message)) && <StatusDot tone="failed" />}
        <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
      </p>
      {detail && <p className="mt-0.5 max-h-24 overflow-y-auto text-caption text-fg-secondary tabular-nums [overflow-wrap:anywhere]">{detail}</p>}
      {status.phase === 'downloading' && <Meter value={(status.percent ?? 0) / 100} label="Download progress" className="mt-2 max-w-64" />}
    </div>
  );
}

function standing(status: UpdateStatus): { title: string; detail: string | null } {
  const checked = status.lastChecked ? `Checked ${formatAgo(status.lastChecked)}.` : 'Not checked yet.';
  const size = status.bytes ? `${downloadSize(status.bytes)}. ` : '';
  switch (status.phase) {
    case 'unsupported':
      return { title: 'Updates are off in this build', detail: status.message };
    case 'idle':
      return { title: status.lastChecked ? 'Up to date' : 'Not checked yet', detail: status.lastChecked ? checked : null };
    case 'checking':
      return { title: 'Checking for updates…', detail: null };
    case 'available':
      return {
        title: `Version ${status.version} is available`,
        detail: status.manualUrl ? `${size}This Mac can’t install updates by itself yet: Download opens the new version in your browser.` : `${size}${checked}`,
      };
    case 'downloading':
      return { title: `Downloading ${status.version}`, detail: `${status.percent ?? 0}%${status.bytes ? ` of ${downloadSize(status.bytes)}` : ''}` };
    case 'ready':
      // A message here is why the last restart didn't install it.
      return { title: `Version ${status.version} is ready`, detail: status.message ?? 'Restart Halfdesk to finish. It opens again by itself.' };
    case 'error':
      return { title: status.version ? `Version ${status.version} didn’t download` : 'Couldn’t check for updates', detail: status.message };
  }
}

/** The one action that moves the update on: check, review it (in the Update dialog), or restart into it. */
function NextStep({ status, checking, onCheck }: { status: UpdateStatus; checking: boolean; onCheck: () => void }) {
  switch (status.phase) {
    case 'available':
      return <Button className="shrink-0" onClick={openUpdateDialog}>Review update</Button>;
    case 'downloading':
      return <Button className="shrink-0" onClick={openUpdateDialog}>Show download</Button>;
    case 'ready':
      return <Button className="shrink-0" onClick={() => void restartToUpdate()}>Restart to update</Button>;
    default:
      return (
        <LoadingButton className="shrink-0" loading={checking || status.phase === 'checking'} disabled={status.phase === 'unsupported'} onClick={onCheck}>
          Check now
        </LoadingButton>
      );
  }
}
