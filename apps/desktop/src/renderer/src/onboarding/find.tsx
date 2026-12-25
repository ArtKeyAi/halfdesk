import type { McpFind, McpProposal, McpProposalSlot } from '@halfdesk/types';
import { ArrowUpRight, LogIn, SearchX } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Badge, Button, cn, Input, LoadingButton, Notice, StatusDot } from '@halfdesk/ui';
import { describeTransport } from '@/environment/bindings';
import { useMayFocus } from '@/lib/may-focus';
import { KeychainNotice } from '@/environment/keychain-notice';
import { httpsLink } from './describe';

export type FindBusy = 'add' | 'signIn' | 'discard' | 'again' | 'keys' | null;
/** `keys`: the server is added and asks for its keys. `instead`: the user picked a key over the sign-in. */
export type KeysMode = 'keys' | 'instead' | null;

/**
 * What "Find it for me" turned up, under its row (Connect round 2): a proposal card, the keys a just-added server
 * still needs, or the honest line for a search that found nothing. Nothing runs before Add or Sign in.
 */
export function FindPanel({
  find,
  title,
  primary,
  busy,
  error,
  keysMode,
  instant,
  onAdd,
  onSignIn,
  onKeysInstead,
  onDiscard,
  onSearchAgain,
  onSaveKeys,
  onCloseKeys,
}: {
  find: McpFind;
  /** The need's title, for the sentences. */
  title: string;
  primary: boolean;
  busy: FindBusy;
  error: string | null;
  keysMode: KeysMode;
  /** Opened from the keyboard: the key fields appear at once. */
  instant: boolean;
  onAdd: () => void;
  onSignIn: () => void;
  onKeysInstead: () => void;
  onDiscard: () => void;
  onSearchAgain: () => void;
  onSaveKeys: (values: Record<string, string>) => Promise<void>;
  onCloseKeys: () => void;
}) {
  if (find.status === 'failed' || find.status === 'discarded') {
    return (
      <div className="mt-2 flex min-w-0 flex-col gap-2">
        <Notice
          icon={SearchX}
          action={
            <LoadingButton size="sm" className="-my-1" loading={busy === 'again'} onClick={onSearchAgain}>
              Search again
            </LoadingButton>
          }
        >
          {find.status === 'failed'
            ? `The search didn’t find a server for ${title}. ${find.error ?? ''}`.trim()
            : `Not this one. Search again for another, or use the MCP Registry.`}
        </Notice>
        {error && <Notice tone="failed">{error}</Notice>}
      </div>
    );
  }
  const proposal = find.proposal;
  if (!proposal) return null;
  const added = find.status === 'accepted';

  return (
    <section aria-label={`Found for ${title}`} className="appear mt-3 min-w-0 rounded-md border border-border bg-bg p-4">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <p className="min-w-0 text-body font-medium text-fg [overflow-wrap:anywhere]">{proposal.title ?? proposal.name}</p>
        {proposal.title && proposal.title.toLowerCase() !== proposal.name && (
          <span className="max-w-full min-w-0 truncate font-mono text-caption text-fg-tertiary" title={proposal.name}>
            {proposal.name}
          </span>
        )}
        <Badge
          className="ml-auto"
          title={proposal.official ? 'Its registry entry or page belongs to the vendor’s own domain or GitHub organisation.' : 'It isn’t published by the vendor. Check it before you add it.'}
        >
          {proposal.official ? 'Official' : 'Not official'}
        </Badge>
      </div>
      <p className="mt-1 line-clamp-3 text-caption text-fg-secondary [overflow-wrap:anywhere]" title={proposal.why}>
        {proposal.why}
      </p>

      <dl className="mt-3 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-caption">
        <dt className="text-fg-tertiary">Source</dt>
        <dd className="min-w-0">
          <Source proposal={proposal} />
        </dd>
        <dt className="text-fg-tertiary">{proposal.runsLocally ? 'Runs' : 'Connects to'}</dt>
        <dd className="flex min-w-0 items-start gap-2">
          {proposal.runsLocally && <StatusDot tone="waiting" className="mt-1" />}
          <span className="min-w-0">
            {/* In full, however long: it's what the user approves. */}
            <span className="block font-mono text-fg [overflow-wrap:anywhere] select-text">{describeTransport(proposal.transport)}</span>
            {proposal.runsLocally && <span className="block text-fg-tertiary">A command on this computer, run only when an agent uses it</span>}
          </span>
        </dd>
        {proposal.signIn && (
          <>
            <dt className="text-fg-tertiary">Sign-in</dt>
            <dd className="text-fg-secondary">Offers its own sign-in, so no key is needed</dd>
          </>
        )}
        {proposal.slots.length > 0 && !keysMode && (
          <>
            <dt className="text-fg-tertiary">Keys</dt>
            <dd className="min-w-0">
              <ul className="flex flex-col gap-0.5">
                {proposal.slots.map((slot) => (
                  <li key={slot.name} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <span className="min-w-0 font-mono text-fg [overflow-wrap:anywhere]">{slot.name}</span>
                    {(!slot.required || proposal.signIn) && <span className="text-fg-tertiary">Optional</span>}
                    <KeyPage slot={slot} />
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>

      {keysMode ? (
        <KeyFields
          key={keysMode}
          slots={proposal.slots}
          mode={keysMode}
          instant={instant}
          primary={primary}
          saving={busy === 'keys'}
          onSave={onSaveKeys}
          onClose={onCloseKeys}
        />
      ) : (
        !added && (
          <div className="mt-4 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
            <LoadingButton size="sm" variant="ghost" className="mr-auto -ml-2" loading={busy === 'discard'} disabled={busy !== null && busy !== 'discard'} onClick={onDiscard}>
              Not this one
            </LoadingButton>
            {proposal.signIn && proposal.slots.length > 0 && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={onKeysInstead}
                className="shrink-0 text-caption text-fg-secondary underline decoration-border-strong underline-offset-2 transition-colors duration-120 ease-out hover:text-fg disabled:text-fg-disabled"
              >
                Use an API key instead
              </button>
            )}
            {proposal.signIn ? (
              <LoadingButton size="sm" variant={primary ? 'primary' : 'secondary'} loading={busy === 'signIn'} disabled={busy !== null && busy !== 'signIn'} onClick={onSignIn}>
                <LogIn strokeWidth={1.75} aria-hidden />
                Sign in
              </LoadingButton>
            ) : (
              <LoadingButton size="sm" variant={primary ? 'primary' : 'secondary'} loading={busy === 'add'} disabled={busy !== null && busy !== 'add'} onClick={onAdd}>
                Add
              </LoadingButton>
            )}
          </div>
        )
      )}
      {error && (
        <Notice tone="failed" className="mt-3">
          {error}
        </Notice>
      )}
    </section>
  );
}

/** The MCP Registry entry it came from, or the vendor page it read (a link only when it's https). */
function Source({ proposal }: { proposal: McpProposal }) {
  const page = httpsLink(proposal.source.url);
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-fg-secondary">
      {proposal.source.kind === 'registry' ? (
        <>
          MCP Registry
          {proposal.source.registryName && (
            <span className="min-w-0 font-mono text-fg [overflow-wrap:anywhere]">
              {proposal.source.registryName}
            </span>
          )}
        </>
      ) : (
        'A page it read'
      )}
      {page ? (
        <a href={page.href} target="_blank" rel="noreferrer noopener" className="inline-flex min-w-0 items-baseline gap-0.5 text-fg underline decoration-border-strong underline-offset-2 hover:decoration-fg">
          <span className="truncate">{page.host}</span>
          <ArrowUpRight className="size-3 shrink-0 translate-y-px" strokeWidth={1.75} aria-hidden />
        </a>
      ) : (
        proposal.source.url && (
          <span className="min-w-0 truncate text-fg-tertiary" title={proposal.source.url}>
            {proposal.source.url} (not https, not linked)
          </span>
        )
      )}
    </span>
  );
}

function KeyPage({ slot }: { slot: McpProposalSlot }) {
  const page = httpsLink(slot.howToGet);
  if (!page) return null;
  return (
    <a
      href={page.href}
      target="_blank"
      rel="noreferrer noopener"
      title={page.href}
      className="inline-flex shrink-0 items-baseline gap-0.5 text-fg-secondary underline decoration-border-strong underline-offset-2 hover:text-fg"
    >
      Get a key
      <ArrowUpRight className="size-3 translate-y-px" strokeWidth={1.75} aria-hidden />
    </a>
  );
}

/**
 * The keys in place of the card's buttons: after Add for a server that needs them, or for a key over the sign-in.
 * Each goes straight to the keychain under its slot's name.
 */
function KeyFields({
  slots,
  mode,
  instant,
  primary,
  saving,
  onSave,
  onClose,
}: {
  slots: McpProposalSlot[];
  mode: 'keys' | 'instead';
  instant: boolean;
  primary: boolean;
  saving: boolean;
  onSave: (values: Record<string, string>) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const mayFocus = useMayFocus();
  const [values, setValues] = useState<Record<string, string>>({});
  const [tried, setTried] = useState(false);
  // For a key over the sign-in, every slot is a choice: at least one is enough.
  const required = (slot: McpProposalSlot) => mode === 'keys' && slot.required;
  const missing = mode === 'keys' ? slots.filter((slot) => required(slot) && !values[slot.name]) : slots.some((slot) => values[slot.name]) ? [] : slots;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (missing.length > 0 || saving) return;
    void onSave(Object.fromEntries(Object.entries(values).filter(([, value]) => value)));
  };

  return (
    <form onSubmit={submit} className={cn('mt-4 flex flex-col gap-3 border-t border-border pt-3', !instant && 'appear')}>
      <p className="text-caption text-fg-secondary">
        {mode === 'keys' ? 'Added. Now its key: it goes straight to your keychain, and agents get it only while a run is going.' : 'With a key, it’s added without the sign-in. The key goes straight to your keychain.'}
      </p>
      <KeychainNotice />
      {slots.map((slot, index) => (
        <div key={slot.name} className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-${index}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-label text-fg">
            <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{slot.name}</span>
            {mode === 'keys' && !slot.required && <span className="text-caption font-normal text-fg-tertiary">Optional</span>}
            <span className="ml-auto text-caption font-normal">
              <KeyPage slot={slot} />
            </span>
          </label>
          <Input
            id={`${id}-${index}`}
            type="password"
            autoComplete="off"
            autoFocus={index === 0 && mayFocus()}
            value={values[slot.name] ?? ''}
            maxLength={4096}
            placeholder="Paste the key"
            disabled={saving}
            invalid={tried && missing.includes(slot)}
            onChange={(event) => setValues((current) => ({ ...current, [slot.name]: event.target.value }))}
          />
          {slot.description && <p className="line-clamp-2 text-caption text-fg-tertiary [overflow-wrap:anywhere]">{slot.description}</p>}
        </div>
      ))}
      {tried && missing.length > 0 && (
        <p className="text-caption text-status-failed">{mode === 'keys' ? `Paste ${missing.length === 1 ? 'the key' : 'each required key'} first.` : 'Paste a key first.'}</p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
          {mode === 'keys' ? 'Later' : 'Back to sign-in'}
        </Button>
        <LoadingButton type="submit" size="sm" variant={primary ? 'primary' : 'secondary'} loading={saving}>
          {mode === 'keys' ? (slots.length === 1 ? 'Save key' : 'Save keys') : 'Add with this key'}
        </LoadingButton>
      </div>
    </form>
  );
}
