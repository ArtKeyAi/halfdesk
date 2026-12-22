import type { AgentInfo, DownloadProgress, ProviderInfo } from '@halfdesk/types';
import { ChevronDown, ChevronUp, Plus, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Badge,
  Button,
  formatBytes,
  Input,
  Kbd,
  LoadingButton,
  Meter,
  Notice,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@halfdesk/ui';
import { platform } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';
import { useHotkey } from '@/lib/use-hotkey';
import { groupLabel, groupOrder, matches } from './describe';
import { EndpointDialog } from './endpoint-dialog';
import { ProviderRow } from './provider-row';
import { UseDialog } from './use-dialog';
import { useProviders } from './use-providers';

/** Beyond this many presets, the rest fold under "Show all" until the user searches or asks. */
const FOLD_AT = 8;
const findKey = platform === 'darwin' ? '⌘F' : 'Ctrl+F';

/**
 * Model providers on the Agents page (M6f), in place of the engine's own row, which never shows: servers on this
 * computer first, then the providers a key connects, then the user's own endpoints, with a search over all of them.
 * Each connected provider's Use makes its models the default, with a model for each kind of work.
 */
export function ProvidersSection({
  engine,
  download,
  primary,
  checks,
}: {
  /** The engine's agent entry: its default flag. */
  engine: AgentInfo | null;
  /** The engine's first download (`agents.download` for `opencode`). */
  download: DownloadProgress | null;
  /** Nothing else on the page moves the user forward: the first provider's Use gets the screen's primary. */
  primary: boolean;
  /** Grows with each "Check again", which reads the providers again too. */
  checks: number;
}) {
  const headingId = useId();
  // Opening the page asks the server for newer default models too.
  const { state, error, load, take } = useProviders(true, { refresh: true });
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [dialog, setDialog] = useState<{ provider: ProviderInfo | null; open: boolean; instant: boolean } | null>(null);
  const [use, setUse] = useState<{ provider: ProviderInfo; open: boolean; instant: boolean } | null>(null);
  const [useError, setUseError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (checks > 0) void load();
  }, [checks, load]);

  const openDialog = (provider: ProviderInfo | null, trigger: HTMLElement | null, instant: boolean) => {
    returnTo.current = trigger;
    setDialog({ provider, open: true, instant });
  };
  const openUse = (provider: ProviderInfo, trigger: HTMLElement | null, instant: boolean) => {
    returnTo.current = trigger;
    setUse({ provider, open: true, instant });
  };
  const returnFocus = () => {
    const target = returnTo.current;
    requestAnimationFrame(() => {
      if (target?.isConnected) target.focus();
      else search.current?.focus();
    });
  };

  useHotkey(
    'f',
    () => {
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) return;
      search.current?.focus();
      search.current?.select();
    },
    { mod: true, enabled: state !== null },
  );
  useHotkey('n', () => openDialog(null, null, true), { enabled: state !== null && dialog?.open !== true });

  const downloading = download?.state === 'downloading' || download?.state === 'verifying';
  const engineReady = state?.engine.installed ?? false;
  const engineError = state?.engine.error ?? (download?.state === 'failed' ? (download.error ?? 'The download stopped without a reason.') : null);
  const isDefault = engine?.isDefault ?? false;
  const inUse = state?.inUse ?? null;
  // The screen's primary goes to the first provider that can be used, while none is.
  const firstUsable = (state?.providers ?? []).find((provider) => provider.connected && provider.models.length > 0 && !provider.error)?.id ?? null;

  const retryEngine = async () => {
    setRetrying(true);
    try {
      const result = await call('agents.install', { agentId: 'opencode' });
      if (!result.started) setUseError(result.error ?? 'The download didn’t start.');
    } catch (cause) {
      setUseError(errorMessage(cause));
    } finally {
      setRetrying(false);
    }
  };

  const searching = query.trim() !== '';
  const providers = state?.providers ?? [];
  const shownCount = providers.filter((provider) => matches(provider, query)).length;

  return (
    <section aria-labelledby={headingId} className="col-span-3 mt-12 grid grid-cols-subgrid">
      <div className="col-span-3 max-w-[640px]">
        <h2 id={headingId} className="flex items-center gap-2 text-title-sm text-fg">
          Model providers
          {isDefault && !inUse && <Badge>Default</Badge>}
        </h2>
        <p className="mt-0.5 text-body text-fg-secondary">
          Run suites on models from a provider, with your own key, or on models running on this computer.
          {state && !engineReady && !downloading && !engineError && ' The first connect downloads what Halfdesk needs to run them.'}
        </p>
      </div>

      <div className="col-span-3 mt-4 flex flex-wrap items-center gap-x-2 gap-y-3">
        <div className="relative w-full max-w-[320px]">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          <Input
            ref={search}
            aria-label="Search providers"
            placeholder="Search providers"
            value={query}
            disabled={!state}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              // The first Escape clears the search, the next leaves the field.
              event.preventDefault();
              if (query) setQuery('');
              else event.currentTarget.blur();
            }}
            className="pr-16 pl-8"
          />
          {!query && (
            <Kbd aria-hidden className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">
              {findKey}
            </Kbd>
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="sm" disabled={!state} onClick={(event) => openDialog(null, event.currentTarget, event.detail === 0)}>
                <Plus strokeWidth={1.75} aria-hidden />
                Add a provider
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end" className="flex items-center gap-2">
              Any OpenAI-compatible endpoint <Kbd variant="inverse">N</Kbd>
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {(downloading || engineError || useError) && (
        <div className="col-span-3 mt-4 flex max-w-[640px] flex-col gap-2">
          {downloading && download && <EngineDownload download={download} />}
          {!downloading && engineError && (
            <Notice
              tone="failed"
              action={
                <LoadingButton size="sm" aria-label="Try again" loading={retrying} onClick={() => void retryEngine()}>
                  Try again
                </LoadingButton>
              }
            >
              Model providers can’t run: {engineError}
            </Notice>
          )}
          {useError && <Notice tone="failed">{useError}</Notice>}
        </div>
      )}

      {!state && error ? (
        <Notice
          tone="failed"
          className="col-span-3 mt-5"
          action={
            <Button size="sm" onClick={() => void load()}>
              Try again
            </Button>
          }
        >
          Couldn’t list the providers: {error}
        </Notice>
      ) : !state ? (
        <ProvidersSkeleton />
      ) : searching && shownCount === 0 ? (
        <div className="col-span-3 mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-6">
          <p className="min-w-0 text-body text-fg-secondary [overflow-wrap:anywhere]">No provider’s name or description has “{query.trim()}”.</p>
          <Button
            size="sm"
            onClick={() => {
              setQuery('');
              search.current?.focus();
            }}
          >
            Clear search
          </Button>
        </div>
      ) : (
        groupOrder.map((kind) => {
          const all = providers.filter((provider) => provider.kind === kind);
          const found = all.filter((provider) => matches(provider, query));
          if (searching && found.length === 0) return null;
          const folds = kind === 'preset' && !searching && found.length > FOLD_AT + 2;
          const rows = folds && !expanded ? found.slice(0, FOLD_AT) : found;
          return (
            <div key={kind} className="col-span-3 mt-6 grid grid-cols-subgrid">
              <h3 className="col-span-3 mb-2 text-label text-fg-secondary">{groupLabel[kind]}</h3>
              {rows.length === 0 ? (
                <p className="col-span-3 border-t border-border pt-3 text-caption text-fg-tertiary">
                  {kind === 'custom'
                    ? 'Endpoints you add show here: a company gateway, a vLLM or LiteLLM server, any OpenAI-compatible address.'
                    : 'None in this build.'}
                </p>
              ) : (
                <ul aria-label={groupLabel[kind]} className="col-span-3 grid grid-cols-subgrid border-t border-border">
                  {rows.map((provider) => (
                    <ProviderRow
                      key={provider.id}
                      provider={provider}
                      engineReady={engineReady}
                      disabled={downloading}
                      inUse={inUse === provider.id}
                      instead={state?.instead ?? null}
                      primaryUse={primary && !inUse && !isDefault && provider.id === firstUsable}
                      onState={take}
                      onEdit={(trigger, instant) => openDialog(provider, trigger, instant)}
                      onUse={(trigger, instant) => openUse(provider, trigger, instant)}
                    />
                  ))}
                </ul>
              )}
              {folds && (
                <Button variant="ghost" size="sm" className="col-span-3 mt-2 -ml-2 justify-self-start" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
                  {expanded ? <ChevronUp strokeWidth={1.75} aria-hidden /> : <ChevronDown strokeWidth={1.75} aria-hidden />}
                  {expanded ? 'Show fewer' : `Show all ${found.length} providers`}
                </Button>
              )}
            </div>
          );
        })
      )}

      {dialog && (
        <EndpointDialog
          key={`${dialog.provider?.id ?? 'new'}`}
          open={dialog.open}
          instant={dialog.instant}
          provider={dialog.provider}
          others={providers}
          onState={take}
          onOpenChange={(open) => setDialog((current) => current && { ...current, open })}
          returnFocus={returnFocus}
        />
      )}

      {use && (
        <UseDialog
          key={use.provider.id}
          open={use.open}
          instant={use.instant}
          provider={providers.find((provider) => provider.id === use.provider.id) ?? use.provider}
          inUse={inUse === use.provider.id}
          onState={take}
          onOpenChange={(open) => setUse((current) => current && { ...current, open })}
          returnFocus={returnFocus}
        />
      )}
    </section>
  );
}

/** The engine's first download: how far it got, in place of a terminal. */
function EngineDownload({ download }: { download: DownloadProgress }) {
  const total = download.totalBytes;
  const verifying = download.state === 'verifying';
  return (
    <div className="appear flex max-w-[480px] flex-col gap-1.5" role="status">
      <p className="text-body text-fg">Getting model providers ready</p>
      <Meter label={verifying ? 'Checking the download' : 'Download progress'} value={verifying ? 1 : total ? download.receivedBytes / total : null} />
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

/** Rows shaped like the real ones, so nothing jumps when the list arrives. */
function ProvidersSkeleton() {
  return (
    <div aria-busy aria-label="Listing the providers" className="col-span-3 mt-6 grid grid-cols-subgrid">
      <Skeleton className="col-span-3 mb-3 h-3 w-28" />
      <ul className="col-span-3 grid grid-cols-subgrid border-t border-border">
        {[0, 1, 2].map((row) => (
          <li key={row} className="col-span-3 grid grid-cols-subgrid items-center border-b border-border py-3">
            <div className="flex flex-col gap-1.5 py-0.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3 w-40" />
            </div>
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-7 w-16" />
          </li>
        ))}
      </ul>
    </div>
  );
}
