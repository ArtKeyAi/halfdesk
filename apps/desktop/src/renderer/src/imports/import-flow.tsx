import type { ImportId, ImportInfo, ImportIntent } from '@halfdesk/types';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';

/**
 * The way into the import screens from anywhere on the Suites page: the source picker, an import's progress (an
 * update started from a suite's settings, a row on the list), and a ready import's review. The page owns the dialog
 * and the review, so a suite's panel can start an update without knowing where they live.
 */
export interface ImportFlow {
  /** Opens the source picker, for Import unless told otherwise. `instant` when opened from the keyboard. */
  open: (instant: boolean, intent?: ImportIntent) => void;
  /** Shows an import's progress in the dialog. */
  follow: (info: ImportInfo, instant?: boolean) => void;
  /** Opens a ready import's review page. */
  review: (importId: ImportId) => void;
}

const Flow = createContext<ImportFlow | null>(null);
export const ImportFlowProvider = Flow.Provider;

export function useImportFlow(): ImportFlow {
  const flow = useContext(Flow);
  if (!flow) throw new Error('useImportFlow needs an ImportFlowProvider (the Suites page).');
  return flow;
}

export interface DialogState {
  open: boolean;
  instant: boolean;
  /** Which picker: Import, or Skill to a suite. */
  intent: ImportIntent;
  /** The import to show; null opens the picker. */
  following: ImportInfo | null;
}

/** The Suites page's import state: the dialog, and the import whose review is open. */
export function useImportFlowState() {
  const [dialog, setDialog] = useState<DialogState>({ open: false, instant: false, intent: 'import', following: null });
  const [reviewing, setReviewing] = useState<ImportId | null>(null);

  const flow = useMemo<ImportFlow>(
    () => ({
      open: (instant, intent = 'import') => setDialog({ open: true, instant, intent, following: null }),
      follow: (info, instant = false) => setDialog({ open: true, instant, intent: info.intent ?? 'convert', following: info }),
      review: (importId) => {
        setDialog((current) => ({ ...current, open: false }));
        setReviewing(importId);
      },
    }),
    [],
  );

  /** Escape sets `instant` before Radix closes the dialog, so a close without it keeps the flag. */
  const setDialogOpen = useCallback(
    (open: boolean, instant?: boolean) => setDialog((current) => ({ ...current, open, instant: instant ?? current.instant })),
    [],
  );
  const closeReview = useCallback(() => setReviewing(null), []);

  return { flow, dialog, setDialogOpen, reviewing, closeReview };
}
