import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron';

export const DOCS_URL = 'https://halfdesk.io/docs';
export const REPORT_BUG_URL = 'https://github.com/ArtKeyAi/halfdesk/issues/new';

/**
 * Replaces Electron's default menu, which reloads the page (Ctrl+R) and opens Developer Tools (Ctrl+Shift+I) in every
 * build: a reload throws away whatever is on screen. A packaged build has neither; a development run keeps both, in
 * View. macOS keeps its standard menus: the app menu (About, Settings…, Hide, Quit), Edit (copy and paste need it there), Window
 * and Help (the docs, the keyboard shortcuts, a bug report, About). Windows and Linux have no menu at all: the window
 * shows no menu bar, Chromium handles the edit shortcuts itself there, and Settings → Help has the same links.
 * Ctrl+Q quits from every window (`windows.ts`).
 */
export function setAppMenu({ showShortcuts, showSettings }: { showShortcuts: () => void; showSettings: () => void }): void {
  const develop: MenuItemConstructorOptions[] = app.isPackaged ? [] : [{ role: 'viewMenu' }];
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(develop.length ? Menu.buildFromTemplate(develop) : null);
    return;
  }
  // About shows the build's commit next to the version, so two builds of one version can be told apart.
  app.setAboutPanelOptions({ applicationName: 'Halfdesk', applicationVersion: app.getVersion(), ...(__HALFDESK_COMMIT__ ? { version: __HALFDESK_COMMIT__ } : {}) });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        // The standard app menu, with Settings… (⌘,) where Mac apps keep it. The window answers ⌘, itself.
        label: app.name,
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { label: 'Settings…', accelerator: 'CmdOrCtrl+,', registerAccelerator: false, click: showSettings },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      ...develop,
      { role: 'windowMenu', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'close' }, { role: 'front' }] },
      {
        role: 'help',
        submenu: [
          { label: 'Halfdesk Docs', click: () => void shell.openExternal(DOCS_URL) },
          // The window answers ⌘/ itself (in a suite's own window too), so the menu only names the key.
          { label: 'Keyboard Shortcuts', accelerator: 'CmdOrCtrl+/', registerAccelerator: false, click: showShortcuts },
          { type: 'separator' },
          { label: 'Report a Bug…', click: () => void shell.openExternal(REPORT_BUG_URL) },
          { type: 'separator' },
          { label: 'About Halfdesk', click: () => app.showAboutPanel() },
        ],
      },
    ]),
  );
}
