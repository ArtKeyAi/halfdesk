import {
  DEFAULT_WORKFLOW,
  type ActionInput,
  type AgentInput,
  type BundleInput,
  type EditOp,
  type GateInput,
  type InputField,
  type InputValues,
  type SuiteProblem,
  type Tier,
  type ToolOverrideInput,
  type WorkflowInput,
} from '@halfdesk/types';
import { Document, isMap, parseDocument } from 'yaml';
import { LEARNED_RULES_FILE, MCP_FILE } from '../declares';
import { cleanRules, parseRules, printRules, ruleProblems } from '../learn/rules';
import { AGENTS_DIR, MANIFEST_FILE, RULES_FILE } from '../load';
import { AgentName, OUTCOMES_COLLECTION, WorkflowId } from '../manifest';
import { isLogPath } from '../records';
import { withProse } from './sop';
import { setTopLevelBlock } from './yaml';

export { generatedText, sopProse, SOP_MARKERS, withProse } from './sop';

/**
 * The editor's typed edits (M6 "Editing without chat"), applied to texts: `suite.yaml` one top-level block at a
 * time (every byte outside the block stays), agent files with their untouched front matter kept byte for byte, and raw
 * files. Pure: the orchestrator reads the files, writes the result to a staged copy and loads it before anything is
 * kept. M6d: workflows are saved tasks, and the SOP (AGENTS.md's prose), actions, bundles, outputs and MCP tool
 * overrides have ops of their own. The orchestrator then rewrites AGENTS.md's generated section from the loaded copy.
 */

/** A task run's fields, for `workflow.fromTask`. */
export interface TaskSource {
  title: string;
  instruction: string;
  /** Null: the task could use no subagents. */
  agents: string[] | null;
  tier: Tier | null;
  maxTurns: number | null;
  inputs: InputValues;
}

export interface EditSource {
  /** `suite.yaml`, or null when the folder has none. */
  manifestText: string | null;
  /** The current text of every other path the ops read (`pathsToRead`); null for a file that doesn't exist. */
  files: ReadonlyMap<string, string | null>;
  /** `workflow.fromTask`'s runs, by run id. */
  tasks?: ReadonlyMap<string, TaskSource>;
}

export interface EditOptions {
  /**
   * More reasons a path can't be written (the orchestrator adds the dashboard's check: Windows names, characters).
   * The generated files, `.git`, `..`, absolute paths and record logs are always refused here.
   */
  pathProblem?: (path: string) => string | null;
}

export type EditOutcome =
  | {
      ok: true;
      /** The new `suite.yaml` (null: none). */
      manifestText: string | null;
      /** Every other file to write (its text) or delete (null), by path. */
      writes: Map<string, string | null>;
      /** One line per op, for History. */
      lines: string[];
    }
  | { ok: false; problems: SuiteProblem[] };

/** Files the app generates for each agent; never written. The same list as `@halfdesk/dashboard`'s `GENERATED_PATHS`, which can't be imported here (that package depends on this one). */
export const GENERATED_FILES = ['CLAUDE.md', 'opencode.jsonc', '.claude/', '.codex/', '.opencode/', '.agents/'] as const;

export const agentPath = (name: string) => `${AGENTS_DIR}/${name}.md`;

/** The paths the ops read besides `suite.yaml`, so the caller can pass their texts in `files`. */
export function pathsToRead(ops: EditOp[]): string[] {
  const paths = new Set<string>([LEARNED_RULES_FILE]);
  for (const op of ops) {
    if (op.op === 'agent.set' || op.op === 'agent.remove') paths.add(agentPath(op.name));
    if (op.op === 'file.write' || op.op === 'file.delete') paths.add(normal(op.path));
    if (op.op === 'file.rename') {
      paths.add(normal(op.from));
      paths.add(normal(op.to));
    }
    if (op.op === 'sop.set') paths.add(RULES_FILE);
    if (op.op === 'tool.set') paths.add(MCP_FILE);
  }
  paths.delete(MANIFEST_FILE);
  return [...paths];
}

const normal = (path: string) => path.replaceAll('\\', '/');

