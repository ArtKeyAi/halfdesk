import type {
  AgentId,
  CostEstimate,
  GateKind,
  Price,
  RunInfo,
  RunStatus,
  RunStep,
  StepEstimate,
  Usage,
} from '@halfdesk/types';
import { isDeclined } from '@halfdesk/types';
import { formatCount, formatUsd, type StatusTone } from '@halfdesk/ui';
import { formatFire } from './schedule';

/** How runs, costs and times read in the kit: the app's own wording, so a dashboard reads like the app. */

/** A compact duration with its two largest units: "45s", "3m 12s", "5h 2m", "12d 4h". */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${formatCount(days)}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

/** Full under 10,000, then compact: "9,999", "12.9K", "4.2M". */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '–';
  return Math.abs(value) < 10_000 ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value) : compact.format(value);
}

export function formatTokens(tokens: number): string {
  return `${tokens < 10_000 ? formatCount(tokens) : compact.format(tokens)} tokens`;
}

/** Agents by name. `opencode` is the app's own engine behind the model providers, never shown by its own name. */
export const agentNames: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'Model providers',
  antigravity: 'Antigravity',
};

/** A status as the kit shows it: the dot's tone, whether it pulses, a check once finished well, and its label. */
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

/** A run you ended by rejecting one of its gates: a decision, not a failure. */
/** A run you declined at one of its gates (`isDeclined`): it reads "Declined", never as a failure. */
export const isRejected = (run: RunInfo) => isDeclined(run);

type Held = NonNullable<RunInfo['held']>;

/**
 * A scheduled run held until the agent's plan limit resets (M6). It stays `running`, but nothing works and nothing
 * waits for you: it continues by itself at the reset, so it reads in the idle grey, like the app's run card.
 */
export const isHeld = (run: Pick<RunInfo, 'status' | 'held'>): run is Pick<RunInfo, 'status'> & { held: Held } =>
  Boolean(run.held) && (run.status === 'running' || run.status === 'waiting');

/** "Held until 14:05" (with its day when that isn't today), or "Held until the limit resets" when the agent gave no time. */
export function heldUntil(held: Held, now = Date.now()): string {
  if (held.until === null) return 'Held until the limit resets';
  const when = formatFire(held.until, now);
  return `Held until ${when.startsWith('today at ') ? when.slice('today at '.length) : when}`;
}

/** Why it's held, as a sentence: "Claude Code’s 5-hour limit is used up." */
export const heldReason = (held: Held) => `${held.reason.replace(/\.$/, '')}.`;

export function runMark(run: RunInfo): Mark {
  if (isRejected(run)) return { tone: 'idle', label: 'Declined' };
  if (isHeld(run)) return { tone: 'idle', label: heldUntil(run.held) };
  return runMarks[run.status];
}

/** "Run 12" for a suite run, a task's own title, or an action's title (its name from an older app). */
export function runTitle(run: RunInfo): string {
  if (run.kind === 'suite') return `Run ${formatCount(run.number)}`;
  if (run.kind === 'action') return run.action?.title ?? run.action?.name ?? 'Action';
  // M5b: a task names itself; its first step is one of its subagents.
  return run.task?.title?.trim() || run.steps[0]?.title?.trim() || 'Agent task';
}

/** The run's whole title, for tooltips. */
export const runFullTitle = (run: RunInfo) => runTitle(run);

/** A long file name cut in its middle, keeping the end that tells similar names apart: "report-q3…v12-final.pdf". */
export function middleTruncate(name: string, max = 28): string {
  if (name.length <= max) return name;
  const tail = Math.ceil((max - 1) * 0.45);
  return `${name.slice(0, max - 1 - tail)}…${name.slice(-tail)}`;
}

export const kindLabels: Record<RunInfo['kind'], string> = { suite: 'Suite run', task: 'Agent task', action: 'Action' };

/** Who started a run, as the end of a sentence (M5b). */
export const startedByLabels: Record<NonNullable<RunInfo['startedBy']>, string> = { host: 'by you', chat: 'from the chat', dashboard: 'from the dashboard', schedule: 'on a schedule', agent: 'by another agent' };

/** True when the step waits for you (its gate or its agent's request), not for a lock. */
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
      // A held run's step isn't working: it runs again once the limit resets.
      return isHeld(run) ? { tone: 'idle', label: 'Held' } : { tone: 'running', pulse: true, label: 'Running' };
    case 'done':
      return { tone: 'running', done: true, label: 'Done' };
    case 'failed':
      return { tone: 'failed', label: 'Failed' };
    case 'stopped':
      return { tone: 'idle', label: 'Stopped' };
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

