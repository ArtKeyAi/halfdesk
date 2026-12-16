import type { SuiteService } from '@halfdesk/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { call, errorMessage, listen } from '@/lib/data';
import { useOnWindowFocus } from '@/lib/use-hotkey';

/**
 * M11: a suite's services for the connect card, as the orchestrator says: read again after a sign-in or a key changes
 * anywhere (`mcp.changed`, `keys.changed`, `services.changed`, `suites.changed`, a CLI's `clis.changed`) and when the window comes back into
 * focus (the browser sign-in or the key page happened outside the app). A late answer never replaces a newer one.
 */
export function useServices(suiteId: string | null) {
  const [services, setServices] = useState<SuiteService[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (!suiteId) return;
    const id = ++seq.current;
    try {
      const next = await call('services.list', { suiteId });
      if (id !== seq.current) return;
      setServices(next);
      setError(null);
    } catch (cause) {
      if (id === seq.current) setError(errorMessage(cause));
    }
  }, [suiteId]);

  useEffect(() => {
    if (!suiteId) return;
    setServices(null);
    void refresh();
    return listen((event) => {
      if (event.name === 'mcp.changed' || event.name === 'keys.changed' || event.name === 'suites.changed') void refresh();
      // A tool's check or the end of its install or sign-in (not each line it prints: the card follows those itself).
      else if (event.name === 'clis.changed' && event.payload.run?.state !== 'running') void refresh();
      else if (event.name === 'services.changed' && event.payload.suiteId === suiteId) void refresh();
    });
  }, [suiteId, refresh]);
  useOnWindowFocus(() => void refresh(), suiteId !== null);

  /** Puts a service's newer state in place at once (a save's answer), before the next read. */
  const put = useCallback((service: SuiteService) => setServices((current) => current?.map((item) => (item.id === service.id ? service : item)) ?? current), []);

  return { services, error, refresh, put };
}