/** A file the app generates for each agent (relative, forward slashes; case ignored, as on Windows). */
export function isGeneratedPath(path: string): boolean {
  const lower = path.toLowerCase();
  return GENERATED_FILES.some((generated) => {
    const name = generated.toLowerCase();
    return name.endsWith('/') ? lower === name.slice(0, -1) || lower.startsWith(name) : lower === name;
  });
}

/** A record log: any file in a collection's folder under `data/` (`collections` are the declared names), or a log's name. */
export function isRecordPath(path: string, collections: string[] = []): boolean {
  const parts = path.split('/');
  const collection = parts[0] === 'data' && parts.length > 2 ? parts[1]! : null;
  return isLogPath(path) || (collection !== null && [...collections, OUTCOMES_COLLECTION].includes(collection));
}

/** Why the editor may not write this path (relative, forward slashes), or null. Records change through the records only. */
export function editPathProblem(path: string, collections: string[] = []): string | null {
  const shown = JSON.stringify(path);
  if (/^([A-Za-z]:|\/)/.test(path)) return `${shown}: use a path inside the suite folder, not an absolute one.`;
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return `${shown}: a path can't have empty, . or .. parts.`;
  if (parts.some((part) => part.toLowerCase() === '.git')) return `${shown}: .git folders are off limits.`;
  if (isGeneratedPath(path)) return `${shown}: the app generates this file for the agents, so it can't be edited.`;
  if (isRecordPath(path, collections)) return `${shown}: records live in their collection's logs and change through the records, not the file editor.`;
  return null;
}

// ---- suite.yaml as data ------------------------------------------------------------------------

type Raw = Record<string, unknown>;
type Entry = Record<string, unknown>;

class Refusal extends Error {
  constructor(
    message: string,
    readonly file: string = MANIFEST_FILE,
    readonly line: number | null = null,
  ) {
    super(message);
  }
}

const isEntry = (value: unknown): value is Entry => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The manifest as plain data. Refuses a text that doesn't parse, with its line: fix it in the raw editor first. */
function readRaw(text: string | null): Raw {
  if (text === null) throw new Refusal('This suite has no suite.yaml. Add one in the file editor first.');
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: true });
  if (doc.errors.length > 0) {
    const error = doc.errors[0]!;
    throw new Refusal(`suite.yaml doesn't parse (${error.message.split('\n')[0]}). Fix it in the file editor first.`, MANIFEST_FILE, error.linePos?.[0].line ?? null);
  }
  if (doc.contents !== null && !isMap(doc.contents)) throw new Refusal("suite.yaml isn't a map of keys. Fix it in the file editor first.");
  return (doc.toJS() as Raw | null) ?? {};
}

const collectionsOf = (text: string | null): string[] => {
  try {
    const raw = text === null ? {} : readRaw(text);
    return isEntry(raw.collections) ? Object.keys(raw.collections) : [];
  } catch {
    return [];
  }
};

/** A top-level map of `suite.yaml` (`workflows`, `actions`, `bundles`, `mcp`), empty when it's missing. */
function mapOf(raw: Raw, key: string): Record<string, Entry> {
  if (raw[key] === undefined || raw[key] === null) return {};
  if (!isEntry(raw[key])) throw new Refusal(`${key}: in suite.yaml isn't a map. Fix it in the file editor first.`);
  return raw[key] as Record<string, Entry>;
}

const workflowsOf = (raw: Raw) => mapOf(raw, 'workflows');

/** One entry of a top-level map, copied so the caller can change it; refused when it isn't a map. */
function entryOf(map: Record<string, Entry>, name: string, what: string): Entry | undefined {
  const existing = map[name];
  if (existing !== undefined && !isEntry(existing)) throw new Refusal(`The ${what} "${name}" isn't a map. Fix it in the file editor first.`);
  return existing === undefined ? undefined : { ...existing };
}

/** Writes `map` back under `key` (gone when empty) and rewrites that block alone. */
function saveMap(work: Work, raw: Raw, key: string, map: Record<string, unknown>): void {
  if (Object.keys(map).length === 0) delete raw[key];
  else raw[key] = map;
  work.save(raw, key);
}

/** A blank text means "none". */
const blank = <T extends string | null | undefined>(value: T): T | null => (value === '' ? null : value);

