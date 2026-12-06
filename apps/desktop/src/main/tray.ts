import type { AttentionItem } from '@halfdesk/types';
import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions, type NativeImage } from 'electron';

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
  const tray = new Tray(await trayIcon());
  if (process.platform !== 'darwin') tray.on('click', actions.open);
  return {
    update(state: TrayState): void {
      tray.setContextMenu(Menu.buildFromTemplate(trayMenu(state, actions)));
      tray.setToolTip(trayTooltip(state));
    },
    destroy: () => tray.destroy(),
  };
}

export type AppTray = Awaited<ReturnType<typeof createAppTray>>;

/**
 * Windows uses the executable's own icon (`build/icon.ico`); macOS gets the Halfdesk mark as a template image (the menu
 * bar colours it), and Linux the same mark in a grey that reads on light and dark panels.
 */
async function trayIcon(): Promise<NativeImage> {
  if (process.platform === 'win32') {
    const [small, normal] = await Promise.all([
      app.getFileIcon(process.execPath, { size: 'small' }).catch(() => null),
      app.getFileIcon(process.execPath, { size: 'normal' }).catch(() => null),
    ]);
    if (small && !small.isEmpty()) {
      const image = nativeImage.createEmpty();
      image.addRepresentation({ scaleFactor: 1, buffer: small.toPNG() });
      if (normal && !normal.isEmpty()) image.addRepresentation({ scaleFactor: 2, buffer: normal.toPNG() });
      return image;
    }
  }
  const template = process.platform === 'darwin';
  const [one, two] = TRAY_MARK[template ? 'black' : 'grey'];
  const image = nativeImage.createFromBuffer(Buffer.from(one, 'base64'), { scaleFactor: 1 });
  image.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(two, 'base64') });
  if (template) image.setTemplateImage(true);
  return image;
}

/**
 * The Halfdesk mark (the website's logo, `logo/halfdesk-mark.svg`) as 16 and 32 px PNGs: black for the macOS template
 * image, grey (#8f8f8f) for Linux panels. Small enough to keep in code, so no asset path differs between dev and builds.
 */
const TRAY_MARK = {
  black: [
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAoUlEQVR4nMyRMQqEMBBFk7Bss9tttcfRi3gGr+IFRDvPYONxLKxEUbTQr0xEhkTEIPjhMXHy52MSJRylqIagJsLdvu5PjM0nydiAD61b8DX0uVafDpjYpq3PJZVw1G0BP6qFuBjgU/XAHwSgNBlfloAIvEFOgynoQcaNZ267oD9ZjlXx+dPPZfE96Bm7A093tNYBCRgNwwOId9/at/WlcNQMAAD//4wl01oAAAAGSURBVAMAWw4mIFhAbSsAAAAASUVORK5CYII=',
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABOElEQVR4nOyVu2oCQRSGz5oybUIkr5AiL5AqJF0gTSCB2PgMtoJvYqEiCiqCpYKFPoMg2ApeS2v9xxuHmXFnZhXXYn74inOZsz+7szMJilkJilncQBIUwASs90z2uaRmra7fhDIvYAMr4Jf0qoI/KRfWb9JxHjcwBw8nFizAo5QL6zfpOI8bWBsWBVJs6jdpO++mNqE34A3cvIEnKR7QBeRi4FWKc2BEZ8rlIKqDH01enOtv4BukyPHZLgaE3kE3pP4JiqR+rpMGXDdhGXyE1Nvgnxzk+gYOKoEm6IGZpp4HabJ4dlQDXEOQBTWW+wItupIBIfFLvrD4GYzpigbkWTbz/HXsDXgDioElRdfSMqfUuIEORVdbk+vY9N+xZJ92J5i4Xu/JTlPQABmwkmq6eUp/QDEr9k24AQAA//842te/AAAABklEQVQDAHE2Q817hpd+AAAAAElFTkSuQmCC',
  ],
  grey: [
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAA2klEQVR4nLRRSwrCMBBNSshGXLnR26gX8QLdpNC1SPcNSPeiuPEMInocXbhyoZjSOlNSGEqU0tgHzRvevHnNJ2CeELikaaqAVlZbRlGkqc45H9KhsiwftS+wWoIma0yIN2kOI6hPWGFAms7aEVL1AuaJfgKyLBvZ8sK6BOR5PkdWSs2MMRM47wJu/uryCpdYFMVaay0h6BjHMQ7u4ElfwIdWO4A/joH2QogbBJ1Rk1KeWNsjNDDFJQzDe9eAn/hPANzw85uB9lx1vYMtfMYx/AbaEKnyUZ0zT3wAAAD//xBv2EYAAAAGSURBVAMABsBSCmr+dDoAAAAASUVORK5CYII=',
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABlklEQVR4nOxXu0rEQBSdvPwCRf0AEWz8B3X9AkVBLWzsAnmQbcU2RZIvsFGsFrHVXbCwtxQLa3GF/YJg4omYMJtkkkkMBGEODJk7596bkzuTGyKTniGTnqGmE9d1VzRNczHdxVj+XZ5iPIRhOAQ+6ECGfx0K+TIBSBbgcpALSBKfgFvA9ZAmGP51KOTLtiCO421WVBlX5V8HOjargCRJi6yAMq7Kvw50bO+HUAgQAv6PgCAI5rod3uUX0gG4BURRtEnbeJfPIeKN/BFNtuCMNkzTHFmWtYa+vgpzH2KuSQtI6cT3/bjOGVXYsm37kcVjmwYQckU4Pk54gJ97NzqEKPuN53k7LN4wjDFEHpEmOdMJTwVSJOXGuMPNnhzH+czzEHkJsadVOVpVIAWSH8uyPFJVdQrhrxh7NA/uljdXF31gHdW4oBcURXnmjO2mEaEiG7St6/o7Z6hoxUKAEDAnYEbaY8a5VuBoARPSEmhE45LlCY9/9l+Az6qB1vqFpjKAuUT4kPxq3aP1DvMEI1/BXyI9o/dD+A0AAP//jC+/SQAAAAZJREFUAwBB9JDBuiX3BgAAAABJRU5ErkJggg==',
  ],
} as const;
