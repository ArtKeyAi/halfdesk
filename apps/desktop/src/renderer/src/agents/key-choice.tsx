import { KeyName, type KeyInfo } from '@halfdesk/types';
import { useEffect, useState } from 'react';
import { Field, Input, Notice, Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue, Spinner, useInstant } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { KeychainNotice } from '@/environment/keychain-notice';

const NEW_KEY = '__new__';
const NO_KEY = '__none__';

/** "OPENROUTER_API_KEY" for "openrouter", "TEAM_GATEWAY_API_KEY" for "Team gateway". */
export function suggestedKeyName(name: string): string {
  const stem = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'K_$1');
  return `${stem || 'PROVIDER'}_API_KEY`.slice(0, 64);
}

/**
 * Which stored key something uses: one from the keychain, a new one added inline, or (when `optional`) none. A key's
 * value is never shown back. The default is the key already linked, else the one named for it, else none (optional) or
 * a new one: never an unrelated key that happens to be stored.
 */
export function useKeyChoice({ suggested, linked, optional = false, label }: { suggested: string; linked: string | null; optional?: boolean; label: string }) {
  const [keys, setKeys] = useState<KeyInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [newName, setNewName] = useState(suggested);
  const [newValue, setNewValue] = useState('');

  useEffect(() => {
    call('keys.list', {}).then(setKeys, (cause: unknown) => setLoadError(errorMessage(cause)));
  }, []);

  useEffect(() => {
    if (!keys) return;
    setNewName(suggested);
    setChoice(
      (linked && keys.some((key) => key.name === linked) ? linked : null) ??
        keys.find((key) => key.name === suggested)?.name ??
        (optional ? NO_KEY : NEW_KEY),
    );
  }, [keys, suggested, linked, optional]);

  const adding = choice === NEW_KEY;
  const nameCheck = KeyName.safeParse(newName);
  const nameError =
    !adding || newName === ''
      ? null
      : !nameCheck.success
        ? 'Use capitals, digits and underscores, starting with a letter.'
        : keys?.some((key) => key.name === newName)
          ? 'A key with this name exists. Pick it from the list instead.'
          : null;
  const valid = choice !== '' && (!adding || (newName !== '' && !nameError && newValue !== ''));
  /** The key as chosen now, before a new one is stored: null for none (or a new one). */
  const stored = choice === '' || choice === NO_KEY || adding ? null : choice;

  /** Stores a new key first, and keeps it chosen; returns the key's name, or null for none. */
  const resolve = async (): Promise<string | null> => {
    if (choice === NO_KEY) return null;
    if (!adding) return choice;
    const info = await call('keys.set', { name: newName, value: newValue, label });
    setKeys((current) => [...(current ?? []).filter((key) => key.name !== info.name), info]);
    setChoice(info.name);
    setNewValue('');
    return info.name;
  };

  return { keys, loadError, choice, setChoice, adding, newName, setNewName, newValue, setNewValue, nameError, valid, stored, optional, resolve };
}

export type KeyChoice = ReturnType<typeof useKeyChoice>;

/** The key picker and, for a new key, its name and value. */
export function KeyFields({
  id,
  state,
  label = 'Key',
  aside,
  hint,
  forWhat,
  autoFocus,
}: {
  id: string;
  state: KeyChoice;
  label?: string;
  aside?: string;
  hint?: string;
  /** "OpenRouter": the new key's placeholder reads "Paste your OpenRouter key". */
  forWhat: string;
  autoFocus?: boolean;
}) {
  const instant = useInstant();
  if (state.loadError) return <Notice tone="failed">Couldn’t list your keys: {state.loadError}</Notice>;
  if (state.keys === null) {
    return (
      <p className="flex h-8 items-center gap-2 text-caption text-fg-tertiary">
        <Spinner /> Loading your keys
      </p>
    );
  }
  return (
    <>
      <Field id={id} label={label} aside={aside} hint={state.adding ? undefined : hint}>
        <Select value={state.choice} onValueChange={state.setChoice}>
          <SelectTrigger id={id} autoFocus={autoFocus} {...instant.trigger}>
            <SelectValue placeholder="Choose a key" />
          </SelectTrigger>
          <SelectContent instant={instant.instant} {...instant.content}>
            {state.optional && <SelectItem value={NO_KEY}>No key</SelectItem>}
            {state.keys.map((key) => (
              <SelectItem key={key.name} value={key.name} description={key.label}>
                <span className="font-mono text-mono">{key.name}</span>
              </SelectItem>
            ))}
            {(state.keys.length > 0 || state.optional) && <SelectSeparator />}
            <SelectItem value={NEW_KEY}>Add a new key</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {state.adding && (
        <div className="appear flex flex-col gap-3">
          <KeychainNotice />
          <Field id={`${id}-name`} label="Key name" error={state.nameError}>
            <Input
              id={`${id}-name`}
              value={state.newName}
              invalid={Boolean(state.nameError)}
              maxLength={64}
              className="font-mono text-mono"
              onChange={(event) => state.setNewName(event.target.value.toUpperCase().replace(/[\s-]+/g, '_'))}
            />
          </Field>
          <Field id={`${id}-value`} label="Value" hint="Stored in your system keychain. It won’t be shown again.">
            <Input
              id={`${id}-value`}
              type="password"
              autoComplete="off"
              value={state.newValue}
              maxLength={4096}
              placeholder={`Paste your ${forWhat} key`}
              onChange={(event) => state.setNewValue(event.target.value)}
            />
          </Field>
        </div>
      )}
    </>
  );
}