/** Which workflows name this agent in their explicit `agents:`. */
export function agentUsesIn(raw: Raw, name: string): string[] {
  const uses = new Set<string>();
  for (const [id, workflow] of Object.entries(isEntry(raw.workflows) ? (raw.workflows as Record<string, unknown>) : {})) {
    if (!isEntry(workflow)) continue;
    if (Array.isArray(workflow.agents) && workflow.agents.includes(name)) uses.add(id);
  }
  return [...uses];
}

/** The workflows that use an agent, from `suite.yaml`'s text (none when it's missing or doesn't parse). */
export function agentUses(manifestText: string | null, name: string): string[] {
  try {
    return manifestText === null ? [] : agentUsesIn(readRaw(manifestText), name);
  } catch {
    return [];
  }
}

// ---- conversions to manifest entries --------------------------------------------------------------

function gateEntry(gate: GateInput): Entry {
  return {
    kind: gate.kind,
    ...(gate.label ? { label: gate.label } : {}),
    ...(gate.cost ? { cost: { amount: gate.cost.amount, currency: gate.cost.currency, ...(gate.cost.per ? { per: gate.cost.per } : {}) } } : {}),
  };
}

/** `inputs:` entries from the editor's fields; undefined for none. */
function inputsEntry(fields: InputField[]): Entry | undefined {
  if (fields.length === 0) return undefined;
  return Object.fromEntries(
    fields.map((field) => [
      field.id,
      {
        type: field.type,
        ...(field.title && field.title !== field.id ? { title: field.title } : {}),
        ...(field.description ? { description: field.description } : {}),
        ...(field.default !== null && field.default !== '' ? { default: field.default } : {}),
        ...(field.required ? { required: true } : {}),
        ...(field.options.length > 0 ? { options: field.options } : {}),
      },
    ]),
  );
}

const INPUT_ID = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** A saved task's input values as the fields of its workflow, each defaulting to the value the task ran with. */
export function fieldsFromValues(values: InputValues): InputField[] {
  return Object.entries(values)
    .filter(([id]) => INPUT_ID.test(id))
    .map(([id, value]): InputField => ({
      id,
      type: typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'toggle' : /\n/.test(value) || value.length > 200 ? 'longText' : 'text',
      title: id,
      description: null,
      required: false,
      default: value,
      options: [],
    }));
}

/** Sets `key` on an entry, or removes it for null (and for an empty list). Undefined leaves it. */
function assign(entry: Entry, key: string, value: unknown): void {
  if (value === undefined) return;
  if (value === null || (Array.isArray(value) && value.length === 0)) delete entry[key];
  else entry[key] = value;
}

// ---- agent files ----------------------------------------------------------------------------------

const FRONT_MATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** An agent file's text from scratch: `description` and `tier` in its front matter, then the instructions. */
function newAgentText(input: AgentInput): string {
  const front: Entry = {};
  if (input.description) front.description = input.description;
  if (input.tier) front.tier = input.tier;
  const body = (input.instructions ?? '').replace(/\r\n/g, '\n').trim();
  const head = Object.keys(front).length > 0 ? `---\n${new Document(front).toString()}---\n` : '';
  return head && body ? `${head}\n${body}\n` : head || (body ? `${body}\n` : '');
}

/**
 * An agent file with its `description`, `tier` or instructions changed. Front matter keys it doesn't change keep their
 * bytes (each key is one block, as in `suite.yaml`), and so does the front matter when only the instructions change.
 */
