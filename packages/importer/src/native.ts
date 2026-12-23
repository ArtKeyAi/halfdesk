import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Tier } from '@halfdesk/types';
import { generate, type Feature, type ToolTarget } from 'rulesync';
import { stringify } from 'yaml';
import { asString, asStrings, isRecord, listFiles, parseJson } from './files';
import { parseMarkdown } from './frontmatter';
import { CLAUDE_MODELS, CODEX_EFFORT } from './names';

/**
 * Each agent's native files, from the suite's canonical files, with rulesync (`docs/milestones/m4/runtime.md` A).
 * The importer writes the `.rulesync/` source tree itself into a folder it owns (never the stage, which holds source
 * files and could carry a `rulesync.jsonc`), then calls `generate` once per target with absolute paths.
 * No rules (we write `CLAUDE.md` ourselves), no hooks for any target (the runner passes hooks), no MCP for Claude Code
 * (the canonical `.mcp.json` is already Claude's file) or Codex (it merges a `.codex/config.toml` server with the
 * session's own of the same name, and then refuses to start: `mcpConfig` in the Codex adapter).
 */

const TARGETS: Array<[ToolTarget, Feature[]]> = [
  ['claudecode', ['subagents', 'skills', 'commands']],
  ['codexcli', ['subagents', 'skills']],
  ['opencode', ['subagents', 'skills', 'mcp', 'commands']],
  ['antigravity-cli', ['subagents', 'skills', 'mcp', 'commands']],
];

const WRITES = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const AGY_TOOLS: Record<string, string[]> = {
  Read: ['read_file'], Glob: ['read_file'], Grep: ['read_file'], Edit: ['edit_file'], MultiEdit: ['edit_file'],
  Write: ['write_file'], NotebookEdit: ['edit_file'], Bash: ['run_command', 'manage_task'], WebFetch: ['search_web'], WebSearch: ['search_web'],
};
const AGY_ALL = ['read_file', 'write_file', 'edit_file', 'run_command', 'manage_task', 'search_web'];

