import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { SuiteId } from '@halfdesk/types';
import { app, shell } from 'electron';
import { iconSource, renderSuiteIcon, type SuiteIconFiles, type SuiteIconSource } from './icon-render';
import { isTestInstance, suiteAppUserModelId } from './identity';
import { desktopCommand, desktopExecArg, launchTarget } from './login';
import {
  displayName,
  freeName,
  macInfoPlist,
  macLauncherScript,
  parseRegistry,
  planSync,
  shortcutBaseName,
  suiteDesktopEntry,
  suiteDesktopId,
  type ShortcutRegistry,
} from './shortcut-files';
import { suiteArg } from './suite-launch';

/**
 * M6e: a suite's shortcuts and icons. A shortcut starts Halfdesk with `--suite=<id>`. `shortcuts.json` in the app data
 * records every file Halfdesk wrote, by suite, and only those are ever rewritten or removed: a file of the same name
 * that Halfdesk didn't make is left alone, and a shortcut the user deleted stays deleted.
 */

export type Place = 'desktop' | 'menu';

/** Where the shortcuts went, as absolute paths. A system with no Desktop shortcut (macOS) gives null for it. */
export interface ShortcutResult {
  desktop: string | null;
  menu: string | null;
  /** Every one of them was there before. */
  already: boolean;
}

const REGISTRY_FILE = 'shortcuts.json';

/** The app's start command for a suite: the installed executable (or AppImage), or Electron with the app in development. */
export function launchCommand(suiteId: SuiteId): { target: string; args: string[] } {
  return { target: launchTarget(), args: [...(app.isPackaged ? [] : [app.getAppPath()]), suiteArg(suiteId)] };
}

const winQuote = (arg: string) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);

/** The launch as one Windows command line, for a window's relaunch command. */
export function windowsCommandLine(suiteId: SuiteId): string {
  const { target, args } = launchCommand(suiteId);
  return [`"${target}"`, ...args.map(winQuote)].join(' ');
}

/**
 * The two folders. A done-check instance writes under its own data folder, never the real Desktop or Start menu.
 * macOS has no Desktop shortcut: `~/Applications` is where Launchpad and Spotlight look.
 */
