import type { AgentSession, Detection } from '@halfdesk/agents';
import { RuleChange, type AgentEvent, type AgentId, type RequestAnswer, type Usage } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, isBridgeTool, type BridgeTool } from '../bridge';
import type { ServiceContext } from '../context';

/**
 * A learning job's agent session (M6 "The rule job"): the suite's agent in an empty staging folder, in Manual mode,
 * with no history, shell, keys, MCP servers (but the bridge) or hooks. Its one tool is `rules_submit`; code denies
 * every other tool. Copied from the edit job's session (`dashboards/edits/session.ts`), with one tool and no files.
 */

export const MAX_TRIES = 3;
/** After a submit is accepted, how long the agent may take to end its turn before its session is closed. */
const ACCEPTED_GRACE_MS = 20_000;
const NUDGE =
  'You haven\'t handed in the rules. Call rules_submit now with the whole list, the change and a one-line summary (change "none" with the current list when there is nothing lasting to learn). When it answers Accepted, reply DONE.';
const DENIED = 'This job only hands in the rules with rules_submit: no files, commands or other tools.';
export const NO_SUBMIT = "The agent didn't hand in the rules (it never called rules_submit).";

export const RulesSubmission = z.object({
  rules: z.array(z.string().max(2000)).max(1000).describe('The whole new list, one rule per item, without numbers or "- ".'),
  change: RuleChange.describe('What you did to the list: added, merged, replaced, or none.'),
  summary: z.string().min(1).max(500).describe('What changed, in one line the user reads.'),
});
export type RulesSubmission = z.infer<typeof RulesSubmission>;

export class LearningStopped extends Error {}

export interface RulesSessionOptions {
  context: ServiceContext;
  suiteId: string;
  label: string;
  agentId: AgentId;
  detection: Detection;
  model: string | null;
  /** M6f: the route's thinking level; null runs the model's default. */
  effort?: string | null;
  /** M6b: the model's name, for the top bar's activity. */
  modelLabel?: string | null;
  /** The empty staging folder: the agent's cwd. */
  cwd: string;
  prompt: string;
  /** Code's checks of a submission; it returns the rules as kept. No problems means accepted. */
  check(submission: RulesSubmission): { problems: string[]; submission: RulesSubmission };
  signal: AbortSignal;
  timeoutMs: number;
  onUsage(usage: Usage): void;
}

/** Runs the agent until it has a submission accepted. Throws when it doesn't (no submit, no tries left, a stop, a timeout). */
export async function runRulesSession(options: RulesSessionOptions): Promise<RulesSubmission> {
  const { context, agentId } = options;
  let accepted: RulesSubmission | null = null;
  let tries = 0;
  let problems: string[] = [];
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const outcome = new Promise<void>((done, fail) => (settle = { resolve: done, reject: fail }));
  outcome.catch(() => {});

  const submit: BridgeTool = {
    name: 'rules_submit',
    description:
      'Hands in the whole new rules list, what you did to it, and a one-line summary. It answers with problems to fix (then call it again), or Accepted.',
    inputSchema: inputSchema(RulesSubmission),
    async run(args) {
      if (accepted) return 'The rules were already accepted. Reply DONE.';
      if (tries >= MAX_TRIES) return 'No tries are left. Reply DONE.';
      const parsed = RulesSubmission.safeParse(args);
      if (!parsed.success) return `The arguments are invalid:\n${z.prettifyError(parsed.error)}`;
      const checked = options.check(parsed.data);
      problems = checked.problems;
      if (problems.length === 0) {
        accepted = checked.submission;
        settle.resolve();
        return 'Accepted. Reply DONE.';
      }
      tries += 1;
      if (tries >= MAX_TRIES) {
        settle.resolve();
        return 'No tries are left. Reply DONE.';
      }
      return `The list has problems. Fix them and call rules_submit again (${MAX_TRIES - tries} ${MAX_TRIES - tries === 1 ? 'try' : 'tries'} left):\n${problems.map((problem) => `- ${problem}`).join('\n')}`;
    },
  };
  const tools = [submit];

  const access = (await context.bridge()).open({ label: `learning:${options.label}`, tools });
  let session: AgentSession | null = null;
  let working = () => {};
  const timer = setTimeout(() => settle.reject(new Error(`The agent took longer than ${Math.round(options.timeoutMs / 60_000)} minutes.`)), options.timeoutMs);
  const onAbort = () => settle.reject(new LearningStopped('The job was stopped.'));
  options.signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (options.signal.aborted) throw new LearningStopped('The job was stopped.');
    session = await context.registry.adapter(agentId).start(options.detection, {
      cwd: options.cwd,
      mode: 'manual',
      model: options.model,
      effort: options.effort ?? null,
      persist: false,
      shell: false,
      noSubagents: true,
      mcpServers: [access.launch],
    });
    const live = session;
    working = context.activity.start({ kind: 'edit', agentId, suiteId: options.suiteId, label: options.label, modelLabel: options.modelLabel ?? null, model: options.model });
    let exited!: () => void;
    const exit = new Promise<void>((done) => (exited = done));
    const usage: Usage = { inputTokens: null, outputTokens: null, costUsd: null, durationMs: 0 };
    const startedAt = Date.now();
    // Ours first: the first listener gets the events the session queued at start.
    live.onEvent((event) => {
      const answer = rulesPolicy(agentId, event, tools);
      if (answer) live.answer((event as { requestId: string }).requestId, answer).catch(() => {});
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
    const settled = () => accepted !== null || tries >= MAX_TRIES;
    // A turn ends early when a stop or the timeout rejects `outcome`.
    await turn(options.prompt);
    if (!settled()) await turn(NUDGE);
    if (options.signal.aborted) throw new LearningStopped('The job was stopped.');
    options.onUsage({ ...usage, durationMs: Date.now() - startedAt });
    if (accepted) return accepted;
    throw new Error(tries >= MAX_TRIES ? `The agent's rules didn't pass the checks: ${problems.join(' ')}` : NO_SUBMIT);
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', onAbort);
    access.close();
    await session?.close().catch(() => {});
    working();
  }
}

/** The bridge's tool is allowed; every other tool is denied. Questions get a stock answer. */
export function rulesPolicy(agentId: AgentId, event: AgentEvent, tools: readonly { name: string }[]): RequestAnswer | null {
  if (event.type === 'permission') {
    return isBridgeTool(agentId, event.toolName, tools) ? { type: 'permission', decision: 'allow' } : { type: 'permission', decision: 'deny', message: DENIED };
  }
  if (event.type === 'question') {
    const answers = Object.fromEntries(event.questions.map((question) => [question.question, question.options[0]?.label ?? 'Decide yourself.']));
    return { type: 'question', answers };
  }
  return null;
}

const add = (total: number | null, value: number | null) => (value === null ? total : (total ?? 0) + value);
