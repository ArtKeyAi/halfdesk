import { AgentName, Manifest, safeParseManifest, WINDOWS_RESERVED } from '@halfdesk/suite';
import { GateKind, GpuNeed, InputType, InputValue, Tier } from '@halfdesk/types';
import { z } from 'zod';
import { isRecord, toPosix } from './files';
import { oldPaths, outsideWording, pathMap, rewriteOutside } from './paths';
import { keptTarget } from './read/keep';
import type { SourceSummary } from './summary';
import { cliServiceOf } from './read/cli-uses';

/**
 * The draft: what the import agent submits through `import_submit` (and what the code derives on its own as the
 * baseline). Code turns it into the suite's files; scripts, hooks, MCP servers and keys found in config always come
 * from the code's walk of the source, never from here.
 */

const Field = z.strictObject({
  id: z.string().min(1).max(64),
  type: InputType,
  title: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  required: z.boolean().optional(),
  default: InputValue.optional(),
  /** The choices, for a `choice` field. */
  options: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
});

const Price = z.strictObject({
  amount: z.number().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, such as USD.'),
  per: z.string().min(1).max(60).optional(),
});

const Gate = z.strictObject({ kind: GateKind, label: z.string().min(1).max(200).optional(), cost: Price.optional() });

export const DraftAgent = z
  .strictObject({
    name: z.string().min(1).max(64),
    description: z.string().max(500).optional(),
    tier: Tier.optional(),
    /** Claude Code tool names (Read, Write, Edit, Bash, Grep, Glob, WebFetch, WebSearch); unset means every tool. */
    tools: z.array(z.string().min(1).max(60)).max(40).optional(),
    /** A source file kept verbatim as the instructions: an agent, command or skill file. */
    from: z.string().min(1).max(300).optional(),
    /** Written instructions, when no source file holds them. */
    instructions: z.string().min(1).max(20000).optional(),
    /** M6d: a subagent that spends money, publishes, sends or deletes waits for the user before its first turn. */
    gate: Gate.optional(),
  })
  .refine((agent) => (agent.from === undefined) !== (agent.instructions === undefined), {
    message: 'Give each agent either "from" (a source file) or "instructions", not both.',
  });
export type DraftAgent = z.infer<typeof DraftAgent>;

const DraftMcpNeed = z.strictObject({
  /** The server name agents see: tools are `mcp__<name>__<tool>`. */
  name: z.string().min(1).max(64),
  title: z.string().min(1).max(100).optional(),
  /** What the agents use it for. */
  why: z.string().max(300).optional(),
  /** Tool names the agents call, without the `mcp__<name>__` prefix (for the review; not written to suite.yaml). */
  tools: z.array(z.string().min(1).max(100)).max(100).optional(),
  /** False when the agents can do without it. True by default. */
  required: z.boolean().optional(),
});

export const Draft = z.strictObject({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  /** AGENTS.md: the SOP the orchestrator follows (M6d), and the rules every agent follows. */
  rules: z.string().max(20000).optional(),
  /** May be empty (M9): then the orchestrator does the SOP's steps itself. */
  agents: z.array(DraftAgent).max(30),
  inputs: z.array(Field).max(20).optional(),
  setup: z.array(Field).max(20).optional(),
  keys: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(64),
        title: z.string().min(1).max(100).optional(),
        description: z.string().max(500).optional(),
        required: z.boolean().optional(),
      }),
    )
    .max(30)
    .optional(),
  domains: z.array(z.strictObject({ host: z.string().min(1).max(253), why: z.string().max(300).optional() })).max(50).optional(),
  requirements: z
    .strictObject({
      tools: z.array(z.string().min(1).max(60)).max(30).optional(),
      gpu: GpuNeed.optional(),
      notes: z.string().max(1000).optional(),
      /** Files the agents read that must exist in the suite folder before a run (suite paths). */
      files: z.array(z.string().min(1).max(200)).max(200).optional(),
      /** MCP servers the agents use, including ones the source names only in prose. suite.yaml's `mcp:`. */
      mcp: z.array(DraftMcpNeed).max(30).optional(),
    })
    .optional(),
  minTier: Tier.optional(),
  notes: z.array(z.string().min(1).max(500)).max(30).optional(),
  /**
   * M6d, in suite.yaml's own shapes: actions (helper scripts the instructions run), bundles (item folders such as
   * posts/{slug}) and outputs (files outside bundles). Code proposes them; a draft that leaves one out keeps code's.
   */
  actions: Manifest.shape.actions,
  bundles: Manifest.shape.bundles,
  outputs: Manifest.shape.outputs,
  /** M10: the agents drive the person's own browser (the source automates a browser, such as with Playwright). */
  browser: Manifest.shape.browser,
});
export type Draft = z.infer<typeof Draft>;

