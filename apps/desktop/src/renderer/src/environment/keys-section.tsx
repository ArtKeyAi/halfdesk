import { KeyName, type KeyInfo } from '@halfdesk/types';
import { KeyRound, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger, Button, EmptyState, Field, formatAgo, formatCount, Input, Kbd, LoadingButton, Notice, Skeleton, Tooltip, TooltipContent, TooltipTrigger, useInstant } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { useHotkey } from '@/lib/use-hotkey';
import { allNames, suiteNames } from './key-uses';
import { KeychainNotice } from './keychain-notice';
import { SectionHeader, ShortcutHint } from './section-header';

/** Keys: names and labels only. Values go to the system keychain and never come back. */
export function KeysSection({ draft, onDraftUsed }: { draft: string | null; onDraftUsed: () => void }) {
  const [keys, setKeys] = useState<KeyInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // `instant`: opened from the keyboard, so it appears at once (DESIGN.md: keyboard actions don't animate).
  const [adding, setAdding] = useState<{ name: string; instant: boolean } | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    call('keys.list', {}).then(
      (list) => setKeys([...list].sort((a, b) => a.name.localeCompare(b.name))),
      (error: unknown) => setLoadError(errorMessage(error)),
    );
  }, []);

  useEffect(load, [load]);

  // Another section asked for a key by name (an MCP server's missing key): open the form with it filled in.
  useEffect(() => {
    if (!draft) return;
    setAdding({ name: draft, instant: false });
    setReplacing(null);
    onDraftUsed();
  }, [draft, onDraftUsed]);

  const startAdding = (instant = false) => {
    setReplacing(null);
    setAdding({ name: '', instant });
  };
  useHotkey('n', () => startAdding(true), { enabled: keys !== null && adding === null && replacing === null });

  const saved = (info: KeyInfo) => {
    setKeys((current) => {
      // `keys.set` doesn't say which suites use the key; a new value doesn't change that.
      const usedBy = info.usedBy ?? current?.find((k) => k.name === info.name)?.usedBy;
      return [...(current ?? []).filter((k) => k.name !== info.name), { ...info, usedBy }].sort((a, b) => a.name.localeCompare(b.name));
    });
    setAdding(null);
    setReplacing(null);
  };

  const removed = (name: string) => setKeys((current) => (current ?? []).filter((k) => k.name !== name));

  const empty = keys !== null && keys.length === 0;

  return (
    <section aria-labelledby="keys-title">
      <SectionHeader
        title="Keys"
        actions={
          !empty &&
          keys !== null && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="primary" onClick={() => startAdding()} disabled={adding !== null || replacing !== null}>
                  <Plus strokeWidth={1.75} aria-hidden />
                  Add key
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="end">
                <ShortcutHint label="Add a key" keys={<Kbd variant="inverse">N</Kbd>} />
              </TooltipContent>
            </Tooltip>
          )
        }
      >
        API keys for your agents and MCP servers. Values stay in your system keychain and are never shown again.
      </SectionHeader>
      <span id="keys-title" className="sr-only">
        Keys
      </span>

      {/* Names and labels live in the settings file, so the list reads fine without a keychain. */}
      <KeychainNotice detail className="mt-5" />

      {adding && (
        <KeyForm
          mode="add"
          initialName={adding.name}
          existing={keys ?? []}
          onSaved={saved}
          onCancel={() => setAdding(null)}
          className={adding.instant ? 'mt-5' : 'appear mt-5'}
        />
      )}

      {loadError ? (
        <EmptyState
          icon={TriangleAlert}
          title="Couldn't load your keys"
          action={
            <Button onClick={load}>Try again</Button>
          }
        >
          {loadError}
        </EmptyState>
      ) : keys === null ? (
        <ul aria-label="Loading keys" aria-busy className="mt-5 border-t border-border">
          {[0, 1, 2].map((row) => (
            <li key={row} className="flex h-12 items-center gap-6 border-b border-border">
              <Skeleton className="h-3.5 w-44" />
              <Skeleton className="h-3.5 w-28" />
            </li>
          ))}
        </ul>
      ) : empty && !adding ? (
        <EmptyState
          icon={KeyRound}
          title="No keys yet"
          action={
            <Button variant="primary" onClick={() => startAdding()}>
              <Plus strokeWidth={1.75} aria-hidden />
              Add key
              <Kbd variant="inherit" className="ml-1">
                N
              </Kbd>
            </Button>
          }
        >
          Add a key for OpenRouter, OpenAI or any service an MCP server needs. Link it in a suite’s Setup and that
          suite gets it by name, as an environment variable.
        </EmptyState>
      ) : (
        keys.length > 0 && (
          <ul aria-label="Keys" className="mt-5 grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto_auto] gap-x-6 border-t border-border">
            {keys.map((key) => (
              <KeyRow
                key={key.name}
                info={key}
                replacing={replacing === key.name}
                onReplace={() => {
                  setAdding(null);
                  setReplacing(key.name);
                }}
                onCancel={() => setReplacing(null)}
                onSaved={saved}
                onRemoved={() => removed(key.name)}
                existing={keys}
              />
            ))}
          </ul>
        )
      )}
    </section>
  );
}

