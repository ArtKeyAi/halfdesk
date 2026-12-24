import type { BundleItem, CompanyBasics, InputField, InputValue, InputValues, RecordFields, SkillInfo } from '@halfdesk/types';
import type { AgentFile, Suite } from '../load';
import { appFileSections, type AppFiles } from './app-files';
import { contextSections, type PromptContext } from './context';
import { filesSection, progressSection, toolLines, type SessionTools } from './facts';
import { browserLines } from './browser';
import { profileSection } from './profile';

export * from './app-files';
export * from './facts';
export * from './item';
export * from './profile';

/**
 * The prompts the runner sends. They carry the suite's rules, the instructions, the inputs and the earlier
 * results themselves, so no agent has to find or load `AGENTS.md` on its own.
 */

export interface EarlierStep {
  id: string;
  ok: boolean;
  summary: string | null;
  outputs: string[];
}

/** The data row a run was started from (M5b), with its fields when the run started; null fields when it's gone. */
export interface DataRow {
  collection: string;
  id: string;
  fields: RecordFields | null;
}

/** A message in a task's thread (M5b), as the prompts show it. */
export interface ThreadMessage {
  from: string;
  to: string;
  text: string;
}

/**
 * Another run of the same suite that is active at the same time (decision 2 after M5b): runs may overlap, so each
 * run's agents hear what the others are doing. Gathered by the runner, best-effort.
 */
export interface OtherRun {
  number: number;
  /** What it runs, for example `the task "Ship a post"` or `the workflow "Write a post"`. */
  what: string;
  /** The subagents working right now. */
  working: string[];
  /** True while it waits for the user's approval. */
  waiting: boolean;
  /** Files it changed so far, as far as the app can tell: the edits its agents reported. */
  files: string[];
  /** Collections it wrote records to. */
  collections: string[];
}

/** The note shows at most this many runs, and this many names in each list, so it stays near 15 lines. */
const OTHER_RUNS_SHOWN = 10;
const NAMES_SHOWN = 5;

const oneLine = (text: string, limit = 120) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};
const listOf = (names: string[]) => {
  const shown = names.slice(0, NAMES_SHOWN).map((name) => oneLine(name, 100));
  return names.length > NAMES_SHOWN ? `${shown.join(', ')} and ${names.length - NAMES_SHOWN} more` : shown.join(', ');
};

/**
 * A short note about the other active runs of the suite, for every agent prompt in a run: what each runs, who is
 * working now, and the files and collections it has touched so far. Null when no other run is active.
 */
export function otherRunsNote(others: OtherRun[]): string | null {
  if (others.length === 0) return null;
  const sorted = [...others].sort((a, b) => a.number - b.number);
  const lines = sorted.slice(0, OTHER_RUNS_SHOWN).map((run) => {
    const now = run.working.length > 0 ? `${listOf(run.working)} working now` : run.waiting ? 'waiting for approval' : 'between turns';
    const files = run.files.length > 0 ? `Files so far: ${listOf(run.files)}.` : 'No file changes reported yet.';
    const records = run.collections.length > 0 ? ` Records in: ${listOf(run.collections)}.` : '';
    return `- Run ${run.number}, ${oneLine(run.what)}: ${now}. ${files}${records}`;
  });
  if (sorted.length > OTHER_RUNS_SHOWN) lines.push(`- And ${sorted.length - OTHER_RUNS_SHOWN} more runs.`);
  return [
    '## Other runs working now',
    '',
    "Other runs of this suite are going at the same time as yours. Avoid editing files another run is working on; if you need to coordinate with one, do it through the records. File lists are best-effort: the app sees only the edits agents report.",
    '',
    ...lines,
  ].join('\n');
}

/** The note as a prompt section list: empty when no other run is active. */
const othersSection = (others: OtherRun[] | undefined) => {
  const note = otherRunsNote(others ?? []);
  return note ? [note] : [];
};

const FINISH = [
  'End your reply with one line, exactly in this form:',
  'RESULT: ok - <one-line summary of what you did>',
  "If you couldn't do the step, end with: RESULT: failed - <the reason>",
].join('\n');

/** M6d: the default workflow's instruction (`instructions: null`): the SOP itself. */
export const SOP_INSTRUCTION =
  'Run the SOP: AGENTS.md (the suite rules above) is the procedure. Follow it for the inputs below, in its order. Skip what is already done (its files exist); follow its retry rules.';

/** Gated work goes through the suite's gates: the app asks the user, so nothing asks twice or goes around them. */
const GATED_RULES = [
  "Publishing, sending, spending money and deleting happen only through what the suite gates for them (its gated subagents and actions): the app asks the user before they run, so don't call `ask_approval` for them. Never do them yourself, with commands, files or any other tool.",
  'Call `ask_approval` (a short title and the kind) only before such an action nothing gated covers, and go on only if it is approved.',
];

