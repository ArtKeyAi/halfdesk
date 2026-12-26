import { Check, KeyRound, Minus, Undo2 } from 'lucide-react';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { StatusDot } from '@halfdesk/ui';
import { Input } from '@halfdesk/ui';
import { LoadingButton, Spinner } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { KeychainNotice } from '@/environment/keychain-notice';
import { cn } from '@halfdesk/ui';
import { useChatActions } from './chat-context';
import type { ChatPart } from './chat-log';
import { freeKeyName, keyNameFor } from '@/suites/setup-schema';
import { modeLabel } from '@/suites/describe';
import { ModeChooser } from '@/suites/mode-chooser';

/** A one-line record of a card once it's answered. */
export function Answered({ icon: Icon, verb, children, className }: { icon: typeof Check; verb: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-start gap-2 py-0.5 text-caption text-fg-secondary', className)}>
      <Icon className="mt-px size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="text-fg">{verb}</span> · {children}
      </p>
    </div>
  );
}

/** A confirmed card whose action didn't work: what it was, and why, so it never reads as done. */
function FailedAnswer({ verb, title, error }: { verb: string; title: string; error: string | undefined }) {
  return (
    <div role="alert" className="flex min-w-0 items-start gap-2 py-0.5 text-caption text-fg-secondary">
      <StatusDot tone="failed" className="mt-[5px] shrink-0" />
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="text-fg">{verb}</span> · {title}
        {error && <span className="mt-0.5 block">{error}</span>}
      </p>
    </div>
  );
}

export function FailedLine({ children }: { children: string }) {
  return (
    <p role="alert" className="mr-auto min-w-0 flex-1 text-caption text-fg-secondary [overflow-wrap:anywhere]">
      <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
      {children}
    </p>
  );
}

export const panel = 'appear min-w-0 rounded-md border border-border bg-bg p-4 select-text';

/**
 * A risky action the chat agent asked for (spending, sending, deleting, installing, keys). The agent's call waits
 * until the user confirms or cancels here. M9: where the card offers it, Always allow confirms and remembers this kind
 * of action for the suite (or the app chat), so it runs at once from now on; Settings lists it to take back.
 */
export function ConfirmCard({ part }: { part: Extract<ChatPart, { type: 'confirm' }> }) {
  if (part.mode) return <AddSuiteCard part={part} mode={part.mode} />;
  return <RiskCard part={part} />;
}

function RiskCard({ part }: { part: Extract<ChatPart, { type: 'confirm' }> }) {
  const { answers, answerConfirm } = useChatActions();
  const titleId = useId();
  // Which confirm is on its way: the answer's state only says "confirm".
  const [always, setAlways] = useState(false);
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'confirm' ? answer : null;

  if (part.state === 'confirmed') return <Answered icon={Check} verb={part.always ? 'Always allowed' : 'Confirmed'}>{part.title}</Answered>;
  if (part.state === 'failed') return <FailedAnswer verb="Didn’t work" title={part.title} error={part.error} />;
  if (part.state === 'cancelled') return <Answered icon={Minus} verb="Cancelled">{part.title}</Answered>;

  const sending = local?.sending ?? null;
  const confirm = (remember: boolean) => {
    setAlways(remember);
    answerConfirm(part.requestId, true, remember);
  };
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
        {part.always && (
          <LoadingButton loading={sending === 'confirm' && always} disabled={sending === 'cancel' || (sending === 'confirm' && !always)} onClick={() => confirm(true)}>
            Always allow
          </LoadingButton>
        )}
        <LoadingButton
          className="text-status-failed"
          loading={sending === 'confirm' && !always}
          disabled={sending === 'cancel' || (sending === 'confirm' && always)}
          onClick={() => confirm(false)}
        >
          Confirm
        </LoadingButton>
      </div>
    </section>
  );
}

/**
 * The chat adding a suite from a folder: the card says what's added and holds the same compact mode chooser as the
 * Marketplace and the import review, on Auto unless the person asked for another. Add suite adds it in the mode shown;
 * picking nothing means that mode.
 */
