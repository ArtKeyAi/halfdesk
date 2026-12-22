import {
  askFromWord,
  askTitle,
  CHAT_COMMANDS,
  type ActivityItem,
  type AttentionItem,
  type ChatCommand,
  type ChatCommandName,
  type ChatModelPick,
  type ChatRef,
  type InputField,
  type ModelInfo,
  type PermissionMode,
  type RunInfo,
  type DamagedSchedules,
  type Schedule,
  type SuiteDetail,
  type SuiteSummary,
  type WorkflowInfo,
} from '@halfdesk/types';
import { timeText } from '../usage/text';
import type { Call } from './tools';

/**
 * M9 slash commands: each runs through the app's own calls as the user's words, without an agent turn, even while the
 * agent is busy. A command shows the user's message (`echo`) and answers with a notice. A few hand the message to the
 * agent instead (`/schedule` with words, `/run` of a workflow whose inputs need the user's words).
 */

export interface CommandChat {
  suiteId: string | null;
  refs: readonly ChatRef[];
  /** Calls as the user's own words. */
  call: Call;
  /** Shows the user's message once. */
  echo(): void;
  say(level: 'info' | 'error', text: string): void;
  /** An app note for the agent's next turn. */
  note(text: string): void;
  runStarted(runId: string): void;
  setMode(mode: PermissionMode): Promise<void>;
  setModel(pick: ChatModelPick | null): Promise<void>;
  /** The chat's agent, its models, the pick and the smart route's pick. */
  models(): Promise<{ agentName: string; models: ModelInfo[]; pick: ChatModelPick | null; route: { model: string; effort: string | null } | null }>;
  /** Starts a new conversation; false when it waits for the reply going on. */
  startNew(): Promise<boolean>;
  /** Undoes the latest "Done" line that can be undone; its title, or null when there's none. */
  undoLatest(): Promise<string | null>;
}

/** A message for the agent after all, with an app note. */
export type CommandResult = { toAgent: string } | void;

type Handler = (args: string, chat: CommandChat) => Promise<CommandResult>;

const MODES: Record<string, PermissionMode> = { manual: 'manual', edits: 'acceptEdits', accept: 'acceptEdits', acceptedits: 'acceptEdits', auto: 'auto' };
export const MODE_TITLES: Record<PermissionMode, string> = { manual: 'Manual', acceptEdits: 'Accept edits', auto: 'Auto' };
const AUTOMATIC = new Set(['auto', 'automatic']);
/** How many lines a list in a notice shows. */
const LISTED = 6;

const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

function listed(lines: string[]): string[] {
  return lines.length > LISTED ? [...lines.slice(0, LISTED), `- and ${lines.length - LISTED} more`] : lines;
}

/** The words after the @mentions are taken out: the composer may leave their labels in the text. */
function words(args: string, refs: readonly ChatRef[]): string {
  let rest = args;
  for (const ref of refs) rest = rest.replace(`@${ref.label}`, '');
  return rest.replace(/\s+/g, ' ').trim();
}

/** The suite a command acts on: the suite chat's, or in the app chat the first suite @mentioned. */
function suiteOf(chat: CommandChat, form: string): string {
  const suiteId = chat.suiteId ?? chat.refs.find((ref) => ref.type === 'suite')?.suiteId;
  if (!suiteId) throw new Error(`In the app chat, @mention the suite: ${form}.`);
  return suiteId;
}

/** A workflow by id or title, closest first. Null: the suite has none, so the default run (its SOP). */
function findWorkflow(workflows: WorkflowInfo[], wanted: string): WorkflowInfo | null | undefined {
  if (!wanted) return workflows[0] ?? null;
  const query = norm(wanted);
  return (
    workflows.find((flow) => norm(flow.id) === query) ??
    workflows.find((flow) => norm(flow.title) === query) ??
    workflows.find((flow) => norm(flow.id).includes(query) || norm(flow.title).includes(query))
  );
}

