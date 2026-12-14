import { statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { AgentSession, Detection } from '@halfdesk/agents';
import { isInside } from '@halfdesk/host';
import { Manifest } from '@halfdesk/suite';
import { SuggestionSaves, type AgentEvent, type AgentId, type BuildProblem, type EditKind, type RequestAnswer, type ToolKind, type Usage } from '@halfdesk/types';
import { z } from 'zod';
import { agentToolName, inputSchema, isBridgeTool, type BridgeTool } from '../../bridge';
import type { ServiceContext } from '../../context';
import { readingTools } from './reading';

/**
 * An edit job's agent session (M5 "Edit jobs"): the suite's agent in the staging folder, in Accept edits, with no
 * history, keys, MCP servers (but the bridge) or hooks. It edits the staged copy, checks it with `dashboard_check` and
 * hands it in with `edit_submit`. Code denies every command and every read or write outside the staging folder.
 * M6d: it reads and lists the folder with `read_file` and `list_files` (`reading.ts`), since Codex on Windows reads
 * files only through commands.
 * M6b: the suggestion job runs on it too (`kind: 'suggestion'`): it hands in with `suggestion_submit` or says there is
 * nothing worth suggesting with `suggestion_none`, and may edit only `suite/dashboard/`.
 */

export const MAX_TRIES = 3;
/** After a submit is accepted, how long the agent may take to end its turn before its session is closed. */
const ACCEPTED_GRACE_MS = 20_000;
const NUDGE =
  "You haven't handed in an edit that was accepted. Read files with read_file (commands are refused), call dashboard_check, fix what it reports, then call edit_submit. When it is accepted, reply DONE.";
/**
 * M6d: a Create whose agent ended its first turn without handing anything in (Codex often ends a turn on a plan) is
 * sent back to the job, not straight to the submit: handing in the untouched template isn't the job.
 */
const CREATE_NUDGE =
  "The dashboard isn't built yet, and nobody answers until you hand it in. Do every step of your job in the first message now, in this turn, without stopping to ask: read what you need with read_file and list_files (commands are refused), write the field's pages in suite/dashboard/ with your file-editing tool, then call dashboard_check, fix what it reports, and call edit_submit. When it is accepted, reply DONE.";
/** M6d: the follow-ups an edit session sends after the first turn when nothing was accepted yet (a suggestion gets one). */
const FOLLOW_UPS = 2;
const DENIED =
  'Edit jobs work only on the files in this folder and run no commands. Read and list files with read_file and list_files, edit them directly, check with dashboard_check and hand in with edit_submit.';
const SUGGEST_NUDGE =
  "You haven't handed in a suggestion. Read files with read_file (commands are refused), call dashboard_check and fix what it reports, then call suggestion_submit; or call suggestion_none if no change is worth it. Then reply DONE.";
const SUGGEST_DENIED =
  'A suggestion changes only files under suite/dashboard/ and runs no commands. Read and list files with read_file and list_files, edit those files directly, check with dashboard_check and hand in with suggestion_submit.';

export interface Submission {
  summary: string;
  /** Create only: `suite.yaml`'s `parameters:` entries. */
  parameters?: Record<string, unknown>;
  /** M6b, a suggestion (`summary` is its title): why it helps, and what it saves. */
  why?: string;
  saves?: SuggestionSaves;
}

export class EditStopped extends Error {}

export interface EditSessionOptions {
  context: ServiceContext;
  /** M6b: `suggestion` for the suggestion job and its revisions. */
  kind: EditKind | 'suggestion';
  label: string;
  suiteId: string;
  agentId: AgentId;
  detection: Detection;
  model: string | null;
  /** M6f: the route's thinking level; null runs the model's default. */
  effort?: string | null;
  /** The staging folder: the agent's cwd, and the only place it may read or write. */
  cwd: string;
  /** M6b: the only folder it may edit, inside `cwd` (the suggestion job's `suite/dashboard/`). Anywhere in `cwd` when unset. */
  writable?: string;
  /** M6b: the model's name, for the top bar's activity. */
  modelLabel?: string | null;
  prompt: string;
  /** What `dashboard_check` reports for the staged suite; `note` says what it couldn't check. */
  check(): Promise<{ problems: BuildProblem[]; warnings: BuildProblem[]; note: string | null }>;
  /** Code's checks of a submission (Create writes its parameters first). No problems means accepted. */
  submit(submission: Submission): Promise<string[]>;
  /**
   * Create's tailoring nudge, asked once, at the first submit, before any check: a text sends the agent back without
   * using a try. If the agent doesn't submit again, that first submission is checked as it is.
   */
  nudge?(submission: Submission): string | null | Promise<string | null>;
  signal: AbortSignal;
  timeoutMs: number;
  say(line: string): void;
  onUsage(usage: Usage): void;
}

export interface SessionOutcome {
  /** The accepted submission, or null when the agent didn't get one accepted within `MAX_TRIES`. */
  accepted: Submission | null;
  /** The last submission's problems, when none was accepted. */
  problems: string[];
  /** M6b: why the suggestion job found nothing worth suggesting (`suggestion_none`). */
  none?: string;
}

const SUMMARY = z.string().min(1).max(500).describe('What you changed, in one sentence a user reads in the change history.');
const SubmitArgs = z.object({ summary: SUMMARY });
const CreateSubmitArgs = z.object({
  summary: SUMMARY,
  parameters: Manifest.shape.parameters.describe(
    "The suite's parameters, as suite.yaml's parameters: entries, by id. Leave it out when nothing fits.",
  ),
});

const SuggestionSubmitArgs = z.object({
  title: z.string().min(1).max(120).describe('What the update does, in a few words the user reads on the bar ("Keywords page"); at most 120 characters.'),
  why: z.string().min(1).max(600).describe('Why it helps, in one or two sentences: the clicks or time it saves, or the data it shows; at most 600 characters.'),
  saves: SuggestionSaves.describe('What it mainly saves: clicks, time, or data (it shows useful data).'),
});
const SuggestionNoneArgs = z.object({ reason: z.string().min(1).max(500).describe('Why no change is worth suggesting, in one sentence.') });

const problemLine = (problem: BuildProblem) => `${problem.file}${problem.line ? `:${problem.line}` : ''}: ${problem.message}`;

/** Runs the agent until it has a submission accepted, it runs out of tries, or it stops. */
export async function runEditSession(options: EditSessionOptions): Promise<SessionOutcome> {
  const { context, agentId, say, kind } = options;
  let accepted: Submission | null = null;
  let nudged: Submission | null = null;
  let asked = false;
  /** The tailoring nudge's text while its follow-up turn is still to come. */
  let reminder: string | null = null;
  let submissions = 0;
  let tries = 0;
  let problems: string[] = [];
  let none: string | null = null;
  const suggesting = kind === 'suggestion';
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const outcome = new Promise<void>((done, fail) => (settle = { resolve: done, reject: fail }));
  outcome.catch(() => {});
  let submitting: Promise<unknown> = Promise.resolve();
  let lastLine: string | null = null;
  /** One line of the job's activity; "Looking through the files" three times in a row says nothing new. */
  const progress = (line: string | null) => {
    if (line && line !== lastLine) say(line);
    if (line) lastLine = line;
  };

  const dashboardCheck: BridgeTool = {
    name: 'dashboard_check',
    description:
      'Checks the staged suite: that suite.yaml and the agent files load, and that suite/dashboard/ compiles and type-checks against the SDK. Returns the problems (to fix) and warnings (to consider).',
    inputSchema: inputSchema(z.object({})),
    async run() {
      const result = await options.check();
      say(result.problems.length === 0 ? 'Checked: no problems.' : `Checked: ${result.problems.length} problem${result.problems.length === 1 ? '' : 's'}.`);
      if (result.problems.length === 0 && result.warnings.length === 0) return result.note ? `No problems. ${result.note}` : 'No problems.';
      return {
        problems: result.problems.map(problemLine),
        warnings: result.warnings.map(problemLine),
        ...(result.note ? { note: result.note } : {}),
      };
    },
  };
  const schema = suggesting ? SuggestionSubmitArgs : kind === 'create' ? CreateSubmitArgs : SubmitArgs;
  const editSubmit: BridgeTool = {
    name: suggesting ? 'suggestion_submit' : 'edit_submit',
    description: suggesting
      ? 'Hands in your suggested update: its title, why it helps and what it saves. It answers with problems to fix (then call it again), or that the suggestion is accepted for the user to decide.'
      : kind === 'create'
        ? 'Hands in the dashboard, preferences.md and the proposed parameters. It answers with problems to fix (then call it again), or that the edit is accepted.'
        : 'Hands in your edit. It answers with problems to fix (then call it again), or that the edit is accepted.',
    inputSchema: inputSchema(schema),
    run(args) {
      // One at a time: a submit writes into the staged suite before it checks it.
      const run = submitting.then(() => submit(args));
      submitting = run.catch(() => {});
      return run;
    },
  };
  const suggestionNone: BridgeTool = {
    name: 'suggestion_none',
    description: "Says no change is worth suggesting: it wouldn't save clicks or time, or show useful data. The app keeps quiet about these signals.",
    inputSchema: inputSchema(SuggestionNoneArgs),
    async run(args) {
      if (accepted) return 'The suggestion was already accepted. Reply DONE.';
      const parsed = SuggestionNoneArgs.safeParse(args);
      if (!parsed.success) return `The arguments are invalid:\n${z.prettifyError(parsed.error)}`;
      none = parsed.data.reason;
      say('The agent found nothing worth suggesting.');
      settle.resolve();
      return 'Noted: no suggestion. Reply DONE.';
    },
  };
  const reading = readingTools(options.cwd, (call) => progress(progressLine({ name: '', ...call }, options.cwd)));
  const tools = [dashboardCheck, editSubmit, ...(suggesting ? [suggestionNone] : []), ...reading];

  async function submit(args: unknown): Promise<string> {
    if (accepted) return 'The edit was already accepted. Reply DONE.';
    if (none !== null) return 'You said no change is worth suggesting. Reply DONE.';
    if (tries >= MAX_TRIES) return 'No tries are left. Reply DONE.';
    const parsed = schema.safeParse(args);
    if (!parsed.success) return `The arguments are invalid:\n${z.prettifyError(parsed.error)}`;
    const submission: Submission =
      'title' in parsed.data ? { summary: parsed.data.title, why: parsed.data.why, saves: parsed.data.saves } : parsed.data;
    submissions += 1;
    reminder = null;
    if (options.nudge && !asked) {
      asked = true;
      const nudge = await options.nudge(submission);
      if (nudge) {
        nudged = submission;
        reminder = nudge;
        say('Asked the agent to tailor the dashboard to this suite.');
        return nudge;
      }
    }
    return check(submission);
  }

  async function check(submission: Submission): Promise<string> {
    problems = await options.submit(submission);
    if (problems.length === 0) {
      accepted = submission;
      say('The edit was accepted.');
      settle.resolve();
      return 'Accepted. Reply DONE.';
    }
    tries += 1;
    say(`The edit had ${problems.length} problem${problems.length === 1 ? '' : 's'} (try ${tries} of ${MAX_TRIES}).`);
    if (tries >= MAX_TRIES) {
      settle.resolve();
      return 'No tries are left: the app takes over. Reply DONE.';
    }
    return `The edit has problems. Fix them and call ${editSubmit.name} again (${MAX_TRIES - tries} ${MAX_TRIES - tries === 1 ? 'try' : 'tries'} left):\n${problems.map((problem) => `- ${problem}`).join('\n')}`;
  }

  const access = (await context.bridge()).open({ label: `edit:${options.label}`, tools });
  let session: AgentSession | null = null;
  let working = () => {};
  const timer = setTimeout(() => settle.reject(new Error(`The edit took longer than ${Math.round(options.timeoutMs / 60_000)} minutes.`)), options.timeoutMs);
  const onAbort = () => settle.reject(new EditStopped('The edit was stopped.'));
  options.signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (options.signal.aborted) throw new EditStopped('The edit was stopped.');
    session = await context.registry.adapter(agentId).start(options.detection, {
      cwd: options.cwd,
      mode: 'acceptEdits',
      model: options.model,
      effort: options.effort ?? null,
      persist: false,
      shell: false,
      mcpServers: [access.launch],
    });
    const live = session;
    working = context.activity.start({
      kind: suggesting ? 'suggestion' : 'edit',
      agentId,
      suiteId: options.suiteId,
      label: options.label,
      ...(options.modelLabel ? { modelLabel: options.modelLabel } : {}),
      model: options.model,
    });
    let exited!: () => void;
    const exit = new Promise<void>((done) => (exited = done));
    const usage: Usage = { inputTokens: null, outputTokens: null, costUsd: null, durationMs: 0 };
    const startedAt = Date.now();
    const shown = (text: string) => {
      const short = text.replaceAll(options.cwd, '.').replaceAll(options.cwd.replaceAll('\\', '/'), '.').replace(/\s+/g, ' ');
      return short.length > 160 ? `${short.slice(0, 159)}…` : short;
    };
    // Ours first: the first listener gets the events the session queued at start.
    live.onEvent((event) => {
      const answer = editPolicy(agentId, event, tools, options.cwd, options.writable);
      if (answer) {
        if (event.type === 'permission' && answer.type === 'permission' && answer.decision === 'deny') say(`Denied: ${shown(event.title)}.`);
        live.answer((event as { requestId: string }).requestId, answer).catch(() => {});
      }
      // OpenCode's Code Mode calls the bridge inside one `execute` tool, and only the call's permission request names it.
      const bridgeAsk = event.type === 'permission' && bridgeToolName(event.toolName) !== null;
      if ((event.type === 'tool' && event.status === 'running') || bridgeAsk) {
        progress(progressLine(event.type === 'permission' ? { name: event.toolName, kind: event.kind, title: event.title } : event, options.cwd));
      }
      if (event.type === 'usage') {
        usage.inputTokens = add(usage.inputTokens, event.inputTokens);
        usage.outputTokens = add(usage.outputTokens, event.outputTokens);
        usage.costUsd = add(usage.costUsd, event.costUsd);
        options.onUsage({ ...usage, durationMs: Date.now() - startedAt });
      }
      if (event.type === 'exit') exited();
    });

    const turn = async (text: string) => {
      const prompted = live.prompt(text).then(
        () => null,
        (error: unknown) => error as Error,
      );
      const first = await Promise.race([prompted, exit.then(() => null), outcome.then(() => 'settled' as const)]);
      if (first === 'settled') {
        // Let the agent finish its turn (its usage comes at the end), but not for long.
        await Promise.race([prompted, exit, new Promise((done) => setTimeout(done, ACCEPTED_GRACE_MS).unref())]);
      } else if (first instanceof Error) {
        throw new Error(`The agent stopped: ${first.message}`);
      }
    };
    const settled = () => accepted !== null || none !== null || tries >= MAX_TRIES;
    say('The agent is working on the copy.');
    // A turn ends early when a stop or the timeout rejects `outcome`.
    await turn(options.prompt);
    // M6d: an agent may end a turn before the job is done (on a plan, or right after the tailoring nudge): it's sent
    // back with what is missing, a few times at most. The nudge's reminder is a turn of its own, whenever it comes.
    let followUps = 0;
    while (!settled()) {
      await submitting;
      if (settled()) break;
      if (reminder) {
        say('Reminded the agent what the dashboard still needs.');
        const text = `${reminder} Call edit_submit again when it's done; when it is accepted, reply DONE.`;
        reminder = null;
        await turn(text);
        continue;
      }
      if (followUps >= (suggesting ? 1 : FOLLOW_UPS)) break;
      followUps += 1;
      if (kind === 'create' && submissions === 0 && followUps === 1) {
        say('Asked the agent to finish the dashboard.');
        await turn(CREATE_NUDGE);
      } else {
        say('Asked the agent to hand in its edit.');
        await turn(suggesting ? SUGGEST_NUDGE : NUDGE);
      }
    }
    await submitting;
    if (options.signal.aborted) throw new EditStopped('The edit was stopped.');
    // Nudged, then no second submit: the first one goes through the checks as it is.
    if (!settled() && nudged) await check(nudged);
    options.onUsage({ ...usage, durationMs: Date.now() - startedAt });
    return {
      accepted,
      problems: accepted || none !== null ? [] : problems.length > 0 ? problems : ["The agent didn't hand in its edit."],
      ...(none !== null && !accepted ? { none } : {}),
    };
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', onAbort);
    access.close();
    await session?.close().catch(() => {});
    working();
  }
}