function AddSuiteCard({ part, mode }: { part: Extract<ChatPart, { type: 'confirm' }>; mode: NonNullable<Extract<ChatPart, { type: 'confirm' }>['mode']> }) {
  const { answers, answerConfirm } = useChatActions();
  const titleId = useId();
  const [picked, setPicked] = useState(mode);
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'confirm' ? answer : null;

  const name = part.title.replace(/^Add /, '').replace(/ to your AI Suites$/, '');
  if (part.state === 'confirmed') return <Answered icon={Check} verb="Added">{`${name}, in ${modeLabel(mode)}`}</Answered>;
  if (part.state === 'failed') return <FailedAnswer verb="Couldn’t add" title={name} error={part.error} />;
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
      <ModeChooser value={picked} onChange={setPicked} disabled={sending !== null} adding className="mt-3" />
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {local?.error && <FailedLine>{local.error}</FailedLine>}
        <LoadingButton loading={sending === 'cancel'} disabled={sending === 'confirm'} onClick={() => answerConfirm(part.requestId, false)}>
          Cancel
        </LoadingButton>
        <LoadingButton variant="primary" loading={sending === 'confirm'} disabled={sending === 'cancel'} onClick={() => answerConfirm(part.requestId, true, false, picked)}>
          Add suite
        </LoadingButton>
      </div>
    </section>
  );
}

/**
 * M9: something the chat did at once instead of asking first, as one quiet line: a check, what was done, and Undo
 * when it can be undone. Once Undo is through, the service sends the line again as undone.
 */
export function DoneLine({ part, className }: { part: Extract<ChatPart, { type: 'done' }>; className?: string }) {
  const { answers, undo } = useChatActions();
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'undo' ? answer : null;

  if (part.state === 'undone') return <Answered icon={Undo2} verb="Undone" className={className}>{part.title}</Answered>;

  const sending = local?.sending === true;
  return (
    <div className={cn('flex min-w-0 items-start gap-2 py-0.5 text-caption text-fg-secondary', className)}>
      <Check className="mt-px size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-label="Done" />
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="text-fg">{part.title}</span>
        {part.undo && (
          <>
            <span aria-hidden>{' · '}</span>
            {sending ? (
              <span className="inline-flex items-center gap-1.5 align-bottom" role="status">
                <Spinner className="text-fg-tertiary" />
                Undoing
              </span>
            ) : (
              <button type="button" onClick={() => undo(part.requestId)} className="rounded-xs text-fg underline underline-offset-2 hover:text-fg-secondary">
                Undo
              </button>
            )}
          </>
        )}
        {local?.error && (
          <span role="alert" className="block pt-0.5">
            <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
            Couldn’t undo it: {local.error}
          </span>
        )}
      </p>
    </div>
  );
}

/**
 * M9: what the agent offers to do next, after its answer ("Run it", "Schedule it"): small secondary buttons. A click is
 * the user's own, and still goes through the card policy. Once one is chosen it's marked and the rest are spent.
 */
export function ButtonsRow({ part, className }: { part: Extract<ChatPart, { type: 'buttons' }>; className?: string }) {
  const { answers, pressButton } = useChatActions();
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'button' ? answer : null;
  const sending = local?.sending ?? null;

  return (
    <div role="group" aria-label="Next steps" className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className="flex min-w-0 flex-wrap gap-2">
        {part.buttons.map((button) => {
          const chosen = part.chosen === button.id;
          return (
            <LoadingButton
              key={button.id}
              size="sm"
              loading={sending === button.id}
              // The chosen one stays readable and marked; the others are spent.
              disabled={(part.chosen !== null && !chosen) || (sending !== null && sending !== button.id)}
              aria-pressed={part.chosen !== null ? chosen : undefined}
              {...(chosen ? { 'aria-disabled': true } : {})}
              onClick={() => part.chosen === null && pressButton(part.requestId, button.id)}
              // A long label wraps rather than pushing the row out of a narrow chat.
              className={cn('h-auto min-h-7 max-w-full py-1 whitespace-normal', chosen && 'pointer-events-none border-border-strong bg-bg-emphasis')}
            >
              {chosen && <Check strokeWidth={2} aria-hidden />}
              <span className="text-left [overflow-wrap:anywhere]" dir="auto">
                {button.label}
              </span>
            </LoadingButton>
          );
        })}
      </div>
      {local?.error && (
        <p role="alert" className="min-w-0 text-caption text-fg-secondary [overflow-wrap:anywhere]">
          <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
          {local.error}
        </p>
      )}
    </div>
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
      <KeychainNotice className="mt-3" />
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
