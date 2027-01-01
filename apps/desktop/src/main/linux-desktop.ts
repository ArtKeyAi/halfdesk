import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import { linuxIconPath } from './app-icon';
import { mayRegisterProtocol } from './launch-env';
import { desktopCommand } from './login';

/**
 * Linux, AppImage only: an AppImage installs nothing, so Halfdesk writes its own desktop entry and icon in the user's
 * folders when it starts. Docks match the running window to the entry by its app id and WM_CLASS, `halfdesk` (from
 * package.json's `desktopName`, set in electron-builder.yml), and show the entry's icon. `halfdesk://` links need the
 * entry too. The .deb installs its own entry in /usr/share/applications.
 */
export const DESKTOP_ID = 'halfdesk';

export function appImageEntry(options: { appImage: string; icon: string }): string {
  const value = (text: string) => text.replace(/[\p{Cc}]/gu, '').replace(/\\/g, '\\\\');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Halfdesk',
    'Comment=AI Suites on your own AI agents',
    `TryExec=${value(options.appImage)}`,
    `Exec=${desktopCommand(options.appImage)} %U`,
    `Icon=${value(options.icon)}`,
    'Terminal=false',
    'Categories=Development;',
    `StartupWMClass=${DESKTOP_ID}`,
    'MimeType=x-scheme-handler/halfdesk;',
    '',
  ].join('\n');
}

/**
 * Writes the entry when it's missing or out of date (the AppImage moved, or is started another way). Never in a test
 * instance or a dev run.
 */
export async function installAppImageEntry(): Promise<void> {
  const appImage = process.env['APPIMAGE'];
  if (process.platform !== 'linux' || !appImage || !mayRegisterProtocol()) return;
  const icon = join(app.getPath('userData'), 'icons', `${DESKTOP_ID}.png`);
  await mkdir(join(app.getPath('userData'), 'icons'), { recursive: true });
  await copyFile(linuxIconPath(), icon);
  const dir = join(process.env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share'), 'applications');
  const file = join(dir, `${DESKTOP_ID}.desktop`);
  const text = appImageEntry({ appImage, icon });
  if ((await readFile(file, 'utf8').catch(() => null)) === text) return;
  await mkdir(dir, { recursive: true });
  await writeFile(file, text);
  // Desktops that cache entries and their link types read the new one at once; where the tool is missing, at next login.
  await new Promise<void>((resolve) => execFile('update-desktop-database', [dir], { timeout: 5_000 }, () => resolve()));
}
