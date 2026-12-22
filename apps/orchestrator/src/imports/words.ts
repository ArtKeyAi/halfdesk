import type { SourceKind } from '@halfdesk/types';

/** A source's kind in a sentence: "a skill", "an agent project". */
export function kindWords(kind: SourceKind): string {
  const words: Record<SourceKind, string> = {
    suite: 'a Halfdesk suite',
    agentProject: 'an agent project',
    claudePlugin: 'a Claude plugin',
    claudeMarketplace: 'a plugin from a Claude marketplace',
    codexPlugin: 'a Codex plugin',
    codexMarketplace: 'a plugin from a Codex marketplace',
    skill: 'a skill',
    mcpServer: 'an MCP server',
    gooseRecipe: 'a Goose recipe',
    archonWorkflow: 'an Archon workflow',
  };
  return words[kind];
}
