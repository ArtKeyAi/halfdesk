import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/home/me/.config/Halfdesk', getAppPath: () => '/app' } }));
vi.mock('./launch-env', () => ({ mayRegisterProtocol: () => true }));

const { appImageEntry } = await import('./linux-desktop');

describe("the AppImage's desktop entry", () => {
  it('starts the AppImage file, shows its icon, matches the window and takes halfdesk:// links', () => {
    const lines = appImageEntry({ appImage: '/home/me/Apps/Halfdesk 0.1.4.AppImage', icon: '/home/me/.config/Halfdesk/icons/halfdesk.png' }).split('\n');
    expect(lines).toContain('Exec="/home/me/Apps/Halfdesk 0.1.4.AppImage" %U');
    expect(lines).toContain('TryExec=/home/me/Apps/Halfdesk 0.1.4.AppImage');
    expect(lines).toContain('Icon=/home/me/.config/Halfdesk/icons/halfdesk.png');
    // Electron's app id and WM_CLASS come from desktopName (halfdesk.desktop in electron-builder.yml).
    expect(lines).toContain('StartupWMClass=halfdesk');
    expect(lines).toContain('MimeType=x-scheme-handler/halfdesk;');
  });
});
