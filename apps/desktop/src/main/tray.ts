import type { AttentionItem } from '@halfdesk/types';
import { Menu, nativeImage, Tray, type MenuItemConstructorOptions, type NativeImage } from 'electron';
import { onTaskbarThemeChange, windowsMark } from './app-icon';
import { TRAY_MARK } from './tray-icons';

export interface TrayState {
  /** What waits for you, oldest first. */
  waiting: readonly AttentionItem[];
  /** Null while unknown: the orchestrator is down or hasn't answered. */
  schedulesPaused: boolean | null;
}

export interface TrayActions {
  open: () => void;
  openItem: (item: AttentionItem) => void;
  setSchedulesPaused: (paused: boolean) => void;
  quit: () => void;
}

const waitingLabel = (count: number) => `${count.toLocaleString('en-US')} waiting for you`;

export function trayMenu(state: TrayState, actions: TrayActions): MenuItemConstructorOptions[] {
  const first = state.waiting[0];
  const paused = state.schedulesPaused;
  return [
    { label: 'Open Halfdesk', click: actions.open },
    ...(first ? [{ label: waitingLabel(state.waiting.length), click: () => actions.openItem(first) }] : []),
    { type: 'separator' },
    paused
      ? { label: 'Resume schedules', click: () => actions.setSchedulesPaused(false) }
      : { label: 'Pause all schedules', enabled: paused === false, click: () => actions.setSchedulesPaused(true) },
    { type: 'separator' },
    { label: 'Quit Halfdesk', click: actions.quit },
  ];
}

export function trayTooltip(state: TrayState): string {
  return state.waiting.length > 0 ? `Halfdesk · ${waitingLabel(state.waiting.length)}` : 'Halfdesk';
}

/** The tray icon and its menu, rebuilt on every change. Left click opens the window (Windows, Linux). */
export async function createAppTray(actions: TrayActions) {
  const tray = new Tray(trayIcon());
  if (process.platform !== 'darwin') tray.on('click', actions.open);
  // Windows: the mark turns light on a dark taskbar, and back.
  const stopFollowing = process.platform === 'win32' ? onTaskbarThemeChange(() => tray.setImage(trayIcon())) : () => {};
  return {
    update(state: TrayState): void {
      tray.setContextMenu(Menu.buildFromTemplate(trayMenu(state, actions)));
      tray.setToolTip(trayTooltip(state));
    },
    destroy: () => {
      stopFollowing();
      tray.destroy();
    },
  };
}

export type AppTray = Awaited<ReturnType<typeof createAppTray>>;

/**
 * Windows: the transparent mark that reads on the taskbar now (`app-icon.ts`). macOS and Linux: the mark at every
 * display scale (`tray-icons.ts`); on macOS a template image, which the menu bar colours.
 */
function trayIcon(): NativeImage {
  if (process.platform === 'win32') return windowsMark();
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
  const image = nativeImage.createEmpty();
  for (const [scaleFactor, png] of TRAY_MARK[platform]) image.addRepresentation({ scaleFactor, buffer: Buffer.from(png, 'base64') });
  if (platform === 'darwin') image.setTemplateImage(true);
  return image;
}
