import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import {
  DEFAULT_WORKFLOW,
  type AgentPolicy,
  type DeclaredCollection,
  type GateSpec,
  type InputField,
  type McpNeed,
  type SuiteDeclares,
  type SuiteProblem,
  type Role,
  type Tier,
} from '@halfdesk/types';
import { isMap, isScalar, LineCounter, parseDocument, type Document } from 'yaml';
import { ZodError } from 'zod';
import { mcpNeeds, readDeclares } from './declares';
import {
  AgentFrontmatter,
  BROWSER_SERVER,
  BUNDLE_KEY,
  frontmatterTier,
  LegacySetupFields,
  looksLikeSetupFields,
  Manifest,
  NOT_ACTION_DIRS,
  OUTCOMES_COLLECTION,
  type ManifestGate,
} from './manifest';
import { declaredKeyNames, onboardingProblems } from './onboarding';
import { checkReservations } from './safety/reserve';

/** Reads a suite folder into one validated value (M6d `suite.yaml` v2: actions, bundles, outputs, MCP, saved tasks). */

export const MANIFEST_FILE = 'suite.yaml';
/** The manifest of a suite made before the rename (M6d). It doesn't load: the folder is imported again instead. */
export const LEGACY_MANIFEST_FILE = 'pipeline.yaml';
export const RULES_FILE = 'AGENTS.md';
export const AGENTS_DIR = 'agents';

/** M6d: a manifest that uses removed keys (steps, scripts, a runner…) or a folder with only `pipeline.yaml`. */
export const OLDER_HALFDESK = 'Made for an older Halfdesk: remove this AI Suite and import it again.';
export const STEPS_GONE = 'Steps are gone; the orchestrator runs AGENTS.md.';

export interface AgentFile {
  name: string;
  /** Relative to the suite folder, with forward slashes. */
  file: string;
  description: string | null;
  /** From `tier` or Claude's `model` alias; null when the file doesn't say. */
  tier: Tier | null;
  /** M6b: the front matter's `role`, and its `model` as a hint; null when the file doesn't say. */
  role?: Role | null;
  model?: string | null;
  /** The instructions: the file without its frontmatter. */
  body: string;
  /** Hash of the whole file, for estimates and safety pins. */
  hash: string;
}

/** M6d: a declared action: a file from the suite folder (`script`), or one MCP tool (`mcp`). */
export interface SuiteAction {
  name: string;
  title: string;
  description: string | null;
  kind: 'script' | 'mcp';
  /** A script action's file, relative with forward slashes. */
  run: string | null;
  args: string[];
  mcp: { server: string; tool: string; args: Record<string, unknown> } | null;
  inputs: InputField[];
  quick: boolean;
  gate: GateSpec | null;
  /** Keys only this action gets, after its gate. */
  keys: string[];
  /** Keys it can't run without: it doesn't start while one isn't set up. */
  needs: string[];
  timeoutSeconds: number;
  /** sha256 of a script action's file, or null (an MCP action, or a missing file: a problem). */
  hash: string | null;
}

/** M6d: one part of a bundle item, as declared. */
export interface BundlePartSpec {
  /** Relative to the item folder; may hold `*` and `**`. */
  file: string;
  title: string;
  optional: boolean;
  /** The subagent that writes it, when declared. */
  by: string | null;
}

/** M6d: a declared bundle: one folder per item. */
export interface BundleSpec {
  name: string;
  title: string;
  description: string | null;
  /** The folder pattern, such as `posts/{slug}`. */
  path: string;
  /** The `{key}` segment's name (`slug`). */
  key: string;
  primary: string | null;
  meta: string | null;
  collection: string | null;
  parts: BundlePartSpec[];
}

