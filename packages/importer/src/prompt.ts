import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CopyReport } from './copy';
import type { Draft } from './draft';
import { listFiles, looksLikeText, staysInside, toPosix, unsafePath } from './files';
import { pathMap, rewriteDraft } from './paths';
import { keptTarget } from './read/keep';
import { outsideCopied } from './read/uses';
import type { OutsideFiles, SourceSummary } from './summary';

/**
 * The import agent's prompt, and the pure helpers behind its bridge tools (`source_list`, `source_read`).
 * The agent only reads the safe copy (and the copied outside files) and submits a draft; code writes every file.
 */

const TOTAL_BUDGET = 60_000;
const MIN_FILE_BUDGET = 10_000;
const FILE_CAP = 8_000;
const READ_LIMIT = 20_000;
const PREVIOUS_CAP = 12_000;

const INSTRUCTIONS = `You are importing an agent workflow into Halfdesk, an app that runs AI Suites on the user's own agents: an orchestrator follows the suite's SOP (AGENTS.md), does small steps itself and hands the rest to subagents.
Code has already read the source (a safe copy: secrets, keys and symlinks were removed) and written a baseline draft.
Your job: read the source and submit a better draft. You can't run anything, and you never write files yourself.

## Tools
- source_list: every file in the copy, with sizes (files from outside the folder are marked outside).
- source_read: a file's text (pass offset to read on). Read whatever the summary and the files below leave unclear.
- import_submit: submit the draft (JSON). It answers with problems to fix, or that the draft was accepted.

## What to infer
- The SOP: rules (AGENTS.md) say the stages in order, which subagent does each (if one does), what each writes and how to retry. The orchestrator follows it; there are no fixed steps.
- Gates: a subagent that spends money, publishes, posts, sends a message or deletes gets a gate (kind money, publish, send or delete; approval for "ask before going on"). Give its price in cost when the text says one.
- Inputs (asked for each run, such as a topic) versus setup fields (asked once, such as a brand name or a style).
- Keys: secrets an agent or server needs (API tokens), as environment variable names in capitals. Keys code already found are in the baseline; keep them. Also declare credentials a script looks up by a name it builds at run time (code only sees literal names). Never a name only a doc, an example or a test mentions, nor a setting (a debug switch, a folder, a timeout, a model name).
- Domains: hosts the suite reaches, with why.
- Tiers: fast for simple, mechanical work; standard by default; strong only for hard reasoning. minTier is the lowest tier you expect to work.
- requirements: programs it needs (node, python, git…), gpu (none, helps, required) and a short note.
- requirements.mcp: each MCP server the agents call, with what it's for (why), the tools they call and whether they can do without it (required: false). Declare one only when an instruction tells an agent to use it (its tool names, or "search with TinyFish (search)") or the source configures it. A service a README, a doc or a registry table only lists, or says has an MCP server, isn't a need: at most a note. Servers code saw are listed below; keep them.
- actions, bundles, outputs: code proposed them (see the baseline) from the scripts the texts run and the folders and files they write. Keep them; fix a gate or an arg, or drop one that's wrong. Add an action for a script code found (in the scripts above or source_list) that the texts run in a way code missed, such as through a wrapper, a package.json script or in prose; never for a file that isn't there. To change actions, give the whole map (code's that stay, plus yours); leave the field out to keep code's as they are.
- requirements.files: files an agent reads that must exist before a run (prompts, templates, context documents, scripts it runs), as paths in the suite folder. Never files an agent writes.
- rules: AGENTS.md, the SOP and the rules for every agent (keep the baseline's rules text: its paths are already the new ones).
- notes: what the user should know (anything you couldn't map, assumptions you made).

## Rules
- Never invent scripts, hooks, MCP servers or commands: code found every one, and the review lists them. Mention the ones that matter in notes. An action for a script code found isn't an invention.
- Everything code found (hooks, bin/, scripts, MCP servers) is kept in the suite and can run when its agents run; hooks run without asking.
- Files move when imported: "Paths that move" and "From outside the folder" list old → new. Write every instruction with the new paths; import_submit refuses an old one.
- Agents run from the suite folder; code rewrites "the repo root" and "the folder above" to say so. Pass scripts paths from the suite folder (for example node helpers/check.mjs posts/x/draft.md). Code rewrites a run of an action's script to "the <name> action": agents run actions only through their tools, which carry the suite's keys and gates.
- Files listed as left out aren't in the suite. When an agent needs one, say so in notes.
- Each agent has either "from" (a source path, kept verbatim as its instructions: an agent, command or skill file) or "instructions" (text you write). Prefer "from" when a source file already holds the instructions.
- Names: letters, digits, - and _. Field ids start with a letter. A choice field needs options.
- Don't put secret values anywhere. Keys are names only.
- Keep it simple: no more subagents than the source has work for. A simple source may have few or none: the orchestrator does those steps itself, so don't invent an agent to hold them.
- On an update ("Previous draft"), keep its agent names, and change only what the source changed.

When import_submit accepts the draft, reply DONE. If it lists problems, fix them and submit again.`;

