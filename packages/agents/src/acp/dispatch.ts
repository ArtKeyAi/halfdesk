import type { AgentId } from '@halfdesk/types';
import { mcpToolName } from '../mcp-names';

/**
 * Some ACP agents report every MCP call through one generic tool, with the server and tool in its input. Antigravity
 * 1.5.28+ sends `call_mcp_tool` with `{"ServerName":"halfdesk","ToolName":"source_list","Arguments":{…}}` (kind
 * `execute`, title "MCP Tool source_list"). Another agent's dispatcher joins this list by its tool name.
 */
const DISPATCHERS = new Set(['call_mcp_tool']);
/** Field keys, compared without case, `_` or `-`: `ServerName`, `server_name` and `server` are one field. */
const SERVER_KEYS = new Set(['servername', 'server', 'mcpserver']);
const TOOL_KEYS = new Set(['toolname', 'tool']);
/** MCP's own rule for tool names; a server name must also be one the session was given. */
const TOKEN = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * The agent's own name for a dispatcher call's real tool (`mcp_halfdesk_source_list`), so the app's checks and rules see
 * it as that server's tool. Null, keeping the generic name, unless the call is well formed: a known dispatcher, each
 * field once, plain-token values, and a server the session was given, matched exactly. The name must also read back to
 * that server alone: with servers `halfdesk` and `halfdesk_source`, `mcp_halfdesk_source_list` could be either one's.
 */
export function dispatchedName(agentId: AgentId, name: string, input: unknown, servers: readonly string[]): string | null {
  if (!DISPATCHERS.has(name) || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  let server: unknown;
  let tool: unknown;
  for (const [key, value] of Object.entries(input)) {
    const field = key.toLowerCase().replace(/[_-]/g, '');
    if (SERVER_KEYS.has(field)) {
      if (server !== undefined) return null;
      server = value;
    } else if (TOOL_KEYS.has(field)) {
      if (tool !== undefined) return null;
      tool = value;
    }
  }
  if (typeof server !== 'string' || typeof tool !== 'string' || !TOKEN.test(server) || !TOKEN.test(tool) || !servers.includes(server)) return null;
  const joined = mcpToolName(agentId, server, tool);
  if (servers.some((other) => other !== server && joined.startsWith(mcpToolName(agentId, other, '')))) return null;
  return joined;
}