/** The JSON Schema of the draft, for the `import_submit` tool. */
export function draftJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(Draft, { unrepresentable: 'any' }) as Record<string, unknown>;
}

export type DraftCheck =
  | {
      ok: true;
      /** The draft with code-found keys, domains and MCP needs added. */
      draft: Draft;
      /** Keys, domains and MCP needs code found that the draft didn't declare. */
      undeclared: { keys: string[]; domains: string[]; mcp: string[] };
      /** What the check changed on its own, for the review's notes. */
      warnings: string[];
    }
  | { ok: false; problems: string[] };

/** Validates a submitted draft against the schema, the suite format and the source. Problems are for the agent to fix. */
export function checkDraft(input: unknown, summary: SourceSummary): DraftCheck {
  const parsed = Draft.safeParse(dropNulls(input));
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'draft'}: ${issue.message}`) };
  const draft: Draft = structuredClone(parsed.data);
  const problems: string[] = [];
  const warnings: string[] = [];

  const agentNames = new Set<string>();
  for (const [index, agent] of draft.agents.entries()) {
    const where = `agents.${index} (${agent.name})`;
    if (!AgentName.safeParse(agent.name).success) problems.push(`${where}: use letters, digits, - and _ for the name (up to 64).`);
    if (WINDOWS_RESERVED.test(agent.name)) problems.push(`${where}: Windows reserves the name "${agent.name}"; pick another.`);
    if (agentNames.has(agent.name.toLowerCase())) problems.push(`${where}: two agents are called "${agent.name}".`);
    agentNames.add(agent.name.toLowerCase());
    if (agent.from !== undefined) {
      const from = toPosix(agent.from);
      agent.from = from;
      if (!summary.files.includes(from)) problems.push(`${where}: "from" names ${agent.from}, which isn't in the source. Use a path from source_list.`);
      else if (!/\.(md|toml)$/i.test(from)) problems.push(`${where}: "from" must be a Markdown agent, command or skill file (or a Codex .toml agent).`);
      else if (/\.toml$/i.test(from) && !summary.agents.some((item) => item.file === from)) {
        problems.push(`${where}: ${from} isn't an agent file the importer could read; write "instructions" instead.`);
      }
    }
  }

  // A tool is a program name the run check looks for ("aws"), not a sentence: words in brackets are cut, and a tool the
  // draft calls optional or a fallback goes to the notes instead of blocking every run.
  if (draft.requirements?.tools) {
    const tools: string[] = [];
    for (const raw of draft.requirements.tools) {
      const name = raw.replace(/\(.*$/, '').trim().split(/\s+/)[0] ?? '';
      if (!name) continue;
      if (/optional|fallback|if available/i.test(raw)) warnings.push(`The tool "${raw}" is optional, so it's a note, not something a run waits for.`);
      else if (!tools.includes(name)) tools.push(name);
    }
    draft.requirements.tools = tools;
  }

  // Code-found keys and domains the draft didn't declare are added, so the suite loads and runs.
  const declaredKeys = new Set((draft.keys ?? []).map((key) => key.name));
  const missingKeys = summary.keys.filter((key) => !declaredKeys.has(key.name));
  if (missingKeys.length > 0) {
    draft.keys = [
      ...(draft.keys ?? []),
      ...missingKeys.map((key) => ({ name: key.name, title: key.title, required: key.required, ...(key.description ? { description: key.description.slice(0, 500) } : {}) })),
    ];
  }
  const declaredHosts = new Set((draft.domains ?? []).map((domain) => domain.host.toLowerCase()));
  const missingDomains = summary.domains.filter((domain) => !declaredHosts.has(domain.host));
  if (missingDomains.length > 0) {
    draft.domains = [...(draft.domains ?? []), ...missingDomains.map((domain) => ({ host: domain.host, ...(domain.why ? { why: domain.why } : {}) }))];
  }
  const missingNeeds = addMcpUses(draft, summary, problems);
  // M6d: code's bundles, outputs and actions, unless the draft gives its own (empty bundles drop code's). What code fills
  // in is made to fit the draft (a part by a renamed agent loses its `by`); only the draft's own fields get problems.
  const proposed = summary.proposed;
  // An empty actions map while code proposed some is read as keeping code's: dropping every one is almost always a slip.
  const emptied = draft.actions !== undefined && Object.keys(draft.actions).length === 0 && Object.keys(proposed?.actions ?? {}).length > 0;
  if (emptied) warnings.push("The draft gave no actions; the ones code found from the scripts the texts run are kept.");
  const own = { actions: draft.actions !== undefined && !emptied, bundles: draft.bundles !== undefined };
  if (!own.actions && proposed && Object.keys(proposed.actions).length > 0) draft.actions = structuredClone(proposed.actions);
  if (!own.bundles && proposed && Object.keys(proposed.bundles).length > 0) draft.bundles = fitBundles(structuredClone(proposed.bundles), draft);
  if (draft.outputs === undefined && proposed && proposed.outputs.length > 0) draft.outputs = [...proposed.outputs];

  // Instructions use the new paths; other wording that points outside the folder is only a warning.
  const map = pathMap(summary, draft);
  const texts = [
    ...(draft.rules ? [{ where: 'rules', text: draft.rules }] : []),
    ...draft.agents.flatMap((agent, index) => (agent.instructions ? [{ where: `agents.${index} (${agent.name})`, text: agent.instructions }] : [])),
  ];
  for (const { where, text } of texts) {
    for (const hit of oldPaths(text, map)) problems.push(`${where}: ${hit.old} moves to ${hit.now} in the suite folder; write ${hit.now}.`);
    // The build rewrites "the repo root" and the like; what it can't still gets a warning.
    const outside = outsideWording(summary.kind === 'agentProject' ? rewriteOutside(text, summary.sourceFolder ?? null).text : text);
    if (outside) warnings.push(`${where} points outside the suite folder ("${outside}"); agents run from the suite folder.`);
  }
  const present = new Set([
    ...summary.files.map((path) => keptTarget(summary.keep, path)).filter((path): path is string => path !== null),
    ...(summary.outside?.copied ?? []),
    ...draft.agents.map((agent) => `agents/${agent.name}.md`),
  ]);
  const moved = keptPaths(draft, summary, present, own.actions);
  if (moved.length > 0) warnings.push(`Paths the draft gave as they are in the source now point to where the suite keeps them: ${moved.join(', ')}.`);
  for (const file of draft.requirements?.files ?? []) {
    if (!present.has(toPosix(file))) warnings.push(`requirements.files: ${file} isn't in the suite folder; a run waits until it is there.`);
  }
  problems.push(...v2Problems({ ...draft, ...(own.actions ? {} : { actions: undefined }), ...(own.bundles ? {} : { bundles: undefined }) }, summary, present));

  const manifest = safeParseManifest(toManifest(draft, summary));
  if (!manifest.success) {
    for (const issue of manifest.error.issues) {
      // A bad record key (a key or field name) carries the real reason one level down.
      const inner = issue.code === 'invalid_key' ? issue.issues[0]?.message : undefined;
      problems.push(`${manifestPath(issue.path)}: ${inner ?? issue.message}`);
    }
  }

  if (problems.length > 0) return { ok: false, problems: [...new Set(problems)] };
  return {
    ok: true,
    draft,
    undeclared: { keys: missingKeys.map((key) => key.name), domains: missingDomains.map((domain) => domain.host), mcp: missingNeeds },
    warnings,
  };
}

