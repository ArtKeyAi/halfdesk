import type { AttentionItem, AttentionKind, SuiteId } from '@halfdesk/types';
import { Notification } from 'electron';
import { notificationTitle } from './identity';

/** What a toast needs from Electron's `Notification`. */
type Toast = Pick<Notification, 'on' | 'show' | 'close'>;

/**
 * A done-check instance's stand-in for a toast (M6b): it writes what it would show and never reaches Windows. Creating a
 * real notification under an id no Start-menu shortcut carries makes Electron write one, which once replaced the
 * installed app's shortcut with the test build's. A click can't happen, so a recorded toast never opens anything.
 */
function recordedToast(options: { title: string; body: string }, record: (toast: { title: string; body: string }) => void): Toast {
  const toast = {
    on: () => toast,
    show: () => record(options),
    close: () => {},
  };
  return toast as unknown as Toast;
}

const titles: Record<AttentionKind, string> = {
  gate: 'Waiting for your approval',
  request: 'An agent needs your answer',
  safety: 'Safety settings changed',
  proposal: 'A schedule needs you',
  fireFailed: "A schedule couldn't start",
  review: 'Review a chat edit',
  agentAsk: 'Another agent needs your click',
  connect: 'Connect to continue',
};

/** One-off notices kept for their click at most; an older one still shows, it just no longer opens anything. */
const MAX_NOTICES = 20;

/**
 * OS notifications for what waits for you: one per item, and only while the window is closed, hidden or unfocused.
 * Every id is remembered once seen, so an item that arrived while you were looking never notifies later.
 */
export function createNotifier(options: {
  isWindowActive: () => boolean;
  open: (suiteId?: SuiteId) => void;
  /** A done-check instance: record each toast instead of showing it (see `recordedToast`). */
  record?: (toast: { title: string; body: string }) => void;
}) {
  const supported = () => (options.record ? true : Notification.isSupported());
  const toastOf = (toast: { title: string; body: string }): Toast => (options.record ? recordedToast(toast, options.record) : new Notification(toast));
  const seen = new Set<string>();
  let notice: Toast | null = null;
  /**
   * Kept until clicked or resolved: a collected Notification loses its click handler. Windows can report `close` while
   * the toast stays in the notification center, so `close` isn't taken as a dismissal.
   */
  const shown = new Map<string, Toast>();
  /** One-off notices (M9: a background task ended), kept for their click like `shown`; the oldest are let go. */
  const notices = new Set<Toast>();

  function show(item: AttentionItem): void {
    // browser-ready: a run asking the person to do something in their browser says so, not "connect".
    const title = item.connect?.some((need) => need.ask) ? 'Do this in your browser' : titles[item.kind];
    const notification = toastOf({ title: notificationTitle(title), body: `${item.suiteName} · ${item.title}` });
    notification.on('click', () => {
      shown.delete(item.id);
      options.open(item.suiteId);
    });
    shown.set(item.id, notification);
    notification.show();
  }

  return {
    /** Takes the whole waiting list. `notify: false` (a list read at start) only marks its items as seen. */
    update(items: readonly AttentionItem[], notify: boolean): void {
      const ids = new Set(items.map((item) => item.id));
      // Resolved elsewhere: closing also clears the toast from the notification center.
      for (const [id, notification] of shown) {
        if (ids.has(id)) continue;
        notification.close();
        shown.delete(id);
      }
      const fresh = items.filter((item) => !seen.has(item.id));
      seen.clear();
      for (const id of ids) seen.add(id);
      if (!notify || fresh.length === 0 || options.isWindowActive() || !supported()) return;
      for (const item of fresh) show(item);
    },
    /**
     * M9: a one-off notice, such as a background task the chat started ending, shown only while the window isn't in
     * front (the same rule as what waits for you). A click runs `onClick`.
     */
    notice(toast: { title: string; body: string }, onClick: () => void): void {
      if (options.isWindowActive() || !supported()) return;
      const notification = toastOf({ title: notificationTitle(toast.title), body: toast.body });
      notification.on('click', () => {
        notices.delete(notification);
        onClick();
      });
      notices.add(notification);
      if (notices.size > MAX_NOTICES) notices.delete(notices.values().next().value!);
      notification.show();
    },
    /**
     * The one-time notice on the first close. Clicking it opens the window again. With no tray (plain GNOME) nothing
     * else shows that Halfdesk still runs, so it says where to find it.
     */
    showTrayNotice(tray: boolean): void {
      if (!supported()) return;
      notice = toastOf(
        tray
          ? process.platform === 'darwin'
            ? { title: notificationTitle('Halfdesk keeps running in the menu bar'), body: 'Your schedules still run. To quit, use Quit Halfdesk in its menu bar menu.' }
            : { title: notificationTitle('Halfdesk keeps running in the tray'), body: 'Your schedules still run. To quit, use Quit Halfdesk in the tray menu.' }
          : {
              title: notificationTitle('Halfdesk keeps running in the background'),
              body: 'Your schedules still run. Open it again from the app menu. To quit, use Quit in its Settings.',
            },
      );
      notice.on('click', () => {
        notice = null;
        options.open();
      });
      notice.show();
    },
    /** On quit: a toast left behind would outlive the app. */
    closeAll(): void {
      for (const notification of shown.values()) notification.close();
      shown.clear();
      for (const notification of notices) notification.close();
      notices.clear();
      notice?.close();
      notice = null;
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