const RULES_HEADING = '## Suite rules (AGENTS.md)';

/** The suite's own facts for a session: where files go, then its tools. */
function factSections(suite: Suite, tools: SessionTools | undefined, item: BundleItem | null | undefined, extra: string[] = []): string[] {
  const lines = [...(tools ? toolLines(suite, tools) : []), ...extra];
  const files = filesSection(suite, { item });
  return [...(files ? [files] : []), ...(lines.length > 0 ? [`## Tools\n\n${lines.join('\n')}`] : [])];
}

/**
 * A one-off task (M5 `runs.task`): the suite's whole context (`AGENTS.md`, learned rules, preferences, skills,
 * setup), then the task. M6d: also a workflow with no subagents (the orchestrator alone, with the SOP's instruction).
 */
export function taskPrompt(options: {
  suite: Suite;
  task: { title: string; prompt: string };
  setup?: InputValues;
  /** Requirements the user set to "Run without it", by name: the Setup section says they aren't connected. */
  skipped?: string[];
  appFiles?: AppFiles;
  /** M6c: the app-wide, suite and step context (`readPromptContext`). */
  context?: PromptContext | null;
  /** M11: the user's shared "About you" profile; a prompt carries the parts the suite names in `profile:`. */
  profile?: CompanyBasics | null;
  /** M5b: the task's free inputs and the data row it was started from. M6d: `fields` label a workflow's inputs. */
  inputs?: InputValues;
  fields?: InputField[];
  row?: DataRow | null;
  /** The suite's other active runs, right now. */
  otherRuns?: OtherRun[];
  /** M6d: the app's tools the session has (with them, `ask_approval` too), and the run's bundle item. */
  tools?: SessionTools;
  item?: BundleItem | null;
}): string {
  const { suite, task, setup = {}, skipped, appFiles, context, profile, inputs = {}, fields = [], row, otherRuns, tools, item } = options;
  const sections = [`You are doing a one-off task for the suite "${suite.name}". Work only inside the current folder.`, ...othersSection(otherRuns)];
  if (suite.rules) sections.push(`${RULES_HEADING}\n\n${suite.rules.trim()}`);
  sections.push(...appFileSections(appFiles, suite.declares.parameters));
  sections.push(...contextSections(context, null));
  sections.push(...factSections(suite, tools, item, tools ? GATED_RULES : []));
  sections.push(...suiteSections(suite, setup, skipped, profile));
  if (Object.keys(inputs).length > 0) sections.push(`## Inputs\n\n${formatInputs(fields, inputs)}`);
  if (row) sections.push(rowSection(row));
  const progress = progressSection(item);
  if (progress) sections.push(progress);
  sections.push(`## Your task: ${task.title.trim()}\n\n${task.prompt.trim()}`);
  sections.push(`## Finish\n\n${FINISH.replace("couldn't do the step", "couldn't do the task")}`);
  return sections.join('\n\n');
}

/** The longest a message may be in a prompt, and the most of a thread a prompt carries (the newest is kept). */
const MESSAGE_LIMIT = 8_000;
const THREAD_LIMIT = 40_000;

export interface OrchestratorAgent {
  name: string;
  description: string | null;
  /** The kind of approval it waits for before its first turn, if any. */
  gate: string | null;
}

/**
 * The orchestrator of a workflow (the SOP or a saved task) or a task with subagents (M5b, M6d): the suite's context, the
 * instruction, the subagents it may message and the rules. It does a small step, or one no subagent fits, itself (M9),
 * and hands the rest to subagents only through `message_agent`; gated actions happen only through what the suite gates.
 * A resumed run also carries the messages and the subagent turns so far.
 */
