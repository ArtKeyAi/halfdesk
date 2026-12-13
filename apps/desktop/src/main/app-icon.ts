import { join } from 'node:path';
import { app, nativeImage, nativeTheme, type NativeImage } from 'electron';

/**
 * Windows: the transparent Halfdesk mark (the website's logo) for the main window's taskbar button and the tray. It's
 * dark on a light taskbar and light on a dark one. These are .ico files, so Windows picks the exact size for each
 * display scale (from a picture made of PNGs it takes only the 1x bitmap and stretches it). The exe's own icon is
 * `build/icon.ico`, the dark mark, used by shortcuts, the Start menu and pinned buttons; those can't follow the theme.
 */
export function windowsMark(): NativeImage {
  const file = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'icon-light.ico' : 'icon.ico';
  return nativeImage.createFromPath(app.isPackaged ? join(process.resourcesPath, 'icons', file) : join(app.getAppPath(), 'build', file));
}

/**
 * Linux: the app's icon (`build/icon.png`, 1024 px). Linux executables carry no icon, so the main window sets it for
 * taskbars that read a window's own icon (X11 desktops such as KDE, Xfce and Cinnamon), and the AppImage's desktop entry
 * points at a copy of it (linux-desktop.ts).
 */
export function linuxIconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icons', 'icon.png') : join(app.getAppPath(), 'build', 'icon.png');
}

/** The window's icon at 256 px: a 1024 px one would make every window carry 4 MB of pixels for the window manager. */
export function linuxWindowIcon(): NativeImage {
  return nativeImage.createFromPath(linuxIconPath()).resize({ width: 256, height: 256, quality: 'best' });
}

/** Calls `apply` whenever the system theme may have changed (the taskbar's included). Returns the unsubscribe. */
export function onTaskbarThemeChange(apply: () => void): () => void {
  nativeTheme.on('updated', apply);
  return () => nativeTheme.off('updated', apply);
}
