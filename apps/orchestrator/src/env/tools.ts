import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { findOnPath, runCommand } from '@halfdesk/agents';
import { ToolId, type ToolCheck } from '@halfdesk/types';
import type { HandlerGroup } from '../handlers';
import type { LaunchTerminal } from '../terminal';

/** Shared tools that suites use: where they are, their versions, and how to install them. */

interface Found {
  path: string;
  version: string;
}

const NAMES: Record<ToolId, string> = { ffmpeg: 'FFmpeg', chrome: 'Google Chrome', python: 'Python', node: 'Node.js' };

const DOWNLOADS: Record<ToolId, string> = {
  ffmpeg: 'https://ffmpeg.org/download.html',
  chrome: 'https://www.google.com/chrome/',
  python: 'https://www.python.org/downloads/',
  node: 'https://nodejs.org/en/download',
};

/** Package names per manager (winget ids checked with `winget show --id <id> -e`). Null: no package. */
const PACKAGES: Record<ToolId, { winget: string; brew: string; apt: string | null }> = {
  ffmpeg: { winget: 'Gyan.FFmpeg', brew: 'ffmpeg', apt: 'ffmpeg' },
  chrome: { winget: 'Google.Chrome', brew: '--cask google-chrome', apt: null },
  python: { winget: 'Python.Python.3.14', brew: 'python', apt: 'python3' },
  node: { winget: 'OpenJS.NodeJS.LTS', brew: 'node', apt: 'nodejs npm' },
};

/** Homebrew's own program, where its installer puts it (Apple silicon, then Intel), else on PATH; null when it isn't here. */
export function findBrew(exists: (path: string) => boolean = existsSync, onPath: (name: string) => string[] = findOnPath): string | null {
  return ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find((path) => exists(path)) ?? onPath('brew')[0] ?? null;
}

/**
 * The command the Install button runs in a visible terminal. The user confirms any prompts there. macOS: Homebrew, by
 * its full path (a fresh install isn't always on the shell's PATH yet), only when it's there; otherwise the download
 * page, since `brew install` without Homebrew only fails.
 */
export function installPlan(id: ToolId, platform: NodeJS.Platform = process.platform, brew: () => string | null = findBrew): ToolCheck['install'] {
  const names = PACKAGES[id];
  const url = DOWNLOADS[id];
  if (platform === 'win32') return { manager: 'winget', command: `winget install --id ${names.winget} -e --source winget`, url };
  if (platform === 'darwin') {
    const program = brew();
    return program ? { manager: 'brew', command: `${program.includes(' ') ? `"${program}"` : program} install ${names.brew}`, url } : { manager: null, command: null, url };
  }
  if (platform === 'linux' && names.apt && findOnPath('apt').length > 0) {
    return { manager: 'apt', command: `sudo apt install ${names.apt}`, url };
  }
  return { manager: null, command: null, url };
}

const compareVersions = (a: string, b: string) => {
  const [left, right] = [a.split('.').map(Number), b.split('.').map(Number)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

async function versionOf(file: string, args: string[], pattern: RegExp): Promise<string | null> {
  try {
    const result = await runCommand(file, args, { timeoutMs: 10_000 });
    return result.timedOut ? null : (pattern.exec(`${result.stdout}\n${result.stderr}`)?.[1] ?? null);
  } catch {
    return null;
  }
}

/** Windows' Store aliases (such as the `python.exe` that opens the Store) aren't real programs. */
const isStoreAlias = (file: string) => file.toLowerCase().includes(`${sep}microsoft${sep}windowsapps${sep}`);

/** Without the developer tools, macOS's /usr/bin/python3 opens an install dialog instead of running. */
async function isPythonStub(file: string): Promise<boolean> {
  if (file !== '/usr/bin/python3') return false;
  const result = await runCommand('/usr/bin/xcode-select', ['-p']).catch(() => null);
  return result?.code !== 0;
}

/** The first program on PATH that answers with a version. */
async function firstOnPath(names: string[], args: string[], pattern: RegExp): Promise<Found | null> {
  for (const name of names) {
    for (const path of findOnPath(name).filter((file) => !isStoreAlias(file))) {
      if (await isPythonStub(path)) continue;
      const version = await versionOf(path, args, pattern);
      if (version) return { path, version };
    }
  }
  return null;
}

/** Chrome isn't on PATH on Windows, and running it opens a window, so read the version folder beside it. */
function chromeOnWindows(): Found | null {
  const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']];
  for (const root of roots) {
    if (!root) continue;
    const path = join(root, 'Google', 'Chrome', 'Application', 'chrome.exe');
    if (!existsSync(path)) continue;
    const versions = readdirSync(dirname(path)).filter((name) => /^\d+(\.\d+){3}$/.test(name));
    return { path, version: versions.sort(compareVersions).at(-1) ?? 'unknown' };
  }
  return null;
}

async function findChrome(): Promise<Found | null> {
  if (process.platform === 'win32') return chromeOnWindows();
  const version = /(\d+(?:\.\d+){3})/;
  if (process.platform === 'darwin') {
    const app = 'Google Chrome.app/Contents/MacOS/Google Chrome';
    for (const path of [join('/Applications', app), join(homedir(), 'Applications', app)]) {
      const found = existsSync(path) ? await versionOf(path, ['--version'], version) : null;
      if (found) return { path, version: found };
    }
    return null;
  }
  return firstOnPath(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'], ['--version'], version);
}

const DETECT: Record<ToolId, () => Promise<Found | null>> = {
  // Release builds say "8.0-full_build-…" or "n7.1"; git builds say "N-118000-g…".
  ffmpeg: () => firstOnPath(['ffmpeg'], ['-version'], /ffmpeg version n?(\d[\w.]*|\S+)/),
  chrome: findChrome,
  python: () => firstOnPath(process.platform === 'win32' ? ['python'] : ['python3', 'python'], ['--version'], /Python (\d+\.\d+\.\d+\S*)/),
  node: () => firstOnPath(['node'], ['--version'], /^v(\d+\.\d+\.\d+\S*)/m),
};

export async function checkTools(): Promise<ToolCheck[]> {
  return Promise.all(
    ToolId.options.map(async (id) => {
      const found = await DETECT[id]();
      return {
        id,
        name: NAMES[id],
        found: found !== null,
        version: found?.version ?? null,
        path: found?.path ?? null,
        install: installPlan(id),
      };
    }),
  );
}

export function createTools(launchTerminal: LaunchTerminal): HandlerGroup<'tools.check' | 'tools.install'> {
  return {
    'tools.check': () => checkTools(),
    'tools.install': async ({ id }) => {
      const { command, url } = installPlan(id);
      if (!command) return { started: false, command: '', error: `There's no package for ${NAMES[id]} here. Download it from ${url}` };
      return launchTerminal(command, `Install ${NAMES[id]}`);
    },
  };
}
