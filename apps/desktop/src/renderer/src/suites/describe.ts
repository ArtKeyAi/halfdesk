import type {
  AgentId,
  AgentInfo,
  CostEstimate,
  DeclaredCollection,
  GateDecider,
  GateKind,
  InputField,
  PermissionMode,
  SuiteSummary,
  Price,
  RunInfo,
  RunStatus,
  RunStep,
  StartedBy,
  StepEstimate,
  SuiteDetail,
  Usage,
  WorkflowInfo,
} from '@halfdesk/types';
import { connectNames, DEFAULT_WORKFLOW, isDeclined } from '@halfdesk/types';
import { formatCount, formatUsd, type StatusTone } from '@halfdesk/ui';
import { formatDuration } from '@/lib/format';
import { formatUntil } from '@/schedules/describe';

/** How suites, runs and costs read in the UI. Wording only: every figure comes from the API. */

export const modes: Array<{ value: PermissionMode; label: string; hint: string }> = [
  { value: 'manual', label: 'Manual', hint: 'Asks you before every change or command.' },
  { value: 'acceptEdits', label: 'Accept edits', hint: 'Changes files in the folder without asking; asks before commands.' },
  { value: 'auto', label: 'Auto', hint: 'Runs without asking. Gates still wait for you.' },
];

export const modeLabel = (mode: PermissionMode) => modes.find((m) => m.value === mode)?.label ?? mode;

/** A status as the UI shows it: the dot's tone, whether it pulses, a check once finished well, and its label. */
export interface Mark {
  tone: StatusTone;
  pulse?: boolean;
  done?: boolean;
  label: string;
}

const runMarks: Record<RunStatus, Mark> = {
  running: { tone: 'running', pulse: true, label: 'Running' },
  waiting: { tone: 'waiting', label: 'Waiting for you' },
  stopped: { tone: 'idle', label: 'Stopped' },
  failed: { tone: 'failed', label: 'Failed' },
  completed: { tone: 'running', done: true, label: 'Completed' },
  undone: { tone: 'idle', label: 'Undone' },
};

export const runMark = (status: RunStatus): Mark => runMarks[status];

/**
 * A run's mark. A scheduled run held for the agent's plan limit (M6) is idle grey: nothing works and nothing waits
 * for the user, it continues by itself at the reset. A run you declined at a gate is "Declined", idle grey too.
 */
export function runMarkOf(run: Pick<RunInfo, 'status' | 'held' | 'gates' | 'steps' | 'connect'>): Mark {
  if (isHeld(run)) return { tone: 'idle', label: 'Held' };
  // M11: waiting for the person to connect a service (M12: or their browser, "Waiting for your browser"): amber, since
  // it waits on them.
  if (run.connect && (run.status === 'waiting' || run.status === 'running')) return { tone: 'waiting', label: `Waiting for ${connectNames(run.connect.needs)}` };
  if (isDeclined(run)) return { tone: 'idle', label: 'Declined' };
  return runMarks[run.status];
}

export const isHeld = (run: Pick<RunInfo, 'status' | 'held'>): run is Pick<RunInfo, 'status'> & { held: NonNullable<RunInfo['held']> } =>
  Boolean(run.held) && (run.status === 'running' || run.status === 'waiting');

/** "Held until 14:05", or "Held until the limit resets" when the agent gave no time. */
export function heldUntil(held: NonNullable<RunInfo['held']>): string {
  return held.until === null ? 'Held until the limit resets' : `Held until ${formatUntil(held.until)}`;
}

export const isActive = (run: Pick<RunInfo, 'status'>) => run.status === 'running' || run.status === 'waiting';

/** True when the step waits for the user (its gate or its agent's request), not for a lock. */
export function stepNeedsYou(step: RunStep, run: RunInfo): boolean {
  return (
    run.status === 'waiting' &&
    (run.gates.some((gate) => gate.stepId === step.id && gate.state === 'pending') ||
      run.requests.some((request) => request.stepId === step.id))
  );
}

/** A run that won't go on by itself: a step it never reached was not run. */
const ended = (run: Pick<RunInfo, 'status'>) => run.status === 'failed' || run.status === 'stopped' || run.status === 'completed' || run.status === 'undone';