export function withAgentFields(text: string, input: AgentInput): string {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const source = text.slice(bom.length);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const match = FRONT_MATTER.exec(source);
  let front = match?.[0] ?? '';
  let body = match ? source.slice(match[0].length) : source;
  // The blank line between the front matter and the instructions, as written (a new front matter gets one).
  let gap = match ? (/^\r?\n/.test(body) ? eol : '') : eol;
  if (input.description !== undefined || input.tier !== undefined) {
    let yaml = match?.[1] ? `${match[1]}${eol}` : '';
    if (input.description !== undefined) yaml = setTopLevelBlock(yaml, 'description', input.description || undefined);
    if (input.tier !== undefined) yaml = setTopLevelBlock(yaml, 'tier', input.tier ?? undefined);
    if (eol === '\r\n') yaml = yaml.replace(/\r?\n/g, '\r\n');
    front = yaml.trim() ? `---${eol}${yaml.endsWith('\n') ? yaml : `${yaml}${eol}`}---${eol}` : '';
    if (!match && front) body = `${gap}${body}`;
    // No front matter left: the blank line that followed it goes too.
    if (!front) {
      body = body.replace(/^\r?\n/, '');
      gap = '';
    }
  }
  if (input.instructions !== undefined) {
    const instructions = input.instructions.replace(/\r?\n/g, eol).replace(/\s+$/, '');
    body = instructions ? `${front ? gap : ''}${instructions}${eol}` : '';
  }
  return `${bom}${front}${body}`;
}

// ---- rules.md -------------------------------------------------------------------------------------

/** `rules.md` with your list as its rules (one line each), and the lines written there by hand kept as notes. */
function withRules(text: string | null, given: string[]): string {
  const rules = cleanRules(given.map((rule) => rule.replace(/\s+/g, ' ')));
  const problems = ruleProblems(rules);
  if (problems.length > 0) throw new Refusal(problems.join(' '), LEARNED_RULES_FILE);
  return printRules({ rules, notes: text === null ? [] : parseRules(text).notes });
}

// ---- applying -------------------------------------------------------------------------------------

/** The working copy: `suite.yaml` and the files written so far over the caller's texts. */
class Work {
  manifest: string | null;
  readonly writes = new Map<string, string | null>();

  constructor(private readonly source: EditSource) {
    this.manifest = source.manifestText;
  }

  read(path: string): string | null {
    if (path === MANIFEST_FILE) return this.manifest;
    if (this.writes.has(path)) return this.writes.get(path)!;
    return this.source.files.get(path) ?? null;
  }

  write(path: string, text: string | null): void {
    if (path === MANIFEST_FILE) this.manifest = text;
    else this.writes.set(path, text);
  }

  /** Rewrites the manifest's blocks for these keys from `raw`, each alone; a key gone from `raw` loses its block. */
  save(raw: Raw, ...keys: string[]): void {
    let text = this.manifest ?? '';
    for (const key of keys) text = setTopLevelBlock(text, key, raw[key]);
    this.manifest = text;
  }
}

