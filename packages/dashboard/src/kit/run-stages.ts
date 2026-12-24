import { isDeclined, type ActionInfo, type BundleItem, type GateState, type InputValues, type RunInfo, type RunStep, type WorkflowInfo } from '@halfdesk/types';
import { isActive } from '../react/live';
import { isHeld, runMark, stepNeedsYou, type Mark } from './format';

/**
 * M6d: a run as the run panel and the run buttons tell it, in the field's words: its title (the workflow or action,
 * then the row it came from), its stages (the subagents' turns and the actions it ran), what it waits for, and the
 * bundle item it wrote. Plain functions over a run, so the words are the same everywhere.
 */

/** What names a run's stages and title besides the run itself. */
export interface RunNames {
  /** The builder's words for a subagent or an action, by its name: `{ write: 'Writing the draft' }`. */
  labels?: Readonly<Record<string, string>>;
  agents?: ReadonlyArray<{ name: string; description: string | null }>;
  actions?: ReadonlyArray<Pick<ActionInfo, 'name' | 'title'>>;
  workflows?: ReadonlyArray<Pick<WorkflowInfo, 'id' | 'title'>>;
}

/** One stage: a finished one (`done`), or one going now, waiting, or the one that stopped the run. */
export interface Stage {
  key: string;
  label: string;
  mark: Mark;
  /** The pending gate it waits at: Review opens the app's approval sheet on it. */
  gate?: GateState;
}

/** The one-step ids of a solo run (`task`) and an action's run (`action`): they aren't subagents. */
const SOLO = new Set(['task', 'action']);

const DONE: Mark = { tone: 'running', done: true, label: 'Done' };
const RUNNING: Mark = { tone: 'running', pulse: true, label: 'Running' };
const WAITING: Mark = { tone: 'waiting', label: 'Waiting for you' };
const IDLE = (label: string): Mark => ({ tone: 'idle', label });

/** An id as words: `fact-check` and `write_post` read "Fact check" and "Write post". */
export function readable(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : id;
}

/**
 * A row's key or an input as words: a URL without its scheme, a lowercase slug of words (`best-running-shoes`) as
 * words, anything else as it is. A code (`T-1004`, `inv-2024-001`) has at most one part with letters, so it stays.
 */
