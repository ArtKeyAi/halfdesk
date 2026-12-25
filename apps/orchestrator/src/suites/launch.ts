import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { McpLaunch } from '@halfdesk/agents';
import { binPath } from '@halfdesk/host';
import { agentControlled, HOOKS_FILE } from '@halfdesk/suite';
import type { McpServer, SuiteDeclares, SuiteMcpServer } from '@halfdesk/types';
import { BRIDGE_NAME } from '../bridge';
import { resolveServer, transportKeys } from '../env/mcp-test';
import { readKey, type Keychain } from '../keychain';
import { boundKey, linkedServer, type SetupFile } from './setup';

/**
 * What every session a suite starts gets (M4 "What a step gets at run time"): its declared keys as environment
 * variables, its MCP servers, and its `bin/` first on PATH. Built at each launch, so key values are read from the
 * keychain then and live only in the agent's environment: never on a run record, in a file or in a log.
 */
export interface SuiteLaunch {
  env: Record<string, string>;
  /**
   * The MCP servers this session's holder may reach, resolved with their keys. M6d: they're for the orchestrator's
   * proxy (`openProxy`) only, which holds the real connections: an agent gets the proxy's endpoints, never these.
   */
  mcpServers: McpLaunch[];
  /** The suite's hooks for `SessionOptions.hooks` (Claude format, the root filled in), or null when it has none. */
  hooks: Record<string, unknown> | null;
}

