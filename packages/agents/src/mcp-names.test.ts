import { describe, expect, it } from 'vitest';
import { mcpToolName } from './mcp-names';

describe('MCP tool names', () => {
  it('names a tool as each agent reports it (Claude Code 2.1.353, Codex 0.160.0, OpenCode 2.3.2, Antigravity 1.5.17)', () => {
    expect(mcpToolName('claude', 'crm_data', 'search_accounts')).toBe('mcp__crm_data__search_accounts');
    expect(mcpToolName('codex', 'crm_data', 'search_accounts')).toBe('crm_data.search_accounts');
    expect(mcpToolName('opencode', 'halfdesk', 'ping')).toBe('halfdesk_ping');
    expect(mcpToolName('antigravity', 'halfdesk', 'ping')).toBe('mcp_halfdesk_ping');
  });
});