export interface PromptOptions {
  copy?: CopyReport;
  /** Total size of the prompt's file section, in characters. */
  budget?: number;
  /** On an update: the draft the suite was built from (or `draftFromSuite` for an older import). */
  previous?: Draft;
}

export async function importPrompt(root: string, summary: SourceSummary, options: PromptOptions = {}): Promise<string> {
  const sections = [INSTRUCTIONS];
  sections.push(`## What code found\n\n\`\`\`json\n${JSON.stringify(summaryView(summary), null, 1)}\n\`\`\``);
  sections.push(keptSection(summary, options.copy));
  const moves = pathMap(summary, summary.baseline);
  // A source that is one skill moves whole into its skill folder, which the path map leaves out.
  const whole = summary.kind === 'suite' ? undefined : summary.keep.find((item) => item.from === '' && item.to !== '');
  if (moves.length > 0 || whole) {
    const example = whole && (summary.files.find((path) => path.includes('/')) ?? summary.files[0]);
    const rows = [...(whole ? [`- every file → ${whole.to}/ (${example} → ${whole.to}/${example})`] : []), ...moves.map((move) => `- ${move.from} → ${move.to}`)];
    sections.push(`## Paths that move\n\n${capped(rows, 60)}`);
  }
  const outside = summary.outside?.files ?? [];
  if (outside.length > 0) {
    const rows = outside.map(
      (file) => `- ${file.from} → ${file.to} (${file.kind}, ${file.bytes} B${file.referencedIn.length > 0 ? `, named in ${file.referencedIn.slice(0, 3).join(', ')}` : ''})`,
    );
    sections.push(`## From outside the folder\n\nThe user can switch each off. Read them with source_read at their new path.\n\n${capped(rows, 50)}`);
  }
  if (summary.mcpUses.length > 0) {
    const rows = summary.mcpUses.map(
      (use) => `- ${use.name}: ${use.tools.length > 0 ? use.tools.join(', ') : 'no tool named'} (in ${use.foundIn.slice(0, 3).join(', ')})`,
    );
    sections.push(`## MCP servers code saw the texts use\n\n${capped(rows, 40)}`);
  }
  sections.push(`## Baseline draft\n\n\`\`\`json\n${JSON.stringify(summary.baseline, null, 1)}\n\`\`\``);
  if (options.previous) sections.push(`## Previous draft\n\nKeep its step ids and agent names.\n\n\`\`\`json\n${previousView(rewriteDraft(options.previous, moves))}\n\`\`\``);

  const listing = await listSource(root, summary.outside ?? undefined);
  const tree = listing.map((file) => `${file.path} (${file.bytes} B${file.outside ? ', outside' : ''})`);
  const skipped = [...(options.copy?.skipped ?? []), ...summary.leftOut].map((item) => `${item.path} (left out: ${item.reason})`);
  sections.push(`## Files\n\n${[...tree, ...skipped].slice(0, 400).join('\n')}${tree.length + skipped.length > 400 ? '\n…' : ''}`);

  const head = sections.join('\n\n').length;
  let budget = options.budget ?? Math.max(MIN_FILE_BUDGET, TOTAL_BUDGET - head);
  const texts: string[] = [];
  for (const path of mainFiles(summary, listing.filter((file) => !file.outside).map((file) => file.path))) {
    if (budget <= 500) break;
    const read = await readSourceFile(root, path, 0, Math.min(FILE_CAP, budget));
    if (!read.ok || read.binary) continue;
    const more = read.nextOffset !== null ? `\n[… ${read.total - read.nextOffset} more characters: source_read with offset ${read.nextOffset}]` : '';
    const block = `### ${path}\n\n\`\`\`\`\n${read.text}${more}\n\`\`\`\``;
    texts.push(block);
    budget -= block.length;
  }
  if (texts.length > 0) sections.push(`## Main files\n\n${texts.join('\n\n')}`);
  sections.push('Now read anything else you need, then call import_submit.');
  return sections.join('\n\n');
}

function capped(rows: string[], max: number): string {
  return `${rows.slice(0, max).join('\n')}${rows.length > max ? `\n… and ${rows.length - max} more` : ''}`;
}

/** What's kept and what's left out (counts, the reasons and a few paths each). */
function keptSection(summary: SourceSummary, copy: CopyReport | undefined): string {
  const kept = summary.files.filter((path) => keptTarget(summary.keep, path) !== null).length;
  const byReason = new Map<string, string[]>();
  for (const item of [...(copy?.skipped ?? []), ...summary.leftOut]) byReason.set(item.reason, [...(byReason.get(item.reason) ?? []), item.path]);
  const lines = [`Kept: ${kept} source file${kept === 1 ? '' : 's'}${summary.outside ? `, plus ${summary.outside.copied.length} from outside the folder` : ''}.`];
  for (const [reason, paths] of byReason) lines.push(`- Left out, ${reason}: ${paths.length} (${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ', …' : ''})`);
  return `## Kept and left out\n\n${lines.join('\n')}`;
}

