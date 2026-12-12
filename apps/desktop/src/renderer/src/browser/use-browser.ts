import { BROWSER_NAMES, type BrowserStatus } from '@halfdesk/types';
import { useCallback, useEffect, useState } from 'react';
import { call, errorMessage, listen } from '@/lib/data';

/** How often step 1 looks again while it waits for the extension's hello. */
const WATCH_MS = 2000;

/**
 * M10, M12: where the browser setup stands (`browser.status`), kept current by `browser.changed` (the extension's
 * hello sends one), a window focus (the person comes back from the browser) and, while step 1 waits for the extension,
 * a check every two seconds.
 */
export function useBrowser() {
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** `checkStore`: the setup was just shown, so the orchestrator also asks the server about the store listing. */
  const read = useCallback(async (checkStore = false) => {
    try {
      setStatus(await call('browser.status', checkStore === true ? { checkStore: true } : {}));
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  useEffect(() => {
    void read(true);
    const off = listen((event) => {
      if (event.name === 'browser.changed') setStatus(event.payload);
    });
    const onFocus = () => void read();
    window.addEventListener('focus', onFocus);
    return () => {
      off();
      window.removeEventListener('focus', onFocus);
    };
  }, [read]);

  const watching = status?.state === 'install';
  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => void read(), WATCH_MS);
    return () => window.clearInterval(timer);
  }, [watching, read]);

  return { status, error, read, set: setStatus };
}

export type BrowserWatch = ReturnType<typeof useBrowser>;

export const browserName = (browser: BrowserStatus['browser']) => BROWSER_NAMES[browser];

/** The short name on a store's button: "Add to Chrome", "Add to Edge", "Add to Brave". */
export const browserShortName = (browser: BrowserStatus['browser']) => ({ chrome: 'Chrome', msedge: 'Edge', brave: 'Brave' })[browser];

/**
 * One plain line when the system's default browser is one Halfdesk can't use and automatic took another; null
 * otherwise.
 */
export function defaultNote(status: BrowserStatus): string | null {
  if (status.pick !== null || !status.systemDefault || status.systemDefault.kind) return null;
  const name = status.systemDefault.name;
  return `${name ? `${name} is your default browser, but ` : ''}Halfdesk works with Chrome, Edge and Brave, so suites use ${browserName(status.browser)}.`;
}

/** Connected, as runs count it: paired or a code saved (`test`), or the last test worked (`ready`). */
export const browserConnected = (status: BrowserStatus | null) => status?.state === 'test' || status?.state === 'ready';

/** A run's error that comes from the person's browser not connecting (the proxy's words, or Playwright's). */
export const mentionsBrowser = (text: string | null) =>
  !!text && /browser isn['’]t connected|playwright extension|extension (did not connect|not found in|not connected|disconnected)/i.test(text);