const AGENTS = ['claude', 'codex', 'opencode', 'antigravity'] as const;
const BRIDGE_TOOLS = ['dashboard_check', 'edit_submit', 'suggestion_submit', 'suggestion_none', 'read_file', 'list_files'] as const;

/**
 * Which of the edit job's bridge tools a name is, under any agent's naming (M3's bridge table): `mcp__halfdesk__x`
 * (Claude Code), `halfdesk.x` (Codex), `halfdesk_x` (OpenCode), `mcp_halfdesk_x` (Antigravity). Null otherwise.
 */
function bridgeToolName(name: string): (typeof BRIDGE_TOOLS)[number] | null {
  return BRIDGE_TOOLS.find((tool) => AGENTS.some((agent) => name === agentToolName(agent, tool))) ?? null;
}

/**
 * What the user reads for one of the agent's tool calls, or null to show nothing (tool searches and other plumbing).
 * Paths are shown relative to the staged suite, the folder the user knows.
 */
export function progressLine(event: { name: string; kind: ToolKind; title: string }, cwd: string): string | null {
  const bridge = bridgeToolName(event.name);
  if (bridge === 'dashboard_check') return 'Checking the dashboard';
  if (bridge === 'edit_submit' || bridge === 'suggestion_submit' || bridge === 'suggestion_none') return 'Finishing';
  // read_file and list_files say what they read themselves.
  if (bridge) return null;
  if (event.kind === 'search') return 'Looking through the files';
  if (event.kind !== 'read' && event.kind !== 'edit') return null;
  const file = stagedFile(event.title, cwd);
  if (event.kind === 'edit') return file ? `Editing ${file}` : 'Editing a file';
  if (file === 'AUTHORING.md') return 'Reading the dashboard guide';
  return file ? `Reading ${file}` : 'Looking through the files';
}

