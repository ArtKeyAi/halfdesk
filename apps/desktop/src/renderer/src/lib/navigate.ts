import type { SuiteId } from '@halfdesk/types';
import { useSyncExternalStore } from 'react';

/**
 * Asks the app to open a suite from anywhere (the top bar's waiting list, the Schedules page). App switches to
 * Suites; the Suites page opens the suite and marks the request done. A request made while the Suites page
 * isn't mounted waits for it.
 */
export interface SuiteRequest {
  suiteId: SuiteId;
  seq: number;
}

let pending: SuiteRequest | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

export function openSuite(suiteId: SuiteId): void {
  pending = { suiteId, seq: ++seq };
  notify();
}

export function doneSuiteRequest(request: SuiteRequest): void {
  if (pending?.seq !== request.seq) return;
  pending = null;
  notify();
}

export function useSuiteRequest(): SuiteRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending,
  );
}

/**
 * A waiting chat change to show on its suite's dashboard (the waiting list, Approvals, a review card, the chat's
 * `dashboards.preview`): `preview` runs its proposed version in the frame, `card` opens the chat on its card (History
 * when this suite's chat doesn't hold it), and a null `reviewId` goes back to the current dashboard. The suite's
 * dashboard page takes it, now or as it mounts.
 */
export interface ReviewRequest {
  suiteId: SuiteId;
  reviewId: string | null;
  show: 'preview' | 'card';
  seq: number;
}

let reviewRequest: ReviewRequest | null = null;
const reviewListeners = new Set<() => void>();
const notifyReview = () => {
  for (const listener of reviewListeners) listener();
};

export function showReview(suiteId: SuiteId, reviewId: string | null, show: ReviewRequest['show'] = 'preview'): void {
  reviewRequest = { suiteId, reviewId, show, seq: ++seq };
  notifyReview();
  if (reviewId) openSuite(suiteId);
}

export function doneReviewRequest(request: ReviewRequest): void {
  if (reviewRequest?.seq !== request.seq) return;
  reviewRequest = null;
  notifyReview();
}

export function useReviewRequest(suiteId: SuiteId): ReviewRequest | null {
  const request = useSyncExternalStore(
    (listener) => {
      reviewListeners.add(listener);
      return () => reviewListeners.delete(listener);
    },
    () => reviewRequest,
  );
  return request?.suiteId === suiteId ? request : null;
}

let settingsFor: SuiteId | null = null;

/**
 * Asks the suite opening next to show its settings (the AI Suites list's row menu): an Imported suite's Settings tab,
 * or a Created one's settings panel. Its page takes the request once, as it mounts.
 */
export function requestSuiteSettings(suiteId: SuiteId): void {
  settingsFor = suiteId;
}

export function takeSuiteSettings(suiteId: SuiteId): boolean {
  if (settingsFor !== suiteId) return false;
  settingsFor = null;
  return true;
}

let devFor: SuiteId | null = null;

/** M8b: asks the suite's dashboard to open its Developer panel (the chat's `dev.show`), now or as it mounts. */
export function requestDevPanel(suiteId: SuiteId): void {
  devFor = suiteId;
}

export function takeDevPanel(suiteId: SuiteId): boolean {
  if (devFor !== suiteId) return false;
  devFor = null;
  return true;
}

const SUITE_HASH =/^#suite=([a-z0-9]{8})$/;
/**
 * A suite's own window asked for Environment ("Open Environment" on a failed run's notice), M9: an app chat notice for
 * Chat, or macOS's menus for the keyboard shortcuts (Help) and Settings (the app menu).
 */
const PAGE_HASH = /^#page=(environment|chat|shortcuts|settings)$/;

const shortcutListeners = new Set<() => void>();

/** The shortcuts dialog listens with this (main's Help → Keyboard Shortcuts); returns the cleanup. */
export function onShortcutsAsked(listener: () => void): () => void {
  shortcutListeners.add(listener);
  return () => shortcutListeners.delete(listener);
}

/**
 * Main opens the window on a suite with `#suite=<id>` (the tray menu, a notification): on a new window at load,
 * on an open one by changing only the fragment. Reads it at start and on every change, opens that suite, and clears
 * the fragment (keeping `?data=`), so the same suite can be asked for again. Returns the cleanup.
 */
export function followSuiteHash(): () => void {
  const read = () => {
    const match = SUITE_HASH.exec(window.location.hash);
    const page = PAGE_HASH.exec(window.location.hash);
    if (!match && !page) return;
    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState(null, '', url);
    if (match) openSuite(match[1]!);
    else if (page![1] === 'shortcuts') for (const listener of shortcutListeners) listener();
    else openAppPage(page![1] as 'environment' | 'chat' | 'settings');
  };
  read();
  window.addEventListener('hashchange', read);
  return () => window.removeEventListener('hashchange', read);
}

const listListeners = new Set<(instant: boolean) => void>();

/**
 * Asks the Suites page for its list, as its back button does: the sidebar's AI Suites, or Ctrl+1, while a suite or an
 * import's review is open. App calls it after any unsaved editor draft was dealt with.
 */
export function showSuiteList(instant: boolean): void {
  for (const listener of listListeners) listener(instant);
}

/** The Suites page listens with this; returns the cleanup. */
export function onSuiteList(listener: (instant: boolean) => void): () => void {
  listListeners.add(listener);
  return () => listListeners.delete(listener);
}

/**
 * An app page another part of the app can ask for (M6b: a failed run's notice opens Environment; M6c: a suite's context
 * links to the app-wide one; the Agents panel opens the app chat an agent works in; Settings and the shortcuts dialog
 * open the Welcome page; M8: a marketplace install opens its review on the Suites page).
 */
export type AppPage = 'environment' | 'agents' | 'settings' | 'context' | 'chat' | 'welcome' | 'market' | 'suites';

const pageListeners = new Set<(page: AppPage) => void>();

/** Asks App to show a page, as a click in the sidebar would (an unsaved editor draft still asks first). */
export function openAppPage(page: AppPage): void {
  for (const listener of pageListeners) listener(page);
}

/** App listens with this; returns the cleanup. */
export function onAppPage(listener: (page: AppPage) => void): () => void {
  pageListeners.add(listener);
  return () => pageListeners.delete(listener);
}
