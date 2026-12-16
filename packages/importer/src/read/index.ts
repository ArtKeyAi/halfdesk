import { basename, posix } from 'node:path';
import type { SourceKind } from '@halfdesk/types';
import type { CopyReport } from '../copy';
import type { Detection } from '../detect';
import type { Draft } from '../draft';
import { asString, isRecord, listFiles, parseJson, readText } from '../files';
import { parseMarkdown } from '../frontmatter';
import { slug } from '../names';
import { pathMap, rewriteDraft, rewriteOutside, type SourceFolder } from '../paths';
import type { OutsideFiles, SourceSummary } from '../summary';
import { readArchon } from './archon';
import { baselineDraft, type Meta } from './baseline';
import { addKey, newBag, note, type Bag } from './collect';
import { keepWholeFolder, suiteLeftOut } from './keep';
import { outsideCopied, scanUses } from './uses';
import { propose, type PackageScripts, type ProposalText } from './proposals';
import { readGoose } from './goose';
import { readMcpSource } from './mcp-server';
import { readRules, readSkill } from './parts';
import { readHalfdesk } from './suite';
import { readPlugin, type PluginMeta } from './plugin';
import { readProject } from './project';
import { scanCode } from './scan';
import { isKeyName } from './script-keys';

export interface ReadOptions {
  /** The source's name in words (a folder or repo name), for sources whose files don't name themselves. */
  name?: string;
  /** A marketplace's chosen entry: the manifest when the plugin has none, and the kind the review shows. */
  market?: { kind: 'claudeMarketplace' | 'codexMarketplace'; entry: Record<string, unknown> };
  /** The safe copy's report: literal secrets it replaced become keys. */
  copy?: CopyReport;
  /** Outside files the texts use (`findOutside`), already copied through `copySource` into `dir` at `dir/<to>`. */
  outside?: OutsideFiles;
  /** The source folder on this computer, when it is one: absolute paths into it are rewritten to the suite folder. */
  sourceDir?: string | null;
}

/** Folder kinds that keep every file of the read root (minus agent config and paths the suite owns). */
const WHOLE_FOLDER = new Set<SourceKind>(['agentProject', 'claudePlugin', 'codexPlugin', 'claudeMarketplace', 'codexMarketplace', 'gooseRecipe', 'archonWorkflow']);

/** Reads a copied source into one `SourceSummary`. `root` is the folder the detection ran on. */
export async function readSource(root: string, detection: Detection, options: ReadOptions = {}): Promise<SourceSummary> {
  const files = await listFiles(root);
  const bag = newBag(root, files);
  const fallbackName = options.name ?? basename(root);
  let meta: PluginMeta = { name: fallbackName, title: null, description: null, version: null, author: null, license: null };
  let rules = await readRules(bag);
  let draft: Partial<Draft> = {};
  let fullDraft: Draft | null = null;

  switch (detection.kind) {
    case 'suite': {
      const read = await readHalfdesk(bag);
      meta = read.meta;
      fullDraft = read.draft;
      break;
    }
    case 'claudePlugin':
    case 'codexPlugin':
    case 'claudeMarketplace':
    case 'codexMarketplace':
      meta = await readPlugin(bag, fallbackName, options.market?.entry ?? null);
      break;
    case 'agentProject':
      await readProject(bag);
      meta = { ...meta, name: fallbackName };
      break;
    case 'skill': {
      const entryFolder = detection.entry && detection.entry.includes('/') ? detection.entry.replace(/\/SKILL\.md$/i, '') : '';
      await readSkill(bag, entryFolder);
      const skill = bag.skills[0];
      meta = { ...meta, name: skill?.name ?? fallbackName, description: skill?.description ?? null, ...(await skillMeta(bag, skill?.file)) };
      rules = null;
      break;
    }
    case 'mcpServer':
      meta = await readMcpSource(bag, detection.entry ?? (files.includes('server.json') ? 'server.json' : '.mcp.json'));
      break;
    case 'gooseRecipe': {
      const read = await readGoose(bag, detection.entry ?? 'recipe.yaml');
      meta = read.meta;
      draft = read.draft;
      rules = { file: detection.entry ?? 'recipe.yaml', text: read.rules };
      break;
    }
    case 'archonWorkflow': {
      const entry = detection.entry ?? detection.workflows[0];
      if (!entry) throw new Error('No Archon workflow was chosen.');
      const read = await readArchon(bag, entry);
      meta = read.meta;
      draft = read.draft;
      rules = { file: entry, text: read.rules };
      break;
    }
  }

  await scanCode(bag);
  // A removed secret becomes a key only where a reference is passed at run time (MCP env and headers, which the MCP
  // reader declares). Elsewhere (tests, docs, scripts) it's listed on the review as removed, never as a required key.
  for (const name of await exampleKeyNames(bag)) if (isKeyName(name.name)) addKey(bag, name.name, name.file, { required: false });
  for (const text of detection.notes) note(bag, text);

  // Single-file sources and Halfdesk suites keep what they kept before.
  const whole = WHOLE_FOLDER.has(detection.kind) && !options.copy?.entry;
  // A Goose recipe or Archon workflow names its own file as the rules' file; only AGENTS.md or CLAUDE.md are regenerated.
  const rulesFile = rules && /^(AGENTS|CLAUDE)\.md$/i.test(rules.file) ? rules.file : null;
  const leftOut = detection.kind === 'suite' ? suiteLeftOut(bag) : whole ? keepWholeFolder(bag, rulesFile) : [];
  const outside = options.outside && detection.kind !== 'suite' ? { ...options.outside, copied: await outsideCopied(options.outside) } : null;
  const texts = [
    ...(rules ? [{ text: rules.text, foundIn: rules.file }] : []),
    ...(draft.agents ?? []).flatMap((agent) => (agent.instructions ? [{ text: agent.instructions, foundIn: `agents/${agent.name}.md` }] : [])),
  ];
  const { mcp: mcpUses, clis } = detection.kind === 'suite' ? { mcp: [], clis: [] } : await scanUses(bag, outside, texts);

  let baseline = fullDraft ?? baselineDraft(bag, meta, rules?.text ?? null, draft);
  const kind = options.market?.kind ?? detection.kind;
  baseline = rewriteDraft(baseline, pathMap({ kind, keep: bag.keep, agents: bag.agents, outside }, baseline));
  // M6d: a Halfdesk suite keeps its own suite.yaml; any other source gets code's bundles, outputs and actions.
  const sourceFolder: SourceFolder = { name: fallbackName, dir: options.sourceDir ?? null };
  let proposed: SourceSummary['proposed'];
  if (detection.kind !== 'suite') {
    proposed = propose(await proposalTexts(bag, rules, draft, sourceFolder), new Set([...bag.files, ...(outside?.copied ?? [])]), [...bag.keep, ...(outside?.copied ?? []).map((path) => ({ from: path, to: path }))], await packageScripts(bag));
    baseline = {
      ...baseline,
      ...(Object.keys(proposed.actions).length > 0 ? { actions: proposed.actions } : {}),
      ...(Object.keys(proposed.bundles).length > 0 ? { bundles: proposed.bundles } : {}),
      ...(proposed.outputs.length > 0 ? { outputs: proposed.outputs } : {}),
    };
  }
  return { ...finish(bag, detection, options, meta, rules, baseline, { leftOut, outside, mcpUses }), clis, ...(proposed ? { proposed } : {}), sourceFolder };
}