/** A model by id or name, closest first: "sonnet", "Opus 5.5", "gpt-6". */
export function findModel(models: readonly ModelInfo[], wanted: string): ModelInfo | null {
  const query = norm(wanted);
  if (!query) return null;
  return (
    models.find((model) => model.id === wanted) ??
    models.find((model) => norm(model.label) === query || norm(model.id) === query) ??
    models.find((model) => norm(model.label).startsWith(query) || norm(model.id).startsWith(query)) ??
    models.find((model) => norm(model.label).includes(query) || norm(model.id).includes(query)) ??
    null
  );
}

const run: Handler = async (args, chat) => {
  const suiteId = suiteOf(chat, '/run @suite [workflow]');
  const suite = (await chat.call('suites.get', { suiteId })) as SuiteDetail;
  const wanted = words(args, chat.refs);
  const workflow = findWorkflow(suite.workflows, wanted);
  if (workflow === undefined) {
    chat.echo();
    const known = suite.workflows.map((flow) => flow.id).join(', ');
    chat.say('error', `"${suite.name}" has no workflow "${wanted}". ${known ? `Its workflows: ${known}.` : 'It has none: /run alone runs it.'}`);
    return;
  }
  const fields: InputField[] = workflow?.inputs ?? suite.inputs;
  const title = workflow?.title ?? 'the default run';
  const missing = fields.filter((field) => field.required && field.default === null);
  if (missing.length > 0) {
    return {
      toAgent: `The user typed /run for ${title} (workflow ${workflow?.id ?? 'default'}) of "${suite.name}" (id ${suite.id}). It needs ${missing.map((field) => field.title).join(', ')}: ask for what's missing, then start it with runs_start.`,
    };
  }
  chat.echo();
  const inputs = Object.fromEntries(fields.flatMap((field) => (field.default === null ? [] : [[field.id, field.default]])));
  const started = (await chat.call('runs.start', { suiteId, inputs, ...(workflow ? { workflow: workflow.id } : {}) })) as RunInfo;
  chat.runStarted(started.id);
  chat.note(`The user started run ${started.number} (${title}) of "${suite.name}" with /run.`);
};

const task: Handler = async (args, chat) => {
  chat.echo();
  const suiteId = suiteOf(chat, '/task @suite <what to do>');
  const prompt = words(args, chat.refs);
  if (!prompt) throw new Error('Say what to do: /task <what to do>.');
  const suite = (await chat.call('suites.get', { suiteId })) as SuiteDetail;
  const agents = suite.agents.map((agent) => agent.name);
  const line = prompt.split('\n')[0]!;
  const title = line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
  const started = (await chat.call('runs.task', { suiteId, title, prompt, ...(agents.length > 0 ? { agents } : {}) })) as RunInfo;
  chat.runStarted(started.id);
  chat.note(`The user started a task in "${suite.name}" with /task: run ${started.number}, "${title}".`);
};

const schedule: Handler = async (args, chat) => {
  if (args) return { toAgent: 'The user typed /schedule: make the schedule they describe with schedules_create (schedules_preview checks the timetable first).' };
  chat.echo();
  const schedules = (await chat.call('schedules.list', chat.suiteId ? { suiteId: chat.suiteId } : {})) as Schedule[];
  const damaged = (await chat.call('schedules.damaged', chat.suiteId ? { suiteId: chat.suiteId } : {})) as DamagedSchedules[];
  for (const { message } of damaged) chat.say('info', message);
  if (schedules.length === 0) {
    if (damaged.length > 0) return;
    chat.say('info', 'No schedules yet. Say what and when, for example: /schedule the weekly report every Monday at 9.');
    return;
  }
  const names = chat.suiteId ? new Map<string, string>() : new Map(((await chat.call('suites.list', {})) as SuiteSummary[]).map((suite) => [suite.id, suite.name]));
  const lines = schedules.map((item) => {
    const where = names.get(item.suiteId);
    const state = item.proposal === 'pending' ? 'proposed, waiting for you' : item.on ? 'on' : 'off';
    const next = item.on && item.nextFireAt ? ` · next ${timeText(item.nextFireAt)}` : '';
    return `- ${item.title}${where ? ` (${where})` : ''} · ${state}${next}`;
  });
  chat.say('info', ['Schedules:', ...listed(lines)].join('\n'));
};

