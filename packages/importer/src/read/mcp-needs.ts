import { McpNeedName } from '@halfdesk/suite';
import type { McpUse } from '../summary';

/**
 * MCP servers the instructions use, from Claude's tool names: `mcp__<server>__<tool>`, and `mcp__<server>` alone in a
 * tool list. Names that can't be a need (capitals, `halfdesk`, too long) and placeholders (`mcp__server__tool`) are
 * skipped. Prose that only names a service ("search with TinyFish") is never a need here: the import agent reads it
 * and declares the server when the text relies on it.
 */

const TOOL_NAME = /\bmcp__([A-Za-z0-9-][A-Za-z0-9_-]*?)(?:__([A-Za-z0-9_*-]+))?(?![A-Za-z0-9_-])/g;
/** Server names docs use to show the pattern, never a real server. */
const PLACEHOLDERS = new Set(['server', 'servers', 'name', 'example', 'my-server', 'your-server', 'foo', 'bar', 'baz', 'x', 'xyz', 'tool', 'plugin', 'mcp']);

export function mcpToolNames(text: string): Array<{ server: string; tool: string | null }> {
  const found: Array<{ server: string; tool: string | null }> = [];
  for (const match of text.matchAll(TOOL_NAME)) {
    const server = match[1]!;
    if (PLACEHOLDERS.has(server) || !McpNeedName.safeParse(server).success) continue;
    const tool = match[2] && !match[2].includes('*') ? match[2] : null;
    found.push({ server, tool });
  }
  return found;
}

/** Collects uses across instruction texts (rules, agents, skills, commands): a server named there is required. */
export function newUses(): { add(text: string, foundIn: string): void; list(): McpUse[] } {
  const uses = new Map<string, McpUse>();
  return {
    add(text, foundIn) {
      for (const { server, tool } of mcpToolNames(text)) {
        const item: McpUse = uses.get(server) ?? { name: server, tools: [], foundIn: [], required: true };
        uses.set(server, item);
        if (!item.foundIn.includes(foundIn)) item.foundIn.push(foundIn);
        if (tool && !item.tools.includes(tool)) item.tools.push(tool);
      }
    },
    list: () => [...uses.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}
