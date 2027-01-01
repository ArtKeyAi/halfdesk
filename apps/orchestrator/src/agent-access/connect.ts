import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { childEnv, runCommand } from '@halfdesk/agents';
import type { AgentClient, ConnectPreview } from '@halfdesk/types';
import { isMap, parseDocument, stringify } from 'yaml';

/**
 * "Connect an agent" (2026-12-10): adds Halfdesk's MCP server to Claude Desktop, Claude Code, Cursor or Hermes, after
 * the person has seen exactly what is written where. The entry runs the doorway that ships inside the app, with the
 * app's own binary as Node (`ELECTRON_RUN_AS_NODE`), so it needs no Node.js and always matches this app.
 *
 * A file is merged, never replaced: only the `halfdesk` entry changes, and the file as it was is kept beside it
 * (`<file>.halfdesk-backup`). A file that doesn't parse is left alone. Claude Code's config is changed through its
 * own `claude mcp add-json`, since Claude Code rewrites `~/.claude.json` while it runs.
 */

export const SERVER_NAME = 'halfdesk';

/** The MCP server entry: the app's binary running the doorway. */
export interface DoorwayEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface ConnectDeps {
  /** The app's binary (main's `app.getPath('exe')`, or the AppImage). */
  appExe: string | null;
  /** The doorway script, kept at a stable path in the data folder. */
  doorwayFile: string;
  dataDir: string;
  /** Where agents keep their config (a test instance points it at a sandbox). Null: nothing is written. */
  home: string | null;
  /** Claude Code's executable, when it's installed. */
  claudePath: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

/** The data folder Electron gives the installed app on this platform. */
export function defaultDataDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (platform === 'win32') return join(env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), 'Halfdesk');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Halfdesk');
  return join(env['XDG_CONFIG_HOME'] || join(home, '.config'), 'Halfdesk');
}

/** What the AppImage needs to start on a computer without FUSE, when the app itself was started that way (main sets it). */
export const unpackedEnv = (env: NodeJS.ProcessEnv): Record<string, string> => (env['APPIMAGE_EXTRACT_AND_RUN'] ? { APPIMAGE_EXTRACT_AND_RUN: '1' } : {});

const samePath = (a: string, b: string, platform: NodeJS.Platform) =>
  platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** The entry every agent gets. A data folder other than the default (a test instance) is passed along. */
export function doorwayEntry(deps: ConnectDeps): DoorwayEntry {
  const platform = deps.platform ?? process.platform;
  if (!deps.appExe) throw new Error("This build doesn't know where the Halfdesk app is, so it can't connect an agent.");
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', ...unpackedEnv(deps.env ?? process.env) };
  if (!samePath(deps.dataDir, defaultDataDir(platform, deps.env ?? process.env), platform)) env['HALFDESK_USER_DATA'] = deps.dataDir;
  return { command: deps.appExe, args: [deps.doorwayFile], env };
}

interface Plan {
  preview: ConnectPreview;
  write(): Promise<void>;
}

const NAMES: Record<AgentClient, string> = { 'claude-desktop': 'Claude Desktop', 'claude-code': 'Claude Code', cursor: 'Cursor', hermes: 'Hermes' };
export const clientName = (client: AgentClient) => NAMES[client];

function appData(deps: ConnectDeps, home: string): string {
  const env = deps.env ?? process.env;
  // A sandboxed home (a test instance) has its own AppData.
  return home === homedir() && env['APPDATA'] ? env['APPDATA'] : join(home, 'AppData', 'Roaming');
}

function claudeDesktopFile(deps: ConnectDeps, home: string): string {
  const platform = deps.platform ?? process.platform;
  if (platform === 'win32') return join(appData(deps, home), 'Claude', 'claude_desktop_config.json');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  return join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

/** Hermes's `config.yaml`: in `HERMES_HOME`, else `~/.hermes`, or `%LOCALAPPDATA%\hermes` on Windows. */
function hermesFile(deps: ConnectDeps, home: string): string {
  const env = deps.env ?? process.env;
  const real = home === homedir();
  const own = real ? env['HERMES_HOME'] : undefined;
  if (own) return join(own, 'config.yaml');
  if ((deps.platform ?? process.platform) === 'win32') return join(real && env['LOCALAPPDATA'] ? env['LOCALAPPDATA'] : join(home, 'AppData', 'Local'), 'hermes', 'config.yaml');
  return join(home, '.hermes', 'config.yaml');
}

/** Writes beside, then renames, after keeping the file as it was. */
function writeKeeping(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) copyFileSync(file, `${file}.halfdesk-backup`);
  const temp = `${file}.halfdesk-tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

function readJsonConfig(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, 'utf8');
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${file} isn't valid JSON, so Halfdesk left it alone. Fix it (or move it away), then connect again.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} isn't a JSON object, so Halfdesk left it alone.`);
  return parsed as Record<string, unknown>;
}