export function orchestratorPrompt(options: {
  suite: Suite;
  title: string;
  instruction: string;
  agents: OrchestratorAgent[];
  inputs: InputValues;
  fields: InputField[];
  row?: DataRow | null;
  turns: { used: number; limit: number };
  /** A resumed run: what happened before it stopped. */
  resume?: { messages: ThreadMessage[]; done: EarlierStep[] } | null;
  setup?: InputValues;
  /** Requirements the user set to "Run without it", by name: the Setup section says they aren't connected. */
  skipped?: string[];
  appFiles?: AppFiles;
  /** M6c: the app-wide, suite and step context (`readPromptContext`). */
  context?: PromptContext | null;
  /** M11: the user's shared "About you" profile; a prompt carries the parts the suite names in `profile:`. */
  profile?: CompanyBasics | null;
  /** The suite's other active runs, right now. */
  otherRuns?: OtherRun[];
  /** M6d: whether the session has the suite's action tools, and the run's bundle item. */
  actions?: boolean;
  item?: BundleItem | null;
}): string {
  const { suite, title, instruction, agents, inputs, fields, row, turns, resume, setup = {}, skipped, appFiles, context, profile, otherRuns, actions = false, item } = options;
  const sections = [`You are the orchestrator of a task for the suite "${suite.name}". Work only inside the current folder.`, ...othersSection(otherRuns)];
  if (suite.rules) sections.push(`${RULES_HEADING}\n\n${suite.rules.trim()}`);
  sections.push(...appFileSections(appFiles, suite.declares.parameters));
  sections.push(...contextSections(context, null));
  sections.push(`## Your task: ${title.trim()}\n\n${instruction.trim()}`);
  const gated = (gate: string | null) => (gate ? ` (the user approves it before it runs: ${gate})` : '');
  sections.push(`## Subagents\n\n${agents.map((agent) => `- ${agent.name}: ${agent.description ?? 'no description'}${gated(agent.gate)}`).join('\n')}`);
  const how = [
    '## How to work',
    '',
    'Do a step yourself, with your own tools, when it is small or no subagent fits it. Hand a step to a subagent when one matches the work, the work is long, or parts can run in parallel. A stage a gated subagent does always goes to that subagent.',
    "Send a subagent a message with the app's `message_agent` tool: `agent` is its name and `message` is what you want from it. Each message is a fresh turn of that subagent, which sees its own earlier messages in this run, and the tool returns its reply.",
    "Subagents can't reach each other. To pass something from one to another, put it in your message to the other. You may message several subagents at the same time.",
    `You have ${turns.limit} subagent turns in all, and ${turns.used} are used. When \`message_agent\` says the limit is reached, finish, or say what is left for the user.`,
    ...GATED_RULES,
    'To hand work on, never use your own subagent or task tools: use `message_agent`, so every turn is tracked.',
    'A tool may answer that a subagent or the user is still working or waiting. Then call it again with the same arguments, and keep doing so until it gives a result.',
  ];
  sections.push(how.join('\n'));
  sections.push(...factSections(suite, { records: true, actions }, item));
  sections.push(...suiteSections(suite, setup, skipped, profile));
  sections.push(`## Inputs\n\n${formatInputs(fields, inputs)}`);
  if (row) sections.push(rowSection(row));
  const progress = progressSection(item);
  if (progress) sections.push(progress);
  if (resume && (resume.messages.length > 0 || resume.done.length > 0)) {
    const parts = ['## Earlier in this run', '', "This run stopped and is now continuing. Don't repeat work that is done: carry on from where it stopped."];
    if (resume.messages.length > 0) parts.push('', '### Messages', '', formatThread(resume.messages, null));
    if (resume.done.length > 0) parts.push('', '### Subagent turns so far', '', formatEarlier(resume.done));
    sections.push(parts.join('\n'));
  }
  sections.push(`## Finish\n\n${FINISH.replace('what you did', 'what the task produced').replace("couldn't do the step", "couldn't do the task")}`);
  return sections.join('\n\n');
}

/**
 * One turn of a subagent in a workflow or a task (M5b): its instructions, the suite's rules, the run's inputs
 * and data row, its own thread in this run, and the new message from the orchestrator.
 */
export function subagentPrompt(options: {
  suite: Suite;
  agent: AgentFile;
  inputs: InputValues;
  fields: InputField[];
  row?: DataRow | null;
  /** Messages to and from this subagent so far, oldest first. */
  thread: ThreadMessage[];
  message: string;
  /** The app's tools its session has: `records_*` and the actions. */
  tools?: SessionTools;
  /** M6d: the run's bundle item, so its files' folder is filled in. */
  item?: BundleItem | null;
  setup?: InputValues;
  /** Requirements the user set to "Run without it", by name: the Setup section says they aren't connected. */
  skipped?: string[];
  appFiles?: AppFiles;
  /** M6c: the app-wide, suite and step context (`readPromptContext`). */
  context?: PromptContext | null;
  /** M11: the user's shared "About you" profile; a prompt carries the parts the suite names in `profile:`. */
  profile?: CompanyBasics | null;
  /** The suite's other active runs, right now. */
  otherRuns?: OtherRun[];
}): string {
  const { suite, agent, inputs, fields, row, thread, message, tools, item, setup = {}, skipped, appFiles, context, profile, otherRuns } = options;
  const sections = [
    `You are the subagent "${agent.name}" in a task of the suite "${suite.name}". Work only inside the current folder. An orchestrator sends you messages, and your reply goes back to it.`,
    'Do the work with your own tools. When a command or a file edit needs approval, run it anyway: the app shows it to the user and your turn waits for the answer. Only a declined request means you can\'t do it.',
    ...othersSection(otherRuns),
  ];
  if (suite.rules) sections.push(`${RULES_HEADING}\n\n${suite.rules.trim()}`);
  sections.push(...appFileSections(appFiles, suite.declares.parameters));
  sections.push(...contextSections(context, agent.name));
  sections.push(`## Your instructions\n\n${agent.body}`);
  const files = filesSection(suite, { item, agent: agent.name });
  if (files) sections.push(files);
  sections.push(...suiteSections(suite, setup, skipped, profile));
  sections.push(`## Inputs\n\n${formatInputs(fields, inputs)}`);
  if (row) sections.push(rowSection(row));
  const hints = tools ? toolLines(suite, tools) : [];
  if (hints.length > 0) sections.push(`## Tools\n\n${hints.join('\n')}`);
  if (thread.length > 0) sections.push(`## Your thread in this run\n\n${formatThread(thread, agent.name)}`);
  sections.push(`## The new message from the orchestrator\n\n${clip(message.trim(), MESSAGE_LIMIT)}`);
  sections.push(`## Finish\n\nReply to the orchestrator. ${FINISH.replace('what you did', 'your reply')}`);
  return sections.join('\n\n');
}

