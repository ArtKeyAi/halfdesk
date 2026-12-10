import type { BrowserKind, BrowserProfile, BrowserStatus } from '@halfdesk/types';
import { useEffect, useId, useState } from 'react';
import { LoadingButton, Notice, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, StatusDot, useInstant, type StatusTone } from '@halfdesk/ui';
import { BrowserSteps } from '@/browser/browser-setup';
import { useBrowser } from '@/browser/use-browser';
import { call, errorMessage } from '@/lib/data';

/** The select's value for the automatic profile (a select can't hold null). */
const AUTOMATIC = 'automatic';

const browsers: Array<{ value: BrowserKind; label: string }> = [
  { value: 'chrome', label: 'Google Chrome' },
  { value: 'msedge', label: 'Microsoft Edge' },
];

/** The section's one status line: grey until a suite needs the browser, then amber until it's set up. */
function statusOf(status: BrowserStatus): { tone: StatusTone; label: string } {
  const needed = status.usedBy.length > 0;
  switch (status.state) {
    case 'ready':
      return { tone: 'running', label: 'Connected' };
    case 'test':
      return { tone: needed ? 'waiting' : 'idle', label: 'Connected, not tested yet' };
    case 'failed':
      return { tone: 'failed', label: 'Not connecting' };
    case 'no-browser':
      return { tone: needed ? 'waiting' : 'idle', label: 'Browser not found' };
    default:
      return { tone: needed ? 'waiting' : 'idle', label: 'Not set up' };
  }
}

/**
 * Settings → Browser (M10): the browser and profile suites with `browser:` drive, the setup's three steps, and which
 * suites use it. The token is set only through the stepper's password field.
 */
export function BrowserSection() {
  const id = useId();
  const browserState = useBrowser();
  const { status, error: readError, set } = browserState;
  const [profiles, setProfiles] = useState<BrowserProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const browserMenu = useInstant();
  const profileMenu = useInstant();

  const browser = status?.browser;
  useEffect(() => {
    if (!browser) return;
    let current = true;
    call('browser.profiles', { browser }).then(
      (answer) => current && setProfiles(answer.profiles),
      () => current && setProfiles([]),
    );
    return () => {
      current = false;
    };
  }, [browser, status?.extension]);

  const choose = async (next: { browser: BrowserKind; profile: string | null }) => {
    setError(null);
    try {
      set(await call('browser.setProfile', next));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const forget = async () => {
    setForgetting(true);
    setError(null);
    try {
      set(await call('browser.forget', {}));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setForgetting(false);
    }
  };

  const shown = status ? statusOf(status) : null;
  const withExtension = (profiles ?? []).filter((item) => item.extension).map((item) => item.dir);
  // A picked profile stays in the list even before its folder exists (a fresh browser), so the select never empties.
  const profileList =
    status && profiles ? (!status.profile || profiles.some((item) => item.dir === status.profile) ? profiles : [{ dir: status.profile, extension: false }, ...profiles]) : [];

  return (
    <section aria-labelledby={`${id}-browser`}>
      <h2 id={`${id}-browser`} className="text-title-sm text-fg">
        Browser
      </h2>
      <p className="mt-0.5 text-body text-fg-secondary">
        Suites that use your browser drive your own Chrome or Edge, signed in as you. Agents work in their own tab group, and nothing asks per click.
      </p>

      <div className="mt-5 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <label htmlFor={`${id}-kind`} className="text-body font-medium text-fg">
            Browser and profile
          </label>
          <p className="mt-0.5 text-caption text-fg-secondary" role="status">
            {shown ? (
              <span className="inline-flex items-center gap-1.5">
                <StatusDot tone={shown.tone} />
                {shown.label}
              </span>
            ) : (
              'Checking…'
            )}
          </p>
        </div>
        {status ? (
          <div className="flex shrink-0 gap-2">
            <Select value={status.browser} onValueChange={(next) => next !== status.browser && void choose({ browser: next as BrowserKind, profile: null })}>
              <SelectTrigger id={`${id}-kind`} aria-label="Browser" className="w-40" {...browserMenu.trigger}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent instant={browserMenu.instant} {...browserMenu.content}>
                {browsers.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={status.profile ?? AUTOMATIC}
              onValueChange={(next) => {
                const profile = next === AUTOMATIC ? null : next;
                if (profile !== status.profile) void choose({ browser: status.browser, profile });
              }}
            >
              <SelectTrigger aria-label="Profile" className="w-36" {...profileMenu.trigger}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent instant={profileMenu.instant} {...profileMenu.content}>
                <SelectItem value={AUTOMATIC}>Automatic</SelectItem>
                {profileList.map((item) => (
                  <SelectItem key={item.dir} value={item.dir}>
                    {item.dir}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <Skeleton className="h-8 w-[296px]" />
        )}
      </div>
      <p className="mt-1.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
        {status?.profile
          ? 'Agents use this profile’s logins. A profile is the folder at the end of “Profile Path” on the browser’s chrome://version page.'
          : 'Automatic uses the profile you browse with, signed in as you: the one where you add the extension.'}
        {withExtension.length > 0 && ` The extension is in ${withExtension.join(', ')}.`}
      </p>

      <div className="mt-5 border-t border-border pt-4">
        <BrowserSteps browser={browserState} showProfile={false} primary={(status?.usedBy.length ?? 0) > 0} />
      </div>

      {status?.token && (
        <div className="appear mt-5 flex items-start justify-between gap-6 border-t border-border pt-4">
          <div className="min-w-0">
            <p className="text-body font-medium text-fg">Disconnect</p>
            <p className="mt-0.5 text-caption text-fg-secondary">Removes the extension’s token from your keychain. Suites stop using the browser until you connect it again.</p>
          </div>
          <LoadingButton variant="secondary" className="shrink-0 text-status-failed" loading={forgetting} onClick={() => void forget()}>
            Disconnect
          </LoadingButton>
        </div>
      )}

      <div className="mt-5 border-t border-border pt-4">
        <p className="text-body font-medium text-fg">Used by</p>
        <p className="mt-0.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
          {!status
            ? 'Checking…'
            : status.usedBy.length > 0
              ? status.usedBy.map((suite) => suite.name).join(', ')
              : 'No suite uses your browser yet. A suite asks for it with browser: in its suite.yaml.'}
        </p>
      </div>

      {(readError || error) && (
        <Notice tone="failed" className="mt-3">
          {error ? `Couldn’t change it: ${error}` : `Couldn’t check your browser: ${readError}`}
        </Notice>
      )}
    </section>
  );
}