function folders(): Record<Place, string | null> {
  if (isTestInstance()) {
    const root = join(app.getPath('userData'), 'test-shortcuts');
    return { desktop: join(root, 'Desktop'), menu: join(root, 'Start Menu') };
  }
  if (process.platform === 'win32') {
    return { desktop: app.getPath('desktop'), menu: join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs') };
  }
  if (process.platform === 'darwin') return { desktop: null, menu: join(homedir(), 'Applications') };
  const data = process.env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share');
  return { desktop: app.getPath('desktop'), menu: join(data, 'applications') };
}

export function createShortcuts(options: { dataDir: string }) {
  const { dataDir } = options;
  const iconsDir = join(dataDir, 'suite-icons');
  const registryPath = join(dataDir, REGISTRY_FILE);
  /** Icons drawn in this run, so a window and its shortcuts don't draw the same icon twice. */
  const drawn = new Map<SuiteId, SuiteIconFiles>();
  /** One change at a time: `suites.changed` can arrive while a shortcut is being written. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  function readRegistry(): ShortcutRegistry {
    try {
      return parseRegistry(JSON.parse(readFileSync(registryPath, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[main] ${REGISTRY_FILE} is unreadable; starting empty.`);
      return {};
    }
  }

  function writeRegistry(registry: ShortcutRegistry): void {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(`${registryPath}.tmp`, `${JSON.stringify(registry, null, 2)}\n`);
    renameSync(`${registryPath}.tmp`, registryPath);
  }

  /** The suite's icon files, drawn again only when what they're drawn from changed. */
  async function icon(suite: SuiteIconSource): Promise<SuiteIconFiles> {
    const known = drawn.get(suite.id);
    if (known && known.source === iconSource(suite) && existsSync(known.ico) && existsSync(known.png)) return known;
    const files = await renderSuiteIcon(suite, iconsDir);
    drawn.set(suite.id, files);
    return files;
  }

  /** Writes one shortcut in `dir`, under a name no stranger's file has. Returns its path. */
  async function writeOne(suite: SuiteIconSource, dir: string, icons: SuiteIconFiles, owned: ReadonlySet<string>): Promise<string> {
    await mkdir(dir, { recursive: true });
    const taken = (path: string) => existsSync(path) && !owned.has(path);
    const name = (extension: string) => freeName(shortcutBaseName(suite.name, suite.id), suite.id, (candidate) => taken(join(dir, `${candidate}${extension}`)));

    if (process.platform === 'win32') {
      const path = join(dir, `${name('.lnk')}.lnk`);
      const { target, args } = launchCommand(suite.id);
      const written = shell.writeShortcutLink(path, existsSync(path) ? 'replace' : 'create', {
        target,
        args: args.map(winQuote).join(' '),
        description: `Opens ${displayName(suite.name)} in Halfdesk`,
        icon: icons.ico,
        iconIndex: 0,
        appUserModelId: suiteAppUserModelId(suite.id),
      });
      if (!written) throw new Error(`Windows didn't write ${path}.`);
      return path;
    }

    if (process.platform === 'darwin') {
      const bundle = join(dir, `${name('.app')}.app`);
      const contents = join(bundle, 'Contents');
      await mkdir(join(contents, 'MacOS'), { recursive: true });
      await mkdir(join(contents, 'Resources'), { recursive: true });
      // The running app's bundle: …/Halfdesk.app/Contents/MacOS/Halfdesk.
      const appBundle = resolve(process.execPath, '..', '..', '..');
      await writeFile(join(contents, 'Info.plist'), macInfoPlist({ name: suite.name, bundleId: suiteAppUserModelId(suite.id) }));
      await writeFile(join(contents, 'MacOS', 'launcher'), macLauncherScript(appBundle, suite.id));
      await chmod(join(contents, 'MacOS', 'launcher'), 0o755);
      await copyFile(icons.icns, join(contents, 'Resources', 'icon.icns'));
      return bundle;
    }

    // Linux: named by the suite's id, so a rename rewrites the entry in place. Executable, or desktops won't launch it.
    const path = join(dir, `${suiteDesktopId(suite.id)}.desktop`);
    const { target, args } = launchCommand(suite.id);
    const exec = [desktopCommand(target), ...args.slice(0, -1).map(desktopExecArg)].join(' ');
    await writeFile(path, suiteDesktopEntry({ suiteId: suite.id, name: suite.name, exec, icon: icons.png }));
    await chmod(path, 0o755);
    await markTrusted(path);
    return path;
  }

  /**
   * Writes the suite's shortcuts in `places`, then removes the ones it replaced. The record keeps only what exists now,
   * so a place left out (deleted by the user) is gone from it.
   */
  async function write(suite: SuiteIconSource, places: readonly Place[]): Promise<ShortcutResult> {
    const registry = readRegistry();
    const before = registry[suite.id]?.files ?? [];
    const owned = new Set(before);
    const present = new Set(before.filter((file) => existsSync(file)));
    const icons = await icon(suite);
    const where = folders();
    const result: ShortcutResult = { desktop: null, menu: null, already: false };
    for (const place of places) {
      const dir = where[place];
      if (dir) result[place] = await writeOne(suite, dir, icons, owned);
    }
    const files = [result.desktop, result.menu].filter((file): file is string => file !== null);
    registry[suite.id] = { name: suite.name, files, icon: icons.source };
    writeRegistry(registry);
    for (const old of before) if (!files.includes(old)) await rm(old, { recursive: true, force: true });
    return { ...result, already: files.length > 0 && files.every((file) => present.has(file)) };
  }

  /** The places that still hold one of the suite's shortcuts. */
  function placesLeft(files: readonly string[]): Place[] {
    const where = folders();
    return (['desktop', 'menu'] as const).filter((place) => {
      const dir = where[place];
      return dir !== null && files.some((file) => existsSync(file) && dirname(file) === dir);
    });
  }

  async function remove(suiteId: SuiteId): Promise<void> {
    const registry = readRegistry();
    for (const file of registry[suiteId]?.files ?? []) await rm(file, { recursive: true, force: true });
    delete registry[suiteId];
    writeRegistry(registry);
    drawn.delete(suiteId);
    await Promise.all(['png', 'ico', 'icns'].map((type) => rm(join(iconsDir, `${suiteId}.${type}`), { force: true })));
  }

  /**
   * What a suite with shortcuts last looked like, read at once with no orchestrator: its window then has its name and
   * icon before it first shows (a shortcut's cold start). Null for a suite with none, or whose icon files are gone.
   */
  function known(suiteId: SuiteId): { name: string; icon: SuiteIconFiles } | null {
    const record = readRegistry()[suiteId];
    const files = { png: join(iconsDir, `${suiteId}.png`), ico: join(iconsDir, `${suiteId}.ico`), icns: join(iconsDir, `${suiteId}.icns`) };
    if (!record || !existsSync(files.ico) || !existsSync(files.png)) return null;
    return { name: record.name, icon: { ...files, source: record.icon } };
  }

  /**
   * Linux: the id a suite's window takes (`suiteDesktopId`) while its app-menu entry exists, so docks show it as its own
   * app with its name and icon. Without one, its window stays with Halfdesk's rather than show a generic icon.
   */
  function linuxAppId(suiteId: SuiteId): string | null {
    const menu = folders().menu;
    const id = suiteDesktopId(suiteId);
    return process.platform === 'linux' && menu !== null && existsSync(join(menu, `${id}.desktop`)) ? id : null;
  }

  return {
    known,
    linuxAppId,
    icon: (suite: SuiteIconSource) => serial(() => icon(suite)),
    /** Every shortcut file Halfdesk wrote, whether or not it's still there. */
    files: (): string[] => Object.values(readRegistry()).flatMap((record) => record.files),
    /** "Create desktop shortcut": both places, again, even where the user deleted one before. */
    create: (suite: SuiteIconSource) => serial(() => write(suite, ['desktop', 'menu'])),
    /**
     * Follows `suites.changed`: a renamed suite or a new icon rewrites the shortcuts that still exist; a suite that's
     * gone loses its shortcuts and icons once `isGone` confirms it, so a passing empty list never deletes anything.
     */
    sync: (suites: readonly SuiteIconSource[], isGone: (suiteId: SuiteId) => Promise<boolean>) =>
      serial(async () => {
        const registry = readRegistry();
        const plan = planSync(registry, suites, iconSource);
        for (const suiteId of plan.gone) if (await isGone(suiteId)) await remove(suiteId);
        for (const suiteId of plan.refresh) {
          const suite = suites.find((item) => item.id === suiteId)!;
          const places = placesLeft(registry[suiteId]!.files);
          if (places.length > 0) {
            await write(suite, places);
            continue;
          }
          // Every shortcut was deleted by hand: forget the suite, so nothing brings them back.
          const current = readRegistry();
          delete current[suiteId];
          writeRegistry(current);
        }
      }),
  };
}

/**
 * Linux: GNOME's desktop asks "Allow Launching?" before it opens a desktop entry it doesn't trust. The user asked for
 * this one, so it's marked trusted, as Allow Launching would. Desktops without GIO's metadata store skip it.
 */
function markTrusted(path: string): Promise<void> {
  return new Promise((resolve) => execFile('gio', ['set', path, 'metadata::trusted', 'true'], { timeout: 2_000 }, () => resolve()));
}

export type Shortcuts = ReturnType<typeof createShortcuts>;