/** package.json scripts by folder, so `npm run <name>` in the texts finds the script it runs. */
async function packageScripts(bag: Bag): Promise<PackageScripts> {
  const scripts: PackageScripts = {};
  for (const path of bag.files) {
    if (!/(?:^|\/)package\.json$/.test(path) || path.includes('node_modules/')) continue;
    const value = parseJson((await readText(bag.root, path)) ?? '');
    if (!isRecord(value) || !isRecord(value.scripts)) continue;
    const folder = posix.dirname(path) === '.' ? '' : posix.dirname(path);
    scripts[folder] = Object.fromEntries(Object.entries(value.scripts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  }
  return scripts;
}

/** The instructions, in the order a run reads them: the rules, each agent, then skills and commands. */
async function proposalTexts(bag: Bag, rules: { file: string; text: string } | null, draft: Partial<Draft>, source: SourceFolder): Promise<ProposalText[]> {
  const texts: ProposalText[] = [];
  if (rules) texts.push({ text: rules.text, foundIn: rules.file, agent: null });
  for (const agent of bag.agents) texts.push({ text: agent.body, foundIn: agent.file, agent: agent.name });
  for (const agent of draft.agents ?? []) if (agent.instructions) texts.push({ text: agent.instructions, foundIn: `agents/${agent.name}.md`, agent: agent.name });
  for (const file of [...bag.skills.map((skill) => skill.file), ...bag.commands.map((command) => command.file)]) {
    const text = await readText(bag.root, file);
    if (text !== null) texts.push({ text: parseMarkdown(text).body, foundIn: file, agent: null });
  }
  return texts.map((item) => ({ ...item, text: rewriteOutside(item.text, source).text }));
}

function finish(
  bag: Bag,
  detection: Detection,
  options: ReadOptions,
  meta: PluginMeta,
  rules: { file: string; text: string } | null,
  baseline: Draft,
  extra: Pick<SourceSummary, 'leftOut' | 'outside' | 'mcpUses'>,
): SourceSummary {
  return {
    ...extra,
    outsideRefs: bag.outsideRefs,
    kind: options.market?.kind ?? detection.kind,
    detectedBy: detection.detectedBy,
    name: meta.name,
    title: meta.title,
    description: meta.description,
    version: meta.version,
    author: meta.author,
    license: meta.license,
    agents: bag.agents,
    skills: bag.skills,
    commands: bag.commands,
    rules,
    mcpServers: bag.mcp,
    hooks: bag.hooks,
    scripts: bag.scripts,
    keys: [...bag.keys.values()],
    domains: [...bag.domains.values()],
    setup: bag.setup,
    inputs: bag.inputs,
    requirements: { tools: [...bag.tools].sort(), notes: null },
    keep: bag.keep,
    baseline,
    notes: bag.notes,
    files: [...bag.files].sort(),
  };
}

/** Names in `.env.example` (copied with blank values); the caller keeps the ones that are keys, not settings. */
async function exampleKeyNames(bag: Bag): Promise<Array<{ name: string; file: string }>> {
  const names: Array<{ name: string; file: string }> = [];
  for (const file of ['.env.example', '.env.sample', '.env.template']) {
    if (!bag.files.has(file)) continue;
    const text = (await readText(bag.root, file)) ?? '';
    for (const match of text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)) names.push({ name: match[1]!, file });
  }
  return names;
}

async function skillMeta(bag: Bag, file: string | undefined): Promise<Partial<Meta & { version: string | null; license: string | null }>> {
  if (!file) return {};
  const { data } = parseMarkdown((await readText(bag.root, file)) ?? '');
  const metadata = isRecord(data.metadata) ? data.metadata : {};
  const compatibility = asString(data.compatibility);
  if (compatibility) note(bag, `Compatibility: ${compatibility}`);
  const allowed = asString(data['allowed-tools']);
  if (allowed) note(bag, `The skill asks for these tools: ${allowed}.`);
  return { name: slug(asString(data.name) ?? bag.skills[0]?.name ?? 'skill'), version: asString(metadata.version) ?? asString(data.version), license: asString(data.license) };
}
