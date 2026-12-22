import { createContext, useCallback, useContext, useEffect, useRef, type RefObject } from 'react';
import { isTyping } from './use-hotkey';

/**
 * Whether what shows next may take the keyboard. On a screen the person opened it may. The connect popup comes by
 * itself, often while they type, so it provides its own answer (`usePopupFocus`) to every card and field inside it.
 */
const MayFocus = createContext<() => boolean>(() => true);
export const MayFocusProvider = MayFocus.Provider;

/** Asked as something appears: `autoFocus={mayFocus()}`. */
export const useMayFocus = () => useContext(MayFocus);

/**
 * A popup's answer: only while it has the keyboard already, or, when the person opened it (`asked`), while they aren't
 * typing somewhere else. A step that goes away with its focused button leaves the focus nowhere, so where it was last is
 * remembered, until the popup closes.
 */
export function usePopupFocus(popup: RefObject<HTMLElement | null>, { open, asked }: { open: boolean; asked: boolean }): () => boolean {
  const opened = useRef(asked);
  opened.current = asked;
  const inside = useRef(false);
  useEffect(() => {
    const note = (event: Event) => {
      inside.current = popup.current?.contains(event.target as Node) ?? false;
    };
    document.addEventListener('focusin', note);
    document.addEventListener('pointerdown', note, true);
    return () => {
      document.removeEventListener('focusin', note);
      document.removeEventListener('pointerdown', note, true);
    };
  }, [popup]);
  useEffect(() => {
    if (!open) inside.current = false;
  }, [open]);

  return useCallback(() => {
    const active = document.activeElement;
    if (popup.current?.contains(active)) return true;
    if (active === null || active === document.body) return inside.current || opened.current;
    // A dashboard's frame holds its own fields, which this window can't see into.
    return opened.current && !isTyping(active) && !(active instanceof HTMLIFrameElement);
  }, [popup]);
}
