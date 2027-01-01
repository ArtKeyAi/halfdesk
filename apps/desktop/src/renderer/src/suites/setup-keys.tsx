import type { KeyInfo, SuiteSetup } from '@halfdesk/types';
import { Check, KeyRound } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Button, Combobox, Input, LoadingButton, Notice, plural, Spinner, type ComboboxOption } from '@halfdesk/ui';
import { allNames, suiteNames, usesOf } from '@/environment/key-uses';
import { call, errorMessage } from '@/lib/data';
import { KeychainNotice } from '@/environment/keychain-notice';
import { freeKeyName, keyNameFor } from './setup-schema';

type SetupKey = SuiteSetup['keys'][number];

/**
 * The keys a suite declares, each linked to a key in the keychain the whole app shares. A stored key with the same
 * name is offered first; any other saved key can be picked instead ("Use a saved key"), or a new value typed here goes
 * straight to the keychain with `keys.set` and only its name is linked. A link is by name, not a copy, so a new value
 * for a saved key reaches every suite that uses it. A typed value never leaves this field any other way, and the
 * field clears once it's stored.
 */
export function SetupKeys({
  keys,
  stored,
  suiteId,
  suiteName,
  onBind,
}: {
  keys: SetupKey[];
  /** The keychain's keys, names only, with the suites that use each. Null while loading. */
  stored: KeyInfo[] | null;
  suiteId: string;
  suiteName: string;
  onBind: (name: string, keyName: string | null) => Promise<void>;
}) {
  return (
    <ul aria-label="Keys" className="flex flex-col gap-4">
      {keys.map((key) => (
        <KeyRow key={key.name} entry={key} stored={stored} suiteId={suiteId} suiteName={suiteName} onBind={onBind} />
      ))}
    </ul>
  );
}

function KeyRow({
  entry,
  stored,
  suiteId,
  suiteName,
  onBind,
}: {
  entry: SetupKey;
  stored: KeyInfo[] | null;
  suiteId: string;
  suiteName: string;
  onBind: (name: string, keyName: string | null) => Promise<void>;
}) {
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="min-w-0 font-mono text-mono text-fg [overflow-wrap:anywhere]">{entry.name}</span>
        <span className="shrink-0 text-caption text-fg-tertiary">{entry.required ? 'Required' : 'Optional'}</span>
      </div>
      {(entry.title !== entry.name || entry.description) && (
        <p
          dir="auto"
          className="line-clamp-3 text-caption text-fg-secondary [overflow-wrap:anywhere]"
          title={[entry.title !== entry.name ? entry.title : null, entry.description].filter(Boolean).join(' · ')}
        >
          {entry.title !== entry.name && entry.title}
          {entry.title !== entry.name && entry.description && ' · '}
          {entry.description}
        </p>
      )}
      <KeyLink entry={entry} stored={stored} suiteId={suiteId} suiteName={suiteName} onBind={onBind} />
    </li>
  );
}

/**
 * How one declared key gets its value: the stored key it uses (with Change), or the ways to link one: the same-named
 * stored key, any other saved key, or a new value pasted here. Connect shows it inside a key's row. `startChanging`
 * opens the other ways at once, and `onCancel` is told when the user backs out of them.
 */
