import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, sep } from 'node:path';
import type { McpLaunch } from '../adapter';
import { childEnv, needsShell } from '../process';
import type { ConfigReadReply } from './protocol';

/** How a `codex app-server` process is found and started: binary, environment and `-c` overrides. */

const TRIPLES: Record<string, string> = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
};

/** The native binary inside an npm install of `@openai/codex`, found the way its own `bin/codex.js` finds it. */
export function vendorBinary(packageRoot: string, platform: NodeJS.Platform, arch: string): string | null {
  const key = `${platform}-${arch}`;
  const triple = TRIPLES[key];
  if (!triple) return null;
  let vendor = join(packageRoot, 'vendor');
  try {
    const platformPackage = createRequire(join(packageRoot, 'package.json')).resolve(`@openai/codex-${key}/package.json`);
    vendor = join(dirname(platformPackage), 'vendor');
  } catch {
    // Older layouts keep the binary in the main package.
  }
  const dir = join(vendor, triple);
  let entrypoint = platform === 'win32' ? 'bin/codex.exe' : 'bin/codex';
  try {
    const layout = JSON.parse(readFileSync(join(dir, 'codex-package.json'), 'utf8')) as { entrypoint?: unknown };
    if (typeof layout.entrypoint === 'string') entrypoint = layout.entrypoint;
  } catch {
    // No layout file: use the default entrypoint.
  }
  const file = join(dir, ...entrypoint.split('/'));
  return existsSync(file) ? file : null;
}

/** The npm package behind a PATH entry: a Windows `.cmd` shim, or the `bin/codex.js` a Unix symlink points to. */
function npmPackageRoot(file: string): string | null {
  if (needsShell(file)) {
    const root = join(dirname(file), 'node_modules', '@openai', 'codex');
    return existsSync(root) ? root : null;
  }
  let real = file;
  try {
    real = realpathSync(file);
  } catch {
    return null;
  }
  return basename(real) === 'codex.js' ? dirname(dirname(real)) : null;
}

/** The real Codex binary for the `codex` entries on PATH (in PATH order): never a shim or the Node launcher. */
export function resolveCodex(candidates: string[], platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  for (const file of candidates) {
    const packageRoot = npmPackageRoot(file);
    if (packageRoot) {
      const native = vendorBinary(packageRoot, platform, arch);
      if (native) return native;
      continue;
    }
    if (!needsShell(file) && !/\.ps1$/i.test(file)) return file;
  }
  return null;
}

/** What npm's launcher sets before it starts the binary, so Codex knows how it was installed. */
function managedEnv(file: string): Record<string, string> {
  const marker = `${sep}node_modules${sep}@openai${sep}codex${sep}`;
  const index = file.toLowerCase().indexOf(marker.toLowerCase());
  if (index < 0) return {};
  return { CODEX_MANAGED_PACKAGE_ROOT: file.slice(0, index + marker.length - 1), CODEX_MANAGED_BY_NPM: '1' };
}

export const KEY_VARIABLE = 'HALFDESK_OPENAI_KEY';

export interface Profile {
  /** The app's private `CODEX_HOME`, used with an OpenAI API key. Null runs on the user's own Codex home and sign-in. */
  home: string | null;
  apiKey: string | null;
}

export function codexEnv(file: string, profile: Profile, extra: Record<string, string> = {}, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const set = { ...extra, ...managedEnv(file) };
  if (profile.home) set['CODEX_HOME'] = profile.home;
  if (profile.apiKey) set[KEY_VARIABLE] = profile.apiKey;
  // The user's own CODEX_HOME is kept only when the session runs on their home.
  return childEnv({ allow: profile.home ? [] : ['CODEX_HOME'], set, base });
}

const flags = (entries: [string, string][]) => entries.flatMap(([key, value]) => ['-c', `${key}=${value}`]);

/**
 * Shuts out what the user's global setup would add to a session: notify hooks, plugins, apps, hooks, memories,
 * subagents, skill instructions and project docs (M0). Workspace-write would also make TEMP writable; it doesn't here.
 * The global `AGENTS.md` and execpolicy rules still load on the user's home; a private home has neither.
 * Hooks stay off unless the session brings a suite's own (`hooks.ts`), passed as `hookArgs`.
 */