/** Writes the native files into `stage`, using `work` (an empty folder the importer owns) for the rulesync source. */
export async function writeNativeFiles(stage: string, work: string): Promise<void> {
  const stageDir = resolve(stage);
  const workDir = resolve(work);
  const source = join(workDir, '.rulesync');
  await rm(workDir, { recursive: true, force: true });
  await mkdir(source, { recursive: true });
  try {
    const files = await listFiles(stageDir);
    let any = false;
    for (const path of files.filter((file) => /^agents\/[^/]+\.md$/i.test(file))) {
      await writeSubagent(stageDir, source, path);
      any = true;
    }
    for (const name of new Set(files.filter((file) => /^skills\/[^/]+\/SKILL\.md$/i.test(file)).map((file) => file.split('/')[1]!))) {
      await writeSkill(stageDir, source, name);
      any = true;
    }
    for (const path of files.filter((file) => /^commands\/[^/]+\.md$/i.test(file))) {
      await writeCommand(stageDir, source, path);
      any = true;
    }
    if (files.includes('.mcp.json')) any = (await writeMcp(stageDir, source)) || any;
    if (!any) return;
    for (const [target, features] of TARGETS) {
      // inputRoot (the folder holding .rulesync/) also anchors rulesync's config lookup away from process.cwd().
      await generate({ targets: [target], features, inputRoot: workDir, outputRoots: [stageDir], silent: true });
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function writeSubagent(stage: string, source: string, path: string): Promise<void> {
  const { data, body } = parseMarkdown(await readFile(join(stage, path), 'utf8'));
  const name = path.slice('agents/'.length, -3);
  const tier = (['fast', 'standard', 'strong'] as const).find((item) => item === data.tier) as Tier | undefined;
  const tools = Array.isArray(data.tools) || typeof data.tools === 'string' ? asStrings(data.tools) : null;
  const maxTurns = typeof data.maxTurns === 'number' ? data.maxTurns : null;
  const readOnly = tools !== null && !tools.some((tool) => WRITES.includes(tool) || tool === 'Bash');

  const claudecode: Record<string, unknown> = {};
  if (tier) claudecode.model = CLAUDE_MODELS[tier];
  if (tools) claudecode.tools = tools.join(', ');
  if (maxTurns) claudecode.maxTurns = maxTurns;
  const codexcli: Record<string, unknown> = {};
  if (tier) codexcli.model_reasoning_effort = CODEX_EFFORT[tier];
  if (readOnly) codexcli.sandbox_mode = 'read-only';
  const opencode: Record<string, unknown> = {};
  if (tools) {
    const permission: Record<string, string> = {};
    if (!tools.some((tool) => WRITES.includes(tool))) permission.edit = 'deny';
    if (!tools.includes('Bash')) permission.bash = 'deny';
    if (Object.keys(permission).length > 0) opencode.permission = permission;
  }
  if (maxTurns) opencode.steps = maxTurns;
  const agy = tools ? [...new Set(tools.flatMap((tool) => AGY_TOOLS[tool] ?? []))] : AGY_ALL;

  const frontmatter: Record<string, unknown> = {
    targets: ['*'],
    name,
    description: asString(data.description) ?? `The ${name} agent.`,
    ...(Object.keys(claudecode).length > 0 ? { claudecode } : {}),
    ...(Object.keys(codexcli).length > 0 ? { codexcli } : {}),
    ...(Object.keys(opencode).length > 0 ? { opencode } : {}),
    'antigravity-cli': { tools: agy.length > 0 ? agy : ['read_file'] },
  };
  await writeMarkdown(join(source, 'subagents', `${name}.md`), frontmatter, body);
}

async function writeSkill(stage: string, source: string, name: string): Promise<void> {
  const from = join(stage, 'skills', name);
  const to = join(source, 'skills', name);
  await cp(from, to, { recursive: true });
  const { data, body } = parseMarkdown(await readFile(join(from, 'SKILL.md'), 'utf8'));
  const claudecode: Record<string, unknown> = {};
  for (const key of ['allowed-tools', 'argument-hint', 'when_to_use', 'disable-model-invocation', 'user-invocable', 'model']) {
    if (data[key] !== undefined) claudecode[key] = data[key];
  }
  const frontmatter: Record<string, unknown> = {
    name,
    description: asString(data.description) ?? `The ${name} skill.`,
    targets: ['*'],
    ...(asString(data.license) ? { license: data.license } : {}),
    ...(typeof data.compatibility === 'string' ? { compatibility: data.compatibility } : {}),
    ...(isRecord(data.metadata) ? { metadata: data.metadata } : {}),
    ...(Object.keys(claudecode).length > 0 ? { claudecode } : {}),
  };
  await writeMarkdown(join(to, 'SKILL.md'), frontmatter, body);
}

async function writeCommand(stage: string, source: string, path: string): Promise<void> {
  const { data, body } = parseMarkdown(await readFile(join(stage, path), 'utf8'));
  const claudecode: Record<string, unknown> = {};
  for (const key of ['argument-hint', 'allowed-tools', 'model']) if (data[key] !== undefined) claudecode[key] = data[key];
  const frontmatter: Record<string, unknown> = {
    targets: ['*'],
    ...(asString(data.description) ? { description: data.description } : {}),
    ...(Object.keys(claudecode).length > 0 ? { claudecode } : {}),
  };
  await writeMarkdown(join(source, 'commands', path.slice('commands/'.length)), frontmatter, body);
}

/** The suite's MCP servers for the other agents. Their CLIs don't know `${CLAUDE_PLUGIN_ROOT}`; the folder is their cwd. */
async function writeMcp(stage: string, source: string): Promise<boolean> {
  const value = parseJson(await readFile(join(stage, '.mcp.json'), 'utf8'));
  if (!isRecord(value) || !isRecord(value.mcpServers) || Object.keys(value.mcpServers).length === 0) return false;
  const text = JSON.stringify({ mcpServers: value.mcpServers }, null, 2).replaceAll('${CLAUDE_PLUGIN_ROOT}/', './').replaceAll('${CLAUDE_PLUGIN_ROOT}', '.');
  await writeFile(join(source, 'mcp.jsonc'), `${text}\n`);
  return true;
}

async function writeMarkdown(path: string, frontmatter: Record<string, unknown>, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `---\n${stringify(frontmatter).trimEnd()}\n---\n${body.trim()}\n`);
}