/**
 * An amount of money in its own currency (an ISO code such as `USD` or `EUR`), for KPIs and cells: "$48,000",
 * "€1,250.50", "-$300". Whole amounts drop the cents. A code the platform doesn't know shows as "48000 XYZ"; a
 * missing or non-finite amount as "–".
 */
export function formatMoney(amount: number | null | undefined, currency = 'USD'): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '–';
  const cents = Number.isInteger(amount) ? 0 : 2;
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: cents, maximumFractionDigits: cents }).format(amount);
  } catch {
    return `${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency}`;
  }
}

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
  return `${amount} ${/^per\b/i.test(price.per) ? price.per : `per ${price.per}`}`;
}

/** What a step or run used: ["38s", "$0.0123"], or tokens when the agent reports no dollar figure. */
export function usageParts(usage: Usage | null): string[] {
  if (!usage) return [];
  const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  const what = usage.costUsd !== null ? formatUsd(usage.costUsd) : tokens > 0 ? formatTokens(tokens) : null;
  return [formatDuration(usage.durationMs), ...(what ? [what] : [])];
}

function figure(costUsd: number | null, tokens: number | null, durationMs: number | null): string | null {
  const what = costUsd !== null ? formatUsd(costUsd) : tokens !== null ? formatTokens(tokens) : null;
  const time = durationMs !== null ? formatDuration(durationMs) : null;
  if (what && time) return `About ${what} and ${time}`;
  if (what ?? time) return `About ${what ?? time}`;
  return null;
}

/** One step's expected agent usage, with where the figure comes from. */
export function describeEstimate(estimate: CostEstimate | null): string {
  if (!estimate || estimate.basis === 'none') return 'No estimate yet';
  const amount = figure(estimate.costUsd, estimate.tokens, estimate.durationMs);
  if (!amount) return 'No estimate yet';
  switch (estimate.basis) {
    case 'sameVersion':
      return `${amount}, from the last ${estimate.runs === 1 ? 'run' : `${formatCount(estimate.runs)} runs`}`;
    case 'olderVersion':
      return `${amount}, from the last run. The step changed since`;
    case 'similarSteps':
      return `${amount}. First run, estimated from other steps`;
  }
}

const sum = (values: Array<number | null>): number | null =>
  values.every((value) => value !== null) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;

/** The whole next run's expected agent usage. Declared prices are listed apart, never added to it. */
export function describeRunEstimate(estimates: StepEstimate[]): { figure: string | null; basis: string } {
  const none = { figure: null, basis: 'No estimate yet' };
  const known = estimates.filter((step) => step.estimate.basis !== 'none');
  if (known.length === 0) return none;
  const amount = figure(
    sum(known.map((step) => step.estimate.costUsd)),
    sum(known.map((step) => step.estimate.tokens)),
    sum(known.map((step) => step.estimate.durationMs)),
  );
  if (!amount) return none;
  const bases = new Set(known.map((step) => step.estimate.basis));
  const runs = Math.min(...known.map((step) => step.estimate.runs));
  const partial = known.length < estimates.length ? ` for ${formatCount(known.length)} of ${formatCount(estimates.length)} steps` : '';
  const basis =
    bases.size === 1 && bases.has('sameVersion')
      ? `From the last ${runs === 1 ? 'run' : `${formatCount(runs)} runs`}`
      : bases.size === 1 && bases.has('similarSteps')
        ? 'First run, estimated from other steps'
        : bases.has('olderVersion')
          ? 'From earlier runs. Some steps changed since'
          : 'Partly estimated from other steps';
  return { figure: `${amount}${partial}`, basis };
}

/** "out/draft.md" to ["out/", "draft.md"]. */
export function splitPath(path: string): [string, string] {
  const cut = path.lastIndexOf('/') + 1;
  return [path.slice(0, cut), path.slice(cut)];
}

export type FileKind = 'image' | 'video' | 'audio' | 'markdown' | 'text' | 'other';

const extensions: Record<Exclude<FileKind, 'other'>, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico'],
  video: ['mp4', 'webm', 'mov', 'm4v', 'ogv'],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus'],
  markdown: ['md', 'markdown', 'mdx'],
  text: ['txt', 'json', 'jsonl', 'csv', 'tsv', 'yaml', 'yml', 'xml', 'html', 'css', 'js', 'ts', 'py', 'log', 'toml', 'ini', 'srt', 'vtt'],
};

/** What a file previews as, from its extension. */
export function fileKind(path: string): FileKind {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  for (const [kind, list] of Object.entries(extensions) as Array<[Exclude<FileKind, 'other'>, string[]]>) {
    if (list.includes(extension)) return kind;
  }
  return 'other';
}
