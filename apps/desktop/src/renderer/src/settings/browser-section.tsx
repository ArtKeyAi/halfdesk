import { BROWSER_NAMES, type BrowserKind, type BrowserProfile, type BrowserStatus } from '@halfdesk/types';
import { useEffect, useId, useState } from 'react';
import { Notice, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, StatusDot, useInstant, type StatusTone } from '@halfdesk/ui';
import { BrowserSteps } from '@/browser/browser-setup';
import { browserName, browserShortName, defaultNote, noBrowserAtAll, useBrowser } from '@/browser/use-browser';
import { call, errorMessage } from '@/lib/data';

/** The selects' value for automatic (a select can't hold null). */
const AUTOMATIC = 'automatic';

/**
 * The section's one status line: grey until a suite needs the browser, then amber until the extension is in. Paired
 * (or a code saved) is connected: runs use it, so the test that's left doesn't make it amber.
 */
function statusOf(status: BrowserStatus): { tone: StatusTone; label: string } {
  const needed = status.usedBy.length > 0;
  switch (status.state) {
    case 'ready':
      return { tone: 'running', label: 'Connected' };
    case 'test':
      return { tone: 'idle', label: 'Connected, not tested yet' };
    case 'failed':
      return { tone: 'failed', label: 'Not connecting' };
    case 'no-browser':
      return { tone: needed ? 'waiting' : 'idle', label: 'Browser not found' };
    default:
      // Nothing waits for the person while the store approves the extension.
      if (!status.extension && status.install.storeWaiting) return { tone: 'idle', label: 'Waiting for store approval' };
      return { tone: needed ? 'waiting' : 'idle', label: status.extension ? 'Found the extension, not connected yet' : 'Not set up' };
  }
}

/**
 * Settings → Browser (M10, M12): the browser and profile suites with `browser:` drive (Automatic by default:
 * browser-ready, the system's default browser when Halfdesk supports it, and the profile the person browses with), the
 * setup's two steps (install the extension, test it), and which suites use it. A connection code, the hidden fallback,
 * goes in only through the stepper's password field, and is forgotten there too.
 */
export function BrowserSection() {
  const id = useId();
  const browserState = useBrowser();
  const { status, error: readError, set } = browserState;
  const [profiles, setProfiles] = useState<BrowserProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  const choose = async (next: { browser: BrowserKind | null; profile: string | null }) => {
    setError(null);
    try {
      set(await call('browser.setProfile', next));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const shown = status ? statusOf(status) : null;
  // Automatic first (naming the browser it uses now), then the supported browsers here, and a picked one that's gone.
  const browserList = status ? [...new Set([...status.installed, ...(status.pick ? [status.pick] : [])])] : [];
  const note = status ? defaultNote(status) : null;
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
        Suites that use your browser drive your own Chrome, Edge or Brave, signed in as you. Agents work in their own tab group, and nothing asks per click.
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
            <Select
              value={status.pick ?? AUTOMATIC}
              onValueChange={(next) => {
                const browser = next === AUTOMATIC ? null : (next as BrowserKind);
                if (browser !== status.pick) void choose({ browser, profile: null });
              }}
            >
              <SelectTrigger id={`${id}-kind`} aria-label="Browser" className="w-44" {...browserMenu.trigger}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent instant={browserMenu.instant} {...browserMenu.content}>
                <SelectItem value={AUTOMATIC}>{noBrowserAtAll(status) ? 'Automatic' : `Automatic (${status.pick ? 'default' : browserShortName(status.browser)})`}</SelectItem>
                {browserList.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {BROWSER_NAMES[kind]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={status.profile ?? AUTOMATIC}
              onValueChange={(next) => {
                const profile = next === AUTOMATIC ? null : next;
                // A profile belongs to one browser: naming one keeps the browser in use.
                if (profile !== status.profile) void choose({ browser: profile ? status.browser : status.pick, profile });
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
          <Skeleton className="h-8 w-[328px]" />
        )}
      </div>
      <p className="mt-1.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
        {note
          ? `${note} `
          : noBrowserAtAll(status)
            ? 'Automatic picks the browser you install. '
          : status && !status.pick
            ? status.systemDefault?.kind === status.browser
              ? `Automatic uses your default browser, ${browserName(status.browser)}. `
              : `Automatic uses ${browserName(status.browser)}${status.paired ? ', where the extension is' : ''}. `
            : ''}
        {status?.profile
          ? 'Agents use this profile’s logins. A profile is the folder at the end of “Profile Path” on the browser’s version page.'
          : 'Agents use the profile you browse with, signed in as you: the one where you add the extension.'}
        {withExtension.length > 0 && ` The extension is in ${withExtension.join(', ')}.`}
      </p>

      <div className="mt-5 border-t border-border pt-4">
        <BrowserSteps browser={browserState} showProfile={false} primary={(status?.usedBy.length ?? 0) > 0} />
      </div>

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
