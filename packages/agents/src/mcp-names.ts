import type { AgentId } from '@halfdesk/types';

/**
 * How each agent names an MCP server's tool in its permission and tool events (bridge spike, `docs/milestones/m3/bridge.md`;
 * checked again 2026-12-20 on Claude Code 2.1.353, Codex 0.160.0 and Antigravity 1.6.1). The app's checks compare these
 * names, so an adapter that learns the server and tool another way reports them under this name too.
 */
const PREFIX: Record<AgentId, (server: string) => string> = {
  claude: (server) => `mcp__${server}__`,
  codex: (server) => `${server}.`,
  opencode: (server) => `${server}_`,
  antigravity: (server) => `mcp_${server}_`,
};

export const mcpToolName = (agentId: AgentId, server: string, tool: string): string => PREFIX[agentId](server) + tool;
