import type { ImportInfo, ImportReview, ImportSource, ImportStatus, InputField, ReviewMcpNeed, ReviewScript, SourceKind } from '@halfdesk/types';
import { plural } from '@halfdesk/ui';
import type { Mark } from '@/suites/describe';

/** How imports read in the UI. Wording only: every fact comes from the API. */

const kinds: Record<SourceKind, string> = {
  suite: 'Halfdesk suite',
  agentProject: 'Agent project',
  claudePlugin: 'Claude Code plugin',
  claudeMarketplace: 'Claude Code marketplace',
  codexPlugin: 'Codex plugin',
  codexMarketplace: 'Codex marketplace',
  skill: 'Skill',
  mcpServer: 'MCP server',
  gooseRecipe: 'Goose recipe',
  archonWorkflow: 'Archon workflow',
};

export const sourceKindLabel = (kind: SourceKind) => kinds[kind];

/** The kind in a sentence: "a skill", "an agent project", "a Claude Code plugin". */
export function kindInWords(kind: SourceKind): string {
  const words = kind === 'agentProject' || kind === 'skill' ? kinds[kind].toLowerCase() : kinds[kind];
  return `${/^(a|MCP)/i.test(words) ? 'an' : 'a'} ${words}`;
}

/** Still working: fetching, reading, importing or building. */
export const isWorking = (status: ImportStatus) =>
  status === 'fetching' || status === 'reading' || status === 'importing' || status === 'building';

/** Stopped until the user answers: which plugin, or whether an agent may turn it into a suite. */
export const isAsking = (status: ImportStatus) => status === 'choosing' || status === 'needsAgent';

/** Imports the Suites page lists: working, waiting for an answer, ready to review, or failed. */
export const isOpen = (status: ImportStatus) => isWorking(status) || isAsking(status) || status === 'ready' || status === 'failed';

const statusMarks: Record<ImportStatus, Mark> = {
  fetching: { tone: 'running', pulse: true, label: 'Fetching' },
  reading: { tone: 'running', pulse: true, label: 'Reading the files' },
  needsAgent: { tone: 'waiting', label: 'Not a suite yet' },
  choosing: { tone: 'waiting', label: 'Choose a plugin' },
  importing: { tone: 'running', pulse: true, label: 'Importing' },
  building: { tone: 'running', pulse: true, label: 'Writing the suite' },
  ready: { tone: 'waiting', label: 'Ready to review' },
  upToDate: { tone: 'running', done: true, label: 'Up to date' },
  failed: { tone: 'failed', label: 'Failed' },
  accepted: { tone: 'running', done: true, label: 'Added' },
  discarded: { tone: 'idle', label: 'Thrown away' },
};

export const importMark = (status: ImportStatus): Mark => statusMarks[status];

