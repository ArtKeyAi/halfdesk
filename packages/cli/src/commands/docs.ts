import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assets, DOC_TOPICS, type DocTopic } from '../assets';
import type { Command } from '../command';
import { CLI_NAME } from '../names';
import { CliError, EXIT, type CommandResult } from '../output';

export const docsCommand: Command = {
  name: 'docs',
  summary: 'Print the developer docs: everything in one file, or one topic.',
  usage: 'halfdesk docs [topic] [--path]',
  details:
    'Topics: reference (suite.yaml), services (setup, the service catalog and the connection helper), authoring (the dashboard SDK and kit), guide (your first suite), cli (these commands), dev-log (the log format), agents (how a coding agent works with the kit), examples (the worked examples). Without a topic: llms-full.txt, all of them in one file.',
  flags: { path: { type: 'boolean', description: "Print the file's path instead of its text." } },
  output: { topic: 'The topic, or "all".', path: 'The file, absolute.', text: 'Its text (left out with --path).' },
  exits: { [EXIT.ok]: 'Printed.', [EXIT.usage]: 'No such topic.', [EXIT.environment]: "This copy of the CLI doesn't have that file." },
  async run({ positionals, flags }) {
    return readDoc(positionals[0] ?? null, Boolean(flags['path']));
  },
};

/** One topic's file (or all of them in one), from `docs` (dist/docs) and `full` (dist/llms-full.txt). */
export function readDoc(topic: string | null, pathOnly: boolean, docs = assets.docs, full = assets.llmsFull): CommandResult {
  if (topic !== null && !(topic in DOC_TOPICS)) {
    throw new CliError(EXIT.usage, `There's no topic "${topic}".`, `Use one of: ${Object.keys(DOC_TOPICS).join(', ')}; or no topic for everything.`);
  }
  const path = topic === null ? full : join(docs, DOC_TOPICS[topic as DocTopic]);
  if (!existsSync(path)) {
    throw new CliError(
      EXIT.environment,
      `This copy of the CLI has no ${topic === null ? 'llms-full.txt' : `docs for "${topic}"`} (${path} is missing).`,
      `Reinstall the CLI (npm install), or build it again from the repo (pnpm --filter @halfdesk/cli build).${topic === null ? ` One topic may still be there: ${CLI_NAME} docs reference.` : ''}`,
    );
  }
  const name = topic ?? 'all';
  if (pathOnly) return { code: EXIT.ok, data: { topic: name, path }, text: path };
  const text = readFileSync(path, 'utf8');
  return { code: EXIT.ok, data: { topic: name, path, text }, text };
}