function applyOne(work: Work, op: EditOp, source: EditSource, options: EditOptions): string {
  switch (op.op) {
    case 'workflow.set':
      return setWorkflow(work, op.id, op.workflow);
    case 'workflow.remove': {
      if (op.id === DEFAULT_WORKFLOW) throw new Refusal("The default workflow is the SOP (AGENTS.md); it can't be removed.");
      const raw = readRaw(work.manifest);
      const workflows = workflowsOf(raw);
      if (!workflows[op.id]) throw new Refusal(`There is no workflow "${op.id}".`);
      delete workflows[op.id];
      if (Object.keys(workflows).length === 0) delete raw.workflows;
      work.save(raw, 'workflows');
      return `Removed the workflow ${op.id}`;
    }
    case 'workflow.fromTask': {
      const task = source.tasks?.get(op.runId);
      if (!task) throw new Refusal(`Run ${op.runId} isn't a task of this suite.`);
      const raw = readRaw(work.manifest);
      if (op.id === DEFAULT_WORKFLOW || workflowsOf(raw)[op.id]) throw new Refusal(`There is already a workflow "${op.id}". Pick another name.`);
      return `${setWorkflow(work, op.id, {
        title: (op.title ?? task.title).trim().slice(0, 100) || null,
        inputs: fieldsFromValues(task.inputs),
        instructions: task.instruction.slice(0, 20_000),
        agents: task.agents ?? [],
        tier: task.tier,
        maxTurns: task.maxTurns,
      })} from a task`;
    }
    case 'agent.set': {
      const path = agentPath(op.name);
      const text = work.read(path);
      work.write(path, text === null ? newAgentText(op.agent) : withAgentFields(text, op.agent));
      return `${text === null ? 'Added' : 'Changed'} the agent ${op.name}`;
    }
    case 'agent.remove': {
      const path = agentPath(op.name);
      if (work.read(path) === null) throw new Refusal(`There is no ${path}.`, path);
      if (work.manifest !== null) {
        const raw = readRaw(work.manifest);
        const uses = agentUsesIn(raw, op.name);
        if (uses.length > 0) throw new Refusal(`${op.name} is used by ${uses.join(', ')}. Take it out of ${uses.length === 1 ? 'that workflow' : 'those workflows'} first.`, path);
        // Its policy goes with it (a gated agent removed is a safety change, which the save confirms).
        if (isEntry(raw.agents) && raw.agents[op.name] !== undefined) {
          delete raw.agents[op.name];
          if (Object.keys(raw.agents).length === 0) delete raw.agents;
          work.save(raw, 'agents');
        }
      }
      work.write(path, null);
      return `Removed the agent ${op.name}`;
    }
    case 'file.write': {
      const path = checkedPath(work, op.path, options);
      const existed = work.read(path) !== null;
      work.write(path, op.text);
      return `${existed ? 'Edited' : 'Added'} ${path}`;
    }
    case 'file.delete': {
      const path = checkedPath(work, op.path, options);
      if (work.read(path) === null) throw new Refusal(`There is no ${path}.`, path);
      work.write(path, null);
      return `Deleted ${path}`;
    }
    case 'file.rename': {
      const from = checkedPath(work, op.from, options);
      const to = checkedPath(work, op.to, options);
      const text = work.read(from);
      if (text === null) throw new Refusal(`There is no ${from}.`, from);
      if (from !== to && work.read(to) !== null) throw new Refusal(`There is already a ${to}.`, to);
      work.write(from, null);
      work.write(to, text);
      return `Renamed ${from} to ${to}`;
    }
    case 'rules.set':
      work.write(LEARNED_RULES_FILE, withRules(work.read(LEARNED_RULES_FILE), op.rules));
      return `Set the rules list (${op.rules.length} rule${op.rules.length === 1 ? '' : 's'})`;
    case 'sop.set': {
      const current = work.read(RULES_FILE);
      let text: string;
      try {
        text = withProse(current, op.text.replace(/\r?\n/g, current?.includes('\r\n') ? '\r\n' : '\n'));
      } catch (error) {
        throw new Refusal((error as Error).message, RULES_FILE);
      }
      work.write(RULES_FILE, text);
      return current === null ? 'Wrote the SOP (AGENTS.md)' : 'Changed the SOP (AGENTS.md)';
    }
    case 'action.set':
      return setAction(work, op.name, op.action);
    case 'bundle.set':
      return setBundle(work, op.name, op.bundle);
    case 'action.remove':
    case 'bundle.remove': {
      const [key, what] = op.op === 'action.remove' ? ['actions', 'action'] : ['bundles', 'bundle'];
      const raw = readRaw(work.manifest);
      const map = mapOf(raw, key);
      if (map[op.name] === undefined) throw new Refusal(`There is no ${what} "${op.name}".`);
      delete map[op.name];
      saveMap(work, raw, key, map);
      return `Removed the ${what} ${op.name}`;
    }
    case 'outputs.set': {
      const raw = readRaw(work.manifest);
      const outputs = [...new Set(op.outputs.map((output) => normal(output.trim())).filter(Boolean))];
      if (outputs.length > 0) raw.outputs = outputs;
      else delete raw.outputs;
      work.save(raw, 'outputs');
      return outputs.length > 0 ? `Set the outputs (${outputs.join(', ')})` : 'Removed the outputs';
    }
    case 'tool.set':
      return setTool(work, op.server, op.tool, op.override);
  }
}

