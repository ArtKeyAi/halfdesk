import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseManifest, type Manifest } from '@halfdesk/suite';
import { BROWSER_NEED } from '@halfdesk/types';
import { DOC_TOPICS, type DocTopic } from '../assets';
import { APP_NAME, CLI_NAME } from '../names';

/**
 * The docs made at build, into `dist/` (`scripts/build.mjs` runs `writeDocs` after copying the topic files and the
 * examples): `docs/examples.md` from the examples' `suite.yaml`, then `llms.txt` (an index, llmstxt.org's format) and
 * `llms-full.txt` (every topic in one file).
 */

/** Each topic in a line, in the order `llms-full.txt` puts them: how to work first, then what to write, then the tools. */
const TOPICS: Record<DocTopic, string> = {
  agents: 'How a coding agent works with the kit: the loop, the commands, the rules and the safety model. Read it first.',
  guide: 'Your first suite: from an empty folder to a suite running in the app.',
  services: "Setup: the setup chat, features and services, what validate checks, the scripts' connection helper, and the service catalog.",
  reference: "suite.yaml: every key, with its type, default, rules and examples, and where the user's imported files land (inbox/).",
  authoring: "The dashboard: the SDK's hooks and functions, files in and out through the app's Open and Save dialogs and drag and drop, the kit's components and the style rules.",
  cli: 'Every command: usage, flags, JSON fields and exit codes, and the shape of a problem.',
  'dev-log': 'The dev log: where it is, and every entry type with its fields.',
  examples: 'The worked examples: what each one shows, and where it is.',
};

interface Example {
  folder: string;
  name: string;
  description: string | null;
  manifest: Manifest | null;
  agents: string[];
  dashboard: boolean;
}

function readExample(examples: string, folder: string): Example {
  const dir = join(examples, folder);
  const agentsDir = join(dir, 'agents');
  const agents = existsSync(agentsDir) ? readdirSync(agentsDir).filter((file) => file.endsWith('.md')).map((file) => file.slice(0, -3)).sort() : [];
  const dashboard = existsSync(join(dir, 'dashboard'));
  const manifestFile = join(dir, 'suite.yaml');
  if (!existsSync(manifestFile)) {
    const sop = existsSync(join(dir, 'AGENTS.md')) ? readFileSync(join(dir, 'AGENTS.md'), 'utf8') : '';
    const heading = /^#\s+(.+)$/m.exec(sop)?.[1]?.trim() ?? folder;
    return { folder, name: heading, description: null, manifest: null, agents, dashboard };
  }
  const parsed = parseManifest(readFileSync(manifestFile, 'utf8'));
  if (!parsed.ok) throw new Error(`examples/${folder}/suite.yaml doesn't load: ${parsed.problems.map((problem) => problem.message).join(' ')}`);
  return { folder, name: parsed.manifest.name, description: parsed.manifest.description ?? null, manifest: parsed.manifest, agents, dashboard };
}

const names = (record: Record<string, unknown> | undefined) => Object.keys(record ?? {}).map((name) => `\`${name}\``);

/** An MCP need's gated tools: " (`send_email` gated: send)". */
function gatedTools(tools: NonNullable<Manifest['mcp']>[string]['tools']): string {
  const gated = Object.entries(tools ?? {}).flatMap(([tool, override]) => (override === 'read' ? [] : [`\`${tool}\` gated: ${override.gate.kind}`]));
  return gated.length > 0 ? ` (${gated.join(', ')})` : '';
}

/** Whether no recommended feature needs the browser, so nobody is asked for it at the start. */
const browserStartsOff = (manifest: Manifest) => {
  const features = (manifest.features ?? []).filter((feature) => (feature.needs ?? []).flat().includes(BROWSER_NEED));
  return features.length > 0 && features.every((feature) => feature.recommended === false);
};