/** Code's bundles for a draft whose agents may differ from the source's: a part's `by` must name one of them. */
function fitBundles(bundles: NonNullable<Draft['bundles']>, draft: Draft): NonNullable<Draft['bundles']> {
  const agents = new Set(draft.agents.map((agent) => agent.name));
  for (const bundle of Object.values(bundles)) {
    bundle.parts = bundle.parts?.map((part) => {
      if (typeof part === 'string' || !part.by || agents.has(part.by)) return part;
      const { by: _by, ...rest } = part;
      return Object.keys(rest).length === 1 ? rest.file : rest;
    });
  }
  return bundles;
}

/**
 * The draft's `requirements.files` and its own actions' scripts named by their source path (`scripts/count.py` in a
 * single skill, or relative to one of the source's skill folders), pointed at where the suite keeps them
 * (`skills/word-count/scripts/count.py`). Only a file the source has and the suite keeps moves. Returns `old → new`.
 */
function keptPaths(draft: Draft, summary: SourceSummary, present: Set<string>, ownActions: boolean): string[] {
  const moved: string[] = [];
  const keptAs = (path: string): string => {
    const given = toPosix(path).replace(/^(?:\.\/)+/, '');
    if (present.has(given)) return path;
    const inSkills = summary.skills.filter((skill) => skill.folder).map((skill) => `${skill.folder}/${given}`).filter((file) => summary.files.includes(file));
    const source = summary.files.includes(given) ? given : inSkills.length === 1 ? inSkills[0]! : null;
    const target = source === null ? null : keptTarget(summary.keep, source);
    if (target === null || !present.has(target)) return path;
    if (!moved.includes(`${path} → ${target}`)) moved.push(`${path} → ${target}`);
    return target;
  };
  if (draft.requirements?.files) draft.requirements.files = [...new Set(draft.requirements.files.map(keptAs))];
  if (ownActions) for (const action of Object.values(draft.actions ?? {})) if (action.run) action.run = keptAs(action.run);
  return moved;
}

