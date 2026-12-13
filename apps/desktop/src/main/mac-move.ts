import { app, dialog } from 'electron';
import type { SettingsStore } from './app-settings';
import { isTestInstance } from './identity';
import { build } from './launch-env';

/**
 * macOS: Halfdesk opened straight from the disk image (or from Downloads) runs from a temporary, read-only copy
 * (App Translocation). From there it can't update itself, and an agent connected to it would keep a path that goes
 * away. The first such start asks once to move it to Applications; Electron moves it and starts it again from there.
 */
export function offersMove(options: {
  platform: NodeJS.Platform;
  packaged: boolean;
  testInstance: boolean;
  updateTest: boolean;
  inApplications: boolean;
  asked: boolean;
  hidden: boolean;
}): boolean {
  if (options.platform !== 'darwin' || !options.packaged || options.testInstance || options.updateTest) return false;
  // A start at login asks nothing: the next start with a window does.
  return !options.inApplications && !options.asked && !options.hidden;
}

/** Where this copy runs from, in the question's words. */
export function runsFrom(execPath: string): string {
  if (execPath.includes('/AppTranslocation/') || execPath.startsWith('/Volumes/')) return 'the disk image';
  if (/\/Downloads\//.test(execPath)) return 'your Downloads folder';
  return 'outside Applications';
}

/**
 * Asks once, before any window or the orchestrator starts. True when the move went ahead: the app is quitting and
 * opens again from Applications. A failed move says why and carries on from here.
 */
export async function offerMoveToApplications(settings: SettingsStore, hidden: boolean): Promise<boolean> {
  const ask = offersMove({
    platform: process.platform,
    packaged: app.isPackaged,
    testInstance: isTestInstance(),
    updateTest: build.updateTest,
    inApplications: process.platform === 'darwin' && app.isInApplicationsFolder(),
    asked: settings.get().moveAsked,
    hidden,
  });
  if (!ask) return false;
  const where = runsFrom(process.execPath);
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Move to Applications', 'Not now'],
    defaultId: 0,
    cancelId: 1,
    message: 'Move Halfdesk to Applications?',
    detail: `It’s running from ${where}. From Applications it can update itself, and agents you connect keep finding it. Halfdesk opens again once it’s moved.`,
  });
  try {
    settings.update({ moveAsked: true });
  } catch (error) {
    console.warn(`[main] Saving app settings failed: ${(error as Error).message}`);
  }
  if (response !== 0) return false;
  try {
    // An older Halfdesk already in Applications is replaced (it goes to the Bin); a running one comes to the front instead.
    return app.moveToApplicationsFolder({ conflictHandler: () => true });
  } catch (error) {
    await dialog.showMessageBox({
      type: 'warning',
      buttons: ['OK'],
      message: 'Halfdesk couldn’t move itself',
      detail: `${(error as Error).message}\n\nDrag Halfdesk from the disk image into Applications yourself, then open it from there.`,
    });
    return false;
  }
}