export function stepMark(step: RunStep, run: RunInfo): Mark {
  switch (step.status) {
    case 'pending':
      // M6b: a run that ended (failed, stopped, done) never ran its later steps: they weren't stopped or queued.
      return ended(run) ? { tone: 'idle', label: 'Not run' } : { tone: 'idle', label: 'Queued' };
    case 'waiting':
      return stepNeedsYou(step, run) ? { tone: 'waiting', label: 'Waiting for you' } : { tone: 'idle', label: 'Waiting' };
    case 'running':
      return { tone: 'running', pulse: true, label: 'Running' };
    case 'done':
      return { tone: 'running', done: true, label: 'Done' };
    case 'failed':
      return isDeclined(run) ? { tone: 'idle', label: 'Declined' } : { tone: 'failed', label: 'Failed' };
    case 'stopped':
      return { tone: 'idle', label: isDeclined(run) ? 'Declined' : 'Stopped' };
  }
}

/** `waiting`: something in the suite waits for the user (M6 attention), in any run, not only the latest. */
export function suiteMark(suite: SuiteSummary, waiting = false): Mark {
  if (suite.problems.length > 0) return { tone: 'failed', label: "Doesn't load" };
  if (waiting) return { tone: 'waiting', label: 'Waiting for you' };
  switch (suite.state) {
    case 'running':
      return { tone: 'running', pulse: true, label: 'Running' };
    case 'waiting':
      return { tone: 'waiting', label: 'Waiting for you' };
    case 'failed':
      return { tone: 'failed', label: 'Last run failed' };
    case 'idle':
      return { tone: 'idle', label: suite.lastRunAt ? 'Ready' : 'Not run yet' };
  }
}

const gateKinds: Record<GateKind, string> = {
  approval: 'Needs your approval',
  money: 'Spends money',
  publish: 'Publishes',
  send: 'Sends a message',
  delete: 'Deletes',
};

export const gateKindLabel = (kind: GateKind) => gateKinds[kind];

/** A declared price in its own currency: "$0.10", "€4.50 per post". */
export function formatPrice(price: Price): string {
  let amount: string;
  try {
    amount = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: price.currency,
      maximumFractionDigits: price.amount > 0 && price.amount < 0.1 ? 4 : 2,
    }).format(price.amount);
  } catch {
    amount = `${price.amount} ${price.currency}`;
  }
  if (!price.per) return amount;
  // Suites write `per: run` or `per: per voice-over`; both read like "$0.10 per run".
  return `${amount} ${/^per\b/i.test(price.per) ? price.per : `per ${price.per}`}`;
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export function formatTokens(tokens: number): string {
  return `${tokens < 10_000 ? formatCount(tokens) : compact.format(tokens)} tokens`;
}

/**
 * What a step or run used: "38s · $0.0123", or tokens when the agent reports no dollar figure, or when `cost` is false
 * (a subscription, where the figure is only an API-price equivalent: `useCostRule`).
 */
export function usageParts(usage: Usage | null, cost = true): string[] {
  if (!usage) return [];
  const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  // Zero is an unknown price (a local model), never "$0.00".
  const what = cost && usage.costUsd !== null && usage.costUsd > 0 ? formatUsd(usage.costUsd) : tokens > 0 ? formatTokens(tokens) : null;
  return [formatDuration(usage.durationMs), ...(what ? [what] : [])];
}

function figure(costUsd: number | null, tokens: number | null, durationMs: number | null): string | null {
  const what = costUsd !== null && costUsd > 0 ? formatUsd(costUsd) : tokens !== null ? formatTokens(tokens) : null;
  const time = durationMs !== null ? formatDuration(durationMs) : null;
  if (what && time) return `About ${what} and ${time}`;
  if (what ?? time) return `About ${what ?? time}`;
  return null;
}

/** One step's expected agent usage, with where the figure comes from. */
export function describeEstimate(estimate: CostEstimate | null, cost = true): string {
  if (!estimate || estimate.basis === 'none') return 'No estimate yet';
  const amount = figure(cost ? estimate.costUsd : null, estimate.tokens, estimate.durationMs);
  if (!amount) return 'No estimate yet';
  switch (estimate.basis) {
    case 'sameVersion':
      return `${amount}, from the last ${estimate.runs === 1 ? 'run' : `${formatCount(estimate.runs)} runs`}`;
    case 'olderVersion':
      return `${amount}, from the last run. The agent changed since`;
    case 'similarSteps':
      return `${amount}. First run, estimated from similar work`;
  }
}

/** The brand a sign-in's plan goes by, for "your Claude Max plan". */
const planBrands: Partial<Record<AgentId, string>> = { claude: 'Claude', codex: 'ChatGPT' };
/** Sign-in methods that are a subscription, in the agents' own words (Claude Code's claude.ai, Codex's ChatGPT). */
const SUBSCRIPTIONS = new Set(['claude.ai', 'chatgpt']);

