import type { ChatId, EventOf, OrchestratorEvents, OrchestratorStatus, RunId, SuiteId } from '@halfdesk/types';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, powerMonitor, powerSaveBlocker } from 'electron';
import { isTestInstance } from './identity';
import { createNotifier } from './notify';
import type { Orchestrator } from './orchestrator';
import { createAppTray, type AppTray, type TrayState } from './tray';

/** Allows `max` events in any `periodMs`: the orchestrator's automatic restarts (3 an hour). */
export function createRestartLimit(max: number, periodMs: number) {
  const times: number[] = [];
  return (now: number): boolean => {
    while (times.length > 0 && now - times[0]! >= periodMs) times.shift();
    if (times.length >= max) return false;
    times.push(now);
    return true;
  };
}

/**
 * How long the orchestrator gets to answer its first request. The first start after an install or update gets a
 * minute: Windows Defender scans the newly signed programs and a large data folder is read cold.
 */
export function startTimeoutMs(version: string, lastStartedVersion: string | null): number {
  return version === lastStartedVersion ? 15_000 : 60_000;
}

/** A start that only timed out (a slow machine, not a crash) doesn't use up one of the hour's automatic restarts. */
export function countsTowardRestartLimit(reason: 'exit' | 'timeout'): boolean {
  return reason === 'exit';
}

const warn =
  (what: string) =>
  (error: unknown): undefined => {
    console.warn(`[main] ${what}: ${(error as Error).message}`);
    return undefined;
  };

/**
 * What main does for the app while it runs, window or not: the tray, notifications (what waits for you, and M9's
 * `notify` when a background task the chat started ends), keeping the computer awake while agents work, and telling
 * the orchestrator when the computer wakes. It hears every orchestrator event and status, including while there's no
 * window to forward them to.
 */
export function createBackground(deps: {
  request: Orchestrator['request'];
  isWindowActive: () => boolean;
  showWindow: (suiteId?: SuiteId, page?: 'chat') => void;
  quit: () => void;
}) {
  const { request, showWindow } = deps;
  // A done-check instance never shows a real toast (M6b): it records each one in its data folder for the harness.
  const record = isTestInstance()
    ? (toast: { title: string; body: string }) => {
        try {
          appendFileSync(join(app.getPath('userData'), 'test-notifications.jsonl'), `${JSON.stringify({ ...toast, at: Date.now() })}\n`);
        } catch (error) {
          warn('Recording a test notification')(error);
        }
      }
    : undefined;
  const notifier = createNotifier({ isWindowActive: deps.isWindowActive, open: showWindow, ...(record ? { record } : {}) });
  let tray: AppTray | null = null;
  let trayState: TrayState = { waiting: [], schedulesPaused: null };
  /** Counts `attention.changed` events, so a list read at start that an event overtook is dropped. */
  let attentionVersion = 0;
  let blockerId: number | null = null;
  let disposed = false;

  /**
   * M9: a notice's click shows the window on its chat (a suite's chat opens with its suite, the app chat on the Chat
   * page) and, for a run, the Agents panel at it, as the waiting list's rows do.
   */
  const openChat = (chatId: ChatId | null, runId: RunId | null) => {
    if (chatId === 'app') showWindow(undefined, 'chat');
    else showWindow(chatId ?? undefined);
    if (runId) void request('activity.show', { runId }).catch(warn('Opening the run failed'));
  };

  const setTray = (patch: Partial<TrayState>) => {
    trayState = { ...trayState, ...patch };
    tray?.update(trayState);
  };

  // An idle computer doesn't suspend while an agent works. A closed lid still does.
  const keepAwake = (busy: boolean) => {
    if (busy && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
    if (!busy && blockerId !== null) {
      powerSaveBlocker.stop(blockerId);
      blockerId = null;
    }
  };

  const readPaused = () =>
    request('schedules.paused', {}).then(
      ({ paused }) => setTray({ schedulesPaused: paused }),
      warn('Reading whether schedules are paused failed'),
    );

  // Events only arrive on change, so each (re)start reads the current state once.
  async function seed(): Promise<void> {
    const version = attentionVersion;
    void readPaused();
    void request('activity.list', {}).then((items) => keepAwake(items.length > 0), warn('Reading activity failed'));
    const waiting = await request('attention.list', {}).catch(warn('Reading what waits for you failed'));
    if (!waiting || version !== attentionVersion) return;
    setTray({ waiting });
    notifier.update(waiting, false);
  }

  void createAppTray({
    open: () => showWindow(),
    openItem: (item) => showWindow(item.suiteId),
    setSchedulesPaused: (paused) => {
      void request('schedules.pauseAll', { paused }).then(
        (result) => setTray({ schedulesPaused: result.paused }),
        warn('Pausing schedules failed'),
      );
    },
    quit: deps.quit,
  }).then((created) => {
    if (disposed) return created.destroy();
    tray = created;
    tray.update(trayState);
  }, warn('The tray icon could not be created'));

  // Missed schedules are checked at once on wake. The orchestrator's timer also catches up within a minute.
  powerMonitor.on('resume', () => void request('system.resumed', {}).catch(warn('system.resumed failed')));

  return {
    onStatus(status: OrchestratorStatus): void {
      if (status.state === 'running') {
        void seed();
        return;
      }
      // After a crash no empty `activity.changed` comes.
      keepAwake(false);
      setTray({ schedulesPaused: null });
    },
    onEvent(event: EventOf<OrchestratorEvents>): void {
      if (event.name === 'attention.changed') {
        attentionVersion++;
        setTray({ waiting: event.payload });
        notifier.update(event.payload, true);
      } else if (event.name === 'schedules.changed' && event.payload.suiteId === null) {
        void readPaused();
      } else if (event.name === 'activity.changed') {
        keepAwake(event.payload.length > 0);
      } else if (event.name === 'notify') {
        const { title, body, chatId, runId } = event.payload;
        notifier.notice({ title, body }, () => openChat(chatId, runId));
      }
    },
    showTrayNotice: (tray: boolean) => notifier.showTrayNotice(tray),
    /** On quit: the tray icon goes at once, and no toast outlives the app. */
    dispose(): void {
      disposed = true;
      tray?.destroy();
      tray = null;
      notifier.closeAll();
      keepAwake(false);
    },
  };
}

export type Background = ReturnType<typeof createBackground>;
