import { Check, KeyRound, Minus } from 'lucide-react';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { StatusDot } from '@halfdesk/ui';
import { Input } from '@halfdesk/ui';
import { LoadingButton } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { cn } from '@halfdesk/ui';
import { useChatActions } from './chat-context';
import type { ChatPart } from './chat-log';
import { freeKeyName, keyNameFor } from '@/suites/setup-schema';

/** A one-line record of a card once it's answered. */
function Answered({ icon: Icon, verb, children }: { icon: typeof Check; verb: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2 py-0.5 text-caption text-fg-secondary">
      <Icon className="mt-px size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="text-fg">{verb}</span> · {children}
      </p>
    </div>
  );
}

function FailedLine({ children }: { children: string }) {
  return (
    <p role="alert" className="mr-auto min-w-0 flex-1 text-caption text-fg-secondary [overflow-wrap:anywhere]">
      <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
      {children}
    </p>
  );
}

const panel = 'appear min-w-0 rounded-md border border-border bg-bg p-4 select-text';

/**
 * A deleting action the chat agent asked for (removing a key, a server or a suite, undoing a run). The agent's
 * call waits until the user confirms or cancels here.
 */
export function ConfirmCard({ part }: { part: Extract<ChatPart, { type: 'confirm' }> }) {
  const { answers, answerConfirm } = useChatActions();
  const titleId = useId();
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'confirm' ? answer : null;

  if (part.state === 'confirmed') return <Answered icon={Check} verb="Confirmed">{part.title}</Answered>;
  if (part.state === 'cancelled') return <Answered icon={Minus} verb="Cancelled">{part.title}</Answered>;

  const sending = local?.sending ?? null;
  return (
    <section role="group" aria-labelledby={titleId} className={panel}>
      <p className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusDot tone="waiting" />
        Waiting for you
      </p>
      <h3 id={titleId} className="mt-2 text-body font-medium text-fg [overflow-wrap:anywhere]">
        {part.title}
      </h3>
      {part.detail && <p className="text-body text-fg-secondary [overflow-wrap:anywhere]">{part.detail}</p>}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {local?.error && <FailedLine>{local.error}</FailedLine>}
        <LoadingButton loading={sending === 'cancel'} disabled={sending === 'confirm'} onClick={() => answerConfirm(part.requestId, false)}>
          Cancel
        </LoadingButton>
        <LoadingButton
          className="text-status-failed"
          loading={sending === 'confirm'}
          disabled={sending === 'cancel'}
          onClick={() => answerConfirm(part.requestId, true)}
        >
          Confirm
        </LoadingButton>
      </div>
    </section>
  );
}

type KeyStage = 'typing' | 'saving' | 'telling' | 'cancelling';

/**
 * The secure key card. The user types the value here; the card stores it with `keys.set` itself and only then tells
 * the agent it's saved. The value never goes through the chat, and the field is cleared the moment it's stored.
 */
export function KeyCard({ part }: { part: Extract<ChatPart, { type: 'keyInput' }> }) {
  const { chatId } = useChatActions();
  const titleId = useId();
  const fieldId = useId();
  const [value, setValue] = useState('');
  const [stage, setStage] = useState<KeyStage>('typing');
  const [error, setError] = useState<string | null>(null);
  // Set once the keychain has the value, so a retry only tells the agent.
  const stored = useRef(false);
  const name = part.label ?? part.name;
  const suite = part.suite ?? null;

  // Withdrawn after the card stored the value (the agent was stopped first): the key is still in the keychain.
  if (part.state === 'saved' || (part.state === 'cancelled' && stored.current)) {
    return <Answered icon={KeyRound} verb="Saved to your keychain">{part.name}</Answered>;
  }
  if (part.state === 'cancelled') return <Answered icon={Minus} verb="Not saved">{part.name}</Answered>;

  const tell = async (saved: boolean) => {
    await call('chat.answer', { chatId, requestId: part.requestId, answer: { type: 'keyInput', saved } });
  };

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (stage !== 'typing') return;
    setError(null);
    if (!stored.current) {
      if (!value) return;
      setStage('saving');
      try {
        if (suite) {
          // A suite's key: stored under a name no other key has (never replacing one other suites use), then linked.
          const taken = new Set((await call('keys.list', {})).map((key) => key.name));
          const keyName = freeKeyName(keyNameFor(part.name), taken);
          await call('keys.set', { name: keyName, value, label: `${suite.name}: ${name}`.slice(0, 200) });
          await call('suites.setSetup', { suiteId: suite.id, keys: { [part.name]: keyName } });
        } else {
          await call('keys.set', { name: part.name, value, label: part.label });
        }
        stored.current = true;
        setValue('');
      } catch (failure) {
        setStage('typing');
        setError(`Couldn't save it: ${errorMessage(failure)}`);
        return;
      }
    }
    setStage('telling');
    try {
      await tell(true);
    } catch (failure) {
      setStage('typing');
      setError(`Saved to your keychain, but the agent wasn't told: ${errorMessage(failure)}`);
    }
  };

  const cancel = async () => {
    if (stage !== 'typing') return;
    setError(null);
    setStage('cancelling');
    setValue('');
    try {
      await tell(stored.current);
    } catch (failure) {
      setStage('typing');
      setError(errorMessage(failure));
    }
  };

  const busy = stage !== 'typing';
  return (
    <section role="group" aria-labelledby={titleId} className={panel}>
      <p className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusDot tone="waiting" />
        Waiting for you
      </p>
      <h3 id={titleId} className="mt-2 text-body font-medium text-fg [overflow-wrap:anywhere]">
        {suite ? `Add your ${name}` : `Add your ${name} key`}
      </h3>
      {suite?.why && <p className="mb-1 text-body text-fg [overflow-wrap:anywhere]">{suite.why}</p>}
      <p className="text-body text-fg-secondary">
        {`It goes straight to your system keychain${suite ? ` and is linked to ${suite.name}` : ''}. The agent never sees it, and it isn't kept in this chat.`}
      </p>
      <form onSubmit={save} className="mt-4">
        <label htmlFor={fieldId} className="mb-1.5 block text-label text-fg [overflow-wrap:anywhere]">
          <span className="font-mono font-normal">{part.name}</span>
        </label>
        {stored.current ? (
          <p className="flex h-8 min-w-0 items-center gap-2 text-body text-fg-secondary">
            <Check className="size-4 shrink-0 text-status-running" strokeWidth={1.75} aria-hidden />
            In your keychain
          </p>
        ) : (
          <Input
            id={fieldId}
            type="password"
            autoComplete="off"
            value={value}
            disabled={busy}
            maxLength={4096}
            spellCheck={false}
            placeholder="Paste the key"
            invalid={Boolean(error) && !stored.current}
            onChange={(event) => setValue(event.target.value)}
          />
        )}
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {error && <FailedLine>{error}</FailedLine>}
          <LoadingButton loading={stage === 'cancelling'} disabled={stage === 'saving' || stage === 'telling'} onClick={cancel}>
            Cancel
          </LoadingButton>
          <LoadingButton
            type="submit"
            variant="primary"
            loading={stage === 'saving' || stage === 'telling'}
            disabled={stage === 'cancelling' || (!stored.current && !value)}
            className={cn(stored.current && 'min-w-20')}
          >
            {stored.current ? 'Tell the agent' : 'Save key'}
          </LoadingButton>
        </div>
      </form>
    </section>
  );
}