/** How an agent's calls are paid for, from its sign-in: a plan (with its name, when known), an API key, or not known. */
function paidBy(agent: AgentInfo | undefined): { by: 'plan'; name: string | null } | { by: 'key' } | null {
  if (!agent || agent.auth.state !== 'signedIn') return null;
  const method = agent.auth.method?.toLowerCase() ?? '';
  if (agent.auth.plan || SUBSCRIPTIONS.has(method)) {
    const plan = agent.auth.plan ? agent.auth.plan.charAt(0).toUpperCase() + agent.auth.plan.slice(1) : null;
    const brand = planBrands[agent.id] ?? null;
    return { by: 'plan', name: plan ? [brand, plan].filter(Boolean).join(' ') : brand };
  }
  return /api.?key/.test(method) ? { by: 'key' } : null;
}

/**
 * What a dollar figure means (M6e QA): the agents report what the tokens cost at API prices. On a subscription that
 * isn't charged, it counts toward the plan's usage limits; on an API key it's what's charged. `agentIds`: the agents
 * the run ran on, or null for the default agent.
 */
export function costMeaning(agentIds: AgentId[] | null, agents: AgentInfo[] | null): string {
  const ids = agentIds ?? (agents ?? []).filter((agent) => agent.isDefault).map((agent) => agent.id);
  const paid = ids.map((id) => paidBy(agents?.find((agent) => agent.id === id)));
  if (paid.length > 0 && paid.every((item) => item?.by === 'plan')) {
    const names = [...new Set(paid.map((item) => (item?.by === 'plan' ? item.name : null)))];
    const plan = names.length === 1 && names[0] ? `your ${names[0]} plan` : names.length === 1 ? 'your subscription' : 'your plans';
    return `API price equivalent. On ${plan}, this counts toward your usage limits; you aren’t charged per run.`;
  }
  if (paid.length > 0 && paid.every((item) => item?.by === 'key')) return 'What the tokens cost at API prices, charged to your API key.';
  return 'What the tokens cost at API prices. On an API key that’s what you’re charged; on a subscription such as Claude Max or ChatGPT Plus, it counts toward the plan’s usage limits instead.';
}

const sum = (values: Array<number | null>): number | null =>
  values.every((value) => value !== null) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;

/**
 * The whole next run's expected agent usage, as a figure and where it comes from. Declared prices are listed apart,
 * never added to it.
 */
export function describeRunEstimate(estimates: StepEstimate[], cost = true): { figure: string | null; basis: string; priced?: boolean } {
  const none = { figure: null, basis: 'No estimate yet' };
  const known = estimates.filter((step) => step.estimate.basis !== 'none');
  if (known.length === 0) return none;
  const amount = figure(
    cost ? sum(known.map((step) => step.estimate.costUsd)) : null,
    sum(known.map((step) => step.estimate.tokens)),
    sum(known.map((step) => step.estimate.durationMs)),
  );
  if (!amount) return none;
  const bases = new Set(known.map((step) => step.estimate.basis));
  const runs = Math.min(...known.map((step) => step.estimate.runs));
  const partial = known.length < estimates.length ? ` for ${formatCount(known.length)} of ${formatCount(estimates.length)} turns` : '';
  const basis =
    bases.size === 1 && bases.has('sameVersion')
      ? `From the last ${runs === 1 ? 'run' : `${formatCount(runs)} runs`}`
      : bases.size === 1 && bases.has('similarSteps')
        ? 'First run, estimated from similar work'
        : bases.has('olderVersion')
          ? 'From earlier runs. Some agents changed since'
          : 'Partly estimated from similar work';
  return { figure: `${amount}${partial}`, basis, priced: cost && known.every((step) => step.estimate.costUsd !== null) };
}

/** Joins the suite's folder and an output's relative path with the folder's own separator. */
export function joinPath(folder: string, relative: string): string {
  const separator = folder.includes('\\') ? '\\' : '/';
  return `${folder.replace(/[\\/]+$/, '')}${separator}${relative.split('/').join(separator)}`;
}

/** "out/draft.md" to ["out/", "draft.md"]. */
export function splitPath(path: string): [string, string] {
  const cut = path.lastIndexOf('/') + 1;
  return [path.slice(0, cut), path.slice(cut)];
}

// ---- M5b: workflows, tasks, actions and who started a run ----

const starters: Record<StartedBy, string> = {
  host: 'by you',
  chat: 'from the chat',
  dashboard: 'from the dashboard',
  schedule: 'on a schedule',
  agent: 'by another agent',
};

/** "from the dashboard", for "Started 4 minutes ago from the dashboard". Null when the run doesn't say. */
export const startedByLabel = (by: StartedBy | null | undefined): string | null => (by ? starters[by] : null);

