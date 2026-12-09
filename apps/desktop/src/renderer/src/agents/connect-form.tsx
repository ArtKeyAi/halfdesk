import { AGENT_PROGRAMS, type AgentInfo } from '@halfdesk/types';
import { useState } from 'react';
import { Button, LoadingButton, Notice } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { providerName } from '@/providers/names';
import { connectableProviders } from './describe';
import { KeyFields, suggestedKeyName, useKeyChoice } from './key-choice';

/**
 * Codex on an API key (M2): links its provider to a key from the keychain, or adds one inline. A key's value is never
 * shown back. The model providers connect in their own section (providers/connect-provider.tsx).
 */
export function ConnectForm({ agent, onDone }: { agent: AgentInfo; onDone: () => void }) {
  const provider = connectableProviders(agent.id)[0] ?? 'openai';
  const linkedKey = agent.connections.find((item) => item.provider === provider)?.keyName ?? null;
  // The program runs on the key ("Suites run Codex on an OpenAI API key"), not the subscription.
  const name = AGENT_PROGRAMS[agent.id];
  const key = useKeyChoice({ suggested: suggestedKeyName(provider), linked: linkedKey, label: `${providerName(provider)} for ${name}` });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ready = key.valid && key.choice !== linkedKey;

  const connect = async () => {
    setBusy('connect');
    setError(null);
    try {
      const keyName = await key.resolve();
      await call('agents.connect', { agentId: agent.id, provider, keyName });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(null);
    }
  };

  const disconnect = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await call('agents.connect', { agentId: agent.id, provider: id, keyName: null });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(null);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) void connect();
      }}
    >
      <h2 className="text-body font-medium text-fg">Use an API key</h2>
      <p className="text-caption text-fg-secondary">Suites run {name} on an {providerName(provider)} API key. Your own sign-in stays as it is.</p>

      <div className="mt-4 flex flex-col gap-3">
        <KeyFields id={`connect-key-${agent.id}`} state={key} forWhat={providerName(provider)} autoFocus />
      </div>

      {/* Linked keys come after the picker, so the popover's first focus never lands on Disconnect. */}
      {key.keys !== null && agent.connections.length > 0 && (
        <ul aria-label="Connected keys" className="mt-4 flex flex-col border-y border-border">
          {agent.connections.map(({ provider: id, keyName }) => (
            <li key={id} className="flex min-h-9 items-center gap-3 py-1 text-body">
              <span className="shrink-0 text-fg">{providerName(id)}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-caption text-fg-secondary" title={keyName}>
                {keyName}
              </span>
              <LoadingButton variant="ghost" size="sm" loading={busy === id} disabled={busy !== null && busy !== id} onClick={() => disconnect(id)}>
                Disconnect
              </LoadingButton>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <Notice tone="failed" className="mt-3">
          {error}
        </Notice>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <LoadingButton type="submit" variant="primary" size="sm" loading={busy === 'connect'} disabled={!ready || (busy !== null && busy !== 'connect')}>
          {linkedKey ? 'Switch to this key' : 'Use this key'}
        </LoadingButton>
      </div>
    </form>
  );
}
