import type { BrowserStatus } from '@halfdesk/types';
import { CircleAlert, ExternalLink, Plug } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button, cn, Input, LoadingButton, Notice } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { StatusMark } from '@/suites/status-mark';
import type { Mark } from '@/suites/describe';
import { browserName, useBrowser } from './use-browser';

/**
 * M10: the browser setup, one calm stepper wherever it's needed (a Connect row, the chat, a run card's dialog, Settings
 * → Browser). 1. add the Playwright extension: its store page opens in the person's browser, and the step ticks itself
 * off when the extension's folder appears. 2. connect it once: the token goes from a password field straight to the
 * keychain. 3. test it: one tab opens in the suite's tab group. Every change comes from the service's answer.
 */

type Busy = 'store' | 'manage' | 'save' | 'test' | 'switch' | null;

/** The step that waits for the person: 0 install, 1 connect, 2 test, 3 all done; -1 when the browser isn't there. */
function currentStep(status: BrowserStatus): number {
  switch (status.state) {
    case 'no-browser':
      return -1;
    case 'install':
      return 0;
    case 'connect':
      return 1;
    case 'test':
    case 'failed':
      return 2;
    case 'ready':
      return 3;
  }
}

interface SetupProps {
  /** The suite the test's tab group is named after; none: "Halfdesk". */
  suiteId?: string | null;
  suiteName?: string | null;
  /** Whether the step that waits gets the screen's one primary button. */
  primary?: boolean;
  /** The line naming the browser and profile (Settings shows its own pickers instead). */
  showProfile?: boolean;
  /** After a change the person made here (a token saved, a test), so a checklist can read again. */
  onChange?: (status: BrowserStatus) => void;
  className?: string;
}

/** The stepper with its own status (`useBrowser`). */
export function BrowserSetup(props: SetupProps) {
  return <BrowserSteps browser={useBrowser()} {...props} />;
}