export interface Suite {
  folder: string;
  name: string;
  description: string | null;
  hasManifest: boolean;
  /** The default run's inputs. */
  inputs: InputField[];
  agents: AgentFile[];
  /** `AGENTS.md`, the SOP, when the folder has one. */
  rules: string | null;
  version: string | null;
  /** Keys, domains, setup fields, skills, MCP servers, hooks (M4). */
  declares: SuiteDeclares;
  /** The saved tasks, `default` (the SOP) first when the suite has one. */
  workflows: Workflow[];
  /** M5b: per-subagent policy from `agents:`. */
  agentPolicies: AgentPolicy[];
  /** M6d: actions from `actions:`, with the hash of each script's file. */
  actions: SuiteAction[];
  /** M5b: record collections from `collections:`. */
  collections: DeclaredCollection[];
  /** M6d: bundles, output globs and MCP needs (with tool overrides). */
  bundles: BundleSpec[];
  outputs: string[];
  mcp: McpNeed[];
}

/** A saved task: an orchestrator runs its instructions (the SOP for `default`) with the subagents it may use. */
export interface Workflow {
  id: string;
  title: string;
  description: string | null;
  inputs: InputField[];
  /** Null for the default workflow: the SOP (`AGENTS.md`). */
  instructions: string | null;
  /** The subagents it may use. */
  agents: string[];
  tier: Tier | null;
  /** M6b: the orchestrator's model hint. */
  model: string | null;
  maxTurns: number;
}

export const DEFAULT_ACTION_TIMEOUT_S = 600;
export const DEFAULT_WORKFLOW_TITLE = 'Run the SOP';

/** M6d: a run's turn cap: two turns per subagent, at least 20 and at most 100. */
export const defaultTurns = (subagents: number): number => Math.min(100, Math.max(20, 2 * subagents));

export type LoadResult = { ok: true; suite: Suite } | { ok: false; problems: SuiteProblem[]; name: string };

/** File names Windows reserves, with or without an extension. */
export const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** The one input a suite without inputs gets: what this run should do. */
const REQUEST_INPUT: InputField = {
  id: 'request',
  type: 'longText',
  title: 'Request',
  description: 'What this run should do.',
  required: false,
  default: null,
  options: [],
};

