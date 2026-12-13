import { readdirSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { posix, win32 } from 'node:path';
import { runCommand } from './process';

/**
 * An app started from a Linux menu, an AppImage or the macOS Dock inherits a short PATH without what the user's shell
 * profile adds (nvm, npm's global folder, ~/.local/bin, Homebrew). Agents installed there aren't found, and npm-installed
 * ones (`#!/usr/bin/env node`) can't start. So on macOS and Linux the orchestrator reads the login shell's PATH once, as
 * VS Code does, and adds the folders agents and Node are usually installed in.
 */

const MARKER = '__HALFDESK_ENV__';

/** PATH as the user's login shell sets it, or null when the shell doesn't say within the timeout. */
export async function loginShellPath(timeoutMs = 3_000): Promise<string | null> {
  const shell = process.env['SHELL'] || userShell() || '/bin/sh';
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
  try {
    // `env` rather than `echo $PATH`: fish prints PATH as a list. The markers skip whatever the profile prints.
    const result = await runCommand(shell, ['-ilc', `printf '%s' ${MARKER}; command env; printf '%s' ${MARKER}; exit`], {
      env: { ...env, DISABLE_AUTO_UPDATE: 'true' },
      timeoutMs,
    });
    return result.timedOut ? null : pathFromEnvOutput(result.stdout);
  } catch {
    return null;
  }
}

/** The PATH line of `env` output between the markers. */
export function pathFromEnvOutput(stdout: string): string | null {
  const start = stdout.indexOf(MARKER);
  const end = stdout.lastIndexOf(MARKER);
  if (start < 0 || end <= start) return null;
  const line = stdout
    .slice(start + MARKER.length, end)
    .split('\n')
    .find((each) => each.startsWith('PATH='));
  return line ? line.slice('PATH='.length).trim() || null : null;
}

/**
 * Folders agents and Node are often installed in, newest nvm Node first: the official installers' (`~/.local/bin`,
 * Claude Code's old `~/.claude/local`), npm's global folders and Homebrew's. Not checked for existence.
 */
export function wellKnownDirs(home: string, list: (dir: string) => string[] = listDir, env: NodeJS.ProcessEnv = process.env): string[] {
  const nvm = posix.join(home, '.nvm', 'versions', 'node');
  const versions = list(nvm)
    .filter((name) => /^v\d+(\.\d+)*$/.test(name))
    .sort((a, b) => compareVersions(b, a))
    .map((name) => posix.join(nvm, name, 'bin'));
  const npmPrefix = env['NPM_CONFIG_PREFIX'] || env['npm_config_prefix'];
  return [
    posix.join(home, '.local', 'bin'),
    posix.join(home, '.claude', 'local'),
    ...(npmPrefix ? [posix.join(npmPrefix, 'bin')] : []),
    posix.join(home, '.npm-global', 'bin'),
    ...versions,
    posix.join(home, '.volta', 'bin'),
    posix.join(home, '.bun', 'bin'),
    posix.join(home, '.opencode', 'bin'),
    posix.join(home, '.local', 'share', 'pnpm'),
    posix.join(home, 'Library', 'pnpm'),
    '/opt/homebrew/bin',
    '/home/linuxbrew/.linuxbrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/snap/bin',
  ];
}

/**
 * Windows: the folders the official installers and npm put agents in (Claude Code's `.local\\bin`, Codex's and
 * Antigravity's own, npm's global). An installer adds its folder to the user's PATH, which an app already running
 * doesn't see until it starts again. Not checked for existence.
 */
export function windowsAgentDirs(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const local = env['LOCALAPPDATA'] || win32.join(home, 'AppData', 'Local');
  const roaming = env['APPDATA'] || win32.join(home, 'AppData', 'Roaming');
  return [
    win32.join(home, '.local', 'bin'),
    win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
    win32.join(local, 'agy', 'bin'),
    win32.join(roaming, 'npm'),
  ];
}

/** PATH lists joined in order (the first spelling of a folder wins), empty entries and trailing slashes dropped. */
export function mergePath(lists: Array<string | null | undefined>, delimiter = ':'): string {
  const seen = new Set<string>();
  for (const list of lists) {
    for (const raw of (list ?? '').split(delimiter)) {
      const dir = raw.trim().replace(/(.)\/+$/, '$1');
      if (dir) seen.add(dir);
    }
  }
  return [...seen].join(delimiter);
}

/**
 * Sets this process's PATH to the login shell's, then what it had, then the well-known folders that exist. Children
 * inherit it through `childEnv`. Does nothing on Windows, where apps get the user's PATH. Never throws.
 */
export async function fixPath(): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const login = await loginShellPath();
    const known = wellKnownDirs(homedir()).filter(isDir);
    process.env['PATH'] = mergePath([login, process.env['PATH'], known.join(':')]);
    console.log(`[orchestrator] PATH ${login ? 'from the login shell' : 'without the login shell (it gave none)'}, ${process.env['PATH'].split(':').length} folders.`);
  } catch (error) {
    console.error('[orchestrator] Could not set PATH:', error);
  }
}

/**
 * After an install: adds the folders agents are installed in that exist now and aren't on PATH yet, after what PATH
 * has, so an agent installed a moment ago is found and starts. Cheap (no shell), so a check can run it every time.
 */
export function addAgentDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists = isDir, home = homedir()): void {
  const separator = platform === 'win32' ? ';' : ':';
  const dirs = (platform === 'win32' ? windowsAgentDirs(home, env) : wellKnownDirs(home, listDir, env)).filter(exists);
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  env[key] = mergePath([env[key], dirs.join(separator)], separator);
}

function compareVersions(a: string, b: string): number {
  const left = a.slice(1).split('.').map(Number);
  const right = b.slice(1).split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function userShell(): string | null {
  try {
    return userInfo().shell;
  } catch {
    return null;
  }
}