/** `action.set`: creates the action, or changes the fields given. An action runs one file or one MCP tool. */
function setAction(work: Work, name: string, input: ActionInput): string {
  if (input.run && input.mcp) throw new Refusal('An action runs either a file (run) or an MCP tool (mcp), not both.');
  const raw = readRaw(work.manifest);
  const actions = mapOf(raw, 'actions');
  const existing = entryOf(actions, name, 'action');
  const entry: Entry = existing ?? {};
  assign(entry, 'title', blank(input.title));
  assign(entry, 'description', blank(input.description));
  if (input.run !== undefined) {
    assign(entry, 'run', input.run ? normal(input.run) : null);
    if (input.run) delete entry.mcp;
  }
  assign(entry, 'args', input.args);
  if (input.mcp !== undefined) {
    if (input.mcp === null) delete entry.mcp;
    else {
      const { server, tool, args } = input.mcp;
      entry.mcp = { server, tool, ...(args && Object.keys(args).length > 0 ? { args } : {}) };
      delete entry.run;
      delete entry.args;
    }
  }
  if (input.inputs !== undefined) assign(entry, 'inputs', inputsEntry(input.inputs) ?? null);
  if (input.quick !== undefined) assign(entry, 'quick', input.quick ? true : null);
  if (input.gate !== undefined) assign(entry, 'gate', input.gate ? gateEntry(input.gate) : null);
  assign(entry, 'keys', input.keys);
  assign(entry, 'timeout', input.timeout);
  if (!entry.run && !entry.mcp) throw new Refusal(existing ? 'An action needs a file to run (run) or an MCP tool (mcp).' : 'A new action needs a file to run (run) or an MCP tool (mcp).');
  saveMap(work, raw, 'actions', { ...actions, [name]: entry });
  return `${existing ? 'Changed' : 'Added'} the action ${name}`;
}

/** `bundle.set`: creates the bundle, or changes the fields given. `parts` replaces the list. */
function setBundle(work: Work, name: string, input: BundleInput): string {
  const raw = readRaw(work.manifest);
  const bundles = mapOf(raw, 'bundles');
  const existing = entryOf(bundles, name, 'bundle');
  const entry: Entry = existing ?? {};
  assign(entry, 'title', blank(input.title));
  assign(entry, 'description', blank(input.description));
  if (input.path !== undefined) entry.path = normal(input.path.trim()).replace(/\/+$/, '');
  for (const key of ['primary', 'meta', 'collection'] as const) {
    const value = blank(input[key]);
    assign(entry, key, typeof value === 'string' && key !== 'collection' ? normal(value) : value);
  }
  if (input.parts !== undefined) {
    assign(
      entry,
      'parts',
      input.parts.map((part) => {
        const file = normal(part.file.trim());
        const title = part.title?.trim();
        const extra = { ...(title && title !== file ? { title } : {}), ...(part.optional ? { optional: true } : {}), ...(part.by ? { by: part.by } : {}) };
        return Object.keys(extra).length > 0 ? { file, ...extra } : file;
      }),
    );
  }
  if (!entry.path) throw new Refusal('A new bundle needs its folder pattern (path), such as posts/{slug}.');
  saveMap(work, raw, 'bundles', { ...bundles, [name]: entry });
  return `${existing ? 'Changed' : 'Added'} the bundle ${name}`;
}

/** The servers of the suite's `.mcp.json` (none when it's missing or doesn't parse: the loader reports that). */
function mcpFileServers(text: string | null): string[] {
  if (text === null) return [];
  try {
    const parsed = JSON.parse(text) as { mcpServers?: unknown };
    return isEntry(parsed.mcpServers) ? Object.keys(parsed.mcpServers) : [];
  } catch {
    return [];
  }
}

/**
 * `tool.set`: overrides one MCP tool's class in `mcp.<server>.tools`, or (null) goes back to the server's own hints.
 * Only for a server the suite already uses: declaring a new one would add a requirement every run then waits on.
 */
function setTool(work: Work, server: string, tool: string, override: ToolOverrideInput): string {
  const raw = readRaw(work.manifest);
  const needs = mapOf(raw, 'mcp');
  const existing = entryOf(needs, server, 'MCP server');
  if (!existing && !mcpFileServers(work.read(MCP_FILE)).includes(server)) {
    throw new Refusal(`"${server}" isn't an MCP server of this suite: declare it under mcp: or in .mcp.json first.`);
  }
  const entry: Entry = existing ?? {};
  const tools: Entry = isEntry(entry.tools) ? { ...entry.tools } : {};
  if (override === null) {
    if (tools[tool] === undefined) throw new Refusal(`${tool} on ${server} has no override: it already follows the server's hints.`);
    delete tools[tool];
  } else {
    tools[tool] = override === 'read' ? 'read' : { gate: gateEntry(override.gate) };
  }
  assign(entry, 'tools', Object.keys(tools).length > 0 ? tools : null);
  saveMap(work, raw, 'mcp', { ...needs, [server]: entry });
  if (override === null) return `${tool} on ${server} follows the server's hints again`;
  return override === 'read' ? `${tool} on ${server} only reads` : `${tool} on ${server} asks first (${override.gate.kind})`;
}