/** Messages as blocks, oldest first, keeping the newest when the thread is long. `self` reads as "you". */
function formatThread(messages: ThreadMessage[], self: string | null): string {
  const name = (who: string) => (who === self ? 'you' : who);
  const blocks: string[] = [];
  let size = 0;
  for (const message of [...messages].reverse()) {
    const block = `[${name(message.from)} → ${name(message.to)}]\n${clip(message.text.trim(), MESSAGE_LIMIT)}`;
    if (size + block.length > THREAD_LIMIT && blocks.length > 0) {
      blocks.push('[Earlier messages are left out.]');
      break;
    }
    blocks.push(block);
    size += block.length;
  }
  return blocks.reverse().join('\n\n');
}

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}\n[Cut here.]` : text);

/** The data row, field by field. */
function rowSection(row: DataRow): string {
  const head = `From the collection "${row.collection}", row "${row.id}"`;
  if (!row.fields) return `## Data row\n\n${head}. The row no longer exists.`;
  const lines = Object.entries(row.fields).flatMap(([field, value]) => (value === null ? [] : [formatValue(field, value)]));
  return `## Data row\n\n${head}:\n${lines.length > 0 ? lines.join('\n') : '(no fields set)'}`;
}

/** The skills index. Every agent reads a skill's file itself, so all of them get skills the same way. Null when there are none. */
export function skillsSection(skills: SkillInfo[]): string | null {
  if (skills.length === 0) return null;
  const lines = skills.map((skill) => `- ${skill.name}${skill.description ? `: ${skill.description}` : ''} (${skill.path})`);
  return `## Skills\n\nRead a skill's SKILL.md when the work needs it.\n\n${lines.join('\n')}`;
}

/**
 * The suite's setup answers (asked once, at onboarding), with defaults filled in, and what the user chose to run
 * without (`skipped`, by name). Null when there's neither.
 */
export function setupSection(fields: InputField[], values: InputValues, skipped: string[] = []): string | null {
  const lines = fields.flatMap((field) => {
    const value = values[field.id] ?? field.default;
    return value === null || value === undefined || value === '' ? [] : [formatValue(field.title, value)];
  });
  if (skipped.length > 0) lines.push(`Not connected (the user chose to run without it): ${skipped.join(', ')}`);
  return lines.length > 0 ? `## Setup\n\n${lines.join('\n')}` : null;
}

function suiteSections(suite: Suite, setup: InputValues, skipped: string[] | undefined, profile: CompanyBasics | null | undefined): string[] {
  // M10: the person's own browser, for a suite with `browser:`.
  const browser = browserLines(suite.declares.browser);
  return [
    profileSection(suite.declares.onboarding?.profile, profile),
    skillsSection(suite.declares.skills),
    setupSection(suite.declares.setup, setup, skipped),
    browser.length > 0 ? `## Your browser\n\n${browser.join('\n')}` : null,
  ].filter((section): section is string => section !== null);
}

function formatInputs(fields: InputField[], inputs: InputValues): string {
  const lines = Object.entries(inputs).map(([id, value]) => formatValue(fields.find((field) => field.id === id)?.title ?? id, value));
  return lines.length > 0 ? lines.join('\n') : 'None.';
}

function formatValue(title: string, value: InputValue): string {
  const text = typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value);
  return text.includes('\n') ? `- ${title}:\n${indent(text)}` : `- ${title}: ${text}`;
}

function formatEarlier(steps: EarlierStep[]): string {
  return steps
    .map((step) => {
      const files = step.outputs.length > 0 ? ` (files: ${step.outputs.join(', ')})` : '';
      return `- ${step.id}: ${step.ok ? 'ok' : 'failed'}${step.summary ? ` - ${step.summary}` : ''}${files}`;
    })
    .join('\n');
}

const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
