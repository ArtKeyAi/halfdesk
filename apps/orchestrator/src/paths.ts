import { homedir } from 'node:os';
import { resolve } from 'node:path';

const TILDE = process.platform === 'win32' ? /^~(?=$|[\\/])/ : /^~(?=$|\/)/;

/**
 * A path the user typed or pasted, as an absolute path: `~` is their home folder, and a relative path starts there
 * too, never in whatever folder the app was started from.
 */
export function typedPath(input: string, home: string = homedir()): string {
  return resolve(home, input.trim().replace(TILDE, () => home));
}

/**
 * Plain words for a folder the system won't let Halfdesk read (EPERM, EACCES), or null for any other error. macOS
 * guards Documents, Desktop and Downloads behind its privacy settings, so there the words say where to allow it.
 */
export function readRefusal(error: unknown, platform: NodeJS.Platform = process.platform): string | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code !== 'EPERM' && code !== 'EACCES') return null;
  return platform === 'darwin'
    ? 'macOS didn’t let Halfdesk read that folder. Allow it in System Settings → Privacy & Security → Files and Folders, or pick a folder outside Documents, Desktop and Downloads.'
    : `Halfdesk isn’t allowed to read that folder (${code}). Check its permissions, or pick another folder.`;
}
