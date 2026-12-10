import type { BrowserStatus } from '@halfdesk/types';
import { useCallback, useEffect, useState } from 'react';
import { call, errorMessage, listen } from '@/lib/data';

/** How often step 1 looks for the extension while it waits for the person to add it. */
const WATCH_MS = 2000;

/**
 * M10: where the browser setup stands (`browser.status`), kept current by `browser.changed`, a window focus (the person
 * comes back from the browser) and, while step 1 waits for the extension, a check every two seconds.
 */
export function useBrowser() {
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      setStatus(await call('browser.status', {}));
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  useEffect(() => {
    void read();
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

export const browserName = (browser: BrowserStatus['browser']) => (browser === 'msedge' ? 'Microsoft Edge' : 'Google Chrome');

/** A run's error that comes from the person's browser not connecting (the proxy's words, or Playwright's). */
export const mentionsBrowser = (text: string | null) => !!text && /browser isn['’]t connected|playwright extension|extension did not connect/i.test(text);
