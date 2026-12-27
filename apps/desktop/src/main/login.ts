import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { APP_ID, isTestInstance } from './identity';

/** Starts Halfdesk in the tray with no window. Start at login passes it. */
export const HIDDEN_ARG = '--hidden';

/** Linux: named like the desktop entry electron-builder installs (`executableName`). */
const AUTOSTART_FILE = 'halfdesk.desktop';

/**
 * True when this launch opens no window: `--hidden`, or macOS opened Halfdesk at login. A macOS login item takes no
 * arguments, and Electron 44 dropped `openAsHidden`, so macOS (13 and later) tells with `wasOpenedAtLogin`.
 */
export function startsHidden(argv: readonly string[]): boolean {
  if (argv.includes(HIDDEN_ARG)) return true;
  return process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin;
}

/**
 * Turns start at login on or off: a login item on Windows and macOS, an XDG autostart entry on Linux. The user's own
 * call (`app.setSettings`, from Settings or the chat) reaches this, and the first start registers the default once. A
 * development run leaves the OS alone, since it would register the bare Electron binary. So does a done-check instance
 * (the update-test build and the update self-test are ones too), which would start the installed app on the user's
 * real data at login: on Linux it writes its entry in its own data folder instead, where the check can read it.
 */
export async function setStartAtLogin(on: boolean): Promise<void> {
  if (!app.isPackaged) {
    console.warn('[main] Not packaged: start at login is saved but not registered with the OS.');
    return;
  }
  if (process.platform === 'linux') {
    await writeAutostart(on);
    return;
  }
  if (isTestInstance()) {
    console.warn('[main] Test instance: start at login is saved but not registered with the OS.');
    return;
  }
  // Windows only: the Run value starts the installed exe (`process.execPath`) with `--hidden`, and is named after the
  // app id so the uninstaller can remove it (build/installer.nsh). `args` must match to turn the item off again.
  app.setLoginItemSettings({ openAtLogin: on, args: [HIDDEN_ARG], name: APP_ID });
}

/** Linux: where start at login's entry goes. `appData` is $XDG_CONFIG_HOME, or ~/.config. */
export function autostartFile(): string {
  return isTestInstance() ? join(app.getPath('userData'), 'test-autostart', AUTOSTART_FILE) : join(app.getPath('appData'), 'autostart', AUTOSTART_FILE);
}

async function writeAutostart(on: boolean): Promise<void> {
  const file = autostartFile();
  if (!on) {
    await rm(file, { force: true });
    return;
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, autostartEntry(launchTarget()));
}

/**
 * The program that starts Halfdesk: the installed executable (the .deb's is /opt/Halfdesk/halfdesk), or the AppImage
 * file, since an AppImage runs from a temporary mount (`APPDIR`). A terminal inside another AppImage hands its own
 * variables down, so they count only when this program runs from that mount.
 */
export function launchTarget(): string {
  const appImage = process.env['APPIMAGE'];
  if (process.platform !== 'linux' || !appImage) return process.execPath;
  const mount = process.env['APPDIR'];
  return !mount || runsFrom(mount) ? appImage : process.execPath;
}

function runsFrom(folder: string): boolean {
  try {
    return process.execPath.startsWith(`${realpathSync(folder)}/`);
  } catch {
    return false;
  }
}

/** The AppImage runtime's switch for a computer without FUSE: it unpacks the app and runs it from there. */
const EXTRACT_ARG = '--appimage-extract-and-run';

/**
 * The arguments every start of Halfdesk needs: `--appimage-extract-and-run` when this AppImage was started with it (or
 * with APPIMAGE_EXTRACT_AND_RUN), since without FUSE it starts no other way. The runtime keeps the switch to itself, but
 * the app then runs from the folder it unpacked, not from a mount.
 */
export function launchArgs(): string[] {
  const unpacked = /\/appimage_extracted_[^/]+\/?$/.test(process.env['APPDIR'] ?? '');
  return unpacked && launchTarget() !== process.execPath ? [EXTRACT_ARG] : [];
}

/** How a desktop entry's `Exec` starts `program`: its quoted path, then `launchArgs`. */
export function desktopCommand(program: string): string {
  return [desktopExecArg(program), ...launchArgs()].join(' ');
}

/**
 * Linux: points the desktop entries Halfdesk wrote at `program`, started as this one was (`launchArgs`). An AppImage's
 * path changes when it updates (its file name holds the version) or is moved. Synchronous: an update installed on quit
 * renames the AppImage in the app's `quit` event, where nothing asynchronous finishes. A missing entry (start at login
 * is off, or the user deleted a shortcut) stays missing.
 */
export function followProgram(files: readonly string[], program: string): void {
  for (const file of files) {
    try {
      const entry = readFileSync(file, 'utf8');
      const next = withProgram(entry, program);
      if (next !== entry) writeFileSync(file, next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[main] Updating ${file} failed: ${(error as Error).message}`);
    }
  }
}

/**
 * A desktop entry that starts `program`: its `TryExec`, and the command its `Exec` begins with (`desktopCommand`), as
 * Halfdesk writes it. The arguments after it and whatever else the user changed stay.
 */
export function withProgram(entry: string, program: string): string {
  return entry
    .replace(/^TryExec=.*$/m, () => tryExec(program))
    .replace(EXEC_COMMAND, () => `Exec=${desktopCommand(program)}`);
}

/** `desktopCommand` at the start of an entry's `Exec`. */
const EXEC_COMMAND = new RegExp(String.raw`^Exec="(?:\\\\(?:\\\\|[^\\])|[^"\\])*"(?: ${EXTRACT_ARG})?`, 'm');

const tryExec = (program: string) => `TryExec=${program.replace(/\\/g, '\\\\')}`;

/** `TryExec`: the session skips the entry once the app is removed or the AppImage deleted. */
export function autostartEntry(executable: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Halfdesk',
    tryExec(executable),
    `Exec=${desktopCommand(executable)} ${HIDDEN_ARG}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/**
 * Quotes a path for a desktop entry's `Exec` key (freedesktop Desktop Entry spec): inside quotes `"`, `` ` ``, `$` and
 * `\` take a backslash; the value is a string too, so every backslash is doubled again; `%` starts a field code.
 */
export function desktopExecArg(path: string): string {
  const quoted = `"${path.replace(/["`$\\]/g, '\\$&')}"`;
  return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%');
}
