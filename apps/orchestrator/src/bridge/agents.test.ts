import type { AgentEvent } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { chatTools } from '../chat/tools';
import { policy } from '../imports/session';
import { agentToolName, isBridgeTool } from './agents';

describe('bridge tools by context', () => {
  it("keeps an import tool out of the chat under the name a dispatched MCP call gets, and refuses the generic name", () => {
    // What the ACP adapter names Antigravity's `call_mcp_tool` {"ServerName":"halfdesk","ToolName":"import_submit"}.
    const name = agentToolName('antigravity', 'import_submit');
    const ask: AgentEvent = { type: 'permission', requestId: 'r1', toolName: name, kind: 'other', title: 'MCP Tool import_submit', detail: null, paths: [] };
    const importTools = [{ name: 'source_list' }, { name: 'source_read' }, { name: 'import_submit' }];
    expect(policy('antigravity', ask, importTools)).toEqual({ type: 'permission', decision: 'allow' });

    const chat = chatTools({} as never);
    expect(isBridgeTool('antigravity', agentToolName('antigravity', 'suites_list'), chat)).toBe(true);
    expect(isBridgeTool('antigravity', name, chat)).toBe(false);

    // A dispatched call the adapter couldn't read keeps its generic name, which no session allows.
    expect(policy('antigravity', { ...ask, toolName: 'call_mcp_tool', kind: 'execute' }, importTools)).toMatchObject({ decision: 'deny' });
  });
});
