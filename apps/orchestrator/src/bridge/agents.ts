import { mcpToolName, type AgentSession } from '@halfdesk/agents';
import type { AgentId } from '@halfdesk/types';
import { BRIDGE_NAME } from './server';

/**
 * A tool's name as the agent gives it in its `permission` and `tool` events (`mcpToolName`), for the bridge's own tools
 * or (M6d) a proxied server's (`server`). The orchestrator answers the agents' own permission requests for bridge tools,
 * because the bridge applies its own policy. Only the session's own tools match exactly, so another MCP server's tool is
 * never answered this way, as long as no other server passed to a session is named `halfdesk` (callers must refuse that
 * name). An agent that reports MCP calls through a generic dispatcher gets these names from its adapter.
 */
export const agentToolName = (agentId: AgentId, tool: string, server = BRIDGE_NAME) => mcpToolName(agentId, server, tool);

export function isBridgeTool(agentId: AgentId, toolName: string, tools: readonly { name: string }[]): boolean {
  return tools.some((tool) => agentToolName(agentId, tool.name) === toolName);
}

/**
 * Answers the session's permission requests for its bridge tools with allow, as they arrive. Other events are left
 * to the caller, which should also leave these requests out of its own cards. Returns the unsubscribe function.
 */
export function allowBridgeTools(session: AgentSession, tools: readonly { name: string }[]): () => void {
  return allowTools(session, (toolName) => isBridgeTool(session.agentId, toolName, tools));
}

/** Answers the session's permission requests for the tools `owns` names (M6d: bridge and proxied tools) with allow. */
export function allowTools(session: AgentSession, owns: (toolName: string) => boolean): () => void {
  return session.onEvent((event) => {
    if (event.type !== 'permission' || !owns(event.toolName)) return;
    session.answer(event.requestId, { type: 'permission', decision: 'allow' }).catch(() => {
      // The request was withdrawn (the turn ended or was stopped): nothing to answer.
    });
  });
}