const newConversation: Handler = async (_args, chat) => {
  if (await chat.startNew()) return;
  chat.echo();
  chat.say('info', 'A new conversation starts when the agent finishes this reply.');
};

const mode: Handler = async (args, chat) => {
  chat.echo();
  const wanted = MODES[norm(args)];
  if (!wanted) throw new Error('Use /mode manual, /mode edits or /mode auto.');
  await chat.setMode(wanted);
  chat.say('info', chat.suiteId ? `This suite is now in ${MODE_TITLES[wanted]}, for its chat and its runs.` : `This chat is now in ${MODE_TITLES[wanted]}.`);
};

const pickText = (models: readonly ModelInfo[], pick: { model: string; effort: string | null }) =>
  `${models.find((model) => model.id === pick.model)?.label ?? pick.model}${pick.effort ? ` · ${pick.effort}` : ''}`;

const model: Handler = async (args, chat) => {
  chat.echo();
  const { agentName, models, pick, route } = await chat.models();
  if (!args) {
    const now = pick ? pickText(models, pick) : `Automatic${route ? ` (now ${pickText(models, route)})` : ''}`;
    chat.say('info', `This chat uses ${now}. Pick another with /model <name>, or /model auto.`);
    return;
  }
  if (AUTOMATIC.has(args.toLowerCase())) {
    await chat.setModel(null);
    chat.say('info', 'This chat picks its model automatically again.');
    return;
  }
  if (models.length === 0) throw new Error(`${agentName} hasn't listed its models yet. Try again in a moment.`);
  const found = findModel(models, args);
  if (!found) throw new Error(`${agentName} has no model "${args}". Its models: ${models.map((item) => item.label).join(', ')}.`);
  const effort = pick?.effort && found.efforts?.includes(pick.effort) ? pick.effort : null;
  await chat.setModel({ model: found.id, effort });
  chat.say('info', `This chat now uses ${pickText(models, { model: found.id, effort })}.`);
};

const effort: Handler = async (args, chat) => {
  chat.echo();
  const { models, pick, route } = await chat.models();
  const current = models.find((item) => item.id === (pick?.model ?? route?.model));
  if (!current) throw new Error("This chat's model isn't known yet. Pick one with /model first.");
  const efforts = current.efforts ?? [];
  const choices = efforts.length > 0 ? `Use /effort ${efforts.join(', /effort ')} or /effort auto.` : `${current.label} has no thinking levels to choose.`;
  if (!args) {
    chat.say('info', `${current.label} thinks at ${pick?.effort ?? 'Automatic'}. ${choices}`);
    return;
  }
  if (AUTOMATIC.has(args.toLowerCase())) {
    if (pick) await chat.setModel({ model: pick.model, effort: null });
    chat.say('info', 'Thinking is Automatic.');
    return;
  }
  const wanted = efforts.find((item) => item.toLowerCase() === args.toLowerCase());
  if (!wanted) throw new Error(efforts.length > 0 ? `${current.label} has no "${args}" thinking. ${choices}` : choices);
  await chat.setModel({ model: current.id, effort: wanted });
  chat.say('info', `This chat now uses ${pickText(models, { model: current.id, effort: wanted })}.`);
};

const ask: Handler = async (args, chat) => {
  chat.echo();
  const level = askFromWord(args);
  if (!level) throw new Error('Use /ask important, /ask anything or /ask never.');
  await chat.call('ask.set', { level });
  let text = `Halfdesk now checks with you: ${askTitle(level)}. That's the app's level, for every chat and suite without one of its own.`;
  if (chat.suiteId) {
    const own = ((await chat.call('suites.get', { suiteId: chat.suiteId })) as SuiteDetail).settings.ask;
    if (own) text += ` This suite has its own level in its settings: ${askTitle(own)}.`;
  }
  chat.say('info', text);
};