function checkedPath(work: Work, given: string, options: EditOptions): string {
  const path = normal(given);
  const problem = editPathProblem(path, collectionsOf(work.manifest)) ?? options.pathProblem?.(path) ?? null;
  if (problem) throw new Refusal(problem, path);
  return path;
}

/** `workflow.set`: the default workflow's name, description and inputs, or a named workflow, created when new. */
function setWorkflow(work: Work, id: string, input: WorkflowInput): string {
  const raw = readRaw(work.manifest);
  if (id === DEFAULT_WORKFLOW) {
    if (input.instructions !== undefined || input.agents != null || input.maxTurns != null || input.tier != null) {
      throw new Refusal("The default workflow is the SOP: its instructions are AGENTS.md. Only the suite's name, description and inputs change here.");
    }
    if (input.title === null || input.title === '') throw new Refusal('The suite needs a name.');
    // Only the keys given are written, so the others keep their bytes.
    const keys: string[] = [];
    if (input.title !== undefined) {
      raw.name = input.title;
      keys.push('name');
    }
    if (input.description !== undefined) {
      assign(raw, 'description', input.description || null);
      keys.push('description');
    }
    if (input.inputs !== undefined) {
      raw.inputs = inputsEntry(input.inputs);
      keys.push('inputs');
    }
    work.save(raw, ...keys);
    return 'Changed the default workflow';
  }
  if (!WorkflowId.safeParse(id).success) throw new Refusal(`"${id}" can't name a workflow: use lowercase letters, digits and -, starting with a letter.`);
  const workflows = workflowsOf(raw);
  const existing = workflows[id];
  if (existing !== undefined && !isEntry(existing)) throw new Refusal(`The workflow "${id}" isn't a map. Fix it in the file editor first.`);
  const entry: Entry = existing ?? {};
  if (!(input.instructions ?? entry.instructions)) throw new Refusal(existing ? 'A workflow needs instructions.' : 'A new workflow needs instructions.');
  assign(entry, 'title', input.title === '' ? null : input.title);
  assign(entry, 'description', input.description === '' ? null : input.description);
  if (input.inputs !== undefined) assign(entry, 'inputs', inputsEntry(input.inputs) ?? null);
  assign(entry, 'instructions', input.instructions);
  // An empty list is a solo workflow (M9): only null goes back to every subagent.
  if (input.agents?.length === 0) entry.agents = [];
  else assign(entry, 'agents', input.agents);
  assign(entry, 'tier', input.tier);
  assign(entry, 'maxTurns', input.maxTurns);
  raw.workflows = { ...workflows, [id]: entry };
  work.save(raw, 'workflows');
  return `${existing ? 'Changed' : 'Added'} the workflow ${id}`;
}

/**
 * Applies the ops in order, each seeing the ones before. The first one that can't apply refuses the whole edit, with
 * the file it concerns. What comes out still has to load: the caller writes it to a staged copy and loads that.
 */
export function applyOps(source: EditSource, ops: EditOp[], options: EditOptions = {}): EditOutcome {
  const work = new Work(source);
  const lines: string[] = [];
  for (const [index, op] of ops.entries()) {
    try {
      if ((op.op === 'agent.set' || op.op === 'agent.remove') && !AgentName.safeParse(op.name).success) throw new Refusal(`"${op.name}" can't name an agent.`);
      lines.push(applyOne(work, op, source, options));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      const prefix = ops.length > 1 ? `Edit ${index + 1} (${op.op}): ` : '';
      return { ok: false, problems: [{ file: error.file, line: error.line, message: `${prefix}${error.message}` }] };
    }
  }
  return { ok: true, manifestText: work.manifest, writes: work.writes, lines };
}
