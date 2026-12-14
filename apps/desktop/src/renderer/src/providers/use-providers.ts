import type { ProvidersState } from '@halfdesk/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { call, errorMessage, listen } from '@/lib/data';
import { learnProviders } from './names';

/**
 * The model providers (M6f): `providers.list` when enabled, then every `providers.changed`. A late answer never
 * replaces a newer state that an event or an action brought. `refresh` also asks the server for newer default models.
 */
export function useProviders(enabled: boolean, { refresh = false }: { refresh?: boolean } = {}) {
  const [state, setState] = useState<ProvidersState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const fresh = useRef(0);

  const take = useCallback((next: ProvidersState) => {
    fresh.current += 1;
    learnProviders(next.providers);
    setState(next);
    setError(null);
  }, []);

  const load = useCallback(async () => {
    const asked = fresh.current;
    setLoading(true);
    try {
      const next = await call('providers.list', refresh ? { refresh } : {});
      if (fresh.current === asked) take(next);
    } catch (cause) {
      if (fresh.current === asked) setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [take, refresh]);

  useEffect(
    () =>
      listen((event) => {
        if (event.name === 'providers.changed') take(event.payload);
      }),
    [take],
  );

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  return { state, error, loading, load, take };
}
