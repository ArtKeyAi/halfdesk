import { existsSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { loadSuite, Manifest, parseManifest, MANIFEST_FILE, RULES_FILE } from '@halfdesk/suite';
import type { SuiteProblem, SourceKind } from '@halfdesk/types';
import { isRecord, parseJson, readText } from './files';
import { parseMarkdown, parseYaml } from './frontmatter';

/** What a copied source is, following the order in `docs/milestones/m4/formats.md` section 12. */

export interface Detection {
  kind: SourceKind;
  /** Why, in words: the file or folders that decided it. */
  detectedBy: string;
  /** The file the reader starts from (a single-file source, or the only Archon workflow); null for a folder. */
  entry: string | null;
  /** Archon: every workflow found. More than one needs a choice, like a marketplace. */
  workflows: string[];
  notes: string[];
}

export type DetectResult =
  | { ok: true; detection: Detection }
  | { ok: false; message: string; problems: SuiteProblem[] };

const PROJECT_MARKERS = [
  '.claude/agents', '.claude/commands', '.claude/skills', '.claude/settings.json', 'CLAUDE.md', 'AGENTS.md', '.mcp.json',
  '.codex/agents', '.codex/config.toml', '.agents/skills', '.agents/agents', '.opencode/agents', '.opencode/agent',
  '.opencode/commands', '.opencode/command', '.opencode/skills', 'opencode.json', 'opencode.jsonc',
];

/** Where a project keeps its suite, beside the files it's made with: `halfdesk new`'s layout, and our own suites' repos. */
export const SUITE_DIR = 'suite';

/**
 * Whether a project's suite is in its `suite/`: its root is no suite, and `suite/suite.yaml` is one. `read` gives a
 * file's text by its path from the project's root, or null. A manifest with a mistake in it still counts while the
 * suite's AGENTS.md sits beside it, so the import says what to fix; any other `suite` folder is the project's own.
 */
export async function keepsSuiteInside(read: (path: string) => Promise<string | null>): Promise<boolean> {
  const inside = await read(`${SUITE_DIR}/${MANIFEST_FILE}`);
  if (inside === null) return false;
  const own = parseYaml((await read(MANIFEST_FILE)) ?? '');
  if (isRecord(own) && hasSuiteShape(own, (await read(RULES_FILE)) !== null)) return false;
  const value = parseYaml(inside);
  if ((await read(`${SUITE_DIR}/${RULES_FILE}`)) === null) return isRecord(value) && hasSuiteShape(value, false) && parseManifest(inside).ok;
  if (!isRecord(value) || hasSuiteShape(value, true)) return true;
  return typeof value.name === 'string' && Object.keys(value).some((key) => SUITE_KEYS.has(key) && !ABOUT_KEYS.has(key));
}

/**
 * Detects the kind of the copy at `root`. `entry` is the picked file of a single-file source. `suiteDir`: the copy is
 * that folder of a project (`CopyReport.suiteDir`), so it's a suite, or one with problems to fix, and nothing else.
 */
export async function detectSource(root: string, entry: string | null = null, suiteDir: string | null = null): Promise<DetectResult> {
  const found = (kind: SourceKind, detectedBy: string, extra: Partial<Detection> = {}): DetectResult => ({
    ok: true,
    detection: { kind, detectedBy, entry: extra.entry ?? null, workflows: extra.workflows ?? [], notes: extra.notes ?? [] },
  });
  if (entry) {
    const kind = await fileKind(root, entry);
    if (kind) return found(kind.kind, kind.why, { entry, workflows: kind.kind === 'archonWorkflow' ? [entry] : [] });
    return { ok: false, message: `${basename(entry)} isn't a skill, a recipe, a workflow or an MCP server config.`, problems: [] };
  }

  if (suiteDir) {
    const problems = await suiteProblems(root, (await readText(root, MANIFEST_FILE)) ?? '');
    if (!problems) return found('suite', `${suiteDir}/${MANIFEST_FILE} that loads`, { notes: [`Imported from the project's ${suiteDir}/ folder. Its other files weren't copied.`] });
    return {
      ok: false,
      message: `This project keeps a Halfdesk suite in ${suiteDir}/, and it doesn't load. Fix these problems and import it again.`,
      problems: problems.map((problem) => ({ ...problem, file: `${suiteDir}/${problem.file}` })),
    };
  }

  const notes: string[] = [];
  const has = (path: string) => existsSync(join(root, path));

  // 1. A Halfdesk suite.
  if (has(MANIFEST_FILE)) {
    const text = (await readText(root, MANIFEST_FILE)) ?? '';
    const shaped = isRecord(parseYaml(text)) && hasSuiteShape(parseYaml(text) as Record<string, unknown>, has(RULES_FILE));
    if (shaped) {
      const problems = await suiteProblems(root, text);
      if (!problems) return found('suite', `${MANIFEST_FILE} that loads`);
      return { ok: false, message: "This folder holds a Halfdesk suite that doesn't load. Fix these problems and import it again.", problems };
    }
    notes.push(`${MANIFEST_FILE} isn't a Halfdesk suite; it was read as an ordinary file.`);
  }

  // 2. Marketplaces, unless every entry points at the root plugin (a self-marketplace).
  const codexMarket = ['.agents/plugins/marketplace.json', '.agents/plugins/api_marketplace.json'].find(has);
  const claudeMarket = has('.claude-plugin/marketplace.json') ? '.claude-plugin/marketplace.json' : null;
  const plugin = await pluginKind(root);
  for (const [file, kind] of [
    [codexMarket, 'codexMarketplace'],
    [claudeMarket, 'claudeMarketplace'],
  ] as const) {
    if (!file) continue;
    if (plugin && (await selfMarketplace(root, file))) {
      notes.push(`${file} only lists this plugin itself, so the plugin is imported directly.`);
      continue;
    }
    if (kind === 'codexMarketplace' && claudeMarket) notes.push(`Also has ${claudeMarket}; its plugins are listed too.`);
    return found(kind, file, { notes });
  }

  // 3. Plugins.
  if (plugin) return found(plugin.kind, plugin.why, { notes: [...notes, ...plugin.notes] });

  // 4. Archon workflows.
  const workflows = await archonWorkflows(root);
  if (workflows.length > 0) {
    return found('archonWorkflow', '.archon/workflows/*.yaml', { workflows, entry: workflows.length === 1 ? workflows[0]! : null, notes });
  }

  // 5. A folder holding a Goose recipe.
  for (const name of ['recipe.yaml', 'recipe.json']) {
    if (has(name) && (await fileKind(root, name))?.kind === 'gooseRecipe') return found('gooseRecipe', name, { entry: name, notes });
  }

  // 6. A single skill.
  if (has('SKILL.md')) {
    const skill = parseMarkdown((await readText(root, 'SKILL.md')) ?? '');
    if (typeof skill.data.name === 'string' && typeof skill.data.description === 'string') return found('skill', 'SKILL.md at the root', { notes });
  }

  // 7. An MCP server: a registry server.json, or a folder whose only config is .mcp.json.
  if (has('server.json') && (await fileKind(root, 'server.json'))?.kind === 'mcpServer') {
    return found('mcpServer', 'server.json (MCP registry entry)', { entry: 'server.json', notes });
  }
  if (has('.mcp.json')) {
    const others = (await readdir(root)).filter((name) => !/^(\.mcp\.json|readme(\..*)?|licen[sc]e(\..*)?|notice(\..*)?)$/i.test(name));
    if (others.length === 0) return found('mcpServer', '.mcp.json (the only config)', { entry: '.mcp.json', notes });
  }

  // 8. An agent project.
  const markers = PROJECT_MARKERS.filter(has);
  if (markers.length > 0) return found('agentProject', `${markers.join(', ')} (no plugin manifest)`, { notes });

  return {
    ok: false,
    message:
      'No agent workflow found. Looked for suite.yaml, a plugin or marketplace manifest, .archon/workflows, a Goose recipe, SKILL.md, an MCP server config, and agent folders (.claude, .codex, .opencode, .agents, AGENTS.md).',
    problems: [],
  };
}

/** Why the suite at `root` doesn't load, its manifest's own problems first; null when it loads. */
async function suiteProblems(root: string, manifest: string): Promise<SuiteProblem[] | null> {
  const result = await loadSuite(root);
  if (result.ok) return null;
  const parsed = parseManifest(manifest);
  return parsed.ok ? result.problems : parsed.problems;
}

/** Top-level keys of `suite.yaml`: v2's, and the ones M6d removed (such a suite fails with "Made for an older Halfdesk"). */
const SUITE_KEYS = new Set([...Object.keys(Manifest.shape), 'steps', 'runner', 'coordinator', 'scripts', 'paidActions']);
const ABOUT_KEYS = new Set(['name', 'description', 'version', 'author', 'license']);

/**
 * Whether a `suite.yaml` is a Halfdesk suite's: a name and only suite keys, with something to run (AGENTS.md beside it,
 * or more than the name and the about keys). M6d: a suite may be just a name and AGENTS.md.
 */
function hasSuiteShape(value: Record<string, unknown>, hasRules: boolean): boolean {
  if (typeof value.name !== 'string') return false;
  const keys = Object.keys(value);
  return keys.every((key) => SUITE_KEYS.has(key)) && (hasRules || keys.some((key) => !ABOUT_KEYS.has(key)));
}

/** The kind of a single file, from its content. */
async function fileKind(root: string, path: string): Promise<{ kind: SourceKind; why: string } | null> {
  const text = await readText(root, path);
  if (text === null) return null;
  const name = basename(path).toLowerCase();
  if (name === 'skill.md') {
    const skill = parseMarkdown(text);
    return typeof skill.data.name === 'string' ? { kind: 'skill', why: 'a SKILL.md file' } : null;
  }
  const value = /\.json$/.test(name) ? parseJson(text) : /\.ya?ml$/.test(name) ? parseYaml(text) : null;
  if (!isRecord(value)) return null;
  if (Array.isArray(value.nodes) && typeof value.name === 'string') return { kind: 'archonWorkflow', why: 'YAML with name and nodes' };
  const recipe = isRecord(value.recipe) ? value.recipe : value;
  if (typeof recipe.title === 'string' && typeof recipe.description === 'string' && (recipe.instructions || recipe.prompt)) {
    return { kind: 'gooseRecipe', why: 'YAML with title, description and instructions or prompt' };
  }
  if (isRegistry(value)) return { kind: 'mcpServer', why: 'an MCP registry server.json' };
  if (isMcpMap(value)) return { kind: 'mcpServer', why: 'a JSON file holding an mcpServers map' };
  return null;
}

export function isRegistry(value: Record<string, unknown>): boolean {
  if (typeof value.$schema === 'string' && value.$schema.includes('modelcontextprotocol.io/schemas')) return true;
  return typeof value.name === 'string' && value.name.includes('/') && (Array.isArray(value.packages) || Array.isArray(value.remotes));
}

export function isMcpMap(value: Record<string, unknown>): boolean {
  if (isRecord(value.mcpServers)) return true;
  const entries = Object.values(value);
  return entries.length > 0 && entries.every((entry) => isRecord(entry) && (typeof entry.command === 'string' || typeof entry.url === 'string'));
}

async function pluginKind(root: string): Promise<{ kind: SourceKind; why: string; notes: string[] } | null> {
  const has = (path: string) => existsSync(join(root, path));
  const rootManifest = parseJson((await readText(root, 'plugin.json')) ?? '');
  const portable = isRecord(rootManifest) && typeof rootManifest.$schema === 'string' && rootManifest.$schema.startsWith('https://agent-plugins.org/schemas/');
  const notes: string[] = [];
  if (portable || has('.codex-plugin/plugin.json')) {
    if (has('.claude-plugin/plugin.json')) notes.push('Also has a Claude plugin manifest; both were read.');
    return { kind: 'codexPlugin', why: portable ? 'plugin.json (Agent Plugins format)' : '.codex-plugin/plugin.json', notes };
  }
  if (has('.claude-plugin/plugin.json')) return { kind: 'claudePlugin', why: '.claude-plugin/plugin.json', notes };
  const projectish = ['.claude', '.codex', '.opencode', '.agents', 'AGENTS.md', 'CLAUDE.md'].some(has);
  if (projectish) return null;
  const layout =
    has('hooks/hooks.json') || (await hasMarkdown(join(root, 'agents'))) || (await hasMarkdown(join(root, 'commands'))) || (await hasSkills(root));
  return layout ? { kind: 'claudePlugin', why: 'a plugin layout without a manifest (agents/, commands/, skills/ or hooks/)', notes } : null;
}

async function hasMarkdown(dir: string): Promise<boolean> {
  return isDir(dir) && (await readdir(dir)).some((name) => name.toLowerCase().endsWith('.md'));
}

async function hasSkills(root: string): Promise<boolean> {
  const dir = join(root, 'skills');
  return isDir(dir) && (await readdir(dir)).some((name) => existsSync(join(dir, name, 'SKILL.md')));
}

function isDir(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

async function selfMarketplace(root: string, file: string): Promise<boolean> {
  const value = parseJson((await readText(root, file)) ?? '');
  if (!isRecord(value) || !Array.isArray(value.plugins) || value.plugins.length === 0) return false;
  return value.plugins.every((entry) => {
    if (!isRecord(entry)) return false;
    const source = isRecord(entry.source) ? (entry.source.source === 'local' ? entry.source.path : null) : entry.source;
    return typeof source === 'string' && ['.', './', ''].includes(source.trim());
  });
}

/** `.archon/workflows/*.y?ml`, and one subfolder deep. */
export async function archonWorkflows(root: string): Promise<string[]> {
  const dir = join(root, '.archon', 'workflows');
  if (!isDir(dir)) return [];
  const found: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    if (/\.ya?ml$/i.test(name)) found.push(`.archon/workflows/${name}`);
    else if (isDir(join(dir, name))) {
      for (const inner of (await readdir(join(dir, name))).sort()) {
        if (/\.ya?ml$/i.test(inner)) found.push(`.archon/workflows/${name}/${inner}`);
      }
    }
  }
  const workflows: string[] = [];
  for (const path of found) {
    const value = parseYaml((await readText(root, path)) ?? '');
    if (isRecord(value) && Array.isArray(value.nodes)) workflows.push(path);
  }
  return workflows;
}
