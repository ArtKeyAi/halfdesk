import type { SetupState } from '@halfdesk/types';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { call, errorMessage, listen } from '@/lib/data';
import { useOnWindowFocus } from '@/lib/use-hotkey';

/**
 * M11: a suite's setup (`setup.get`): the shared setup chat's steps and progress, and what's left for the checklist
 * and the Continue setup chips. Read again when anything that changes it does: a step answered, a service connected or
 * set to Later (`services.changed`), a key or a sign-in anywhere, the browser's setup (M12: `browser.changed`, which
 * no `services.changed` follows), and the window coming back into focus.
 */
export function useSetupState(suiteId: string | null) {
  const [setup, setSetup] = useState<SetupState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (!suiteId) return;
    const id = ++seq.current;
    try {
      const next = await call('setup.get', { suiteId });
      if (id === seq.current) {
        setSetup(next);
        setError(null);
      }
    } catch (cause) {
      if (id === seq.current) setError(errorMessage(cause));
    }
  }, [suiteId]);

  useEffect(() => {
    setSetup(null);
    if (!suiteId) return;
    void refresh();
    return listen((event) => {
      if (event.name === 'services.changed' && event.payload.suiteId === suiteId) void refresh();
      else if (event.name === 'keys.changed' || event.name === 'mcp.changed' || event.name === 'browser.changed') void refresh();
      // A service's command-line tool was checked, installed or signed in (not each line it prints).
      else if (event.name === 'clis.changed' && event.payload.run?.state !== 'running') void refresh();
    });
  }, [suiteId, refresh]);
  useOnWindowFocus(() => void refresh(), suiteId !== null);

  return { setup, error, refresh, put: setSetup };
}

// ---- Which suite's setup chat is open, and at what ----------------------------------------------------------------

/**
 * The setup chat open on a suite, at one thing left (`SetupLeft.id`) or at the next step. Asked for from a Continue
 * setup chip, the dashboard's checklist (`setup.open`) or the chat; the suite's page shows it. `seq` tells a second
 * ask for the same place from the first.
 */
let open: { suiteId: string; item: string | null; seq: number } | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function openSetupChat(suiteId: string, item: string | null = null): void {
  open = { suiteId, item, seq: (open?.seq ?? 0) + 1 };
  notify();
}

export function closeSetupChat(suiteId: string): void {
  if (open?.suiteId !== suiteId) return;
  open = null;
  notify();
}

export function useSetupChatRequest(suiteId: string) {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
  return current?.suiteId === suiteId ? current : null;
}