/** Claude plugins name their own folder this way in `.mcp.json`. */
export const PLUGIN_ROOT = 'CLAUDE_PLUGIN_ROOT';

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * The suite's MCP servers with every `${NAME}` resolved: `${CLAUDE_PLUGIN_ROOT}` to the suite's folder, any
 * other name to the value of the declared key it names. A server that names an undeclared key or a key with no value
 * (or the app's own server name) is left out, and why is returned. Problems name keys, never values.
 */
export function resolveMcpServers(
  servers: SuiteMcpServer[],
  { folder, declared, values }: { folder: string; declared: string[]; values: Record<string, string> },
): { servers: McpLaunch[]; problems: string[] } {
  const resolved: McpLaunch[] = [];
  const problems: string[] = [];
  for (const server of servers) {
    // The app's tools reach agents as this server, and their permission prompts are answered by the app.
    if (server.name.toLowerCase() === BRIDGE_NAME) {
      problems.push(`The MCP server "${server.name}" can't run: that name is reserved for the app's own tools.`);
      continue;
    }
    const wrong = new Set<string>();
    // Keys only go in env and headers, which the adapters pass by reference. A command line or a URL is shown in the
    // process list, or written into an agent's config file.
    const fill = (text: string, keysAllowed: boolean) =>
      text.replace(REFERENCE, (match, name: string) => {
        if (name === PLUGIN_ROOT) return folder;
        if (!keysAllowed) {
          wrong.add(`puts \${${name}} in its command or URL, where other programs can read it; use env or headers instead`);
          return match;
        }
        const value = Object.hasOwn(values, name) ? values[name] : undefined;
        if (value !== undefined) return value;
        wrong.add(declared.includes(name) ? `needs the key ${name}, which isn't set up` : `uses \${${name}}, which the suite doesn't declare under keys`);
        return match;
      });
    const fillAll = (record: Record<string, string>) => Object.fromEntries(Object.entries(record).map(([name, value]) => [name, fill(value, true)]));
    const launch: McpLaunch =
      server.type === 'stdio'
        ? { name: server.name, type: 'stdio', command: fill(server.command, false), args: server.args.map((arg) => fill(arg, false)), env: fillAll(server.env) }
        : { name: server.name, type: 'http', url: fill(server.url, false), headers: fillAll(server.headers) };
    if (wrong.size > 0) problems.push(`The MCP server "${server.name}" ${[...wrong].join(' and ')}.`);
    else resolved.push(launch);
  }
  return { servers: resolved, problems };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The `hooks` object of `hooks/hooks.json` as agents take it: event → matcher groups → command hooks, every field kept
 * (`timeout`, `async`…). Only command hooks stay, as the review lists them. `${CLAUDE_PLUGIN_ROOT}` becomes the folder
 * with forward slashes: Claude Code refuses the variable in hooks that don't come from an installed plugin.
 */
export function sessionHooks(file: unknown, folder: string): Record<string, unknown> | null {
  const root = folder.replaceAll('\\', '/');
  const fill = (value: unknown) => (typeof value === 'string' ? value.replaceAll(`\${${PLUGIN_ROOT}}`, root) : value);
  const hooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(isRecord(file) && isRecord(file['hooks']) ? file['hooks'] : {})) {
    const kept = (Array.isArray(groups) ? groups : []).flatMap((group: unknown) => {
      if (!isRecord(group) || !Array.isArray(group['hooks'])) return [];
      const handlers = group['hooks'].flatMap((handler: unknown) =>
        isRecord(handler) && handler['type'] === 'command' && typeof handler['command'] === 'string'
          ? [{ ...handler, command: fill(handler['command']), ...('commandWindows' in handler ? { commandWindows: fill(handler['commandWindows']) } : {}) }]
          : [],
      );
      return handlers.length > 0 ? [{ ...group, hooks: handlers }] : [];
    });
    if (kept.length > 0) hooks[event] = kept;
  }
  return Object.keys(hooks).length > 0 ? hooks : null;
}

/** What a session must not get (M5b D8): reserved keys left out of its environment, reserved MCP servers left out. */
export interface Withhold {
  keys: readonly string[];
  servers: readonly string[];
}

/** Every key and server the suite's `agents:` and `actions:` reserve now: what a caller that names no holder never gets. */
export function reservedIn(declares: SuiteDeclares): Withhold {
  const keys = new Set<string>();
  const servers = new Set<string>();
  for (const policy of declares.agentPolicies ?? []) {
    for (const key of policy.keys) keys.add(key);
    for (const server of policy.mcp) servers.add(server);
  }
  for (const action of declares.actions ?? []) for (const key of action.keys) keys.add(key);
  return { keys: [...keys], servers: [...servers] };
}

/** The `${NAME}` references in a server's env or headers (the only places keys may go). */
export function bundledKeys(server: SuiteMcpServer): string[] {
  const values = server.type === 'stdio' ? Object.values(server.env) : Object.values(server.headers);
  return values.flatMap((value) => [...value.matchAll(REFERENCE)].map((match) => match[1]!));
}

/**
 * The declared keys an MCP server of the suite reads (M6d): named in a server's command, args, env, URL or headers, or
 * bound to a stored key that a shared server linked to one of its needs reads. The proxy holds them; agents don't.
 */
export function proxiedKeys(declares: SuiteDeclares, setup: SetupFile, sharedServers: McpServer[] = []): Set<string> {
  const keys = new Set<string>();
  for (const server of declares.mcpServers) {
    const texts = server.type === 'stdio' ? [server.command, ...server.args, ...Object.values(server.env)] : [server.url, ...Object.values(server.headers)];
    for (const text of texts) for (const match of text.matchAll(REFERENCE)) keys.add(match[1]!);
  }
  const stored = new Set<string>();
  for (const need of declares.requirements.mcp ?? []) {
    const linkedId = linkedServer(setup, need.name);
    const server = sharedServers.find((candidate) => candidate.id === linkedId);
    if (server) for (const key of transportKeys(server.transport)) stored.add(key);
  }
  for (const key of declares.keys) {
    const bound = boundKey(setup, key.name);
    if (bound && stored.has(bound)) keys.add(key.name);
  }
  return keys;
}

/**
 * The MCP needs (`requirements.mcp`) linked to shared servers, each resolved (key slots from the keychain, an OAuth
 * server's bearer) and named after the need, so `mcp__<need>__<tool>` resolves. A need met by a bundled server, a
 * withheld one and one the user set to "Run without it" aren't passed. Problems name needs and keys, never values.
 */
async function linkedNeeds(
  declares: SuiteDeclares,
  setup: SetupFile,
  options: { keychain: Keychain; servers: McpServer[]; authHeader?: (serverId: string) => Promise<string | null>; withheld: Set<string>; skipped: Set<string> },
): Promise<{ servers: McpLaunch[]; problems: string[] }> {
  const servers: McpLaunch[] = [];
  const problems: string[] = [];
  for (const need of declares.requirements.mcp ?? []) {
    const { name, required } = need;
    if (declares.mcpServers.some((server) => server.name === name) || options.withheld.has(name) || options.skipped.has(`mcp:${name}`)) continue;
    const linkedId = linkedServer(setup, name);
    const server = linkedId ? options.servers.find((candidate) => candidate.id === linkedId) : undefined;
    if (!server) {
      if (required) problems.push(linkedId ? `The MCP server ${name} is linked to a server that was removed.` : `The MCP server ${name} isn't connected.`);
      continue;
    }
    let launch: McpLaunch;
    try {
      launch = { ...(await resolveServer(server, options.keychain)), name };
    } catch (error) {
      if (required) problems.push(`The MCP server ${name} can't start: ${(error as Error).message}`);
      continue;
    }
    if (server.auth === 'oauth' && launch.type === 'http') {
      const bearer = options.authHeader ? await options.authHeader(server.id).catch(() => null) : null;
      if (!bearer) {
        if (required) problems.push(`Sign in to the MCP server ${name} first.`);
        continue;
      }
      const headers = Object.fromEntries(Object.entries(launch.headers).filter(([header]) => header.toLowerCase() !== 'authorization'));
      launch = { ...launch, headers: { ...headers, Authorization: bearer } };
    }
    servers.push(launch);
  }
  return { servers, problems };
}

/**
 * Builds a session's launch for a suite: each declared key bound to a stored key, under its declared name (no other
 * key), the MCP servers (its own, and the shared servers its needs are linked to), the hooks and PATH. `problems` lists
 * what's missing: a step fails on any; a chat runs without it. Keys and servers the user set to "Run without it" aren't
 * passed. Only steps, coordinators and the suite's chat use it: import sessions never get a suite's hooks.
 *
 * `withhold` (M5b) says which reserved keys and servers this session's holder may not have. A withheld key isn't read
 * at all unless a server the session keeps needs it (the owner's own server, for example), and it never reaches the
 * agent's environment. **Without `withhold`, every reservation in `declares` is withheld**, so a caller that names
 * no holder (the chat) is safe by default.
 */
export async function suiteLaunch({
  folder,
  declares,
  setup,
  keychain,
  base,
  withhold = reservedIn(declares),
  withHooks = true,
  sharedServers,
  authHeader,
}: {
  /** The suite's real path, as the session's working folder. */
  folder: string;
  declares: SuiteDeclares;
  setup: SetupFile;
  keychain: Keychain;
  base?: NodeJS.ProcessEnv;
  withhold?: Withhold;
  /**
   * False leaves the suite's hooks out (M5b): a session that holds a reserved key or server must not run hook
   * commands, which anyone who can write the folder (a dashboard, say) can change.
   */
  withHooks?: boolean;
  /** The app's shared MCP servers, for the needs linked in setup. Absent: linked needs aren't passed. */
  sharedServers?: McpServer[];
  /** The `Authorization` header for an `oauth` server (Halfdesk's own sign-in); null when signed out. */
  authHeader?: (serverId: string) => Promise<string | null>;
}): Promise<{ launch: SuiteLaunch; problems: string[] }> {
  const problems: string[] = [];
  const values: Record<string, string> = {};
  const envWithheld = new Set(withhold.keys);
  const serversWithheld = new Set(withhold.servers);
  const skipped = new Set(setup.skip ?? []);
  const isSkipped = (key: string) => skipped.has(`key:${key}`);
  // A server whose key the user chose to run without is left out with it, like a skipped server.
  const servers = declares.mcpServers.filter(
    (server) => !serversWithheld.has(server.name) && !skipped.has(`mcp:${server.name}`) && !bundledKeys(server).some(isSkipped),
  );
  const forServers = new Set(servers.flatMap(bundledKeys));
  for (const key of declares.keys) {
    if (isSkipped(key.name)) continue;
    const withheld = envWithheld.has(key.name);
    if (withheld && !forServers.has(key.name)) continue;
    const bound = boundKey(setup, key.name);
    const { value, problem } = bound ? await readKey(keychain, bound) : { value: null, problem: null };
    if (value !== null) values[key.name] = value;
    else if (key.required && !withheld && problem) problems.push(`The key ${key.name} can't be read. ${problem}`);
    else if (key.required && !withheld) problems.push(bound ? `The key ${key.name} uses ${bound}, which isn't in the keychain.` : `The key ${key.name} isn't set up.`);
  }
  const mcp = resolveMcpServers(servers, { folder, declared: declares.keys.map((key) => key.name), values });
  const needs = sharedServers
    ? await linkedNeeds(declares, setup, { keychain, servers: sharedServers, ...(authHeader ? { authHeader } : {}), withheld: serversWithheld, skipped })
    : { servers: [], problems: [] };
  // A key named like an agent's own variable (ANTHROPIC_API_KEY…) would change how the agent signs in or which
  // provider it uses, so it reaches MCP servers only, never the agent's process. A withheld key reaches neither.
  // M6d: nor does a key an MCP server reads: the proxy holds it, since an agent with it could call the service
  // directly and skip the tool's gate. Actions and scripts still get the keys they declare (`runs/keys.ts`).
  const proxied = proxiedKeys(declares, setup, sharedServers);
  const agentEnv = Object.fromEntries(Object.entries(values).filter(([name]) => !agentControlled(name) && !envWithheld.has(name) && !proxied.has(name)));
  // The loader has checked the file already; it's read again for the groups and fields `declares.hooks` flattens.
  const hooks = withHooks && declares.hooks.length > 0 ? sessionHooks(JSON.parse((await readFile(join(folder, HOOKS_FILE), 'utf8')).replace(/^﻿/, '')), folder) : null;
  const env: Record<string, string> = { ...agentEnv };
  // Hook scripts written for Claude plugins find their folder through this variable.
  if (hooks) env[PLUGIN_ROOT] = folder.replaceAll('\\', '/');
  // PATH last, so it wins over any spelling a key might use.
  if (declares.hasBin) env['PATH'] = binPath(folder, base);
  return { launch: { env, mcpServers: [...mcp.servers, ...needs.servers], hooks }, problems: [...problems, ...mcp.problems, ...needs.problems] };
}