/** Claude Desktop and Cursor: `mcpServers.halfdesk` in a JSON file. */
function jsonPlan(client: AgentClient, file: string, found: boolean, entry: DoorwayEntry, after: string): Plan {
  const config = readJsonConfig(file);
  const servers = (config['mcpServers'] && typeof config['mcpServers'] === 'object' ? config['mcpServers'] : {}) as Record<string, unknown>;
  return {
    preview: {
      client,
      kind: 'file',
      target: file,
      text: JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2),
      replaces: SERVER_NAME in servers,
      found,
      after,
    },
    async write() {
      // Read again: the file may have changed while the person looked at the preview.
      const now = readJsonConfig(file);
      const current = (now['mcpServers'] && typeof now['mcpServers'] === 'object' ? now['mcpServers'] : {}) as Record<string, unknown>;
      writeKeeping(file, `${JSON.stringify({ ...now, mcpServers: { ...current, [SERVER_NAME]: entry } }, null, 2)}\n`);
    },
  };
}

/**
 * Hermes: `mcp_servers.halfdesk` in `~/.hermes/config.yaml`, with its comments and order kept. The entry carries
 * `trust: untrusted`, as Hermes's catalog entry and halfdesk-mcp's README do, so Hermes keeps its own approval checks
 * (asked for in Hermes's review, NousResearch/hermes-agent#169272).
 */
function yamlPlan(file: string, found: boolean, doorway: DoorwayEntry): Plan {
  const entry = { ...doorway, trust: 'untrusted' };
  const read = () => {
    const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const doc = parseDocument(raw);
    if (doc.errors.length > 0) throw new Error(`${file} isn't valid YAML, so Halfdesk left it alone. Fix it, then connect again.`);
    if (raw.trim() && !isMap(doc.contents)) throw new Error(`${file} isn't a YAML mapping, so Halfdesk left it alone.`);
    return doc;
  };
  const servers = read().get('mcp_servers');
  return {
    preview: {
      client: 'hermes',
      kind: 'file',
      target: file,
      text: yamlText(entry),
      replaces: isMap(servers) && servers.has(SERVER_NAME),
      found,
      after: 'Hermes loads it in its next session, or now with /reload mcp.',
    },
    async write() {
      const now = read();
      now.setIn(['mcp_servers', SERVER_NAME], now.createNode(entry));
      writeKeeping(file, String(now));
    },
  };
}

function yamlText(entry: DoorwayEntry & { trust: string }): string {
  return stringify({ mcp_servers: { [SERVER_NAME]: entry } });
}

/**
 * Claude Code: `claude mcp add-json halfdesk '<json>' --scope user`, after removing an older entry of that name. A
 * sandboxed home (a test instance) gets its own `CLAUDE_CONFIG_DIR`, so the real `~/.claude.json` is never touched.
 */
function claudeCodePlan(deps: ConnectDeps, home: string, entry: DoorwayEntry): Plan {
  const json = JSON.stringify({ type: 'stdio', ...entry });
  const claude = deps.claudePath;
  const sandboxed = home !== homedir();
  const configDir = sandboxed ? join(home, '.claude') : (deps.env ?? process.env)['CLAUDE_CONFIG_DIR'];
  const env = childEnv({ set: sandboxed ? { CLAUDE_CONFIG_DIR: configDir!, HOME: home, USERPROFILE: home } : {}, allow: ['CLAUDE_CONFIG_DIR'] });
  let replaces = false;
  // Only the `halfdesk` entry's presence is read, on the person's click.
  try {
    const config = readJsonConfig(configDir ? join(configDir, '.claude.json') : join(home, '.claude.json'));
    const servers = config['mcpServers'];
    replaces = !!servers && typeof servers === 'object' && SERVER_NAME in servers;
  } catch {
    replaces = false;
  }
  return {
    preview: {
      client: 'claude-code',
      kind: 'command',
      target: claude ?? 'claude',
      text: `claude mcp add-json ${SERVER_NAME} '${json}' --scope user`,
      replaces,
      found: claude !== null,
      after: 'Start a new Claude Code session to load it (/mcp lists it).',
    },
    async write() {
      if (!claude) throw new Error("Claude Code isn't installed here, so there's nothing to connect.");
      if (replaces) await runCommand(claude, ['mcp', 'remove', SERVER_NAME, '--scope', 'user'], { timeoutMs: 30_000, env });
      const added = await runCommand(claude, ['mcp', 'add-json', SERVER_NAME, json, '--scope', 'user'], { timeoutMs: 30_000, env });
      if (added.code !== 0) throw new Error(`Claude Code said: ${(added.stderr || added.stdout).trim() || `exit ${added.code}`}`);
    },
  };
}

/** What connecting this agent would write, and how to write it. */
export function connectPlan(client: AgentClient, deps: ConnectDeps): Plan {
  const home = deps.home;
  if (!home) throw new Error('A test instance has no agent home (HALFDESK_AGENT_HOME), so Halfdesk writes no agent config.');
  const entry = doorwayEntry(deps);
  switch (client) {
    case 'claude-desktop': {
      const file = claudeDesktopFile(deps, home);
      return jsonPlan(client, file, existsSync(dirname(file)), entry, 'Quit Claude Desktop completely (from the tray or menu bar) and open it again to load it.');
    }
    case 'cursor': {
      const file = join(home, '.cursor', 'mcp.json');
      return jsonPlan(client, file, existsSync(dirname(file)), entry, 'Cursor loads it on its own; check Settings → MCP that halfdesk is on.');
    }
    case 'hermes': {
      const file = hermesFile(deps, home);
      return yamlPlan(file, existsSync(dirname(file)), entry);
    }
    case 'claude-code':
      return claudeCodePlan(deps, home, entry);
  }
}