/** The previous draft, with long instructions shortened to fit. */
function previousView(previous: Draft): string {
  const room = Math.max(400, Math.floor(PREVIOUS_CAP / Math.max(1, previous.agents.length)));
  const view = {
    ...previous,
    ...(previous.rules ? { rules: shorten(previous.rules, 2000) } : {}),
    agents: previous.agents.map((agent) => (agent.instructions ? { ...agent, instructions: shorten(agent.instructions, room) } : agent)),
  };
  return JSON.stringify(view, null, 1);
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}[… ${text.length - max} more characters]` : text;
}

/** The summary without file bodies, for the prompt. */
function summaryView(summary: SourceSummary) {
  return {
    kind: summary.kind,
    detectedBy: summary.detectedBy,
    name: summary.name,
    title: summary.title,
    description: summary.description,
    agents: summary.agents.map(({ body: _body, ...agent }) => agent),
    skills: summary.skills,
    commands: summary.commands,
    mcpServers: summary.mcpServers.map(({ server, file }) => ({
      name: server.name,
      type: server.type,
      target: server.type === 'stdio' ? [server.command, ...server.args].join(' ') : server.url,
      file,
    })),
    hooks: summary.hooks,
    scripts: summary.scripts.slice(0, 60),
    ...(summary.scripts.length > 60 ? { moreScripts: summary.scripts.length - 60 } : {}),
    keys: summary.keys,
    domains: summary.domains,
    inputs: summary.inputs,
    setup: summary.setup,
    requirements: summary.requirements,
    notes: summary.notes,
  };
}

/**
 * The files worth showing first: manifests, rules, agents, commands, skills, the entry file, configs, prompts and
 * templates, then other Markdown (old outputs last).
 */
function mainFiles(summary: SourceSummary, files: string[]): string[] {
  const ordered = [
    '.claude-plugin/plugin.json',
    '.codex-plugin/plugin.json',
    'plugin.json',
    'suite.yaml',
    ...files.filter((path) => /^readme(\.md)?$/i.test(path)),
    'AGENTS.md',
    'CLAUDE.md',
    ...summary.agents.map((agent) => agent.file),
    ...summary.commands.map((command) => command.file),
    ...summary.skills.map((skill) => skill.file),
    ...files.filter((path) => /\.(ya?ml)$/i.test(path) && !path.includes('/')),
    ...files.filter((path) => /^\.archon\/workflows\//.test(path)),
    ...summary.mcpServers.map((server) => server.file),
    ...summary.hooks.map((hook) => hook.file),
    'server.json',
    '.mcp.json',
    ...files.filter((path) => /^(prompts?|templates?|instructions)\/.+\.md$/i.test(path)),
    ...files.filter((path) => /\.md$/i.test(path) && !path.includes('/')),
    ...files.filter((path) => /\.md$/i.test(path)),
  ];
  const present = new Set(files);
  return [...new Set(ordered)].filter((path) => present.has(path));
}

/** `source_list`: every file in the copy, with its size, then the copied outside files under their suite paths. */
export async function listSource(root: string, outside?: OutsideFiles): Promise<Array<{ path: string; bytes: number; outside?: true }>> {
  const files = await listFiles(root);
  const inside = await Promise.all(files.map(async (path) => ({ path, bytes: (await stat(join(root, path))).size })));
  if (!outside) return inside;
  const known = new Set(files);
  const extra = (await outsideCopied(outside)).filter((path) => !known.has(path));
  return [...inside, ...(await Promise.all(extra.map(async (path) => ({ path, bytes: (await stat(join(outside.dir, path))).size, outside: true as const }))))];
}

export type SourceRead =
  | { ok: true; path: string; text: string; binary: boolean; offset: number; nextOffset: number | null; total: number; outside?: true }
  | { ok: false; error: string };

/** `source_read`: a file's text from `offset`, refusing anything outside the copy (or the copied outside files). */
export async function readSourceFile(root: string, path: string, offset = 0, limit = READ_LIMIT, outside?: OutsideFiles): Promise<SourceRead> {
  const normal = toPosix(String(path ?? ''));
  if (!normal || unsafePath(normal) || !staysInside(normal)) return { ok: false, error: `"${path}" is not a path inside the source.` };
  const files = await listFiles(root);
  let base = root;
  if (!files.includes(normal)) {
    if (!outside || !(await outsideCopied(outside)).includes(normal)) return { ok: false, error: `There is no file "${normal}" in the source. Call source_list.` };
    base = outside.dir;
  }
  const data = await readFile(join(base, normal));
  const mark = base === root ? {} : { outside: true as const };
  if (!looksLikeText(data)) return { ok: true, path: normal, text: '', binary: true, offset: 0, nextOffset: null, total: data.length, ...mark };
  const text = data.toString('utf8');
  const start = Math.max(0, Math.min(Math.floor(Number(offset) || 0), text.length));
  const end = Math.min(text.length, start + Math.max(1, Math.min(limit, READ_LIMIT)));
  return { ok: true, path: normal, text: text.slice(start, end), binary: false, offset: start, nextOffset: end < text.length ? end : null, total: text.length, ...mark };
}