function KeyRow({
  info,
  replacing,
  onReplace,
  onCancel,
  onSaved,
  onRemoved,
  existing,
}: {
  info: KeyInfo;
  replacing: boolean;
  onReplace: () => void;
  onCancel: () => void;
  onSaved: (info: KeyInfo) => void;
  onRemoved: () => void;
  existing: KeyInfo[];
}) {
  const now = Date.now();
  // A missing or future timestamp (clock skew) says nothing useful; show nothing, or "just now".
  const updated = info.updatedAt > 0 ? `Updated ${formatAgo(Math.min(info.updatedAt, now), now)}` : null;
  const uses = info.usedBy ?? [];

  return (
    <li className="col-span-4 grid grid-cols-subgrid items-center border-b border-border py-2">
      <span className="min-w-0 py-1 font-mono text-mono text-fg [overflow-wrap:anywhere] select-text">{info.name}</span>
      <span className="flex min-w-0 flex-col">
        {info.label && (
          <span className="truncate text-body text-fg-secondary" title={info.label}>
            {info.label}
          </span>
        )}
        {uses.length > 0 && (
          <span className="truncate text-caption text-fg-tertiary" title={allNames(uses)}>
            Used by {suiteNames(uses)}
          </span>
        )}
      </span>
      <span className="text-caption whitespace-nowrap text-fg-tertiary tabular-nums">{updated}</span>
      <span className="flex items-center justify-end gap-1">
        <Button variant="ghost" size="sm" onClick={onReplace} disabled={replacing}>
          Replace
        </Button>
        <DeleteKey info={info} onRemoved={onRemoved} />
      </span>
      {replacing && (
        <KeyForm
          mode="replace"
          initialName={info.name}
          initialLabel={info.label ?? ''}
          usedBy={uses}
          existing={existing}
          onSaved={onSaved}
          onCancel={onCancel}
          className="appear col-span-4 mt-2 mb-1"
        />
      )}
    </li>
  );
}

