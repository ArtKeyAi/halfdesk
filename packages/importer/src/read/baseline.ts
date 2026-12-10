import type { InputField } from '@halfdesk/types';
import type { Draft, DraftAgent } from '../draft';
import type { SourceAgent } from '../summary';
import type { Bag } from './collect';

/** The baseline draft: what code can derive without the import agent. It always passes `checkDraft`. */

export interface Meta {
  name: string;
  title: string | null;
  description: string | null;
}

export const REQUEST_FIELD: InputField = {
  id: 'request',
  type: 'longText',
  title: 'Request',
  description: 'What this run should do.',
  required: false,
  default: null,
  options: [],
};

export function fromAgent(agent: SourceAgent): DraftAgent {
  return {
    name: agent.name,
    ...(agent.description ? { description: agent.description.slice(0, 500) } : {}),
    ...(agent.tier ? { tier: agent.tier } : {}),
    ...(agent.tools ? { tools: agent.tools } : {}),
    from: agent.file,
  };
}

/**
 * M9: a source with no agents gets none invented, since the orchestrator does the work itself. This section of its
 * SOP says what the suite brings: the source's skills, commands and MCP servers.
 */
export function soloSection(bag: Bag): string[] {
  const lines = ['', '## How to work', '', 'Do what the run asks, using what this suite brings.'];
  if (bag.skills.length > 0) {
    lines.push('', 'Skills (read a skill\'s SKILL.md when the work needs it):');
    for (const skill of bag.skills) lines.push(`- ${skill.name}: skills/${skill.name}/SKILL.md${skill.description ? ` (${skill.description})` : ''}`);
  }
  if (bag.commands.length > 0) {
    lines.push('', 'Prompt templates you can follow (in commands/; $ARGUMENTS stands for the request):');
    for (const command of bag.commands) lines.push(`- ${command.name}${command.description ? `: ${command.description}` : ''}`);
  }
  if (bag.mcp.length > 0) {
    lines.push('', `Use the tools of the MCP server${bag.mcp.length > 1 ? 's' : ''} ${bag.mcp.map((item) => `"${item.server.name}"`).join(', ')}.`);
  }
  return lines;
}

/**
 * M6d: a source that orders its work (a workflow's nodes) lists its stages in the SOP, for the orchestrator. Empty for
 * one stage.
 */
export function stagesSection(agents: string[]): string[] {
  if (agents.length < 2) return [];
  return ['', '## Stages', '', 'Work through the stages in this order; each has a subagent of the same name:', ...agents.map((name, index) => `${index + 1}. ${name}`)];
}

/** The source's agents become subagents; with none, the orchestrator does the work itself. The SOP stays in AGENTS.md. */
export function baselineDraft(bag: Bag, meta: Meta, rules: string | null, extra: Partial<Draft> = {}): Draft {
  const { agents: _agents, inputs: _inputs, ...rest } = extra;
  const agents = extra.agents ?? bag.agents.map(fromAgent);
  const inputs = bag.inputs.length > 0 ? bag.inputs : [REQUEST_FIELD];
  const sop = (rules ?? `# ${meta.title ?? meta.name}\n\n${meta.description ?? ''}`).trim();
  const draft: Draft = {
    name: (meta.title ?? meta.name).slice(0, 100),
    ...(meta.description ? { description: meta.description.slice(0, 500) } : {}),
    rules: (agents.length > 0 ? sop : [sop, ...soloSection(bag)].join('\n')).slice(0, 20000),
    agents,
    inputs: extra.inputs ?? inputs.map(toDraftField),
    setup: bag.setup.map(toDraftField),
    keys: [...bag.keys.values()].map((key) => ({
      name: key.name,
      title: key.title.slice(0, 100),
      required: key.required,
      ...(key.description ? { description: key.description.slice(0, 500) } : {}),
    })),
    domains: [...bag.domains.values()].map((domain) => ({ host: domain.host, ...(domain.why ? { why: domain.why.slice(0, 300) } : {}) })),
    requirements: { tools: [...bag.tools].sort() },
    ...rest,
  };
  if (draft.inputs?.length === 0) delete draft.inputs;
  if (draft.setup?.length === 0) delete draft.setup;
  if (draft.keys?.length === 0) delete draft.keys;
  if (draft.domains?.length === 0) delete draft.domains;
  return draft;
}

export function toDraftField(field: InputField): NonNullable<Draft['inputs']>[number] {
  return {
    id: field.id,
    type: field.type,
    title: field.title,
    ...(field.description ? { description: field.description } : {}),
    required: field.required,
    ...(field.default !== null ? { default: field.default } : {}),
    ...(field.type === 'choice' ? { options: field.options } : {}),
  };
}