/** The source in a few words, for a row or a title: a URL without its scheme, or a path. */
export function shortLabel(info: Pick<ImportInfo, 'label'>): string {
  return info.label.replace(/^https?:\/\//, '');
}

/**
 * Reads what the user typed into the picker: a GitHub link, a pasted MCP config, or a path to a file or folder.
 * Returns the source, or what's wrong with the text.
 */
export function parseSource(text: string): { source: ImportSource } | { error: string } {
  const value = text.trim();
  if (!value) return { error: 'Paste a GitHub link or a path, or choose a folder or file.' };
  if (value.startsWith('{')) return { source: { type: 'mcpConfig', text: value } };
  const github = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(value);
  if (github) {
    const rest = github[1]!.replace(/\.git$/, '').replace(/\/+$/, '');
    if (!/^[^/\s]+\/[^/\s]+/.test(rest)) return { error: 'A GitHub link needs the owner and the repository: github.com/owner/repo.' };
    return { source: { type: 'github', url: `https://github.com/${rest}` } };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    return { error: 'Only public github.com links can be imported. For anything else, download it and import the folder or file.' };
  }
  const path = value.replace(/^"(.*)"$/, '$1');
  return /\.(md|ya?ml|json|zip|plugin|dsuite)$/i.test(path) ? { source: { type: 'file', path } } : { source: { type: 'folder', path } };
}

const scriptKinds: Record<ReviewScript['kind'], string> = {
  script: 'Script',
  hook: 'Hook',
  bin: 'Program in bin/',
  mcpCommand: 'MCP server',
  shellStep: 'Shell command',
  inlineShell: 'Command inside a command or skill',
  plugin: 'Plugin code',
};

export const scriptKindLabel = (kind: ReviewScript['kind']) => scriptKinds[kind];

const fieldTypes: Record<InputField['type'], string> = {
  text: 'Text',
  longText: 'Long text',
  number: 'Number',
  toggle: 'On or off',
  choice: 'One of a list',
};

export const fieldTypeLabel = (field: InputField) =>
  field.type === 'choice' && field.options.length > 0 ? `One of: ${field.options.join(', ')}` : fieldTypes[field.type];

/** The things a reviewer must see before accepting, worst first. Each points at the section that lists them. */
export interface Risk {
  section: string;
  text: string;
}

/**
 * A project entry that can't be added for the user because its URL or arguments carry a key: its `reason` says so.
 * Older reviews have no reason, so an entry that exists but meets nothing (`metBy: none`) reads the same.
 */
export const addByHand = (need: ReviewMcpNeed) => need.sourceEntry !== null && (Boolean(need.sourceEntry.reason) || need.metBy === 'none');

/**
 * The things a reviewer must see before accepting, worst first. Each points at the section that lists them. `included`
 * (outside files still switched on) and `leftOut` (bundled servers switched off) follow the page's switches.
 */
export function risksOf(review: ImportReview, choices: { included?: Set<string>; leftOut?: Set<string>; made?: Set<string> } = {}): Risk[] {
  const risks: Risk[] = [];
  const leftOut = choices.leftOut ?? new Set<string>();
  const kept = review.scripts.filter((s) => s.kept);
  const hooks = kept.filter((s) => s.kind === 'hook');
  const plugins = kept.filter((s) => s.kind === 'plugin');
  const programs = kept.filter((s) => s.kind !== 'hook' && s.kind !== 'plugin' && s.kind !== 'mcpCommand');
  const local = review.mcpServers.filter((s) => s.type === 'stdio' && !leftOut.has(s.name));
  const undeclared = review.scripts.filter((s) => !s.declared).length + review.keys.filter((k) => !k.declared).length;
  if (hooks.length > 0) risks.push({ section: 'scripts', text: `${plural(hooks.length, 'hook runs', 'hooks run')} without asking, in every mode` });
  if (plugins.length > 0) {
    risks.push({ section: 'scripts', text: `${plural(plugins.length, 'plugin', 'plugins')} the agents load and run without asking` });
  }
  if (review.browser) risks.push({ section: 'browser', text: 'Uses your browser, with your logins' });
  if (local.length > 0) {
    risks.push({ section: 'mcp', text: `${plural(local.length, 'MCP server runs', 'MCP servers run')} a program on this computer` });
  }
  if (programs.length > 0) risks.push({ section: 'scripts', text: `${plural(programs.length, 'script or program', 'scripts and programs')} that agents can run` });
  const noAction = kept.filter((s) => s.newAction && !choices.made?.has(s.path)).length;
  if (noAction > 0) risks.push({ section: 'scripts', text: `${plural(noAction, 'script', 'scripts')} without an action` });
  const outside = (review.outside ?? []).filter((file) => choices.included?.has(file.to) ?? true);
  if (outside.length > 0) {
    const notes = outside.filter((file) => file.note).length;
    risks.push({
      section: 'outside',
      text: `${plural(outside.length, 'file', 'files')} from outside the folder copied in${notes > 0 ? `, ${notes} worth checking` : ''}`,
    });
  }
  const unmet = (review.mcpNeeds ?? []).filter((need) => need.required && (need.metBy !== 'bundled' || leftOut.has(need.name)));
  if (unmet.length > 0) {
    risks.push({ section: 'mcp-needs', text: `${plural(unmet.length, 'MCP server', 'MCP servers')} to connect before the first run` });
  }
  if (review.keys.length > 0) {
    // Optional keys are for the services you choose (a skill pack's 70 integrations, say): no run waits on them.
    const needed = review.keys.filter((k) => k.required);
    const missing = needed.filter((k) => !k.stored).length;
    const optional = review.keys.length - needed.length;
    const parts = [
      ...(needed.length > 0 ? [`${plural(needed.length, 'key', 'keys')} this suite needs${missing > 0 ? `, ${missing} not in your keychain yet` : ''}`] : []),
      ...(optional > 0 ? [`${plural(optional, 'optional key', 'optional keys')}, for the services you choose`] : []),
    ];
    risks.push({ section: 'keys', text: parts.join('; ') });
  }
  if (undeclared > 0) {
    risks.push({
      section: review.scripts.some((s) => !s.declared) ? 'scripts' : 'keys',
      text: `${plural(undeclared, 'thing', 'things')} found in the files that the import didn’t declare`,
    });
  }
  if (review.merge && review.merge.clashes.length > 0) {
    risks.push({ section: 'changes', text: `${plural(review.merge.clashes.length, 'file', 'files')} changed on both sides: your version is kept` });
  }
  return risks;
}