/** A tool title as a file of the staged suite (`dashboard/App.tsx`), or null for a folder or something else. */
function stagedFile(title: string, cwd: string): string | null {
  const text = title.trim();
  if (!text || /\s/.test(text) || /[*?]/.test(text)) return null;
  const path = resolve(cwd, text);
  if (!isInside(cwd, path)) return null;
  try {
    if (statSync(path).isDirectory()) return null;
  } catch {
    // Not there (yet): a file the agent is about to write, or a guess. Name it anyway.
  }
  const suite = join(cwd, 'suite');
  const shownFrom = isInside(suite, path) ? suite : cwd;
  const name = relative(shownFrom, path).replaceAll('\\', '/');
  return name && name !== 'suite' ? name : null;
}

/**
 * The deny policy: the bridge's tools are allowed, and reads, searches and edits whose paths all stay inside the
 * staging folder. Everything else (commands, the network, anything outside) is denied. Questions get a stock answer.
 * M6b: with `writable` (the suggestion job), edits must stay inside it too. Code checks the result as well, since an
 * agent in Accept edits may write inside its folder without asking.
 */
export function editPolicy(agentId: AgentId, event: AgentEvent, tools: readonly { name: string }[], root: string, writable?: string): RequestAnswer | null {
  if (event.type === 'permission') {
    if (isBridgeTool(agentId, event.toolName, tools)) return { type: 'permission', decision: 'allow' };
    const inside = event.paths.length > 0 && event.paths.every((path) => isInside(root, resolve(root, path)));
    const fileWork = event.kind === 'read' || event.kind === 'search' || event.kind === 'edit';
    const mayWrite = event.kind !== 'edit' || !writable || event.paths.every((path) => isInside(writable, resolve(root, path)));
    return fileWork && inside && mayWrite
      ? { type: 'permission', decision: 'allow' }
      : { type: 'permission', decision: 'deny', message: writable ? SUGGEST_DENIED : DENIED };
  }
  if (event.type === 'question') {
    const answers = Object.fromEntries(event.questions.map((question) => [question.question, question.options[0]?.label ?? 'Decide yourself.']));
    return { type: 'question', answers };
  }
  return null;
}

const add = (total: number | null, value: number | null) => (value === null ? total : (total ?? 0) + value);