export function readableKey(key: string): string {
  if (/^https?:\/\//i.test(key)) return key.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  const slug = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(key) && key.split(/[-_]/).filter((part) => /[a-z]/.test(part)).length >= 2;
  return slug ? readable(key) : key;
}

/** A description as a label: its first line, without the closing period. */
const asLabel = (text: string) => (text.split(/\r?\n/)[0] ?? '').trim().replace(/[.。]+$/, '');

const labelOf = (names: RunNames, key: string) => names.labels?.[key]?.trim() || null;

const actionTitle = (names: RunNames, target: string) => {
  const name = target.replace(/#\d+$/, '');
  return labelOf(names, name) ?? names.actions?.find((action) => action.name === name)?.title ?? readable(name);
};

/** A subagent's stage name: the builder's label, else its description, else its name as words. */
export function agentStageName(agent: string, names: RunNames = {}): string {
  const description = names.agents?.find((item) => item.name === agent)?.description ?? '';
  return labelOf(names, agent) ?? (asLabel(description) || readable(agent));
}

/** A step's stage name. A solo run's or an action run's one step says what state it's in instead of repeating the title. */
export function stageName(step: Pick<RunStep, 'agent' | 'status'>, run: Pick<RunInfo, 'kind' | 'action'>, names: RunNames = {}): string {
  if (run.kind === 'action' && run.action && step.agent === 'action') return labelOf(names, run.action.name) ?? soloLabel(step.status);
  if (SOLO.has(step.agent)) return labelOf(names, step.agent) ?? soloLabel(step.status);
  return agentStageName(step.agent, names);
}

/**
 * The stage a declined run ended on. An action run's one stage, and a solo run's, say what state they're in ("Stopped",
 * or a label like "Publishing"), so they read "Declined" instead; a subagent's stage keeps its name.
 */
function declinedStage(key: string, label: string, status: RunStep['status'], kind: RunInfo['kind']): Stage {
  return { key, label: kind === 'action' || label === soloLabel(status) ? 'Declined' : label, mark: IDLE('Declined') };
}

function soloLabel(status: RunStep['status']): string {
  if (status === 'done') return 'Done';
  if (status === 'failed') return 'Failed';
  if (status === 'stopped') return 'Stopped';
  if (status === 'pending') return 'Starting';
  return 'Working';
}

/** What a gate asks about, by its id: `agent:<name>`, `action:<name>#<k>`, `mcp:<server>/<tool>#<k>`. */
export function gateSubject(gate: GateState, names: RunNames = {}): string {
  if (gate.spec.label) return gate.spec.label;
  const id = gate.stepId;
  if (id.startsWith('agent:')) return agentStageName(id.slice('agent:'.length), names);
  if (id.startsWith('action:')) return actionTitle(names, id.slice('action:'.length));
  if (id.startsWith('mcp:')) {
    const [server, tool] = id.slice('mcp:'.length).replace(/#\d+$/, '').split('/');
    return tool ? `${tool} · ${server}` : (server ?? id);
  }
  return readable(id);
}

export interface RunStages {
  /** Finished stages, in order: three or more fold into one "N done". */
  done: Stage[];
  /** What goes now, waits, or stopped the run. Empty once a run completed. */
  current: Stage[];
}

/**
 * The run's stages: its steps (subagent turns, or a solo run's one step) and the actions it ran past a gate, in
 * order. Finished ones are `done`; the running, waiting or failed ones are `current`, with what the run waits for.
 */
export function runStages(run: RunInfo, names: RunNames = {}): RunStages {
  const active = isActive(run);
  const held = isHeld(run);
  const done: Stage[] = [];
  const current: Stage[] = [];
  const steps = run.steps;

  // Actions that passed their gate inside the run, each after the last step that started before it.
  const inRun = (run.actions ?? []).filter((action) => action.target.startsWith('action:'));
  const slot = (at: number) => steps.filter((step) => step.startedAt !== null && step.startedAt <= at).length;
  const latest = Math.max(Number.NEGATIVE_INFINITY, ...steps.map((step) => step.startedAt ?? Number.NEGATIVE_INFINITY));
  const stepGoing = steps.some((step) => step.status === 'running' || step.status === 'waiting');
  const actionsAt = (index: number) =>
    inRun
      .filter((action) => slot(action.at) === index)
      .map((action): Stage => {
        // The latest thing the run did, with no turn going: it's running now.
        const going = run.status === 'running' && !held && !stepGoing && action.at >= latest;
        return { key: `action:${action.gateId}`, label: actionTitle(names, action.target.slice('action:'.length)), mark: going ? RUNNING : DONE };
      });
  const place = (stages: Stage[]) => stages.forEach((stage) => (stage.mark === DONE ? done : current).push(stage));

  place(actionsAt(0));
  steps.forEach((step, index) => {
    const label = stageName(step, run, names);
    const key = `step:${step.id}`;
    switch (step.status) {
      case 'done':
        done.push({ key, label, mark: DONE });
        break;
      case 'running':
        // A held run works on nothing until the limit resets: it says until when instead.
        current.push(held ? { key, label: runMark(run).label, mark: IDLE('Held') } : { key, label, mark: RUNNING });
        break;
      case 'waiting':
        // A step's own gate (a solo run's, or an action's run's: its one step waits at the action's `action:<name>#<k>`)
        // and its own request are listed below, in what they ask.
        if (!run.gates.some((gate) => gate.state === 'pending' && (gate.stepId === step.id || run.kind === 'action')) && !run.requests.some((request) => request.stepId === step.id)) {
          current.push({ key, label, mark: stepNeedsYou(step, run) ? WAITING : IDLE(step.waitingFor ? `Waiting for ${step.waitingFor}` : 'Waiting') });
        }
        break;
      case 'failed':
        current.push(isDeclined(run) ? declinedStage(key, label, step.status, run.kind) : { key, label, mark: { tone: 'failed', label: 'Failed' } });
        break;
      case 'stopped':
        // A turn cut off in a run that goes on isn't a stage; the one a stopped run ended on is.
        if (run.status === 'stopped') current.push(isDeclined(run) ? declinedStage(key, label, step.status, run.kind) : { key, label, mark: IDLE('Stopped') });
        break;
      case 'pending':
        // Only a run that's starting has a step not begun yet (a solo run's one step); one waiting at its gate shows the gate.
        if (run.status === 'running' && index === 0) current.push({ key, label, mark: IDLE('Starting') });
        break;
    }
    place(actionsAt(index + 1));
  });

  if (run.status === 'waiting') {
    for (const gate of run.gates) {
      if (gate.state !== 'pending') continue;
      current.push({ key: `gate:${gate.stepId}`, label: gateSubject(gate, names), mark: WAITING, gate });
    }
    for (const request of run.requests) {
      const label = request.type === 'permission' ? request.title : 'A question for you';
      current.push({ key: `request:${request.requestId}`, label, mark: WAITING });
    }
  }

  if (run.status === 'completed' && done.length === 0) done.push({ key: 'run', label: 'Done', mark: DONE });
  if (current.length === 0) {
    if (held) current.push({ key: 'run', label: runMark(run).label, mark: runMark(run) });
    else if (active) current.push({ key: 'run', label: steps.length === 0 ? 'Starting' : 'Working', mark: steps.length === 0 ? IDLE('Starting') : RUNNING });
    else if (run.status !== 'completed') current.push({ key: 'run', label: runMark(run).label, mark: runMark(run) });
  }
  return { done, current };
}

/** Finished stages as shown: each one, or "3 done" once there are three or more. */
export function shownDone(done: readonly Stage[]): Stage[] {
  if (done.length < 3) return [...done];
  return [{ key: 'done', label: `${done.length} done`, mark: DONE }];
}

/** What a run's button says: `word` always shows ("Running"), `rest` where the button has room for all of it. */
export interface ButtonState {
  mark: Mark;
  text: string;
  word: string;
  rest: string;
  /** For the tooltip: "Running · Writes the draft", or the run's own state. */
  detail: string;
}

export function buttonState(run: RunInfo, names: RunNames = {}, title?: string): ButtonState {
  const mark = runMark(run);
  const says = (text: string, detail = text): ButtonState => {
    const [word = '', ...rest] = text.split(' ');
    return { mark, text, word, rest: rest.join(' '), detail };
  };
  if (run.status === 'waiting' && !isHeld(run)) return says('Waiting for you');
  if (run.status !== 'running' || isHeld(run)) return says(mark.label);
  // The button says what it runs, in the field's words ("Running Find keywords…"); the stage goes in its tooltip, since
  // a subagent's stage is often named from its description.
  const stage = runStages(run, names).current.find((item) => item.mark.tone === 'running' && item.key !== 'run');
  const detail = stage && !SOLO_LABELS.has(stage.label) ? `${mark.label} · ${stage.label}` : mark.label;
  return says(`${mark.label} ${title?.trim() || runName(run, names)}…`, detail);
}

const SOLO_LABELS = new Set(['Working', 'Starting']);

// ---- The run's title -------------------------------------------------------------------------------

const SUBJECT_INPUTS = ['title', 'name', 'keyword', 'topic', 'subject'];

const shortText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && !value.includes('\n');

/** The workflow, action or task a run is. */
export function runName(run: RunInfo, names: RunNames = {}): string {
  if (run.kind === 'action') return run.action ? actionTitle(names, run.action.name) : 'Action';
  if (run.kind === 'task') return run.task?.title?.trim() || 'Agent task';
  const id = run.workflow ?? 'default';
  return names.workflows?.find((workflow) => workflow.id === id)?.title ?? readable(id);
}

/** What the run worked on: its bundle item's title, else the row's or the inputs' words. Null when nothing says. */
export function runSubject(run: Pick<RunInfo, 'inputs' | 'record'>, item: Pick<BundleItem, 'title' | 'key'> | null = null): string | null {
  if (item) return item.title?.trim() || readableKey(item.key);
  const inputs: InputValues = run.inputs ?? {};
  const named = SUBJECT_INPUTS.map((id) => inputs[id]).find(shortText);
  if (named) return named.trim();
  if (run.record) return readableKey(run.record.id);
  const first = Object.values(inputs).find(shortText);
  return first ? readableKey(first.trim()) : null;
}

/** "Write post · Best running shoes". */
export function runHeading(run: RunInfo, names: RunNames = {}, item: Pick<BundleItem, 'title' | 'key'> | null = null): string {
  const subject = runSubject(run, item);
  const name = runName(run, names);
  return subject && subject !== name ? `${name} · ${subject}` : name;
}

// ---- The output ------------------------------------------------------------------------------------

/** The word for one item of a bundle: its title in the singular ("Posts" is "post"), else its name as words. */
export function itemWord(title: string | null | undefined, name: string): string {
  const base = title?.trim() || readable(name);
  // "Posts" reads "posts" mid-sentence; an acronym ("FAQs") keeps its capitals.
  const lower = /^[A-Z][a-z]/.test(base) ? base.charAt(0).toLowerCase() + base.slice(1) : base;
  return lower.replace(/(\S+)$/, (word) => {
    if (/[^aeiou]ies$/i.test(word)) return `${word.slice(0, -3)}y`;
    if (/(ss|us|is)$/i.test(word)) return word;
    if (/(sh|ch|x|z|ss)es$/i.test(word)) return word.slice(0, -2);
    return word.replace(/s$/i, '');
  });
}

/** A bundle the panel links outputs to, with its items and the word for one ("post"). */
export interface OutputBundle {
  noun: string;
  items: readonly BundleItem[];
}

/**
 * The bundle item a run worked on: the one its row is (the item's `{key}` or row), else the one it wrote files into,
 * else the one an input names by key. Null when none matches.
 */
export function outputItem(run: Pick<RunInfo, 'record' | 'outputs' | 'inputs'>, bundles: readonly OutputBundle[]): { item: BundleItem; noun: string } | null {
  const tests: Array<(item: BundleItem) => boolean> = [
    (item) => !!run.record && (item.key === run.record.id || item.row?.id === run.record.id),
    (item) => run.outputs.some((file) => file.path.startsWith(`${item.path}/`)),
    (item) => Object.values(run.inputs ?? {}).some((value) => typeof value === 'string' && value === item.key),
  ];
  for (const test of tests) {
    for (const bundle of bundles) {
      const item = bundle.items.find(test);
      if (item) return { item, noun: bundle.noun };
    }
  }
  return null;
}

/** The folded panel's one line: what waits for you first, then what runs, then what just ended. */
export function panelSummary(runs: readonly RunInfo[]): { mark: Mark; text: string } | null {
  if (runs.length === 0) return null;
  const waiting = runs.filter((run) => run.status === 'waiting' && !isHeld(run)).length;
  if (waiting > 0) return { mark: WAITING, text: `${waiting} waiting for you` };
  const running = runs.filter(isActive).length;
  if (running > 0) return { mark: RUNNING, text: `${running} running` };
  const failed = runs.filter((run) => run.status === 'failed' && !isDeclined(run)).length;
  if (failed > 0) return { mark: { tone: 'failed', label: 'Failed' }, text: `${failed} failed` };
  // Runs you declined ended by your decision: no check mark, as if they'd done their work.
  if (runs.every(isDeclined)) return { mark: IDLE('Declined'), text: `${runs.length} declined` };
  return { mark: DONE, text: `${runs.length} finished` };
}