function DeleteKey({ info, onRemoved }: { info: KeyInfo; onRemoved: () => void }) {
  const uses = info.usedBy ?? [];
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const instant = useInstant();

  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      await call('keys.delete', { name: info.name });
      setOpen(false);
      onRemoved();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setError(null);
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="sm" className="w-7 px-0" aria-label={`Delete ${info.name}`} {...instant.trigger}>
              <Trash2 strokeWidth={1.75} />
            </Button>
          </AlertDialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">Delete</TooltipContent>
      </Tooltip>
      <AlertDialogContent instant={instant.instant} onEscapeKeyDown={() => instant.setInstant(true)}>
        <AlertDialogTitle>Delete {info.name}?</AlertDialogTitle>
        <AlertDialogDescription>
          It's removed from your system keychain. Agents and MCP servers that use it stop working until you add it again.
          {uses.length > 0 && ` ${uses.length === 1 ? 'This suite links it' : `These ${uses.length} suites link it`} and lose it until you link another key in their Setup:`}
        </AlertDialogDescription>
        {uses.length > 0 && (
          <ul aria-label={`Suites that use ${info.name}`} className="mt-3 flex max-h-40 flex-col gap-1 overflow-y-auto text-body text-fg">
            {uses.map((use) => (
              <li key={use.suiteId} className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 truncate" title={use.name}>
                  {use.name}
                </span>
                {use.keyNames.some((name) => name !== info.name) && (
                  <span className="min-w-0 shrink-[2] truncate font-mono text-caption text-fg-tertiary" title={use.keyNames.join(', ')}>
                    as {use.keyNames.join(', ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {error && (
          <Notice tone="failed" className="mt-3">
            Couldn't delete it: {error}
          </Notice>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button>Cancel</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <LoadingButton
              loading={deleting}
              className="text-status-failed"
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              <Trash2 strokeWidth={1.75} aria-hidden />
              Delete key
            </LoadingButton>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Add a key (name, label, value) or replace one's value. The value field is a password field and is never prefilled. */
function KeyForm({
  mode,
  initialName,
  initialLabel = '',
  usedBy = [],
  existing,
  onSaved,
  onCancel,
  className,
}: {
  mode: 'add' | 'replace';
  initialName: string;
  initialLabel?: string;
  /** Replace: the suites that get the new value. */
  usedBy?: KeyInfo['usedBy'];
  existing: KeyInfo[];
  onSaved: (info: KeyInfo) => void;
  onCancel: () => void;
  className?: string;
}) {
  const id = useId();
  const [name, setName] = useState(initialName);
  const [label, setLabel] = useState(initialLabel);
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameError =
    mode === 'replace' || (!touched && name === '')
      ? null
      : name === ''
        ? 'Give the key a name, such as OPENROUTER_API_KEY.'
        : !KeyName.safeParse(name).success
          ? 'Use capitals, digits and underscores, starting with a letter.'
          : existing.some((key) => key.name === name)
            ? 'A key with this name exists. Use Replace on its row to change its value.'
            : null;
  const ready = (mode === 'replace' || (name !== '' && !nameError)) && value !== '';

  const save = async () => {
    setTouched(true);
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(await call('keys.set', { name, value, label: label.trim() || null }));
    } catch (cause) {
      setError(errorMessage(cause));
      setSaving(false);
    }
  };

  return (
    <form
      aria-label={mode === 'add' ? 'Add a key' : `Replace ${initialName}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) void save();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
      className={`rounded-md border border-border bg-bg-subtle p-4 ${className ?? ''}`}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
        {mode === 'add' && (
          <Field id={`${id}-name`} label="Name" error={nameError}>
            <Input
              id={`${id}-name`}
              autoFocus={initialName === ''}
              value={name}
              invalid={Boolean(nameError)}
              maxLength={64}
              placeholder="OPENROUTER_API_KEY"
              className="font-mono text-mono"
              onBlur={() => setTouched(true)}
              onChange={(event) => setName(event.target.value.toUpperCase().replace(/[\s-]+/g, '_'))}
            />
          </Field>
        )}
        <Field id={`${id}-label`} label="Label" aside="Optional">
          <Input
            id={`${id}-label`}
            value={label}
            maxLength={200}
            placeholder="What it's for"
            onChange={(event) => setLabel(event.target.value)}
          />
        </Field>
        <Field id={`${id}-value`} label={mode === 'add' ? 'Value' : 'New value'}>
          <Input
            id={`${id}-value`}
            type="password"
            autoComplete="off"
            autoFocus={mode === 'replace' || initialName !== ''}
            value={value}
            maxLength={4096}
            placeholder="Paste the key"
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
      </div>
      {error && (
        <Notice tone="failed" className="mt-3">
          Couldn't save the key: {error}
        </Notice>
      )}
      <div className="mt-4 flex items-center justify-end gap-2">
        <p className="mr-auto min-w-0 text-caption text-fg-tertiary [overflow-wrap:anywhere]" title={usedBy.length > 0 ? allNames(usedBy) : undefined}>
          Stored in your system keychain. It won't be shown again.
          {usedBy.length === 1 && ` ${usedBy[0]!.name} gets the new value too.`}
          {usedBy.length > 1 && ` The ${formatCount(usedBy.length)} suites that use it get the new value too.`}
        </p>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <LoadingButton type="submit" variant="primary" loading={saving} disabled={!ready}>
          {mode === 'add' ? 'Save key' : 'Replace value'}
        </LoadingButton>
      </div>
    </form>
  );
}
