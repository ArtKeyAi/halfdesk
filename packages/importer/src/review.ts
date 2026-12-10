import { posix } from 'node:path';
import { actionInfo, workflowInfo, type Suite } from '@halfdesk/suite';
import type { ImportReview, ReviewFile, ReviewMcpNeed, ReviewScript } from '@halfdesk/types';
import type { TextRewrite } from './build';
import type { CopyReport } from './copy';
import type { Draft } from './draft';
import type { SourceMcpEntry } from './mcp-entries';
import { pathMap, rewriteCommand, type PathMap } from './paths';
import { HOOKS_RUN_NOTE } from './read/hooks';
import { refsIn } from './read/collect';
import { keptTarget } from './read/keep';
import { scriptAction } from './read/proposals';
import type { LeftOut, SourceScript, SourceSummary } from './summary';

/** The review the user sees before accepting: what the suite declares, every script and hook, keys, files. */

export interface ReviewInput {
  summary: SourceSummary;
  /** The checked draft (`checkDraft(...).draft`). */
  draft: Draft;
  /** Keys code found that the draft didn't declare (`checkDraft(...).undeclared.keys`). */
  undeclaredKeys: string[];
  /** What the check changed on its own (`checkDraft(...).warnings`). */
  warnings: string[];
  copy: CopyReport;
  /** The successful build. */
  build: { suite: Suite; files: ReviewFile[]; notes: string[]; leftOut?: LeftOut[]; rewrites?: TextRewrite[] };
  /** Key names already in the keychain. */
  storedKeys: string[];
  /** MCP needs code found that the draft didn't declare (`checkDraft(...).undeclared.mcp`). */
  undeclaredMcp?: string[];
  /** Shared servers already in the app (Environment page), by the name agents see. */
  sharedServers?: Array<{ id: string; name: string }>;
  /** Entries from a project `.mcp.json` above the folder (`projectMcpEntries`). */
  sourceMcp?: SourceMcpEntry[];
}

export function buildReview(input: ReviewInput): ImportReview {
  const { summary, draft, copy, build } = input;
  const { suite } = build;
  const { declares } = suite;
  const stageFiles = new Set(build.files.map((file) => file.path));
  const mentions = draftText(draft);
  const map = pathMap(summary, draft);
  const foundIn = new Map(summary.keys.map((key) => [key.name, key.foundIn]));
  const domainsFound = new Map(summary.domains.map((domain) => [domain.host, domain.foundIn]));

  const notes = [...summary.notes, ...input.warnings, ...build.notes, ...(draft.notes ?? [])];
  if (declares.hooks.length > 0) notes.push(HOOKS_RUN_NOTE);
  const mcpNeeds = needsOf(input);
  for (const entry of input.sourceMcp ?? []) {
    if (entry.reason && mcpNeeds.some((need) => need.name === entry.name && need.metBy === 'none')) notes.push(`The MCP server "${entry.name}" in ${entry.file}: ${entry.reason}.`);
  }
  for (const file of summary.outside?.files ?? []) if (file.note) notes.push(`${file.to}: ${file.note}`);
  notes.push(...v2Notes(suite, build.rewrites ?? []), ...contextNote(build.files));

  return {
    name: suite.name,
    description: suite.description,
    version: suite.version ?? summary.version,
    author: declares.author ?? summary.author,
    license: declares.license ?? summary.license,
    kind: summary.kind,
    minTier: declares.minTier,
    workflows: suite.workflows.map(workflowInfo),
    sopFrom: summary.rules?.file ?? null,
    agents: suite.agents.map((agent) => ({ name: agent.name, description: agent.description })),
    inputs: suite.inputs,
    setup: declares.setup,
    skills: declares.skills,
    scripts: withActions(withoutServerFiles(summary.scripts.map((script) => reviewScript(script, summary, suite, stageFiles, mentions, map)), suite), suite),
    keys: [
      ...declares.keys.map((key) => ({
        name: key.name,
        title: key.title,
        description: key.description,
        required: key.required,
        foundIn: foundIn.get(key.name) ?? [],
        declared: !input.undeclaredKeys.includes(key.name),
        stored: input.storedKeys.includes(key.name),
      })),
      // A suite source is copied as it is: a key its files use but its suite.yaml doesn't declare still shows.
      ...summary.keys
        .filter((key) => !declares.keys.some((item) => item.name === key.name))
        .map((key) => ({ ...key, declared: false, stored: input.storedKeys.includes(key.name) })),
    ],
    domains: declares.domains.map((domain) => ({ ...domain, foundIn: domainsFound.get(domain.host) ?? [] })),
    actions: suite.actions.map(actionInfo),
    mcpServers: declares.mcpServers.map((server) => ({
      name: server.name,
      type: server.type,
      target: server.type === 'stdio' ? [server.command, ...server.args].join(' ') : server.url,
      keys: [...new Set((server.type === 'stdio' ? Object.values(server.env) : Object.values(server.headers)).flatMap(refsIn))],
    })),
    requirements: declares.requirements,
    files: build.files,
    skipped: [...copy.skipped, ...summary.leftOut, ...(build.leftOut ?? [])],
    secretsRemoved: copy.secretsRemoved.map((secret) => ({ path: secret.path, name: secret.name })),
    notes: [...new Set(notes)],
    merge: null,
    outside: (summary.outside?.files ?? []).map(({ from, to, kind, bytes, referencedIn, note }) => ({ from, to, kind, bytes, referencedIn, note })),
    mcpNeeds,
    hasDashboard: declares.hasDashboard,
    ...(declares.browser ? { browser: declares.browser } : {}),
  };
}