const undo: Handler = async (_args, chat) => {
  chat.echo();
  const title = await chat.undoLatest();
  chat.say('info', title ? `Undone: ${title}.` : 'Nothing to undo here.');
};

async function activeRuns(chat: CommandChat): Promise<Array<RunInfo & { suiteName: string }>> {
  const suites = chat.suiteId ? [(await chat.call('suites.get', { suiteId: chat.suiteId })) as SuiteSummary] : ((await chat.call('suites.list', {})) as SuiteSummary[]);
  const runs = await Promise.all(
    suites.map(async (suite) => ((await chat.call('runs.list', { suiteId: suite.id })) as RunInfo[]).map((item) => ({ ...item, suiteName: suite.name }))),
  );
  return runs.flat().filter((item) => item.status === 'running' || item.status === 'waiting');
}

const status: Handler = async (_args, chat) => {
  chat.echo();
  const runs = await activeRuns(chat);
  const activity = ((await chat.call('activity.list', {})) as ActivityItem[]).filter(
    (item) => !item.runId && (!chat.suiteId || item.suiteId === chat.suiteId),
  );
  const runLines = runs.map((item) => {
    const what = item.task?.title ?? item.action?.title ?? item.workflow ?? null;
    const step = item.steps.find((candidate) => candidate.status === 'running');
    const state = item.status === 'waiting' ? 'waiting for you' : step ? `running ${step.title}` : 'running';
    return `- ${item.suiteName} · run ${item.number}${what ? ` (${what})` : ''} · ${state}`;
  });
  const agentLines = activity.map((item) => `- ${item.label}${item.modelLabel ? ` (${item.modelLabel})` : ''}`);
  const sections = [
    ...(runLines.length > 0 ? [['Running now:', ...listed(runLines)].join('\n')] : []),
    ...(agentLines.length > 0 ? [['Agents at work:', ...listed(agentLines)].join('\n')] : []),
  ];
  chat.say('info', sections.length > 0 ? sections.join('\n\n') : 'Nothing is running.');
};

const approve: Handler = async (_args, chat) => {
  chat.echo();
  const items = ((await chat.call('attention.list', {})) as AttentionItem[]).filter((item) => !chat.suiteId || item.suiteId === chat.suiteId);
  const lines = items.map((item) => `- ${item.suiteName} · ${item.title}`);
  chat.say('info', lines.length > 0 ? ['Waiting for you:', ...listed(lines)].join('\n') : 'Nothing waits for you.');
};

const help: Handler = async (_args, chat) => {
  chat.echo();
  const lines = CHAT_COMMANDS.map((command) => `/${command.name}${command.args ? ` ${command.args}` : ''}: ${command.description}`);
  chat.say('info', [...lines, 'Start a message with // to send it as written, with one slash.'].join('\n'));
};

/** The composer opens these itself; a message that still says them gets a pointer. */
const navigation =
  (what: string): Handler =>
  async (_args, chat) => {
    chat.echo();
    chat.say('info', `${what} opens from the message box: type it there and pick from its menu.`);
  };

const COMMANDS: Record<ChatCommandName, Handler> = {
  run,
  task,
  schedule,
  suite: navigation('/suite'),
  new: newConversation,
  mode,
  model,
  effort,
  ask,
  undo,
  status,
  approve,
  connect: navigation('/connect'),
  help,
};

/** Runs a command. A wrong argument or a failed call becomes an error notice under the user's message. */
export async function runCommand(command: ChatCommand, chat: CommandChat): Promise<CommandResult> {
  try {
    return await COMMANDS[command.name](command.args, chat);
  } catch (error) {
    chat.echo();
    chat.say('error', (error as Error).message);
  }
}