export async function loadSuite(folder: string): Promise<LoadResult> {
  const problems: SuiteProblem[] = [];
  const fallbackName = basename(folder);

  const agents = await loadAgents(folder, problems);
  const rules = await readOptional(join(folder, RULES_FILE));
  const manifestText = await readOptional(join(folder, MANIFEST_FILE));

  if (manifestText === null) {
    if (existsSync(join(folder, LEGACY_MANIFEST_FILE))) {
      return { ok: false, name: fallbackName, problems: [{ file: LEGACY_MANIFEST_FILE, line: null, message: OLDER_HALFDESK }] };
    }
    if (rules === null && agents.length === 0) {
      return {
        ok: false,
        name: fallbackName,
        problems: [{ file: '.', line: null, message: 'Not an AI Suite: there is no suite.yaml, AGENTS.md or agents folder.' }],
      };
    }
    const declares = await readDeclares(folder, null, problems);
    if (problems.length > 0) return { ok: false, name: fallbackName, problems };
    const plugin = await readPluginJson(folder);
    const name = plugin?.name ?? firstHeading(rules) ?? fallbackName;
    return {
      ok: true,
      suite: {
        folder,
        name,
        description: plugin?.description ?? null,
        hasManifest: false,
        inputs: [REQUEST_INPUT],
        agents,
        rules,
        version: null,
        declares,
        workflows: [defaultWorkflow(agents, [REQUEST_INPUT])],
        agentPolicies: [],
        actions: [],
        collections: [],
        bundles: [],
        outputs: [],
        mcp: [],
      },
    };
  }

  const parsed = parseManifest(manifestText);
  if (!parsed.ok) return { ok: false, name: fallbackName, problems: [...parsed.problems, ...problems] };
  const { manifest, lineOf } = parsed;

  const known = new Set(agents.map((agent) => agent.name));
  const declares = await readDeclares(folder, { manifest, lineOf }, problems);
  const mcp = mcpNeeds(manifest);
  const servers = new Set([...mcp.map((need) => need.name), ...declares.mcpServers.map((server) => server.name)]);
  if (declares.browser && servers.has(BROWSER_SERVER)) {
    const at = mcp.some((need) => need.name === BROWSER_SERVER) ? ['mcp', BROWSER_SERVER] : ['browser'];
    problems.push({ file: MANIFEST_FILE, line: lineOf(at), message: `The MCP server name "${BROWSER_SERVER}" is the browser's when the suite has browser:. Give your server another name.` });
  }
  problems.push(...onboardingProblems(manifest, servers, lineOf));
  const actions = await loadActions(folder, manifest, servers, lineOf, problems);
  const agentPolicies = parsePolicies(manifest, known, servers, lineOf, problems);
  const collections = parseCollections(manifest, lineOf, problems);
  const bundles = parseBundles(manifest, collections, known, lineOf, problems);
  const outcomes = toFields(manifest.outcomes);
  const inputs = toFields(manifest.inputs);
  const defaultInputs = inputs.length > 0 ? inputs : [REQUEST_INPUT];

  const workflows: Workflow[] = [];
  if (rules !== null) workflows.push(defaultWorkflow(agents, defaultInputs));
  for (const [id, workflow] of Object.entries(manifest.workflows ?? {})) {
    const at = ['workflows', id];
    if (id === DEFAULT_WORKFLOW) {
      problems.push({ file: MANIFEST_FILE, line: lineOf(at), message: '"default" is the SOP (AGENTS.md). Give this workflow another name.' });
      continue;
    }
    for (const agent of workflow.agents ?? []) {
      if (!known.has(agent)) problems.push({ file: MANIFEST_FILE, line: lineOf([...at, 'agents']), message: `There is no ${AGENTS_DIR}/${agent}.md.` });
    }
    const subagents = workflow.agents ?? agents.map((agent) => agent.name);
    workflows.push({
      id,
      title: workflow.title ?? id,
      description: workflow.description ?? null,
      inputs: toFields(workflow.inputs),
      instructions: workflow.instructions,
      agents: subagents,
      tier: workflow.tier ?? null,
      model: workflow.model ?? null,
      maxTurns: workflow.maxTurns ?? defaultTurns(subagents.length),
    });
  }
  if (workflows.length === 0) {
    problems.push({ file: MANIFEST_FILE, line: null, message: `Nothing to run: add ${RULES_FILE}, the SOP the orchestrator follows, or a workflow.` });
  }
  if (problems.length > 0) return { ok: false, name: manifest.name, problems };

  const suite: Suite = {
    folder,
    name: manifest.name,
    description: manifest.description ?? null,
    hasManifest: true,
    inputs: defaultInputs,
    agents,
    rules,
    version: manifest.version ?? null,
    // The M5b and M6 lists appear only when declared.
    declares: {
      ...declares,
      ...(actions.length > 0 ? { actions: actions.map(({ name, title, gate, keys, quick }) => ({ name, title, gate, keys, quick })) } : {}),
      ...(agentPolicies.length > 0 ? { agentPolicies } : {}),
      ...(collections.length > 0 ? { collections } : {}),
      ...(outcomes.length > 0 ? { outcomes } : {}),
    },
    workflows,
    agentPolicies,
    actions,
    collections,
    bundles,
    outputs: (manifest.outputs ?? []).map((path) => path.replaceAll('\\', '/')),
    mcp,
  };
  for (const problem of checkReservations(suite)) {
    problems.push({ file: MANIFEST_FILE, line: problem.path ? lineOf(problem.path) : null, message: problem.message });
  }
  if (problems.length > 0) return { ok: false, name: manifest.name, problems };
  return { ok: true, suite };
}

/** The default workflow: the SOP (`AGENTS.md`) over every subagent, with the default run's inputs. */
function defaultWorkflow(agents: AgentFile[], inputs: InputField[]): Workflow {
  return {
    id: DEFAULT_WORKFLOW,
    title: DEFAULT_WORKFLOW_TITLE,
    description: null,
    inputs,
    instructions: null,
    agents: agents.map((agent) => agent.name),
    tier: null,
    model: null,
    maxTurns: defaultTurns(agents.length),
  };
}

type LineOf = (path: Array<string | number>) => number | null;