/**
 * Each MCP need and how it's met: by the suite's own server of that name, a shared server already in the app, an
 * entry in a project `.mcp.json` above the folder that can be added as it is, or nothing yet. Never carries a value.
 */
function needsOf(input: ReviewInput): ReviewMcpNeed[] {
  const { declares } = input.build.suite;
  const bundled = new Set(declares.mcpServers.map((server) => server.name));
  return (declares.requirements.mcp ?? []).map((need) => {
    const shared = input.sharedServers?.find((server) => server.name === need.name);
    const entry = input.sourceMcp?.find((item) => item.name === need.name);
    const metBy = bundled.has(need.name) ? 'bundled' : shared ? 'shared' : entry?.transport ? 'source' : 'none';
    return {
      name: need.name,
      title: need.title,
      why: need.why,
      // The tools the agents call, as the draft named them (suite.yaml keeps only per-tool overrides since M6d).
      tools: input.draft.requirements?.mcp?.find((item) => item.name === need.name)?.tools ?? Object.keys(need.tools),
      required: need.required,
      declared: !(input.undeclaredMcp ?? []).includes(need.name),
      metBy,
      sharedServerId: metBy === 'shared' ? shared!.id : null,
      sourceEntry: entry && (metBy === 'source' || metBy === 'none') ? { file: entry.file, type: entry.type, target: entry.target, slots: entry.slots, reason: entry.reason } : null,
    };
  });
}

function reviewScript(
  script: SourceScript,
  summary: SourceSummary,
  suite: Suite,
  stageFiles: Set<string>,
  mentions: string,
  map: PathMap,
): ReviewScript {
  let path = script.path;
  let kept = false;
  // The build writes command lines with moved files under ${CLAUDE_PLUGIN_ROOT}.
  const runs = [script.runs, rewriteCommand(script.runs, map)];
  if (script.kind === 'hook') {
    kept = suite.declares.hooks.some((hook) => runs.includes(hook.command));
    if (kept) path = 'hooks/hooks.json';
  } else if (script.kind === 'mcpCommand') {
    kept = suite.declares.mcpServers.some((server) => server.type === 'stdio' && runs.includes([server.command, ...server.args].join(' ')));
    if (kept) path = '.mcp.json';
  } else if (script.kind === 'shellStep') {
    kept = suite.agents.some((agent) => agent.body.includes(script.runs));
  } else {
    const target = keptPath(summary, script.path);
    kept = target !== null && stageFiles.has(target);
    if (kept && target) path = target;
  }
  const needles = [script.path, posix.basename(script.path), ...(script.kind === 'mcpCommand' ? [script.detail.replace(/^stdio MCP server /, '')] : [])];
  if (script.kind === 'shellStep' || script.kind === 'inlineShell') needles.push(script.runs);
  // A server the suite's `.mcp.json` keeps is declared there, so every server of one file reads the same.
  const declared = (script.kind === 'mcpCommand' && kept) || needles.some((needle) => needle.length >= 4 && mentions.includes(needle));
  return { path, kind: script.kind, runs: script.runs, when: script.when, declared, kept };
}

/**
 * Leaves out the kept files the suite's own stdio MCP servers run (`node ${CLAUDE_PLUGIN_ROOT}/bin/x.mjs`): the server's
 * row names them, so they aren't listed again as a script or a `bin/` program, nor offered as an action.
 */
