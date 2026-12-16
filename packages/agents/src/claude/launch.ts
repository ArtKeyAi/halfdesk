import type { PermissionMode } from '@halfdesk/types';
import type { McpLaunch } from '../adapter';
import { childEnv } from '../process';
import { cliMode } from './modes';

/** How a Claude Code process is started: arguments, MCP servers and environment. */

/**
 * The session's MCP servers as a `--mcp-config` value; with `--strict-mcp-config`, nothing else loads.
 * Env and header values are often keys, and the process list shows the command line, so each one goes
 * into a `HALFDESK_MCP_<n>` variable instead, named in the config as `${HALFDESK_MCP_<n>}`.
 * Claude Code expands those itself (checked on 2.1.332 for stdio env and http headers).
 */
export function mcpConfig(servers: McpLaunch[] = []): { json: string; env: Record<string, string> } {
  const env: Record<string, string> = {};
  const byReference = (values: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => {
        const name = `HALFDESK_MCP_${Object.keys(env).length + 1}`;
        env[name] = value;
        return [key, '${' + name + '}'];
      }),
    );
  const mcpServers = Object.fromEntries(
    servers.map((server) => [
      server.name,
      server.type === 'stdio'
        ? { type: 'stdio', command: server.command, args: server.args, env: byReference(server.env) }
        : { type: 'http', url: server.url, headers: byReference(server.headers) },
    ]),
  );
  return { json: JSON.stringify({ mcpServers }), env };
}

export interface LaunchOptions {
  mode: PermissionMode;
  model: string | null;
  /** M6f: one of the model's `supportedEffortLevels`; null or absent runs Claude Code's default. */
  effort?: string | null;
  resumeId?: string;
  mcpServers?: McpLaunch[];
  hooks?: Record<string, unknown>;
  persist?: boolean;
  shell?: boolean;
  noSubagents?: boolean;
  lean?: boolean;
}

/**
 * Subagents and shell commands run in the foreground, so their results come back in the turn the app started. A
 * background subagent (the model picks `run_in_background` itself) ended the turn at once, and Claude Code started a turn
 * of its own for the reply later, after the chat had ended its turn: the reply, and any permission prompt the subagent
 * raised, went unseen (2.1.348).
 */
const FOREGROUND_ONLY = { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' };

/** Claude Code's own subagent tools: `Agent` (shown as `Task` in `system/init`) and `Workflow` (M5b messaging spike). */
export const SUBAGENT_TOOLS = ['Agent', 'Workflow'];

/**
 * The built-in tools a session without a shell keeps: reading, searching and editing files, and `ToolSearch`, which
 * loads deferred MCP tools (the app's bridge). Bash, PowerShell, Monitor, the web tools, subagents, skills and the
 * rest are left out. MCP tools aren't built-in, so `--tools` doesn't touch them. Names from 2.1.332's `system/init`.
 */
export const FILE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'NotebookEdit', 'ToolSearch'];

/**
 * A lean session's built-in tools: the files, the shell (Bash, and PowerShell on Windows) and `ToolSearch`. Measured with
 * 2.1.346 on a one-word reply: about 12.5k input tokens against 38.8k with every built-in tool, and 7.3k with the file
 * tools alone.
 */
export const LEAN_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'ToolSearch', 'Bash', 'PowerShell'];

/**
 * `--setting-sources ""` plus `--strict-mcp-config` keep the user's CLAUDE.md, rules, plugins, skills,
 * MCP servers and claude.ai connectors out; either flag alone leaks. `--permission-prompt-tool stdio`
 * (undocumented) routes permission requests to us as `can_use_tool` control requests.
 * A suite's hooks go in through `--settings`, which still applies under `--setting-sources ""` (M4 runtime spike).
 */
export function launch({ mode, model, effort, resumeId, mcpServers, hooks, persist = true, shell = true, noSubagents = false, lean = false }: LaunchOptions): { args: string[]; env: Record<string, string> } {
  const mcp = mcpConfig(mcpServers);
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--mcp-config', mcp.json,
    '--permission-mode', cliMode(mode),
  ];
  if (hooks) args.push('--settings', JSON.stringify({ hooks }));
  if (model) args.push('--model', model);
  // Every launch says the level, a resumed one too: a session has no other way to set it.
  if (effort) args.push('--effort', effort);
  if (resumeId) args.push('--resume', resumeId);
  if (!persist) args.push('--no-session-persistence');
  // Claude Code runs read-only shell commands without asking, so a session that must not run commands has no shell.
  if (!shell) args.push('--tools', FILE_TOOLS.join(','));
  else if (lean) args.push('--tools', LEAN_TOOLS.join(','));
  // Subagent turns go through the app so they're tracked; every other tool stays.
  if (noSubagents) args.push('--disallowedTools', SUBAGENT_TOOLS.join(','));
  return { args, env: { ...mcp.env, ...FOREGROUND_ONLY } };
}

/** The allow-list environment, plus the user's own `CLAUDE_CONFIG_DIR` so their sign-in still resolves. */
export function claudeEnv(set: Record<string, string> = {}, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return childEnv({ allow: ['CLAUDE_CONFIG_DIR'], set, base });
}