/** What the suite loader would refuse in the draft's actions and bundles, said so the import agent can fix it. */
function v2Problems(draft: Draft, summary: SourceSummary, present: Set<string>): string[] {
  const problems: string[] = [];
  const keys = new Set((draft.keys ?? []).map((key) => key.name));
  const servers = new Set([...(draft.requirements?.mcp ?? []).map((need) => need.name), ...summary.mcpServers.map((item) => item.server.name)]);
  for (const [name, action] of Object.entries(draft.actions ?? {})) {
    const where = `actions.${name}`;
    if (action.run && !present.has(toPosix(action.run))) problems.push(`${where}: ${action.run} isn't in the suite folder. Name a script from source_list.`);
    for (const key of action.keys ?? []) if (!keys.has(key)) problems.push(`${where}: the key ${key} isn't declared under keys.`);
    if (action.mcp && !servers.has(action.mcp.server)) problems.push(`${where}: the MCP server "${action.mcp.server}" isn't one of the suite's MCP needs.`);
    const templates = [...(action.args ?? []), ...Object.values(action.mcp?.args ?? {}).filter((value): value is string => typeof value === 'string')];
    for (const text of templates) {
      for (const match of text.matchAll(/\{\{\s*inputs\.([A-Za-z0-9_]+)\s*\}\}/g)) {
        if (!action.inputs?.[match[1]!]) problems.push(`${where}: {{inputs.${match[1]}}} names an input the action doesn't declare.`);
      }
    }
  }
  const agents = new Set(draft.agents.map((agent) => agent.name));
  for (const [name, bundle] of Object.entries(draft.bundles ?? {})) {
    if (bundle.collection) problems.push(`bundles.${name}: an import makes no collections; leave collection out.`);
    for (const part of bundle.parts ?? []) {
      if (typeof part !== 'string' && part.by && !agents.has(part.by)) problems.push(`bundles.${name}: the part ${part.file} is by "${part.by}", which isn't one of the agents.`);
    }
  }
  return problems;
}

