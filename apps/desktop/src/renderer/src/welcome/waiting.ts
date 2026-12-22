import type { MarketSlug, MarketSuiteDetail } from '@halfdesk/types';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { call, useDataMode } from '@/lib/data';

/**
 * The suite someone came to Halfdesk for: a `halfdesk://suite/<slug>` link, or the name of their download. A new person
 * has to connect an agent first, so the Welcome page keeps it in its second step until they install it or say not now.
 * Kept in localStorage, like the Welcome page's other notes. Nothing installs by itself.
 */

const KEY = 'halfdesk.waitingSuite';
const listeners = new Set<() => void>();

function read(): MarketSlug | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function write(slug: MarketSlug | null): void {
  try {
    if (slug === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, slug);
  } catch {
    // No storage: the suite's page still opened, only the reminder is lost.
  }
  for (const listener of listeners) listener();
}

export const keepWaiting = (slug: MarketSlug) => write(slug);
export const forgetWaiting = () => write(null);

/**
 * The waiting suite as the Marketplace lists it, or null: none is waiting, it's installed by now, or the Marketplace
 * hasn't answered. `installed` is any value that changes when a suite is added.
 */
export function useWaitingSuite(installed: unknown): MarketSuiteDetail | null {
  const mode = useDataMode();
  const slug = useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, read);
  const [suite, setSuite] = useState<MarketSuiteDetail | null>(null);
  useEffect(() => {
    if (slug === null) return;
    let live = true;
    call('market.suite', { slug }).then(
      (page) => {
        if (!live) return;
        if (page.installed) forgetWaiting();
        else setSuite(page.suite);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [slug, mode, installed]);
  return suite && suite.slug === slug ? suite : null;
}