export function KeyLink({
  entry,
  stored,
  suiteId,
  suiteName,
  onBind,
  startChanging = false,
  onCancel,
}: {
  entry: SetupKey;
  stored: KeyInfo[] | null;
  suiteId: string;
  suiteName: string;
  onBind: (name: string, keyName: string | null) => Promise<void>;
  startChanging?: boolean;
  onCancel?: () => void;
}) {
  const fieldId = useId();
  const pickerId = useId();
  const [changing, setChanging] = useState(startChanging);
  // While a same-named key is offered, the other ways (a saved key, a new value) wait behind "Use another key".
  const [choosing, setChoosing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'use' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saved = stored ?? [];
  const names = new Set(saved.map((key) => key.name));
  const wanted = keyNameFor(entry.name);
  const sameName = names.has(wanted) ? wanted : null;
  // A new value never replaces a stored key other suites may use: it gets a free name.
  const saveAs = freeKeyName(wanted, names);
  const ready = entry.boundTo !== null && entry.stored && !changing;
  const usesOfKey = (name: string | null) =>
    usesOf(
      saved.find((key) => key.name === name),
      suiteId,
    );
  const others = usesOfKey(entry.boundTo);
  const sameNameUses = usesOfKey(sameName);

  const reset = () => {
    setChanging(false);
    setChoosing(false);
    setValue('');
  };
  const cancel = () => {
    reset();
    onCancel?.();
  };

  const use = async (keyName: string) => {
    if (busy) return;
    setBusy('use');
    setError(null);
    try {
      await onBind(entry.name, keyName);
      reset();
    } catch (cause) {
      setError(`Couldn’t use it: ${errorMessage(cause)}`);
    } finally {
      setBusy(null);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!value || busy) return;
    setBusy('save');
    setError(null);
    try {
      await call('keys.set', { name: saveAs, value, label: `${suiteName}: ${entry.title}`.slice(0, 200) });
      setValue('');
      await onBind(entry.name, saveAs);
      reset();
    } catch (cause) {
      setError(`Couldn’t save it: ${errorMessage(cause)}`);
    } finally {
      setBusy(null);
    }
  };

  // The same-named key first, then the rest by name. Each says what it's for and who else uses it.
  const options: ComboboxOption[] = [...saved]
    .sort((a, b) => Number(b.name === sameName) - Number(a.name === sameName))
    .map((key) => {
      const uses = usesOfKey(key.name);
      // One line each in a narrow list: a name for one suite, a count for more.
      const used = uses.length === 1 ? `Used by ${uses[0]!.name}` : uses.length > 1 ? `Used by ${plural(uses.length, 'suite', 'suites')}` : null;
      const about = [key.name === sameName ? 'Same name' : null, key.label, used];
      return { value: key.name, label: key.name, description: about.filter(Boolean).join(' · ') || null };
    });

  const offerSameName = sameName !== null && !choosing && !changing;

  return (
    <div className="min-w-0">
      {ready ? (
        // While the keychain can't be read, its notice stands in for the tick: the run needs the key's value.
        <KeychainNotice className="mt-2">
          <div className="mt-2 flex min-w-0 items-start gap-2">
            <Check className="mt-px size-4 shrink-0 text-status-running" strokeWidth={1.75} aria-hidden />
            <div className="min-w-0 flex-1 text-caption">
              <p className="text-fg-secondary [overflow-wrap:anywhere]">
                Uses <span className="font-mono text-fg">{entry.boundTo}</span> from your keychain
              </p>
              {others.length > 0 && (
                <p className="mt-0.5 line-clamp-2 text-fg-tertiary [overflow-wrap:anywhere]" title={allNames(others)}>
                  Also used by {suiteNames(others)}
                </p>
              )}
            </div>
            <Button variant="ghost" size="sm" className="-mt-1.5 -mr-2 shrink-0" onClick={() => setChanging(true)}>
              Change
            </Button>
          </div>
        </KeychainNotice>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          {entry.boundTo && !entry.stored && (
            <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
              It used <span className="font-mono text-fg">{entry.boundTo}</span>, which isn’t in your keychain any more.
            </p>
          )}
          {offerSameName ? (
            <>
              <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
                Your keychain already has <span className="font-mono text-fg">{sameName}</span>.
                {sameNameUses.length > 0 && ` Used by ${suiteNames(sameNameUses)}.`}
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <LoadingButton size="sm" loading={busy === 'use'} aria-label={`Use stored key ${sameName}`} onClick={() => void use(sameName)}>
                  <KeyRound strokeWidth={1.75} aria-hidden />
                  Use stored key
                </LoadingButton>
                <button type="button" onClick={() => setChoosing(true)} className="text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
                  Use another key
                </button>
              </div>
            </>
          ) : (
            <>
              {saved.length > 0 && (
                <div className="flex flex-col gap-1">
                  <label htmlFor={pickerId} className="sr-only">
                    Saved key for {entry.name}
                  </label>
                  <Combobox
                    id={pickerId}
                    value={changing ? (entry.boundTo ?? '') : ''}
                    onValueChange={(keyName) => (changing && keyName === entry.boundTo ? reset() : void use(keyName))}
                    options={options}
                    placeholder="Use a saved key"
                    searchLabel="Find a saved key"
                    noun={['saved key', 'saved keys']}
                  />
                  {busy === 'use' && (
                    <p aria-live="polite" className="flex items-center gap-1.5 text-caption text-fg-tertiary">
                      <Spinner />
                      Linking it…
                    </p>
                  )}
                </div>
              )}
              <KeychainNotice />
              <form onSubmit={save} className="flex flex-col gap-1.5">
                <label htmlFor={fieldId} className="sr-only">
                  New value for {entry.name}
                </label>
                <div className="flex gap-2">
                  <Input
                    id={fieldId}
                    type="password"
                    autoComplete="off"
                    value={value}
                    maxLength={4096}
                    placeholder={saved.length > 0 ? 'Or paste a new key' : 'Paste the key'}
                    disabled={busy !== null}
                    invalid={Boolean(error)}
                    onChange={(event) => setValue(event.target.value)}
                  />
                  <LoadingButton type="submit" loading={busy === 'save'} disabled={!value}>
                    Save
                  </LoadingButton>
                </div>
                <p className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">
                  A new key goes straight to your keychain as <span className="font-mono">{saveAs}</span>. Agents get it only while a run is going.
                </p>
              </form>
              {(choosing || changing || onCancel) && (
                <button type="button" onClick={cancel} className="self-start text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
                  Cancel
                </button>
              )}
            </>
          )}
        </div>
      )}
      {error && (
        <Notice tone="failed" className="mt-2">
          {error}
        </Notice>
      )}
    </div>
  );
}