/** Adds the MCP servers code saw the texts use and the draft left out (and their tools to declared ones). */
function addMcpUses(draft: Draft, summary: SourceSummary, problems: string[]): string[] {
  const needs = draft.requirements?.mcp ?? [];
  const names = new Set<string>();
  for (const [index, need] of needs.entries()) {
    if (names.has(need.name)) problems.push(`requirements.mcp.${index}: two MCP needs are called "${need.name}".`);
    names.add(need.name);
    const tools = summary.mcpUses.find((use) => use.name === need.name)?.tools ?? [];
    const more = tools.filter((tool) => !(need.tools ?? []).includes(tool));
    if (more.length > 0) need.tools = [...(need.tools ?? []), ...more].slice(0, 100);
  }
  const missing = summary.mcpUses.filter((use) => !names.has(use.name));
  if (missing.length > 0) {
    draft.requirements = {
      ...draft.requirements,
      mcp: [
        ...needs,
        ...missing.map((use) => ({ name: use.name, ...(use.tools.length > 0 ? { tools: use.tools.slice(0, 100) } : {}), ...(use.required ? {} : { required: false }) })),
      ],
    };
  }
  return missing.map((use) => use.name);
}

/** The draft as `suite.yaml`'s value. Fields the draft leaves unset stay out of the file. */
export function toManifest(draft: Draft, summary: Pick<SourceSummary, 'version' | 'author' | 'license'> & Partial<Pick<SourceSummary, 'clis'>>): Record<string, unknown> {
  // A catalog tool the instructions run (code saw it, or the draft lists it) is set up as its service's CLI.
  const clis = [...new Set([...(summary.clis ?? []), ...(draft.requirements?.tools ?? [])])].filter((command) => cliServiceOf(command) !== null);
  const fields = (list: Draft['inputs']) =>
    list && list.length > 0 ? Object.fromEntries(list.map(({ id, ...field }) => [id, field])) : undefined;
  const manifest: Record<string, unknown> = {
    name: draft.name,
    description: draft.description,
    version: summary.version?.slice(0, 40) ?? undefined,
    author: summary.author?.slice(0, 200) ?? undefined,
    license: summary.license?.slice(0, 100) ?? undefined,
    minTier: draft.minTier,
    inputs: fields(draft.inputs),
    keys:
      draft.keys && draft.keys.length > 0 ? Object.fromEntries(draft.keys.map(({ name, ...key }) => [name, key])) : undefined,
    domains: draft.domains && draft.domains.length > 0 ? draft.domains.map((domain) => (domain.why ? domain : domain.host)) : undefined,
    requirements: requirementsOf(draft.requirements, clis),
    setup: fields(draft.setup),
    agents: agentPolicies(draft.agents),
    mcp: mcpOf(draft.requirements?.mcp),
    actions: draft.actions,
    bundles: draft.bundles,
    outputs: draft.outputs,
    browser: draft.browser || undefined,
    services: clis.length > 0 ? Object.fromEntries(clis.map((command) => [cliServiceOf(command)!, { cli: 'official' }])) : undefined,
  };
  return JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
}

/** `requirements` without its MCP needs (`mcp:` in `suite.yaml`, M6d) and the catalog tools set up as services' CLIs. */
function requirementsOf(requirements: Draft['requirements'], clis: string[]): Record<string, unknown> | undefined {
  if (!requirements) return undefined;
  const { mcp: _mcp, files, tools, ...rest } = requirements;
  const left = tools?.filter((tool) => !clis.includes(tool));
  return { ...rest, ...(left ? { tools: left } : {}), ...(files && files.length > 0 ? { files: files.map(toPosix) } : {}) };
}

/** M6d: `mcp:`, a record keyed by need name. The tools the agents call aren't overrides, so they stay in the draft. */
function mcpOf(needs: NonNullable<Draft['requirements']>['mcp']): Record<string, unknown> | undefined {
  if (!needs || needs.length === 0) return undefined;
  return Object.fromEntries(needs.map(({ name, tools: _tools, ...need }) => [name, need]));
}

/** M6d: `agents:` for the gated subagents. */
function agentPolicies(agents: Draft['agents']): Record<string, unknown> | undefined {
  const gated = agents.filter((agent) => agent.gate);
  return gated.length > 0 ? Object.fromEntries(gated.map((agent) => [agent.name, { gate: agent.gate }])) : undefined;
}

function manifestPath(path: PropertyKey[]): string {
  return path.map(String).join('.') || 'suite';
}

/** Agents often send `null` for "not set". */
function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null).map(([key, item]) => [key, dropNulls(item)]));
}