export function launchArgs(profile: Profile, platform: NodeJS.Platform, hookArgs: string[] = []): string[] {
  const args = [
    'app-server',
    ...flags([
      ['notify', '[]'],
      ['plugins._default.enabled', 'false'],
      ['apps._default.enabled', 'false'],
      ['features.apps', 'false'],
      ['features.plugins', 'false'],
      ['features.hooks', hookArgs.length > 0 ? 'true' : 'false'],
      // Native subagents stay off in every session, which covers `SessionOptions.noSubagents` (M5b spike). v2 is
      // pinned too, so a user who turns it on in config.toml doesn't bring it in.
      ['features.multi_agent', 'false'],
      ['features.multi_agent_v2', 'false'],
      ['agents.enabled', 'false'],
      ['features.memories', 'false'],
      ['skills.bundled.enabled', 'false'],
      ['skills.include_instructions', 'false'],
      ['project_doc_max_bytes', '0'],
      ['web_search', '"disabled"'],
      ['sandbox_workspace_write.exclude_tmpdir_env_var', 'true'],
      ['sandbox_workspace_write.exclude_slash_tmp', 'true'],
    ]),
  ];
  if (profile.apiKey) {
    // A custom provider reads the key from our variable, so the user's ChatGPT sign-in is never involved.
    // No retries: a rejected key ends the turn at once instead of after five reconnects.
    args.push(
      ...flags([
        ['model_providers.halfdesk.name', '"OpenAI API key"'],
        ['model_providers.halfdesk.base_url', '"https://api.openai.com/v1"'],
        ['model_providers.halfdesk.env_key', `"${KEY_VARIABLE}"`],
        ['model_providers.halfdesk.wire_api', '"responses"'],
        ['model_providers.halfdesk.request_max_retries', '0'],
        ['model_providers.halfdesk.stream_max_retries', '0'],
        ['model_provider', '"halfdesk"'],
      ]),
    );
  }
  // A private home has no `[windows] sandbox`; without it Codex runs commands unsandboxed.
  if (profile.home && platform === 'win32') args.push(...flags([['windows.sandbox', '"unelevated"']]));
  args.push(...hookArgs);
  return args;
}

type Table = Record<string, unknown>;

export interface McpConfig {
  /** The thread's `config.mcp_servers`. */
  servers: Table;
  /** The session's servers that got another name in it, by that name. The translator reports them under their own. */
  renamed: Map<string, string>;
}

/**
 * Codex merges a server it defines with the session's own of the same name key by key. A program and an address
 * together fail the thread ("url is not supported for stdio"), and a key variable from its definition, which the
 * session doesn't set, keeps the server from starting (0.160.0).
 */
function cantMerge(defined: Table, server: McpLaunch): boolean {
  const clashing = server.type === 'stdio' ? ['url'] : ['command', 'bearer_token_env_var'];
  return clashing.some((key) => defined[key] != null);
}

/**
 * A defined server, turned off. The entry says how the server starts, so it's valid without the definition too: with
 * only `enabled = false` for a server of the folder's own, the thread starts but its first turn fails with "failed to
 * load workspace requirements" (0.160.0, on a ChatGPT sign-in).
 */
function turnedOff({ command, url }: Table): Table {
  return { enabled: false, ...(command != null ? { command } : url != null ? { url } : {}) };
}

/**
 * MCP servers for the thread's `config`: the user's servers turned off, and the session's own added.
 * Only names Codex has defined at this trust level may be turned off; any other name fails the thread with
 * "invalid transport". A project layer's servers are dropped when the thread untrusts the folder, and come back
 * when it trusts the folder, even if the layer is off on disk.
 * A session's server that can't merge with a defined one of its name gets a free name: the defined one is the user's
 * own, or comes from the `.codex/config.toml` that imports wrote up to 0.1.6.
 */
export function mcpConfig(current: ConfigReadReply, trusted: boolean, servers: McpLaunch[] = []): McpConfig {
  const origins = current.origins ?? {};
  const layerOf = (name: string) =>
    Object.entries(origins).find(([key]) => key.startsWith(`mcp_servers.${name}.`))?.[1].name.type ?? null;
  const defined = new Map<string, Table>();
  const define = (name: string, server: unknown) => defined.set(name, { ...defined.get(name), ...(server as Table) });
  for (const [name, server] of Object.entries(current.config.mcp_servers ?? {})) {
    if (trusted || layerOf(name) !== 'project') define(name, server);
  }
  if (trusted) {
    for (const layer of current.layers ?? []) {
      if (layer.name.type !== 'project' || !layer.disabledReason) continue;
      for (const [name, server] of Object.entries(layer.config.mcp_servers ?? {})) define(name, server);
    }
  }
  const config: Table = Object.fromEntries([...defined].map(([name, server]) => [name, turnedOff(server)]));
  const taken = new Set([...defined.keys(), ...servers.map((server) => server.name)]);
  const renamed = new Map<string, string>();
  for (const server of servers) {
    let name = server.name;
    if (cantMerge(defined.get(name) ?? {}, server)) {
      name = `${name}_halfdesk`;
      while (taken.has(name)) name += '_';
      taken.add(name);
      renamed.set(name, server.name);
    }
    config[name] =
      server.type === 'stdio'
        ? { enabled: true, command: server.command, args: server.args, env: server.env }
        : { enabled: true, url: server.url, http_headers: server.headers };
  }
  return { servers: config, renamed };
}