/** What an example shows, one line per part it has. */
function shows(example: Example): string[] {
  const { manifest } = example;
  const actions = Object.entries(manifest?.actions ?? {}).map(([name, action]) => {
    const notes = [action.quick ? 'quick' : null, action.gate ? `gated: ${action.gate.kind}` : null, action.mcp ? 'MCP tool' : null].filter(Boolean);
    return `\`${name}\`${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`;
  });
  const gatedAgents = Object.entries(manifest?.agents ?? {}).filter(([, policy]) => policy.gate).map(([name, policy]) => `\`${name}\` (${policy.gate!.kind})`);
  const parts: Array<[string, string[]]> = [
    ['Subagents', example.agents.map((name) => `\`${name}\``)],
    ['Gated subagents', gatedAgents],
    ['Workflows', names(manifest?.workflows)],
    ['Actions', actions],
    ['Collections', names(manifest?.collections)],
    ['Bundles', Object.entries(manifest?.bundles ?? {}).map(([name, bundle]) => `\`${name}\` (\`${bundle.path}\`)`)],
    ['MCP servers', Object.entries(manifest?.mcp ?? {}).map(([name, need]) => `\`${name}\`${gatedTools(need.tools)}`)],
    ['Services', Object.entries(manifest?.services ?? {}).map(([name, service]) => `\`${name}\`${service.cli ? ' (its command-line tool)' : ''}`)],
    ['Browser', manifest?.browser ? [`optional${browserStartsOff(manifest) ? ', for a feature that starts off' : ''}`] : []],
    ['Keys', names(manifest?.keys)],
    ['Inputs', names(manifest?.inputs)],
    ['Setup', names(manifest?.setup)],
    ['Parameters', names(manifest?.parameters)],
    ['Outcomes', names(manifest?.outcomes)],
    ['Outputs', (manifest?.outputs ?? []).map((path) => `\`${path}\``)],
  ];
  return [
    ...parts.filter(([, items]) => items.length > 0).map(([label, items]) => `- **${label}:** ${items.join(', ')}`),
    `- **Dashboard:** ${example.dashboard ? 'yes, in `dashboard/`' : 'none'}`,
    ...(manifest ? [] : ['- **No `suite.yaml`:** a plain agent folder (an SOP and subagents). The app reads such a folder with its import agent, so `validate` reports it and `new --example` leaves it out; it shows what an imported agent project looks like.']),
  ];
}

function examplesDoc(examples: Example[]): string {
  const lines = [
    '# Worked examples',
    '',
    `These complete suites come with the ${CLI_NAME} package, in \`dist/examples/\`. Start a project from one with \`${CLI_NAME} new <folder> --example <name>\`, or read one for a pattern. Their descriptions say what they talk to; the ones that would publish or send use a fake sink on 127.0.0.1.`,
    '',
    ...examples.flatMap((example) => [
      `## ${example.name}`,
      '',
      `\`--example ${example.folder}\` · \`dist/examples/${example.folder}/\``,
      '',
      ...(example.description ? [example.description, ''] : []),
      ...shows(example),
      '',
    ]),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}

function llmsIndex(examples: Example[]): string {
  const lines = [
    `# ${CLI_NAME}`,
    '',
    `> The developer kit for ${APP_NAME} AI Suites, built for coding agents: a CLI (new, validate, dev, screenshot, pack, publish) and its docs. A suite is a folder: suite.yaml, AGENTS.md (the SOP), subagents, actions, data and a React dashboard.`,
    '',
    `Every command is non-interactive, takes --json and exits with a stable code. \`${CLI_NAME} docs <topic>\` prints one file below; \`${CLI_NAME} docs\` prints llms-full.txt, all of them in one file.`,
    '',
    '## Docs',
    '',
    ...(Object.entries(TOPICS) as Array<[DocTopic, string]>).map(([topic, line]) => `- [${topic}](docs/${DOC_TOPICS[topic]}): ${line}`),
    '',
    '## Optional',
    '',
    ...examples.map((example) => `- [${example.name}](examples/${example.folder}/${example.manifest ? 'suite.yaml' : 'AGENTS.md'}): ${example.description ?? 'A folder suite with no suite.yaml: its SOP and subagents.'}`),
  ];
  return `${lines.join('\n')}\n`;
}

function llmsFull(dist: string): string {
  const parts = (Object.keys(TOPICS) as DocTopic[]).map((topic) => {
    const file = `docs/${DOC_TOPICS[topic]}`;
    const path = join(dist, file);
    const body = existsSync(path) ? readFileSync(path, 'utf8').trim() : `(${file} isn't in this build.)`;
    return [`<!-- file: ${file} (${CLI_NAME} docs ${topic}) -->`, '', body].join('\n');
  });
  const head = [`# ${CLI_NAME}: every developer doc in one file`, '', `In order: ${Object.keys(TOPICS).join(', ')}. Each part starts with a comment naming its file.`].join('\n');
  return `${[head, ...parts].join('\n\n---\n\n')}\n`;
}

export async function writeDocs(dist: string): Promise<void> {
  const examplesDir = join(dist, 'examples');
  const examples = existsSync(examplesDir)
    ? readdirSync(examplesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => readExample(examplesDir, entry.name))
    : [];
  mkdirSync(join(dist, 'docs'), { recursive: true });
  writeFileSync(join(dist, 'docs', DOC_TOPICS.examples), examplesDoc(examples));
  writeFileSync(join(dist, 'llms.txt'), llmsIndex(examples));
  writeFileSync(join(dist, 'llms-full.txt'), llmsFull(dist));
}