/** The stepper over a status the caller already follows (a card or a section that also shows a status line). */
export function BrowserSteps({ browser, suiteId, suiteName, primary = true, showProfile = true, onChange, className }: SetupProps & { browser: ReturnType<typeof useBrowser> }) {
  const { status, error: readError, set } = browser;
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<{ step: number; text: string } | null>(null);
  const [opened, setOpened] = useState<{ store: boolean; manage: boolean }>({ store: false, manage: false });
  const [replacing, setReplacing] = useState(false);

  if (!status) {
    return readError ? (
      <Notice tone="failed" className={className}>
        Couldn’t check your browser: {readError}
      </Notice>
    ) : (
      <div className={cn('h-[188px]', className)} aria-busy />
    );
  }

  const step = currentStep(status);
  const group = suiteName?.trim() || 'Halfdesk';
  const name = browserName(status.browser);

  const act = async (what: Exclude<Busy, null>, at: number, run: () => Promise<BrowserStatus>) => {
    setBusy(what);
    setError(null);
    try {
      const next = await run();
      set(next);
      onChange?.(next);
      return true;
    } catch (cause) {
      setError({ step: at, text: errorMessage(cause) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const markOf = (index: number): Mark => {
    if (index < step || (index === 2 && status.state === 'ready')) return { tone: 'idle', done: true, label: 'Done' };
    // Amber only where the browser is needed now (the surface gives it the primary): otherwise nothing waits for you.
    if (index === step) return status.state === 'failed' ? { tone: 'failed', label: 'Failed' } : primary ? { tone: 'waiting', label: 'Waiting for you' } : { tone: 'idle', label: 'Next' };
    return { tone: 'idle', label: 'Not yet' };
  };
  const stepError = (index: number) => (error?.step === index ? <Notice tone="failed" className="mt-2">{error.text}</Notice> : null);

  return (
    <div className={cn('@container min-w-0', className)}>
      {step === -1 && (
        <Notice
          tone="failed"
          className="mb-3"
          action={
            <LoadingButton
              size="sm"
              loading={busy === 'switch'}
              onClick={() => void act('switch', -1, () => call('browser.setProfile', { browser: status.browser === 'chrome' ? 'msedge' : 'chrome', profile: 'Default' }))}
            >
              Use {status.browser === 'chrome' ? 'Microsoft Edge' : 'Google Chrome'}
            </LoadingButton>
          }
        >
          {name} isn’t on this computer. Install it, or use the other browser.
        </Notice>
      )}
      <ol className="flex flex-col gap-4">
        <Step
          mark={markOf(0)}
          title="Add the Playwright extension"
          text={
            step === 0 && opened.store
              ? 'Add it in the page that opened. This step ticks itself off once it’s there.'
              : `Microsoft’s free extension lets agents work in ${name}, signed in as you.`
          }
          action={
            step <= 0 && (
              <LoadingButton
                size="sm"
                variant={primary && step === 0 && !opened.store ? 'primary' : 'secondary'}
                loading={busy === 'store'}
                disabled={step < 0}
                onClick={() =>
                  void act('store', 0, () => call('browser.openStore', {})).then((ok) => ok && setOpened((current) => ({ ...current, store: true })))
                }
              >
                <ExternalLink strokeWidth={1.75} aria-hidden />
                Open the Web Store
              </LoadingButton>
            )
          }
        >
          {stepError(0)}
        </Step>

        <Step
          mark={markOf(1)}
          title="Connect it once"
          text={
            <>
              Its Manage clients page shows a line starting with <span className="font-mono text-[12px]">PLAYWRIGHT_MCP_EXTENSION_TOKEN</span>. Copy it and
              paste it here.
            </>
          }
          action={
            (step === 1 || replacing) && (
              <LoadingButton
                size="sm"
                variant="secondary"
                loading={busy === 'manage'}
                onClick={() =>
                  void act('manage', 1, () => call('browser.openManage', {})).then((ok) => ok && setOpened((current) => ({ ...current, manage: true })))
                }
              >
                <ExternalLink strokeWidth={1.75} aria-hidden />
                Open Manage clients
              </LoadingButton>
            )
          }
        >
          {(step === 1 || replacing) && (
            <TokenForm
              primary={primary}
              saving={busy === 'save'}
              autoFocus={opened.manage || replacing}
              onSave={async (token) => {
                const ok = await act('save', 1, () => call('browser.setToken', { token }));
                if (ok) setReplacing(false);
                return ok;
              }}
              onCancel={replacing ? () => setReplacing(false) : null}
            />
          )}
          {stepError(1)}
          {step >= 2 && !replacing && status.token && (
            <p className="mt-1 text-caption text-fg-tertiary">
              The token is in your keychain.{' '}
              <button type="button" className="underline underline-offset-2 hover:text-fg" onClick={() => setReplacing(true)}>
                Replace it
              </button>
            </p>
          )}
        </Step>

        <Step
          mark={markOf(2)}
          title="Test it"
          text={
            status.state === 'ready'
              ? `Connected. Agents work in their own tab group, like “${group}”.`
              : `Opens one tab in a “${group}” tab group, so you see where agents work.`
          }
          action={
            step >= 2 && (
              <LoadingButton
                size="sm"
                variant={primary && step === 2 ? 'primary' : 'secondary'}
                loading={busy === 'test'}
                onClick={() => void act('test', 2, () => call('browser.test', suiteId ? { suiteId } : {}))}
              >
                <Plug strokeWidth={1.75} aria-hidden />
                {status.state === 'ready' || status.state === 'failed' ? 'Test again' : 'Test it'}
              </LoadingButton>
            )
          }
        >
          {/* Neutral: the step's dot already carries the red (the One Red Thing Rule). */}
          {status.state === 'failed' && status.lastTest?.error && error?.step !== 2 && (
            <Notice icon={CircleAlert} className="mt-2">
              {status.lastTest.error} Check that the token is from this profile, and that {name} is open, then test again.
            </Notice>
          )}
          {stepError(2)}
        </Step>
      </ol>
      {showProfile && (
        <p className="mt-4 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
          {name}, {status.profile ? `profile “${status.profile}”` : status.profileInUse ? `your profile “${status.profileInUse}”` : 'the profile you browse with'}. Settings → Browser changes it.
        </p>
      )}
    </div>
  );
}

function Step({ mark, title, text, action, children }: { mark: Mark; title: string; text: ReactNode; action: ReactNode; children?: ReactNode }) {
  return (
    <li className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-3 @min-[440px]:grid-cols-[14px_minmax(0,1fr)_auto]">
      <StatusMark mark={mark} className="mt-[3px]" />
      <div className="min-w-0">
        <h4 className="text-body font-medium text-fg">
          <span className="sr-only">{mark.label}: </span>
          {title}
        </h4>
        <p className="mt-0.5 text-body text-fg-secondary [overflow-wrap:anywhere]">{text}</p>
      </div>
      {/* A done step's button fades out in place, so the row never reflows. */}
      <div
        inert={!action}
        className={cn(
          'col-start-2 mt-2 flex items-start transition-opacity duration-180 ease-out motion-reduce:duration-120 @min-[440px]:col-start-3 @min-[440px]:mt-0 @min-[440px]:justify-end',
          !action && 'pointer-events-none opacity-0',
        )}
      >
        {action}
      </div>
      {children && <div className="col-start-2 col-end-[-1] min-w-0">{children}</div>}
    </li>
  );
}

/** The token field: a password input whose value goes straight to the keychain (`browser.setToken`), never shown again. */
function TokenForm({
  primary,
  saving,
  autoFocus,
  onSave,
  onCancel,
}: {
  primary: boolean;
  saving: boolean;
  autoFocus: boolean;
  onSave: (token: string) => Promise<boolean>;
  onCancel: (() => void) | null;
}) {
  const fieldId = useId();
  const [value, setValue] = useState('');
  useEffect(() => {
    if (autoFocus) document.getElementById(fieldId)?.focus();
  }, [autoFocus, fieldId]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim() || saving) return;
    if (await onSave(value)) setValue('');
  };

  return (
    <form onSubmit={submit} className="appear mt-3 flex flex-col gap-1.5">
      <label htmlFor={fieldId} className="sr-only">
        The extension’s token
      </label>
      <div className="flex gap-2">
        <Input
          id={fieldId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          maxLength={4000}
          placeholder="PLAYWRIGHT_MCP_EXTENSION_TOKEN=…"
          disabled={saving}
          onChange={(event) => setValue(event.target.value)}
        />
        <LoadingButton type="submit" variant={primary && value.trim() ? 'primary' : 'secondary'} loading={saving} disabled={!value.trim()}>
          Save
        </LoadingButton>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      <p className="text-caption text-fg-tertiary">It goes straight to your keychain. The chat and the agents never see it.</p>
    </form>
  );
}