export type RunGroup = 'workflow' | 'task' | 'action';
export const runGroup = (run: Pick<RunInfo, 'kind'>): RunGroup => (run.kind === 'task' ? 'task' : run.kind === 'action' ? 'action' : 'workflow');

/**
 * What a run did, in a few words: a task's title, an action's title, or its workflow's title. Null for a run of a
 * suite that has only its default workflow, where there's nothing to tell apart. `code`: the text is a raw name or id
 * (an action without a title, a workflow that's gone), shown in mono; a title is prose.
 */
export function runTitle(run: RunInfo, workflows: WorkflowInfo[] | null | undefined): { group: RunGroup; text: string; code: boolean } | null {
  if (run.kind === 'task' && run.task) return { group: 'task', text: run.task.title, code: false };
  if (run.kind === 'action' && run.action) return { group: 'action', text: run.action.title ?? run.action.name, code: !run.action.title };
  if (!run.workflow || !workflows || workflows.length < 2) return null;
  const title = workflows.find((w) => w.id === run.workflow)?.title;
  return { group: 'workflow', text: title ?? run.workflow, code: title === undefined };
}

export const groupLabels: Record<RunGroup, string> = { workflow: 'Workflow', task: 'Task', action: 'Action' };

/** "agent:publisher" to "publisher", "action:send" to "the send action", "mcp:gmail/send" to "gmail/send". */
export function actionTarget(target: string): string {
  const [kind, ...rest] = target.split(':');
  const name = rest.join(':') || target;
  return kind === 'action' ? `the ${name} action` : name;
}

const approvers = {
  host: 'approved in the app',
  chat: 'approved in the chat',
  dashboard: 'approved by the dashboard',
  preapproved: 'pre-approved by you',
  auto: 'approved automatically (your setting)',
  agent: 'approved by another agent',
} as const;
export const approvedByLabel = (by: GateDecider | null) => (by ? approvers[by] : 'ran without a click');

/** A title for a task from its instruction: the first line, cut at a word under 80 characters. */
export function taskTitle(instruction: string): string {
  const first = instruction.trim().split(/\r?\n/)[0]!.trim().replace(/\s+/g, ' ');
  if (first.length <= 80) return first;
  const cut = first.slice(0, 80);
  const space = cut.lastIndexOf(' ');
  return `${(space > 40 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
}

/**
 * The Task tab's example instruction, made from the suite itself (M6e QA): two of its subagents by name, the one that
 * asks first left for last, on its first text input's default. Without subagents, one of its saved workflows; null when
 * there's nothing to make one from.
 */
export function taskExample(suite: Pick<SuiteDetail, 'agents' | 'workflows' | 'inputs' | 'declares'>): string | null {
  const gated = new Set((suite.declares.agentPolicies ?? []).filter((policy) => policy.gate).map((policy) => policy.agent));
  const free = suite.agents.map((agent) => agent.name).filter((name) => !gated.has(name));
  const stop = suite.agents.find((agent) => gated.has(agent.name))?.name;
  const topic = suite.inputs.find((field) => field.type === 'text' && typeof field.default === 'string' && field.default.trim().length > 0)?.default;
  const about = typeof topic === 'string' && topic.trim().length <= 40 ? ` on “${topic.trim()}”` : '';
  const before = stop ? `, and stop before ${stop}` : '';
  if (free.length >= 2) return `For example: have ${free[0]} go first${about}, then ${free[1]}${before}.`;
  if (free.length === 1) return `For example: have ${free[0]} take another pass${about}${before}.`;
  const workflow = suite.workflows.find((item) => item.id !== DEFAULT_WORKFLOW);
  if (workflow) return `For example: the same as “${workflow.title}”${about}, but stop before anything is published or sent.`;
  return null;
}

/** The field that names a collection's rows: its key, else its first text field. */
export const leadField = (spec: DeclaredCollection): InputField | undefined =>
  spec.fields.find((f) => f.id === spec.key) ?? spec.fields.find((f) => f.type === 'text') ?? spec.fields[0];

/** A record field's value as text, or null when it's unset. */
export function recordValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isInteger(value) ? formatCount(value) : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return String(value);
}

/**
 * M6b: true when a run's error reads like a tool, key or file it needs isn't set up (an MCP server, an API key, a
 * helper script), so the fix is in Environment or the suite's setup rather than another try. The dashboard kit's
 * `needsSetup` reads the same words.
 */
export const needsSetup = (error: string | null | undefined): boolean =>
  !!error && /\b(mcp|mcp servers?|keys?|credentials?|unavailable|not (available|configured|connected|installed|set up)|missing|no access)\b/i.test(error);
