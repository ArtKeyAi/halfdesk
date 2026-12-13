import type { AgentAccess, AgentClient, ConnectPreview } from '@halfdesk/types';
import { Plug } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, LoadingButton, Notice, Segmented, Skeleton, Switch } from '@halfdesk/ui';
import { call, errorMessage, listen } from '@/lib/data';
import { trayName } from '@/lib/api';

const clients: Array<{ value: AgentClient; label: string }> = [
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'claude-desktop', label: 'Claude Desktop' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'hermes', label: 'Hermes' },
];
const nameOf = (client: AgentClient) => clients.find((item) => item.value === client)?.label ?? client;

/**
 * Settings → Other agents (2026-12-10): "Let other agents control Halfdesk", off until you turn it on. While it's on,
 * agents on this computer reach Halfdesk through its MCP server (halfdesk-mcp), and Connect an agent writes the entry
 * into Claude Code, Claude Desktop, Cursor or Hermes after showing exactly what it writes where. Spending money,
 * deleting, and changes to gates, keys, domains or MCP servers still wait for your click (in the waiting list).
 */
export function OtherAgentsSection() {
  const id = useId();
  const [access, setAccess] = useState<AgentAccess | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    call('agentAccess.get', {}).then(setAccess, (cause: unknown) => setLoadError(errorMessage(cause)));
    return listen((event) => {
      if (event.name === 'agentAccess.changed') setAccess(event.payload);
    });
  }, []);

  const toggle = async (on: boolean) => {
    setSaving(true);
    setError(null);
    const before = access;
    setAccess((current) => (current ? { ...current, on } : current));
    try {
      setAccess(await call('agentAccess.set', { on }));
    } catch (cause) {
      setAccess(before);
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const connected = access?.connections ?? [];
  const names = [...new Set(connected.map((item) => item.client))];

  return (
    <section aria-labelledby={`${id}-agents`}>
      <h2 id={`${id}-agents`} className="text-title-sm text-fg">
        Other agents
      </h2>
      <p className="mt-0.5 text-body text-fg-secondary">Let Claude Code, Claude Desktop, Cursor, Hermes or another MCP client on this computer use your suites.</p>

      <div className="mt-5 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <label htmlFor={`${id}-on`} className="text-body font-medium text-fg">
            Let other agents control Halfdesk
          </label>
          <p id={`${id}-on-hint`} className="mt-0.5 text-caption text-fg-secondary">
            They can read and change your suites and records, run them, and approve everyday steps such as sending or publishing. Spending money, deleting, and changes
            to gates, keys, domains or MCP servers always wait for your click here.
          </p>
        </div>
        {access ? (
          <Switch id={`${id}-on`} aria-describedby={`${id}-on-hint`} className="mt-1" checked={access.on} disabled={saving} onCheckedChange={(on) => void toggle(on)} />
        ) : (
          <Skeleton className="mt-1 h-4 w-7" />
        )}
      </div>
      {loadError && (
        <Notice tone="failed" className="mt-3">
          Couldn’t read whether other agents can connect: {loadError}
        </Notice>
      )}
      {error && (
        <Notice tone="failed" className="mt-3">
          Couldn’t change it: {error}
        </Notice>
      )}

      {access?.on && (
        <div className="appear mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
          <div className="min-w-0">
            <p className="text-body font-medium text-fg">Connect an agent</p>
            <p className="mt-0.5 text-caption text-fg-secondary" role="status">
              {names.length > 0 ? `Connected now: ${names.join(', ')}.` : 'No agent is connected right now.'} Halfdesk opens in the {trayName} when an agent needs it.
            </p>
          </div>
          <Button className="shrink-0" onClick={() => setConnecting(true)}>
            <Plug strokeWidth={1.75} aria-hidden />
            Connect an agent
          </Button>
        </div>
      )}
      <ConnectDialog open={connecting} onOpenChange={setConnecting} />
    </section>
  );
}

/** Pick an agent, see exactly what is written where, then write it. Nothing is written before the click. */
function ConnectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [client, setClient] = useState<AgentClient>('claude-code');
  const [preview, setPreview] = useState<ConnectPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [done, setDone] = useState<ConnectPreview | null>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setPreview(null);
    setError(null);
    setDone(null);
    call('agentAccess.connectPreview', { client }).then(
      (next) => current && setPreview(next),
      (cause: unknown) => current && setError(errorMessage(cause)),
    );
    return () => {
      current = false;
    };
  }, [open, client]);

  const write = async () => {
    setWriting(true);
    setError(null);
    try {
      setDone(await call('agentAccess.connect', { client }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setWriting(false);
    }
  };

  const blocked = preview?.kind === 'command' && !preview.found;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[600px]">
        <div className="px-6 pt-6">
          <DialogTitle>Connect an agent</DialogTitle>
          <DialogDescription className="mt-1">
            Adds Halfdesk’s MCP server to the agent. It runs from this app, so it needs no Node.js and always matches this version.
          </DialogDescription>
        </div>
        <div className="mt-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto border-t border-border px-6 py-5">
          <Segmented aria-label="Agent" value={client} onValueChange={setClient} options={clients} disabled={writing} />
          {preview ? (
            <div className="flex flex-col gap-2">
              <p className="text-body text-fg [overflow-wrap:anywhere]">
                {preview.kind === 'file' ? (
                  <>
                    {preview.replaces ? 'Replaces the halfdesk entry in ' : 'Adds this to '}
                    <span className="font-mono text-mono">{preview.target}</span>
                    {preview.replaces ? ':' : ', keeping everything else in it (a copy of the file as it was is kept beside it):'}
                  </>
                ) : (
                  <>Runs Claude Code’s own command{preview.replaces ? ', replacing its halfdesk entry' : ''}:</>
                )}
              </p>
              <pre className="max-h-64 overflow-auto rounded-sm border border-border bg-bg-muted px-3 py-2 font-mono text-mono whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
                {preview.text}
              </pre>
              {!preview.found && (
                <p className="text-caption text-fg-secondary">
                  {preview.kind === 'command' ? `${nameOf(client)} isn’t installed on this computer.` : `${nameOf(client)} wasn’t found on this computer; the file is created for when it is.`}
                </p>
              )}
            </div>
          ) : (
            !error && <Skeleton className="h-32 w-full" />
          )}
          {done && (
            <Notice>
              Connected {nameOf(done.client)}. {done.after}
            </Notice>
          )}
          {error && <Notice tone="failed">{error}</Notice>}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-6 py-4">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {done ? 'Done' : 'Cancel'}
          </Button>
          {!done && (
            <LoadingButton variant="primary" loading={writing} disabled={!preview || blocked} onClick={() => void write()}>
              Add to {nameOf(client)}
            </LoadingButton>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
