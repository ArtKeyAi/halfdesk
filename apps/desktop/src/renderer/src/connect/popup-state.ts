import { useSyncExternalStore } from 'react';

/**
 * M11: which "connect to continue" popups the person set aside with Later (they stay in the top bar's waiting list),
 * and a request to show one again from there. By attention item id (`connect:<runId>`), kept for the session.
 */
let state: { later: ReadonlySet<string>; asked: string | null } = { later: new Set(), asked: null };
const listeners = new Set<() => void>();
const set = (next: typeof state) => {
  state = next;
  for (const listener of listeners) listener();
};

export function setConnectAside(itemId: string): void {
  set({ later: new Set([...state.later, itemId]), asked: state.asked === itemId ? null : state.asked });
}

export function showConnect(itemId: string): void {
  const later = new Set(state.later);
  later.delete(itemId);
  set({ later, asked: itemId });
}

export function useConnectPopupState() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}
