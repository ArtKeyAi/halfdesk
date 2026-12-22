import type { ImportInfo, ImportSource, RegistryEntry } from '@halfdesk/types';
import { ArrowLeft, Search, SearchX, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, cn, DialogDescription, DialogTitle, Input, LoadingButton, Segmented, Skeleton, Spinner, Textarea } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { useReaderLine } from './use-reader';

const MIN_QUERY = 3;

/**
 * Skill to a suite's other source: an MCP server, found in the official registry or pasted as a config. Either one
 * becomes a one-step suite that gives its agent the server.
 */
export function McpSource({
  onBack,
  onStarted,
  onClose,
}: {
  onBack: () => void;
  onStarted: (info: ImportInfo, fromKeyboard: boolean) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'registry' | 'paste'>('registry');
  const [text, setText] = useState('');
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const search = useRegistrySearch();
  const reader = useReaderLine();

  const start = async (source: ImportSource, key: string, fromKeyboard: boolean) => {
    if (starting) return;
    setStarting(key);
    setError(null);
    try {
      onStarted(await call('imports.start', { source, intent: 'convert' }), fromKeyboard);
    } catch (cause) {
      setError(errorMessage(cause));
      setStarting(null);
    }
  };

  const importPasted = (fromKeyboard: boolean) => {
    const value = text.trim();
    try {
      JSON.parse(value);
    } catch (cause) {
      setError(`That isn’t valid JSON: ${errorMessage(cause)}`);
      return;
    }
    void start({ type: 'mcpConfig', text: value }, 'paste', fromKeyboard);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start gap-2 px-6 pt-6">
        <Button variant="ghost" size="sm" className="-ml-2 w-7 shrink-0 px-0" aria-label="Back to the source picker" onClick={onBack}>
          <ArrowLeft strokeWidth={1.75} />
        </Button>
        <div className="min-w-0">
          <DialogTitle>MCP server to a suite</DialogTitle>
          <DialogDescription className="mt-1">It becomes a suite whose agent can use the server.</DialogDescription>
        </div>
      </div>

      <div className="px-6 pt-4">
        <Segmented
          aria-label="Where the server comes from"
          value={tab}
          onValueChange={(next) => {
            setTab(next);
            setError(null);
          }}
          options={[
            { value: 'registry', label: 'Search the registry' },
            { value: 'paste', label: 'Paste a config' },
          ]}
        />
      </div>

      {tab === 'registry' ? (
        <>
          <div className="relative mx-6 mt-3">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            <Input
              autoFocus
              type="search"
              aria-label="Search the MCP Registry"
              value={search.query}
              maxLength={200}
              placeholder="github, notion, browser…"
              className="pl-8"
              onChange={(event) => search.setQuery(event.target.value)}
            />
            {search.loading && <Spinner className="absolute top-2.5 right-2.5 text-fg-tertiary" />}
          </div>
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto border-t border-border px-3 py-2" aria-live="polite">
            <Results search={search} starting={starting} onChoose={(entry) => void start({ type: 'mcpRegistry', name: entry.name }, entry.name, false)} />
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-6 pt-3 pb-4">
          <label htmlFor="mcp-config" className="mb-1.5 text-label text-fg">
            Server config
          </label>
          <Textarea
            id="mcp-config"
            autoFocus
            value={text}
            maxLength={20000}
            spellCheck={false}
            invalid={Boolean(error)}
            placeholder={'{ "mcpServers": { "github": { "command": "npx", "args": ["-y", "…"] } } }'}
            className="min-h-0 flex-1 resize-none font-mono text-mono"
            onChange={(event) => {
              setText(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && text.trim()) {
                event.preventDefault();
                importPasted(true);
              }
            }}
          />
          <p className="mt-1.5 text-caption text-fg-tertiary">A .mcp.json, or a server.json from the registry. Keys in it are replaced by references.</p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-6 py-4">
        {!error && <p className="mr-auto min-w-0 flex-1 text-caption text-pretty text-fg-secondary">{reader}</p>}
        {error && (
          <p role="alert" className="mr-auto min-w-0 flex-1 text-caption text-fg [overflow-wrap:anywhere]">
            <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-status-failed align-middle" />
            {error}
          </p>
        )}
        <Button onClick={onClose}>Cancel</Button>
        {tab === 'paste' && (
          <LoadingButton variant="primary" loading={starting === 'paste'} disabled={!text.trim()} onClick={(event) => importPasted(event.detail === 0)}>
            Turn into a suite
          </LoadingButton>
        )}
      </div>
    </div>
  );
}

type SearchState = ReturnType<typeof useRegistrySearch>;

/** A debounced registry search: nothing under three characters, and a late answer never replaces a newer one. */
function useRegistrySearch() {
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<RegistryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const trimmed = query.trim();

  useEffect(() => {
    const id = ++seq.current;
    if (trimmed.length < MIN_QUERY) {
      setEntries(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      call('mcp.search', { query: trimmed, cursor: null }).then(
        (page) => {
          if (id !== seq.current) return;
          setEntries(page.entries);
          setError(null);
          setLoading(false);
        },
        (cause: unknown) => {
          if (id !== seq.current) return;
          setError(errorMessage(cause));
          setLoading(false);
        },
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [trimmed]);

  return { query, setQuery, trimmed, entries, loading, error };
}

function Results({ search, starting, onChoose }: { search: SearchState; starting: string | null; onChoose: (entry: RegistryEntry) => void }) {
  if (search.trimmed.length < MIN_QUERY) {
    return (
      <Hint icon={Search} title="Search by name or purpose">
        Type at least {MIN_QUERY} characters, like <span className="font-mono text-fg">github</span> or{' '}
        <span className="font-mono text-fg">browser</span>.
      </Hint>
    );
  }
  if (search.error && !search.entries) {
    return (
      <Hint icon={TriangleAlert} title="The registry didn't answer">
        {search.error}
      </Hint>
    );
  }
  if (!search.entries) {
    return (
      <ul aria-label="Searching" aria-busy className="flex flex-col">
        {[0, 1, 2].map((row) => (
          <li key={row} className="flex flex-col gap-1.5 px-3 py-3">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="h-3 w-full max-w-[360px]" />
          </li>
        ))}
      </ul>
    );
  }
  if (search.entries.length === 0) {
    return (
      <Hint icon={SearchX} title={`No servers match “${search.trimmed}”`}>
        Try another word, or paste the server’s config instead.
      </Hint>
    );
  }
  return (
    <ul aria-label="Registry servers" className={cn('flex flex-col', search.loading && 'opacity-60')}>
      {search.entries.map((entry) => (
        <li key={`${entry.name}@${entry.version}`}>
          <button
            type="button"
            disabled={starting !== null}
            aria-busy={starting === entry.name || undefined}
            onClick={() => onChoose(entry)}
            className="flex w-full min-w-0 items-start gap-3 rounded-sm px-3 py-2.5 text-left transition-colors duration-120 ease-out enabled:hover:bg-bg-muted"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-body font-medium text-fg">{entry.title ?? entry.name}</span>
              <span className="line-clamp-2 text-caption text-fg-secondary [overflow-wrap:anywhere]">{entry.description}</span>
              {entry.title && (
                <span className="truncate font-mono text-caption text-fg-tertiary" title={entry.name}>
                  {entry.name}
                </span>
              )}
            </span>
            {starting === entry.name && <Spinner className="mt-1 text-fg-tertiary" />}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Hint({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <Icon className="size-5 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <p className="mt-3 text-body font-medium text-balance text-fg [overflow-wrap:anywhere]">{title}</p>
      <p className="mt-1 max-w-[400px] text-body text-balance text-fg-secondary [overflow-wrap:anywhere]">{children}</p>
    </div>
  );
}