const INPUT_REFERENCE = /\{\{\s*inputs\.([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

export function gateOf(gate: ManifestGate | undefined): GateSpec | null {
  if (!gate) return null;
  return { kind: gate.kind, label: gate.label ?? null, cost: gate.cost ? { ...gate.cost, per: gate.cost.per ?? null } : null };
}

/**
 * Why a file can't be an action's `run`, or null: it must be a file inside the suite folder (links included), outside
 * the app's data, git and the agents' own config.
 */
export function actionPathProblem(folder: string, path: string): string | null {
  const parts = path.split('/');
  if (parts.includes('..') || parts.includes('') || NOT_ACTION_DIRS.has(parts[0]!)) return `"${path}" can't be run: use a file of the suite.`;
  const full = join(folder, path);
  if (!existsSync(full) || !statSync(full).isFile()) return `There is no ${path}.`;
  const inside = relative(realpathSync.native(folder), realpathSync.native(full));
  if (!inside || inside.startsWith('..') || /^[A-Za-z]:/.test(inside)) return `"${path}" points outside the suite folder.`;
  return null;
}

/** Templated strings in an action's args (or an MCP action's string args), for the input check. */
function templates(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(templates);
  if (value && typeof value === 'object') return Object.values(value).flatMap(templates);
  return [];
}

async function loadActions(folder: string, manifest: Manifest, servers: Set<string>, lineOf: LineOf, problems: SuiteProblem[]): Promise<SuiteAction[]> {
  const actions: SuiteAction[] = [];
  const keyNames = declaredKeyNames(manifest);
  for (const [name, action] of Object.entries(manifest.actions ?? {})) {
    const at = ['actions', name];
    const path = action.run?.replaceAll('\\', '/') ?? null;
    const problem = path ? actionPathProblem(folder, path) : null;
    if (problem) problems.push({ file: MANIFEST_FILE, line: lineOf([...at, 'run']), message: problem });
    if (action.mcp && !servers.has(action.mcp.server)) {
      problems.push({ file: MANIFEST_FILE, line: lineOf([...at, 'mcp', 'server']), message: `There is no MCP server "${action.mcp.server}" in .mcp.json or under mcp.` });
    }
    for (const field of ['keys', 'needs'] as const) {
      for (const key of action[field] ?? []) {
        // M11: `needs` may also name a service, met by its MCP sign-in or its key.
        const known = keyNames.has(key) || (field === 'needs' && Object.hasOwn(manifest.services ?? {}, key));
        if (!known) problems.push({ file: MANIFEST_FILE, line: lineOf([...at, field]), message: `${key} isn't declared under keys.` });
      }
    }
    const inputs = toFields(action.inputs);
    for (const text of templates([action.args ?? [], action.mcp?.args ?? {}])) {
      for (const match of text.matchAll(INPUT_REFERENCE)) {
        if (!inputs.some((input) => input.id === match[1])) {
          problems.push({ file: MANIFEST_FILE, line: lineOf([...at, action.args ? 'args' : 'mcp']), message: `{{inputs.${match[1]}}} names no input of this action.` });
        }
      }
    }
    const bytes = path && !problem ? await readFile(join(folder, path)) : null;
    actions.push({
      name,
      title: action.title ?? name,
      description: action.description ?? null,
      kind: action.mcp ? 'mcp' : 'script',
      run: path,
      args: action.args ?? [],
      mcp: action.mcp ? { server: action.mcp.server, tool: action.mcp.tool, args: action.mcp.args ?? {} } : null,
      inputs,
      quick: action.quick ?? false,
      gate: gateOf(action.gate),
      keys: action.keys ?? [],
      needs: action.needs ?? [],
      timeoutSeconds: action.timeout ?? DEFAULT_ACTION_TIMEOUT_S,
      hash: bytes ? createHash('sha256').update(bytes).digest('hex') : null,
    });
  }
  return actions;
}

function parsePolicies(manifest: Manifest, known: Set<string>, servers: Set<string>, lineOf: LineOf, problems: SuiteProblem[]): AgentPolicy[] {
  const keyNames = declaredKeyNames(manifest);
  return Object.entries(manifest.agents ?? {}).map(([agent, policy]) => {
    const at = ['agents', agent];
    if (!known.has(agent)) problems.push({ file: MANIFEST_FILE, line: lineOf(at), message: `There is no ${AGENTS_DIR}/${agent}.md.` });
    for (const key of policy.keys ?? []) {
      if (!keyNames.has(key)) problems.push({ file: MANIFEST_FILE, line: lineOf([...at, 'keys']), message: `${key} isn't declared under keys.` });
    }
    for (const server of policy.mcp ?? []) {
      if (!servers.has(server)) {
        problems.push({ file: MANIFEST_FILE, line: lineOf([...at, 'mcp']), message: `There is no MCP server "${server}" in .mcp.json or under mcp.` });
      }
    }
    return {
      agent,
      gate: gateOf(policy.gate),
      tier: policy.tier ?? null,
      locks: policy.locks ?? [],
      keys: policy.keys ?? [],
      mcp: policy.mcp ?? [],
      ...(policy.role ? { role: policy.role } : {}),
      ...(policy.model ? { model: policy.model } : {}),
    };
  });
}

function parseCollections(manifest: Manifest, lineOf: LineOf, problems: SuiteProblem[]): DeclaredCollection[] {
  return Object.entries(manifest.collections ?? {}).map(([name, collection]) => {
    if (name === OUTCOMES_COLLECTION) {
      problems.push({ file: MANIFEST_FILE, line: lineOf(['collections', name]), message: `"${name}" is reserved for run outcomes. Give this collection another name.` });
    }
    if (collection.key && !collection.fields[collection.key]) {
      problems.push({ file: MANIFEST_FILE, line: lineOf(['collections', name, 'key']), message: `The key "${collection.key}" isn't one of the fields.` });
    }
    return { name, title: collection.title ?? name, description: collection.description ?? null, key: collection.key ?? null, fields: toFields(collection.fields) };
  });
}

function parseBundles(manifest: Manifest, collections: DeclaredCollection[], known: Set<string>, lineOf: LineOf, problems: SuiteProblem[]): BundleSpec[] {
  return Object.entries(manifest.bundles ?? {}).map(([name, bundle]) => {
    const at = ['bundles', name];
    const path = bundle.path.replaceAll('\\', '/');
    const key = path.split('/').map((part) => BUNDLE_KEY.exec(part)?.[1]).find((part) => part !== undefined) ?? 'key';
    if (bundle.collection && !collections.some((collection) => collection.name === bundle.collection)) {
      problems.push({ file: MANIFEST_FILE, line: lineOf([...at, 'collection']), message: `There is no collection "${bundle.collection}".` });
    }
    const parts = (bundle.parts ?? []).map((part): BundlePartSpec => {
      const entry = typeof part === 'string' ? { file: part } : part;
      const file = entry.file.replaceAll('\\', '/');
      return { file, title: ('title' in entry && entry.title) || file, optional: ('optional' in entry && entry.optional) || false, by: ('by' in entry && entry.by) || null };
    });
    for (const part of parts) {
      if (part.by && !known.has(part.by)) problems.push({ file: MANIFEST_FILE, line: lineOf([...at, 'parts']), message: `There is no ${AGENTS_DIR}/${part.by}.md.` });
    }
    return {
      name,
      title: bundle.title ?? name,
      description: bundle.description ?? null,
      path,
      key,
      primary: bundle.primary?.replaceAll('\\', '/') ?? null,
      meta: bundle.meta?.replaceAll('\\', '/') ?? null,
      collection: bundle.collection ?? null,
      parts,
    };
  });
}

/** `inputs` and `setup` entries as the app's fields. */
export function toFields(entries: Manifest['inputs']): InputField[] {
  return Object.entries(entries ?? {}).map(([id, input]) => ({
    id,
    type: input.type,
    title: input.title ?? id,
    description: input.description ?? null,
    required: input.required ?? false,
    default: input.default ?? null,
    options: input.options ?? [],
  }));
}

// ---- suite.yaml ----------------------------------------------------------------------------

type ManifestResult =
  | { ok: true; manifest: Manifest; lineOf: (path: Array<string | number>) => number | null }
  | { ok: false; problems: SuiteProblem[] };

/** Top-level keys M6d removed, in the order they're reported. */
const REMOVED_KEYS = ['steps', 'runner', 'coordinator', 'scripts', 'paidActions'] as const;

/**
 * The first key M6d removed (`REMOVED_KEYS`, `requirements.mcp`, a workflow's `steps` or `outputs`), as one problem
 * on that key. Null when there is none.
 */
function removedKeyProblem(value: unknown, lineOf: LineOf): SuiteProblem | null {
  if (!value || typeof value !== 'object') return null;
  const manifest = value as Record<string, unknown>;
  const found: Array<Array<string | number>> = REMOVED_KEYS.filter((key) => key in manifest).map((key) => [key]);
  const requirements = manifest.requirements;
  if (requirements && typeof requirements === 'object' && 'mcp' in requirements) found.push(['requirements', 'mcp']);
  const workflows = manifest.workflows;
  if (workflows && typeof workflows === 'object') {
    for (const [id, workflow] of Object.entries(workflows)) {
      if (!workflow || typeof workflow !== 'object') continue;
      for (const key of ['steps', 'outputs']) if (key in workflow) found.push(['workflows', id, key]);
    }
  }
  const first = found[0];
  if (!first) return null;
  const steps = found.some((path) => path.at(-1) === 'steps');
  return { file: MANIFEST_FILE, line: lineOf(first), message: steps ? `${OLDER_HALFDESK} ${STEPS_GONE}` : OLDER_HALFDESK };
}

export function parseManifest(text: string): ManifestResult {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false, uniqueKeys: true });
  if (doc.errors.length > 0) {
    return {
      ok: false,
      problems: doc.errors.map((error) => ({
        file: MANIFEST_FILE,
        line: error.linePos?.[0].line ?? lines.linePos(error.pos[0]).line,
        message: error.message.split('\n')[0] ?? 'This YAML is invalid.',
      })),
    };
  }
  const lineOf = (path: Array<string | number>) => nodeLine(doc, lines, path);
  const value: unknown = doc.toJS() ?? {};
  // The removed key's own line, not its value's.
  const removed = removedKeyProblem(value, (path) => keyLine(doc, lines, path.slice(0, -1), String(path.at(-1))) ?? lineOf(path));
  if (removed) return { ok: false, problems: [removed] };
  const result = safeParseManifest(value);
  if (!result.success) return { ok: false, problems: zodProblems(result.error, lineOf, doc, lines) };
  return { ok: true, manifest: result.data, lineOf };
}

/**
 * `Manifest.safeParse`, with one fix to the problems. M11: `setup:` is either the setup chat's questions or the older
 * map of fields, and zod reports a broken older map as the newer form's unknown keys. When it looks like the older map,
 * its problems come from the older schema alone.
 */
export function safeParseManifest(value: unknown): ReturnType<typeof Manifest.safeParse> {
  const result = Manifest.safeParse(value);
  const setup = value && typeof value === 'object' ? (value as Record<string, unknown>)['setup'] : undefined;
  if (result.success || !looksLikeSetupFields(setup)) return result;
  const legacy = LegacySetupFields.safeParse(setup);
  const others = result.error.issues.filter((issue) => issue.path[0] !== 'setup');
  const own = legacy.success ? [] : legacy.error.issues.map((issue) => ({ ...issue, path: ['setup', ...issue.path] }));
  return { success: false, error: new ZodError([...others, ...own]) } as ReturnType<typeof Manifest.safeParse>;
}

function nodeLine(doc: Document, lines: LineCounter, path: Array<string | number>): number | null {
  for (let depth = path.length; depth >= 0; depth--) {
    const node = depth === 0 ? doc.contents : doc.getIn(path.slice(0, depth), true);
    const range = (node as { range?: [number, number, number] } | null | undefined)?.range;
    if (range) return lines.linePos(range[0]).line;
  }
  return null;
}

function zodProblems(
  error: ZodError,
  lineOf: (path: Array<string | number>) => number | null,
  doc: Document,
  lines: LineCounter,
): SuiteProblem[] {
  return error.issues.map((issue) => {
    const path = issue.path.filter((part): part is string | number => typeof part !== 'symbol');
    if (issue.code === 'unrecognized_keys') {
      const key = issue.keys[0] ?? '';
      return { file: MANIFEST_FILE, line: keyLine(doc, lines, path, key) ?? lineOf(path), message: `Unknown key "${issue.keys.join('", "')}".` };
    }
    const where = path.length > 0 ? `${path.join('.')}: ` : '';
    return { file: MANIFEST_FILE, line: lineOf(path), message: `${where}${issue.message}` };
  });
}

function keyLine(doc: Document, lines: LineCounter, path: Array<string | number>, key: string): number | null {
  const node = path.length === 0 ? doc.contents : doc.getIn(path, true);
  if (!isMap(node)) return null;
  const pair = node.items.find((item) => isScalar(item.key) && item.key.value === key);
  const range = (pair?.key as { range?: [number, number, number] } | undefined)?.range;
  return range ? lines.linePos(range[0]).line : null;
}

// ---- agents/*.md ------------------------------------------------------------------------------

async function loadAgents(folder: string, problems: SuiteProblem[]): Promise<AgentFile[]> {
  const dir = join(folder, AGENTS_DIR);
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.md')).sort();
  const agents: AgentFile[] = [];
  for (const fileName of names) {
    const file = `${AGENTS_DIR}/${fileName}`;
    const text = await readFile(join(dir, fileName), 'utf8');
    const parsed = parseAgentFile(text);
    if (!parsed.ok) {
      problems.push({ file, line: parsed.line, message: parsed.message });
      continue;
    }
    agents.push({
      name: fileName.slice(0, -3),
      file,
      description: parsed.frontmatter.description?.trim() || null,
      tier: frontmatterTier(parsed.frontmatter),
      role: parsed.frontmatter.role ?? null,
      model: parsed.frontmatter.model?.trim() || null,
      body: parsed.body,
      hash: createHash('sha256').update(text).digest('hex'),
    });
  }
  return agents;
}

type AgentParse =
  | { ok: true; frontmatter: AgentFrontmatter; body: string }
  | { ok: false; line: number | null; message: string };

/** Splits a Claude-style agent file into its YAML frontmatter and its instructions. */
export function parseAgentFile(text: string): AgentParse {
  const normalized = text.replace(/^﻿/, '').replaceAll('\r\n', '\n');
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  if (!match) return { ok: true, frontmatter: {}, body: normalized.trim() };
  const lines = new LineCounter();
  const doc = parseDocument(match[1] ?? '', { lineCounter: lines, prettyErrors: false });
  if (doc.errors.length > 0) {
    const error = doc.errors[0]!;
    return { ok: false, line: lines.linePos(error.pos[0]).line + 1, message: `Frontmatter: ${error.message.split('\n')[0]}` };
  }
  const result = AgentFrontmatter.safeParse(doc.toJS() ?? {});
  if (!result.success) {
    const issue = result.error.issues[0]!;
    return { ok: false, line: null, message: `Frontmatter: ${issue.path.join('.')} ${issue.message}`.trim() };
  }
  return { ok: true, frontmatter: result.data, body: normalized.slice(match[0].length).trim() };
}

// ---- helpers ----------------------------------------------------------------------------------

export async function readOptional(path: string): Promise<string | null> {
  return existsSync(path) ? readFile(path, 'utf8') : null;
}

/** A Claude plugin's own name and description, when the folder is one. */
async function readPluginJson(folder: string): Promise<{ name: string | null; description: string | null } | null> {
  const text = await readOptional(join(folder, '.claude-plugin', 'plugin.json'));
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as { name?: unknown; description?: unknown };
    return {
      name: typeof value.name === 'string' && value.name ? value.name : null,
      description: typeof value.description === 'string' && value.description ? value.description : null,
    };
  } catch {
    return null;
  }
}

function firstHeading(markdown: string | null): string | null {
  const match = markdown ? /^#\s+(.+)$/m.exec(markdown) : null;
  return match?.[1]?.trim() || null;
}