function withoutServerFiles(scripts: ReviewScript[], suite: Suite): ReviewScript[] {
  const files = new Set(
    suite.declares.mcpServers.flatMap((server) =>
      server.type === 'stdio' ? [server.command, ...server.args].map((word) => word.replace(/["']/g, '').replace(/^(?:\$\{CLAUDE_PLUGIN_ROOT\}|\.)\//, '')) : [],
    ),
  );
  return scripts.filter((script) => !((script.kind === 'script' || script.kind === 'bin') && script.kept && files.has(script.path)));
}

/** Scripts an action could run (no hooks, packages' own files or tests). */
const ACTION_SCRIPT = /\.(?:py|js|mjs|cjs|ts|mts|sh|bash|ps1|rb)$/i;
const NOT_AN_ACTION = /(?:^|\/)(?:hooks|\.claude\/hooks|node_modules|__pycache__|tests?)\/|(?:^|\/)(?:__init__\.py|conftest\.py|setup\.py|test_[^/]*|[^/]*\.(?:test|spec)\.[^/]+|[^/]*\.d\.ts)$/i;

/**
 * M6d: which action runs each kept script, and for a kept script no action runs, the action "Make an action" would add
 * (named apart from the suite's actions and each other).
 */
function withActions(scripts: ReviewScript[], suite: Suite): ReviewScript[] {
  const runs = new Map(suite.actions.flatMap((action) => (action.run ? [[action.run, action.name] as const] : [])));
  const taken: Record<string, true> = Object.fromEntries(suite.actions.map((action) => [action.name, true]));
  return scripts.map((script) => {
    if ((script.kind !== 'script' && script.kind !== 'bin') || !script.kept) return script;
    const action = runs.get(script.path);
    // An action declares its script (the build rewrote the texts' runs of it to the action, so they no longer name it).
    if (action) return { ...script, action, declared: true };
    // A `bin/` file with no extension stays a command on the agents' PATH: run by itself it needs a shebang, which Windows ignores.
    if (NOT_AN_ACTION.test(script.path) || !ACTION_SCRIPT.test(script.path)) return script;
    const made = scriptAction(script.path, taken);
    if (!made) return script;
    taken[made.name] = true;
    const gate = made.action.gate?.kind ?? null;
    return { ...script, action: null, newAction: { name: made.name, title: made.action.title ?? made.name, quick: made.action.quick === true, gate } };
  });
}

/**
 * M6d: each rewrite of wording that pointed outside the suite or ran an action's script directly, and the bundles and
 * outputs the suite declares (the review lists actions on their own). Until `ImportReview` has fields for them, they
 * are notes.
 */
function v2Notes(suite: Suite, rewrites: TextRewrite[]): string[] {
  const words = (text: string) => text.replace(/\s+/g, ' ');
  const notes = rewrites.map(
    (item) => `${item.file}: "${words(item.from)}" ${item.to ? `became "${item.to}"` : 'was dropped'}, ${item.why ?? 'since agents run in the suite folder'}.`,
  );
  for (const bundle of suite.bundles) {
    notes.push(`Bundle ${bundle.name}: one folder per item at ${bundle.path}${bundle.primary ? `, shown as ${bundle.primary}` : ''}, with ${bundle.parts.length} part${bundle.parts.length === 1 ? '' : 's'}.`);
  }
  if (suite.outputs.length > 0) notes.push(`Outputs: ${suite.outputs.join(', ')}.`);
  return notes;
}

/** A `.dsuite` brings `.halfdesk/context`, which agents read as yours: worth a look before accepting. */
function contextNote(files: ReviewFile[]): string[] {
  const context = files.filter((file) => file.path.startsWith('.halfdesk/context/')).length;
  return context > 0 ? [`It brings ${context} context file${context === 1 ? '' : 's'} (.halfdesk/context). Agents read context as yours: check ${context === 1 ? 'it' : 'them'} in Files.`] : [];
}

/** Where a source file landed in the suite, or null when it wasn't kept. */
export function keptPath(summary: SourceSummary, path: string): string | null {
  return keptTarget(summary.keep, path) ?? (summary.outside?.copied.includes(path) ? path : null);
}

function draftText(draft: Draft): string {
  return [
    draft.rules,
    draft.description,
    ...(draft.notes ?? []),
    draft.requirements?.notes,
    ...draft.agents.flatMap((agent) => [agent.instructions, agent.description]),
    ...draft.agents.map((agent) => agent.gate?.label),
  ]
    .filter(Boolean)
    .join('\n');
}
