import { existsSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DeclaredBrowser, McpNeed, SuiteDeclares, SuiteHook, SuiteMcpServer, SuiteProblem, SkillInfo } from '@halfdesk/types';
import { z } from 'zod';
import { parseAgentFile, toFields, MANIFEST_FILE } from './load';
import type { Manifest } from './manifest';

/** What a suite declares beyond its agents and workflows (M4): `suite.yaml`'s keys, skills, `.mcp.json`, hooks and `bin/`. */

export const SKILLS_DIR = 'skills';
export const MCP_FILE = '.mcp.json';
export const HOOKS_FILE = 'hooks/hooks.json';
export const BIN_DIR = 'bin';
/** M5: the suite's React dashboard. Its presence makes the suite "Created". */
export const DASHBOARD_DIR = 'dashboard';
/** M5: the rules learned from feedback, one bullet each. */
export const LEARNED_RULES_FILE = 'rules.md';
/** M5: "Your preferences": the parameter values in front matter, and plain sentences every agent follows. */
export const PREFERENCES_FILE = 'preferences.md';

const McpEntry = z.union([
  z.looseObject({
    type: z.literal('stdio').optional(),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
  z.looseObject({
    type: z.enum(['http', 'sse']),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]);
/** Claude's `.mcp.json`. */
const McpFile = z.looseObject({ mcpServers: z.record(z.string().min(1), McpEntry) });

/** Claude's `hooks/hooks.json`: event → matchers → command hooks. Other hook types are kept out. */
const HooksFile = z.looseObject({
  hooks: z.record(
    z.string().min(1),
    z.array(
      z.looseObject({
        matcher: z.string().optional(),
        hooks: z.array(z.looseObject({ type: z.string(), command: z.string().optional() })),
      }),
    ),
  ),
});

export async function readDeclares(
  folder: string,
  parsed: { manifest: Manifest; lineOf: (path: Array<string | number>) => number | null } | null,
  problems: SuiteProblem[],
): Promise<SuiteDeclares> {
  const manifest = parsed?.manifest;
  const lineOf = parsed?.lineOf ?? (() => null);

  for (const id of Object.keys(manifest?.parameters ?? {})) {
    if (manifest?.setup?.[id]) {
      problems.push({ file: MANIFEST_FILE, line: lineOf(['parameters', id]), message: `"${id}" is already a setup field; give the parameter another name.` });
    }
  }

  return {
    author: manifest?.author ?? null,
    license: manifest?.license ?? null,
    minTier: manifest?.minTier ?? null,
    keys: Object.entries(manifest?.keys ?? {}).map(([name, key]) => ({
      name,
      title: key.title ?? name,
      description: key.description ?? null,
      required: key.required ?? true,
      ...(key.secret === false ? { secret: false } : {}),
    })),
    domains: (manifest?.domains ?? []).map((domain) =>
      typeof domain === 'string' ? { host: domain, why: null } : { host: domain.host, why: domain.why ?? null },
    ),
    requirements: {
      tools: manifest?.requirements?.tools ?? [],
      gpu: manifest?.requirements?.gpu ?? 'none',
      notes: manifest?.requirements?.notes ?? null,
      ...(manifest?.requirements?.files ? { files: manifest.requirements.files.map((path) => path.replaceAll('\\', '/')) } : {}),
      ...(manifest?.mcp ? { mcp: mcpNeeds(manifest) } : {}),
    },
    setup: toFields(manifest?.setup),
    skills: await readSkills(folder, problems),
    mcpServers: await readMcpServers(folder, problems),
    hooks: await readHooks(folder, problems),
    hasBin: isDir(join(folder, BIN_DIR)),
    parameters: toFields(manifest?.parameters),
    hasDashboard: isDir(join(folder, DASHBOARD_DIR)),
    ...browserOf(manifest),
  };
}

/** M10: `browser:` as declared: absent when it's off. */
export function browserOf(manifest: Pick<Manifest, 'browser'> | undefined): { browser?: DeclaredBrowser } {
  const browser = manifest?.browser;
  if (!browser) return {};
  return { browser: browser === true ? { why: null, vision: false } : { why: browser.why ?? null, vision: browser.vision ?? false } };
}

/** M6d: the `mcp:` entries, with each tool override as a gate spec. */
export function mcpNeeds(manifest: Pick<Manifest, 'mcp'>): McpNeed[] {
  return Object.entries(manifest.mcp ?? {}).map(([name, need]) => ({
    name,
    title: need.title ?? null,
    why: need.why ?? null,
    tools: Object.fromEntries(
      Object.entries(need.tools ?? {}).map(([tool, override]) => [
        tool,
        override === 'read'
          ? ('read' as const)
          : { gate: { kind: override.gate.kind, label: override.gate.label ?? null, cost: override.gate.cost ? { ...override.gate.cost, per: override.gate.cost.per ?? null } : null } },
      ]),
    ),
    required: need.required ?? true,
  }));
}

function isDir(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

async function readJson(folder: string, file: string, problems: SuiteProblem[]): Promise<unknown | undefined> {
  const path = join(folder, file);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^﻿/, ''));
  } catch (error) {
    problems.push({ file, line: null, message: `This JSON is invalid: ${(error as Error).message}` });
    return undefined;
  }
}

async function readSkills(folder: string, problems: SuiteProblem[]): Promise<SkillInfo[]> {
  const dir = join(folder, SKILLS_DIR);
  if (!isDir(dir)) return [];
  const skills: SkillInfo[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const path = `${SKILLS_DIR}/${name}/SKILL.md`;
    if (!existsSync(join(folder, path))) continue;
    const parsed = parseAgentFile(await readFile(join(folder, path), 'utf8'));
    if (!parsed.ok) {
      problems.push({ file: path, line: parsed.line, message: parsed.message });
      continue;
    }
    skills.push({ name, description: parsed.frontmatter.description?.trim() || null, path });
  }
  return skills;
}

async function readMcpServers(folder: string, problems: SuiteProblem[]): Promise<SuiteMcpServer[]> {
  const value = await readJson(folder, MCP_FILE, problems);
  if (value === undefined) return [];
  const result = McpFile.safeParse(value);
  if (!result.success) {
    problems.push({ file: MCP_FILE, line: null, message: z.prettifyError(result.error).split('\n')[0] ?? 'Invalid MCP config.' });
    return [];
  }
  return Object.entries(result.data.mcpServers).map(([name, entry]): SuiteMcpServer => {
    if ('command' in entry && typeof entry.command === 'string') {
      const args = Array.isArray(entry.args) ? (entry.args as string[]) : [];
      const env = (entry.env as Record<string, string> | undefined) ?? {};
      return { name, type: 'stdio', command: entry.command, args, env };
    }
    const headers = (entry.headers as Record<string, string> | undefined) ?? {};
    return { name, type: 'http', url: String(entry.url), headers };
  });
}

async function readHooks(folder: string, problems: SuiteProblem[]): Promise<SuiteHook[]> {
  const value = await readJson(folder, HOOKS_FILE, problems);
  if (value === undefined) return [];
  const result = HooksFile.safeParse(value);
  if (!result.success) {
    problems.push({ file: HOOKS_FILE, line: null, message: z.prettifyError(result.error).split('\n')[0] ?? 'Invalid hooks file.' });
    return [];
  }
  return Object.entries(result.data.hooks).flatMap(([event, matchers]) =>
    matchers.flatMap((entry) =>
      entry.hooks
        .filter((hook) => hook.type === 'command' && hook.command)
        .map((hook) => ({ event, matcher: entry.matcher ?? null, command: hook.command! })),
    ),
  );
}

/** For a folder that doesn't load: it declares nothing the app can use. */
export const NO_DECLARES: SuiteDeclares = {
  author: null,
  license: null,
  minTier: null,
  keys: [],
  domains: [],
  requirements: { tools: [], gpu: 'none', notes: null },
  setup: [],
  skills: [],
  mcpServers: [],
  hooks: [],
  hasBin: false,
  parameters: [],
  hasDashboard: false,
};
