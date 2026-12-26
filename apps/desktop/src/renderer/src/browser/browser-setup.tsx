import type { BrowserStatus } from '@halfdesk/types';
import { Check, CircleAlert, Clock, Copy, ExternalLink, Plug } from 'lucide-react';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { Button, cn, Input, LoadingButton, Notice, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { KeychainNotice } from '@/environment/keychain-notice';
import { StatusMark } from '@/suites/status-mark';
import type { Mark } from '@/suites/describe';
import { platform } from '@/lib/api';
import { useMayFocus } from '@/lib/may-focus';
import { BROWSER_DOWNLOADS, browserName, browserShortName, defaultNote, noBrowserAtAll, useBrowser, type BrowserWatch } from './use-browser';

/**
 * M10, M12: the browser setup, one calm stepper wherever it's needed (Settings → Browser, the just-in-time popup, the
 * setup chat's connect step, the chat's card, a Connect row, an old run's dialog). Two steps:
 * 1. Install Halfdesk's extension: "Add to Chrome" once it's live in the store; a calm note while the listing waits for
 *    the store's approval (the server's switch); without a store id, "Load the Halfdesk extension" (three short steps).
 *    It pairs with the app by itself, and the step ticks itself off on its hello, whatever the store says.
 * 2. Test it: one tab opens in the suite's tab group. Optional: a paired extension already counts as connected.
 * "Use a connection code instead" is the hidden fallback for when a policy blocks the pairing: the code goes from a
 * password field straight to the keychain. Every change comes from the service's answer.
 */

type Busy = 'store' | 'manage' | 'save' | 'forget' | 'test' | 'switch';
/** Where an error shows: under its step, under the code's field, or above the steps. */
type Where = 'install' | 'test' | 'code' | 'browser';

/** How long a found extension may take to say hello before the step asks whether it's turned on. */
const HELLO_HINT_MS = 10_000;
const GLIDE_MS = 220;

/** The step that waits for the person: 0 install, 1 test, 2 all done; -1 when the browser isn't there. */
function currentStep(status: BrowserStatus): number {
  switch (status.state) {
    case 'no-browser':
      return -1;
    case 'install':
      return 0;
    case 'test':
    case 'failed':
      return 1;
    case 'ready':
      return 2;
  }
}

const DONE: Mark = { tone: 'idle', done: true, label: 'Done' };
const NOT_YET: Mark = { tone: 'idle', label: 'Not yet' };
/** Nothing waits for the person while the store approves the extension. */
const STORE_WAITING: Mark = { tone: 'idle', label: 'Waiting for store approval' };

interface SetupProps {
  /** The suite the test's tab group is named after; none: "Halfdesk". */
  suiteId?: string | null;
  suiteName?: string | null;
  /** Whether the step that waits gets the screen's one primary button. */
  primary?: boolean;
  /** The line naming the browser and profile (Settings shows its own pickers instead). */
  showProfile?: boolean;
  /** After a change the person made here (a code saved, a test), so a checklist can read again. */
  onChange?: (status: BrowserStatus) => void;
  className?: string;
}

/** The stepper with its own status (`useBrowser`). */
export function BrowserSetup(props: SetupProps) {
  return <BrowserSteps browser={useBrowser()} {...props} />;
}

/** The stepper over a status the caller already follows (a card or a section that also shows a status line). */
export function BrowserSteps({ browser, suiteId, suiteName, primary = true, showProfile = true, onChange, className }: SetupProps & { browser: BrowserWatch }) {
  const { status, error: readError, set } = browser;
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<{ where: Where; text: string } | null>(null);
  const [opened, setOpened] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  // While the store approves the listing, the extension can still be loaded from this computer (the owner's own tests).
  const [byHand, setByHand] = useState(false);
  const step = status ? currentStep(status) : -1;
  // The extension is there but hasn't said hello: after a while, the step asks (quietly) whether it's turned on.
  const slow = useAfter(step === 0 && status?.extension === true, HELLO_HINT_MS);
  // Seen waiting here, so its tick is news: the confirmation fades in. A step done before the card opened just shows.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (step === 0) setWaited(true);
  }, [step]);
  // What's under step 1 glides up as its instructions fold away, instead of jumping.
  const testRef = useGlide<HTMLLIElement>(step);
  const footRef = useGlide<HTMLDivElement>(step);

  if (!status) {
    return readError ? (
      <Notice tone="failed" className={className}>
        Couldn’t check your browser: {readError}
      </Notice>
    ) : (
      <div className={cn('h-[136px]', className)} aria-busy />
    );
  }

  const group = suiteName?.trim() || 'Halfdesk';
  const name = browserName(status.browser);
  const short = browserShortName(status.browser);
  const installed = step > 0;
  // Paired before, but a run or the test couldn't reach it: it may have been removed or turned off, so the way to add
  // it shows again (it reconnects by itself once it's back).
  const reconnect = status.state === 'failed' && !!status.paired;
  const { storeUrl, storeWaiting, folder, extensionsPage } = status.install;
  const note = defaultNote(status);
  // Not here: back to automatic when a picked browser is missing, else nothing to switch to.
  const fallback = status.pick !== null && status.installed.length > 0;

  const act = async (what: Busy, where: Where, run: () => Promise<BrowserStatus>) => {
    setBusy(what);
    setError(null);
    try {
      const next = await run();
      set(next);
      onChange?.(next);
      return true;
    } catch (cause) {
      setError({ where, text: errorMessage(cause) });
      return false;
    } finally {
      setBusy(null);
    }
  };
  const openStore = () => void act('store', 'install', () => call('browser.openStore', {})).then((ok) => ok && setOpened(true));
  const errorAt = (where: Where) => (error?.where === where ? <Notice tone="failed" className="mt-2">{error.text}</Notice> : null);

  // Amber only where the browser is needed now (the surface gives it the primary): otherwise nothing waits for you.
  const installMark: Mark = reconnect ? { tone: 'idle', label: 'Not connected' } : installed ? DONE : step === 0 && storeWaiting ? STORE_WAITING : step === 0 ? (primary ? { tone: 'waiting', label: 'Waiting for you' } : { tone: 'idle', label: 'Next' }) : NOT_YET;
  // Never amber: runs don't wait for the test. Red only for a failed one.
  const testMark: Mark =
    status.state === 'ready' ? DONE : status.state === 'failed' ? { tone: 'failed', label: 'Failed' } : step === 1 ? { tone: 'idle', label: 'Next' } : NOT_YET;

  const installText = reconnect
    ? storeWaiting
      ? `Halfdesk couldn’t reach the extension. If you turned it off in ${name}, turn it on again: it reconnects by itself.`
      : `Halfdesk couldn’t reach the extension. If you removed it or turned it off in ${name}, add it again: it reconnects by itself.`
    : installed
    ? status.paired
      ? 'Halfdesk extension connected.'
      : 'Connected with a connection code.'
    : step === 0 && storeUrl && opened
      ? `Click Add to ${short} in the page that opened in ${name}. This step ticks itself off once it’s connected.`
      : step === 0 && storeWaiting
        ? `Halfdesk’s free extension lets agents work in ${name}, signed in as you.`
        : step === 0 && !storeUrl && folder
        ? `${short} loads it from this computer, in three steps. This step ticks itself off once it’s connected.`
        : `Halfdesk’s free extension lets agents work in ${name}, signed in as you. It connects by itself, nothing to copy.`;

  // The fallback is for an extension that can't pair: once it has, the link goes (a saved code still shows).
  const showCode = step >= 0 && (status.code || !status.paired);

  return (
    <div className={cn('@container min-w-0', className)}>
      {step === -1 && (
        <Notice
          tone="failed"
          className="mb-3"
          action={
            fallback && (
              <LoadingButton size="sm" loading={busy === 'switch'} onClick={() => void act('switch', 'browser', () => call('browser.setProfile', { browser: null, profile: null }))}>
                Use your browser
              </LoadingButton>
            )
          }
        >
          {fallback ? `${name} isn’t on this computer. Install it, or let Halfdesk use the browser you have.` : <NoBrowserText />}
        </Notice>
      )}
      {errorAt('browser')}
      {/* With no supported browser at all, there's nothing to add the extension to yet: the steps wait for one. */}
      {!noBrowserAtAll(status) && (
      <ol className="relative flex flex-col gap-4">
        <Step
          mark={installMark}
          title={storeUrl || storeWaiting ? 'Add the Halfdesk extension' : 'Load the Halfdesk extension'}
          text={installText}
          fresh={installed && waited && !reconnect}
          action={
            (step === 0 || reconnect) &&
            storeUrl && (
              <LoadingButton size="sm" variant={primary && !opened ? 'primary' : 'secondary'} loading={busy === 'store'} onClick={openStore}>
                <ExternalLink strokeWidth={1.75} aria-hidden />
                Add to {short}
              </LoadingButton>
            )
          }
        >
          {(step === 0 || reconnect) && storeWaiting && (
            // In place of "Add to …", whose store page is blank until Google approves the listing. Never a wall: the
            // copy in this build can be loaded by hand meanwhile.
            <Notice icon={Clock} className="mt-2">
              The Halfdesk extension is waiting for Chrome Web Store approval. Suites work without your browser until then.
              {folder && !byHand && (
                <button type="button" className="mt-1 block text-caption text-fg-secondary underline underline-offset-2 hover:text-fg" onClick={() => setByHand(true)}>
                  Load it by hand instead
                </button>
              )}
            </Notice>
          )}
          {(step === 0 || reconnect) && storeWaiting && byHand && folder && (
            <div className="appear">
              <LoadSteps browser={status.browser} address={extensionsPage} folder={folder} />
            </div>
          )}
          {(step === 0 || reconnect) &&
            !storeUrl &&
            !storeWaiting &&
            (folder ? (
              <LoadSteps browser={status.browser} address={extensionsPage} folder={folder} />
            ) : (
              <Notice icon={CircleAlert} className="mt-2">
                This build of Halfdesk doesn’t include the extension, so there’s nothing to load yet.
              </Notice>
            ))}
          {slow && step === 0 && (
            <p role="status" className="appear mt-2 text-caption text-fg-secondary">
              Found the extension. Waiting for it to connect: is Halfdesk’s extension turned on in {extensionsPage}?
            </p>
          )}
          {errorAt('install')}
        </Step>

        <Step
          ref={testRef}
          mark={testMark}
          title="Test it"
          text={
            status.state === 'ready'
              ? `Connected. Agents work in their own tab group, like “${group}”.`
              : `Opens one tab in the “${group}” tab group, so you see where agents work.`
          }
          action={
            step >= 1 && (
              <LoadingButton
                size="sm"
                variant={primary && status.state === 'test' ? 'primary' : 'secondary'}
                loading={busy === 'test'}
                onClick={() => void act('test', 'test', () => call('browser.test', suiteId ? { suiteId } : {}))}
              >
                <Plug strokeWidth={1.75} aria-hidden />
                {status.state === 'ready' ? 'Test again' : status.state === 'failed' ? 'Try again' : 'Test it'}
              </LoadingButton>
            )
          }
        >
          {/* Neutral: the step's dot already carries the red (the One Red Thing Rule). */}
          {status.state === 'failed' && status.lastTest?.error && error?.where !== 'test' && (
            <Notice icon={CircleAlert} className="mt-2">
              {status.lastTest.error}
              {/turned on/.test(status.lastTest.error) ? '' : ` Is Halfdesk’s extension turned on in ${name}?`}
            </Notice>
          )}
          {errorAt('test')}
        </Step>
      </ol>
      )}

      {(showCode || showProfile || (status.unsaved && installed)) && (
        <div ref={footRef} className="mt-4 flex flex-col gap-3">
          {status.unsaved && installed && (
            <Notice>This computer has no unlocked password store (keyring), so this pairing isn’t saved. It lasts until Halfdesk closes, then your browser pairs again by itself.</Notice>
          )}
          {showCode && (
            <CodeFallback
              saved={status.code}
              open={codeOpen}
              primary={primary}
              busy={busy}
              error={error?.where === 'code' ? error.text : null}
              onOpen={setCodeOpen}
              onOpenPage={() => void act('manage', 'code', () => call('browser.openManage', {}))}
              onSave={async (token) => {
                const ok = await act('save', 'code', () => call('browser.setToken', { token }));
                if (ok) setCodeOpen(false);
                return ok;
              }}
              onForget={() => void act('forget', 'code', () => call('browser.forget', {}))}
            />
          )}
          {showProfile && (
            <p className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">
              {note ? `${note} ` : ''}
              {name}, {status.profile ? `profile “${status.profile}”` : status.profileInUse ? `your profile “${status.profileInUse}”` : 'the profile you browse with'}. Settings → Browser
              changes it.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Step({
  ref,
  mark,
  title,
  text,
  fresh = false,
  action,
  children,
}: {
  ref?: Ref<HTMLLIElement>;
  mark: Mark;
  title: string;
  text: string;
  /** The line just changed while the person watched: it fades in, and is read out. */
  fresh?: boolean;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li ref={ref} className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-3 @min-[440px]:grid-cols-[14px_minmax(0,1fr)_auto]">
      <StatusMark mark={mark} className="mt-[3px]" />
      <div className="min-w-0">
        <h4 className="text-body font-medium text-fg">
          <span className="sr-only">{mark.label}: </span>
          {title}
        </h4>
        <p key={text} role={fresh ? 'status' : undefined} className={cn('mt-0.5 text-body text-fg-secondary [overflow-wrap:anywhere]', fresh && 'appear')}>
          {text}
        </p>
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

/**
 * Until the extension is in the store: go to the extensions page, turn on Developer mode, Load unpacked this folder.
 * Chrome, Edge and Brave won't open their extensions page from another program (checked live with each: they open a
 * new tab instead), so the address is to copy into the address bar.
 */
function LoadSteps({ browser, address, folder }: { browser: BrowserStatus['browser']; address: string; folder: string }) {
  return (
    <ol className="mt-3 flex flex-col gap-2.5 text-body text-fg-secondary">
      <SubStep n={1}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <p className="min-w-0">
            In a new tab, go to <span className="font-mono text-mono text-fg">{address}</span>
          </p>
          <CopyButton text={address} what="the address" />
        </div>
      </SubStep>
      <SubStep n={2}>
        Turn on <span className="text-fg">Developer mode</span>, {browser === 'msedge' ? 'on the left' : 'at the top right'}.
      </SubStep>
      <SubStep n={3}>
        Click <span className="text-fg">Load unpacked</span> and pick this folder:
        <div className="mt-1.5 flex min-w-0 items-start gap-1 rounded-sm border border-border bg-bg-subtle py-1 pr-1 pl-2.5">
          <code className="min-w-0 flex-1 py-0.5 font-mono text-mono text-fg select-all">{breakable(folder)}</code>
          <CopyButton text={folder} what="the folder" />
        </div>
      </SubStep>
    </ol>
  );
}

function SubStep({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-2">
      <span aria-hidden className="text-caption leading-5 text-fg-tertiary tabular-nums">
        {n}
      </span>
      <div className="min-w-0">{children}</div>
    </li>
  );
}

/** A path that wraps only after its separators, so a long folder never breaks inside a name. */
function breakable(path: string): ReactNode {
  return path.split(/(?<=[\\/])/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/** A small Copy, with a check for a moment once it's on the clipboard. */
export function CopyButton({ text, what }: { text: string; what: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="sm" variant="ghost" className="relative w-7 px-0" aria-label={copied ? 'Copied' : `Copy ${what}`} onClick={copy}>
          <Copy strokeWidth={1.75} aria-hidden className={cn('transition-opacity duration-150 ease-out', copied && 'opacity-0')} />
          <Check strokeWidth={2} aria-hidden className={cn('absolute text-status-running transition-opacity duration-150 ease-out', !copied && 'opacity-0')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? 'Copied' : `Copy ${what}`}</TooltipContent>
    </Tooltip>
  );
}

const linkClass = 'text-caption text-fg-secondary underline underline-offset-2 hover:text-fg';

/**
 * "Use a connection code instead": for an extension that can't pair by itself (a policy blocks native messaging). Its
 * own page shows a code; the field sends it straight to the keychain (`browser.setToken`), never through the chat.
 */
function CodeFallback({
  saved,
  open,
  primary,
  busy,
  error,
  onOpen,
  onOpenPage,
  onSave,
  onForget,
}: {
  saved: boolean;
  open: boolean;
  primary: boolean;
  busy: Busy | null;
  error: string | null;
  onOpen: (open: boolean) => void;
  onOpenPage: () => void;
  onSave: (token: string) => Promise<boolean>;
  onForget: () => void;
}) {
  if (!open) {
    return (
      <div className="min-w-0">
        {saved ? (
          <p className="flex flex-wrap items-center gap-x-2 text-caption text-fg-secondary">
            <span>Connection code saved in your keychain.</span>
            <button type="button" className={linkClass} onClick={() => onOpen(true)}>
              Replace
            </button>
            <button type="button" className={linkClass} disabled={busy === 'forget'} onClick={onForget}>
              {busy === 'forget' ? 'Forgetting…' : 'Forget'}
            </button>
          </p>
        ) : (
          <button type="button" className={linkClass} onClick={() => onOpen(true)}>
            Use a connection code instead
          </button>
        )}
        {error && <Notice tone="failed" className="mt-2">{error}</Notice>}
      </div>
    );
  }
  return (
    <div className="appear flex min-w-0 flex-col gap-2.5 border-t border-border pt-3">
      <p className="text-caption text-fg-secondary">
        For when the extension can’t connect by itself, as on a computer whose policy blocks it. Its own page shows a connection code.
      </p>
      <LoadingButton size="sm" variant="secondary" className="self-start" loading={busy === 'manage'} onClick={onOpenPage}>
        <ExternalLink strokeWidth={1.75} aria-hidden />
        Open the extension’s page
      </LoadingButton>
      <CodeForm primary={primary} saving={busy === 'save'} onSave={onSave} onCancel={() => onOpen(false)} />
      <KeychainNotice error={error} />
    </div>
  );
}

/** The code's field: a password input whose value goes straight to the keychain, never shown again. */
function CodeForm({ primary, saving, onSave, onCancel }: { primary: boolean; saving: boolean; onSave: (token: string) => Promise<boolean>; onCancel: () => void }) {
  const fieldId = useId();
  const mayFocus = useMayFocus();
  const [value, setValue] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim() || saving) return;
    if (await onSave(value)) setValue('');
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-1.5">
      <label htmlFor={fieldId} className="text-caption font-medium text-fg">
        Connection code
      </label>
      <div className="flex gap-2">
        <Input
          id={fieldId}
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoFocus={mayFocus()}
          value={value}
          maxLength={4000}
          placeholder="Paste it here"
          disabled={saving}
          onChange={(event) => setValue(event.target.value)}
        />
        <LoadingButton type="submit" variant={primary && value.trim() ? 'primary' : 'secondary'} loading={saving} disabled={!value.trim()}>
          Save
        </LoadingButton>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p className="text-caption text-fg-tertiary">It goes straight to your keychain. The chat and the agents never see it.</p>
    </form>
  );
}

/** True once `on` has held for `ms`; false again as soon as it doesn't. */
function useAfter(on: boolean, ms: number): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    setPast(false);
    if (!on) return;
    const timer = window.setTimeout(() => setPast(true), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return past;
}

/**
 * Keeps an element from jumping when `trigger` changes what's above it (step 1's instructions folding away): it starts
 * where it was on screen and glides into its new place, by transform only, from wherever a glide in progress had it.
 * Nothing moves under reduced motion.
 */
function useGlide<T extends HTMLElement>(trigger: unknown) {
  const ref = useRef<T>(null);
  const last = useRef<{ top: number; trigger: unknown } | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) {
      last.current = null;
      return;
    }
    const before = last.current;
    const top = node.offsetTop;
    last.current = { top, trigger };
    if (!before || before.trigger === trigger || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const transform = getComputedStyle(node).transform;
    const now = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m42 : 0;
    for (const running of node.getAnimations()) running.cancel();
    const dy = before.top - top + now;
    if (Math.abs(dy) < 1) return;
    node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], { duration: GLIDE_MS, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
  });
  return ref;
}

/**
 * No supported browser on this computer: which ones work and where to get them. Halfdesk finds a new one by itself.
 * Linux: Chromium from the Snap Store (Ubuntu's only Chromium) is strictly confined and can't start Halfdesk's
 * connector, so it isn't one of them.
 */
function NoBrowserText() {
  return (
    <>
      No supported browser was found on this computer. For suites that work in your browser, install{' '}
      {BROWSER_DOWNLOADS.map((item, index) => (
        <Fragment key={item.url}>
          {index > 0 && (index === BROWSER_DOWNLOADS.length - 1 ? ' or ' : ', ')}
          <a href={item.url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2 hover:text-fg">
            {item.name}
          </a>
        </Fragment>
      ))}
      {': Halfdesk finds it by itself.'}
      {platform === 'linux' && ' Chromium from the Snap Store can’t connect to other apps, so it doesn’t work.'}
    </>
  );
}
