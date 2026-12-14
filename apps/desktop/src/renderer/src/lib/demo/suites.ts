import type {
  ActivityItem,
  AgentEvent,
  AgentId,
  AllowRule,
  AppApi,
  AskState,
  CostEstimate,
  Feedback,
  GatedAction,
  GateSpec,
  InputField,
  OutputFile,
  Params,
  SuiteDeclares,
  SuiteDetail,
  SuiteProblem,
  SuiteSummary,
  RequestAnswer,
  RecordLink,
  Result,
  RunInfo,
  RunMessage,
  RunStatus,
  RunStep,
  StartedBy,
  StepEstimate,
  Tier,
  Usage,
  WorkflowInfo,
} from '@halfdesk/types';
import { toolRule, undoState } from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';
import { seoCollections, worstSeoCollections } from './records';

/**
 * Development only: suites, runs and agents at work, in memory. A run is an orchestrator handing turns to subagents,
 * with agent events: it waits at gates (with the declared price and an estimate), asks for permission in Manual mode,
 * and ends with outputs. A tracked action's run has one step and no agent. "Demo" seeds one suite of each kind;
 * "Worst case" seeds the extremes; "Empty" starts with none.
 */

type Method =
  | 'ask.forget'
  | 'suites.list'
  | 'suites.get'
  | 'suites.add'
  | 'suites.remove'
  | 'suites.update'
  | 'suites.optimize'
  | 'runs.start'
  | 'runs.task'
  | 'runs.stop'
  | 'runs.resume'
  | 'runs.list'
  | 'runs.get'
  | 'runs.answer'
  | 'runs.decide'
  | 'runs.feedback'
  | 'runs.undo'
  | 'runs.estimate'
  | 'runs.outcome'
  | 'activity.list'
  | 'activity.show'
  | 'runs.transcript'
  | 'files.open'
  | 'files.reveal'
  | 'files.pickFolder';
type Handlers = { [M in Method]: (params: Params<AppApi, M>) => Promise<Result<AppApi, M>> };

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const home = 'C:\\Users\\you\\Halfdesk';

/** A subagent turn the demo's orchestrator takes, in order: the demo's own script, since suites list no steps. */
interface Turn {
  id: string;
  /** The subagent, or `orchestrator` when it works alone. */
  agent: string;
  title: string;
  tier: Tier;
  gate: GateSpec | null;
  outputs: string[];
  locks: string[];
}

interface Entry {
  detail: SuiteDetail;
  /** Newest first. */
  runs: RunInfo[];
  /** What each turn says when it finishes, by its id. */
  summaries: Record<string, string>;
  /** The turns the default workflow's orchestrator takes, in order. */
  plan: Turn[];
  /** Other workflows' turns, by workflow id. A workflow without them runs like a task over its subagents. */
  flows: Record<string, Turn[]>;
  /** Turns edited since their last run: their estimate is from an older version. */
  changed: string[];
  /** Files a run changes besides the declared outputs. */
  extraChanges: string[];
  /** Worst case: the step that fails, with its error. */
  failAt: { stepId: string; error: string } | null;
  scale: number;
  /** Four characters that start this suite's run ids, unique per backend. */
  code: string;
  /** A broken folder the user fixes: it loads, with these workflows, inputs and agents, when checked again. */
  fix: Pick<SuiteDetail, 'workflows' | 'inputs' | 'agents'> | null;
  /** When the suite was first loaded, or 0. */
  gets: number;
}

class Stopped extends Error {}

type Waiter = { resolve: (value: unknown) => void; reject: (error: Error) => void };
interface Live {
  stopped: boolean;
  waiters: Map<string, Waiter>;
}

export function suitesDemo(context: DemoContext): Record<string, Handler> {
  const { emit, sleep, fixture } = context;
  const now = Date.now();
  const entries: Entry[] = fixture === 'demo' ? demoEntries(now) : fixture === 'worst' ? worstEntries(now) : [];
  let activity: ActivityItem[] = fixture === 'demo' ? demoActivity(now) : fixture === 'worst' ? worstActivity(now) : [];
  /** Each agent's events, by `<runId>:<stepId>`, as `runs.transcript` reads them back. */
  const transcripts = new Map<string, AgentEvent[]>(fixture === 'demo' ? demoTranscripts() : []);
  const lives = new Map<string, Live>();
  /** Per run: the steps whose permission was answered, and whether it was allowed. */
  const asked = new Map<string, Map<string, boolean>>();
  let added = 0;
  let lastSummaries = JSON.stringify(entries.map(summaryOf));
  let firstList = true;

  // ---- Lookups and events ----

  const entryOf = (suiteId: string): Entry => {
    const entry = entries.find((e) => e.detail.id === suiteId);
    if (!entry) throw new Error('That suite was removed from Halfdesk.');
    return entry;
  };
  const runOf = (runId: string): { entry: Entry; run: RunInfo } => {
    for (const entry of entries) {
      const run = entry.runs.find((r) => r.id === runId);
      if (run) return { entry, run };
    }
    throw new Error(`There's no run with the id ${runId}. It may belong to a suite that was removed.`);
  };

  /** Saves an "Always allow this" for the suite, once (M9). */
  const remember = (entry: Entry, rule: Omit<AllowRule, 'id' | 'at'> | null) => {
    if (!rule) return;
    const settings = entry.detail.settings;
    const kept = settings.allowed ?? [];
    if (kept.some((item) => item.kind === rule.kind && item.name === rule.name && item.prefix === rule.prefix)) return;
    settings.allowed = [...kept, { ...rule, id: `r${Date.now().toString(36)}`, at: Date.now() }];
    emitSuites(true);
  };

  const summaries = () => entries.map(summaryOf);
  const emitSuites = (force = false) => {
    const next = JSON.stringify(summaries());
    if (!force && next === lastSummaries) return;
    lastSummaries = next;
    emit({ name: 'suites.changed', payload: summaries() });
  };
  const sendRun = (run: RunInfo) =>
    emit({ name: 'runs.event', payload: { runId: run.id, suiteId: run.suiteId, event: { type: 'run', run: structuredClone(run) } } });
  /** Sends the run, and every other run of its suite whose undo it changed (as the orchestrator does). */
  const emitRun = (run: RunInfo) => {
    const others = applyUndo(entryOf(run.suiteId)).filter((other) => other !== run);
    sendRun(run);
    others.forEach(sendRun);
    emitSuites();
  };
  const emitAgent = (run: RunInfo, stepId: string, event: AgentEvent) => {
    const key = `${run.id}:${stepId}`;
    transcripts.set(key, [...(transcripts.get(key) ?? []), event]);
    emit({ name: 'runs.event', payload: { runId: run.id, suiteId: run.suiteId, event: { type: 'agent', stepId, event } } });
  };
  const setActivity = (next: ActivityItem[]) => {
    activity = next;
    emit({ name: 'activity.changed', payload: activity });
  };
  const working = (entry: Entry, run: RunInfo, stepId: string) =>
    setActivity([
      ...activity.filter((item) => item.id !== `${run.id}-${stepId}`),
      {
        id: `${run.id}-${stepId}`,
        kind: 'step',
        agentId: run.agentId,
        suiteId: entry.detail.id,
        label: `${entry.detail.name} · ${stepId}`,
        since: Date.now(),
        runId: run.id,
        stepId,
      },
    ]);
  const idle = (run: RunInfo) => {
    if (activity.some((item) => item.id.startsWith(`${run.id}-`))) {
      setActivity(activity.filter((item) => !item.id.startsWith(`${run.id}-`)));
    }
  };

  // ---- The scripted runner ----

  const specsOf = (entry: Entry, run: RunInfo) => planOf(entry, run.workflow);

  /** A gate as the run meets it. "Approve all future runs" passes it at once, recorded as the suite's setting. */
  const gateFor = (entry: Entry, run: RunInfo, stepId: string, spec: GateSpec, index: number) => {
    let gate = run.gates.find((g) => g.stepId === stepId);
    if (!gate) {
      const auto = entry.detail.settings.autoApprove;
      gate = {
        stepId,
        spec,
        state: auto ? 'approved' : 'pending',
        comment: null,
        decidedAt: auto ? Date.now() : null,
        byDashboard: false,
        decidedBy: auto ? 'auto' : null,
        estimate: estimateFor(entry, index, specsOf(entry, run)),
      };
      run.gates.push(gate);
    }
    return gate;
  };

  async function drive(entry: Entry, run: RunInfo) {
    const live: Live = { stopped: false, waiters: new Map() };
    lives.set(run.id, live);
    const pause = async (ms: number) => {
      await sleep(ms);
      if (live.stopped) throw new Stopped();
    };
    const wait = (key: string) =>
      new Promise<unknown>((resolve, reject) => live.waiters.set(key, { resolve, reject }));
    const runAsked = asked.get(run.id) ?? new Map<string, boolean>();
    asked.set(run.id, runAsked);

    try {
      await pause(400);
      // Tasks, and workflows the demo has no turns for: the orchestrator hands turns to the subagents it may use.
      if (run.kind === 'task' || specsOf(entry, run).length === 0) {
        await runTask(entry, run, pause, wait);
        return;
      }
      const turns = run.turns ?? { used: 0, limit: 20 };
      run.turns = turns;
      for (const [index, spec] of specsOf(entry, run).entries()) {
        let step = run.steps.find((s) => s.id === spec.id);
        if (step?.status === 'done') continue;
        if (!step) {
          // A turn appears when the orchestrator starts it.
          step = newStep(spec);
          run.steps.push(step);
          if (spec.agent !== 'orchestrator') say(run, 'orchestrator', spec.agent, briefFor(spec.agent), spec.id);
          emitRun(run);
          await pause(500);
        }

        if (spec.gate) {
          const gate = gateFor(entry, run, spec.id, spec.gate, index);
          if (gate.state === 'pending') {
            step.status = 'waiting';
            step.waitingFor = null;
            run.status = 'waiting';
            emitRun(run);
            await wait(`gate:${spec.id}`);
            if (live.stopped) throw new Stopped();
          }
          if (gate.state === 'rejected') return;
        }

        if (spec.locks.length > 0) {
          step.status = 'waiting';
          step.waitingFor = `the ${spec.locks[0]} lock (used by Weekly video)`;
          run.status = 'running';
          emitRun(run);
          await pause(1600);
        }

        step.status = 'running';
        step.waitingFor = null;
        step.error = null;
        step.startedAt = Date.now();
        run.status = 'running';
        working(entry, run, spec.id);
        emitRun(run);
        const output = spec.outputs[0] ?? `notes/${spec.id}.md`;
        emitAgent(run, spec.id, { type: 'started', sessionId: null, model: spec.tier === 'fast' ? 'haiku' : 'sonnet' });
        emitAgent(run, spec.id, { type: 'tool', id: `${spec.id}-read`, name: 'Read', kind: 'read', title: 'Read AGENTS.md and the inputs', status: 'running' });
        await pause(900);
        emitAgent(run, spec.id, { type: 'tool', id: `${spec.id}-read`, name: 'Read', kind: 'read', title: 'Read AGENTS.md and the inputs', status: 'done' });
        emitAgent(run, spec.id, { type: 'tool', id: `${spec.id}-write`, name: 'Write', kind: 'edit', title: `Write ${output}`, status: 'running' });
        await pause(700);

        if (entry.failAt?.stepId === spec.id) {
          step.status = 'failed';
          step.endedAt = Date.now();
          step.error = entry.failAt.error;
          step.usage = usageFor(index, run.number, entry.scale);
          run.status = 'failed';
          run.error = `“${spec.title}” failed.`;
          run.endedAt = Date.now();
          run.canResume = true;
          run.usage = total(run.steps);
          idle(run);
          emitRun(run);
          return;
        }

        let allowed = runAsked.get(spec.id) ?? true;
        if (run.mode === 'manual' && !runAsked.has(spec.id)) {
          const requestId = `${run.id}-${spec.id}-write`;
          run.requests.push({
            type: 'permission',
            requestId,
            stepId: spec.id,
            toolName: 'Write',
            kind: 'edit',
            title: `Write ${output}`,
            detail: `Create ${output} with this turn's result.`,
            paths: [joinPath(entry.detail.folder, output)],
          });
          step.status = 'waiting';
          run.status = 'waiting';
          emitRun(run);
          const answer = (await wait(`request:${requestId}`)) as RequestAnswer;
          allowed = answer.type === 'permission' && answer.decision === 'allow';
          runAsked.set(spec.id, allowed);
          run.requests = run.requests.filter((r) => r.requestId !== requestId);
          step.status = 'running';
          run.status = 'running';
          emitRun(run);
        }

        emitAgent(run, spec.id, { type: 'tool', id: `${spec.id}-write`, name: 'Write', kind: 'edit', title: `Write ${output}`, status: allowed ? 'done' : 'declined' });
        await pause(600);
        step.status = 'done';
        step.endedAt = Date.now();
        step.summary = allowed ? (entry.summaries[spec.id] ?? `Wrote ${output}.`) : `Didn't write ${output}, because you denied it.`;
        step.usage = { ...usageFor(index, run.number, entry.scale), durationMs: step.endedAt - (step.startedAt ?? step.endedAt) };
        run.usage = total(run.steps);
        if (spec.agent !== 'orchestrator') {
          turns.used += 1;
          run.agentsUsed = [...new Set([...(run.agentsUsed ?? []), spec.agent])];
          say(run, spec.agent, 'orchestrator', step.summary, spec.id);
        }
        const passed = run.gates.find((g) => g.stepId === spec.id && g.state === 'approved');
        if (passed && allowed) run.actions = [...(run.actions ?? []), actionOf(spec, passed.decidedBy ?? (passed.byDashboard ? 'dashboard' : 'host'), Date.now())];
        idle(run);
        emitRun(run);
      }

      run.status = 'completed';
      run.endedAt = Date.now();
      run.outputs = outputsOf(entry, run, entry.runs.length === 1);
      run.usage = total(run.steps);
      entry.detail.lastRunAt = run.startedAt;
      idle(run);
      emitRun(run);
      emitSuites(true);
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
    } finally {
      if (lives.get(run.id) === live) lives.delete(run.id);
    }
  }

  /** Ends whatever the live script is doing; the caller has already updated the run. */
  const halt = (run: RunInfo) => {
    const live = lives.get(run.id);
    if (!live) return;
    live.stopped = true;
    for (const waiter of live.waiters.values()) waiter.reject(new Stopped());
    live.waiters.clear();
  };

  /**
   * A task, or a workflow the demo has no turns for: the orchestrator messages each subagent in turn, each reply is a
   * turn, a gated subagent waits for its gate before its first turn, and the turn limit ends the run.
   */
  async function runTask(entry: Entry, run: RunInfo, pause: (ms: number) => Promise<void>, wait: (key: string) => Promise<unknown>) {
    const agents = run.task ? (run.task.agents ?? []) : (workflowOf(entry, run.workflow)?.agents ?? []);
    const turns = run.turns ?? { used: 0, limit: run.task?.maxTurns ?? 20 };
    run.turns = turns;
    const plan = agents.length > 0 ? agents.slice(0, 4) : ['orchestrator'];
    for (const [index, agent] of plan.entries()) {
      const stepId = `turn-${index + 1}-${agent}`;
      let step = run.steps.find((s) => s.id === stepId);
      if (step?.status === 'done') continue;
      if (agent !== 'orchestrator' && turns.used >= turns.limit) {
        run.status = 'failed';
        run.error = `The task used all ${turns.limit} turns before it finished. Resume it with a higher limit, or narrow the instruction.`;
        run.endedAt = Date.now();
        run.canResume = true;
        idle(run);
        emitRun(run);
        return;
      }
      if (!step) {
        step = newStep(agentTurn(stepId, agent, agent === 'orchestrator' ? 'Work on the task alone' : `Turn for ${agent}`));
        run.steps.push(step);
        if (agent !== 'orchestrator') say(run, 'orchestrator', agent, briefFor(agent), stepId);
        emitRun(run);
        await pause(500);
      }
      const policy = entry.detail.declares.agentPolicies?.find((p) => p.agent === agent);
      if (policy?.gate) {
        const gate = gateFor(entry, run, stepId, policy.gate, 0);
        if (gate.state === 'pending') {
          step.status = 'waiting';
          run.status = 'waiting';
          emitRun(run);
          await wait(`gate:${stepId}`);
        }
        if (gate.state === 'rejected') return;
      }
      step.status = 'running';
      step.startedAt = Date.now();
      run.status = 'running';
      working(entry, run, stepId);
      emitRun(run);
      emitAgent(run, stepId, { type: 'tool', id: `${stepId}-read`, name: 'Read', kind: 'read', title: 'Read the thread and the inputs', status: 'running' });
      await pause(1100);
      step.status = 'done';
      step.endedAt = Date.now();
      step.summary = replyFor(agent);
      step.usage = { ...usageFor(index, run.number, entry.scale), durationMs: step.endedAt - (step.startedAt ?? step.endedAt) };
      if (agent !== 'orchestrator') {
        turns.used += 1;
        run.agentsUsed = [...new Set([...(run.agentsUsed ?? []), agent])];
        say(run, agent, 'orchestrator', replyFor(agent), stepId);
        const passed = run.gates.find((g) => g.stepId === stepId && g.state === 'approved');
        if (passed) {
          run.actions = [
            ...(run.actions ?? []),
            { gateId: stepId, target: `agent:${agent}`, kind: passed.spec.kind, label: passed.spec.label, approvedBy: passed.decidedBy ?? 'host', at: Date.now() },
          ];
        }
      }
      run.usage = total(run.steps);
      idle(run);
      emitRun(run);
    }
    run.status = 'completed';
    run.endedAt = Date.now();
    run.usage = total(run.steps);
    idle(run);
    emitRun(run);
    emitSuites(true);
  }

  /** D12: runs of one suite may overlap. A new run beside an active one marks both; an undo of either reverts only its records. */
  const startRun = (entry: Entry, run: RunInfo) => {
    for (const other of entry.runs) {
      if (other.status !== 'running' && other.status !== 'waiting') continue;
      other.overlapped = true;
      run.overlapped = true;
      emitRun(other);
    }
    entry.runs.unshift(run);
    entry.detail.lastRunAt = run.startedAt;
    emitRun(run);
    void drive(entry, run);
    return structuredClone(run);
  };

  // ---- Handlers ----

  const handlers = {
    'suites.list': async () => {
      await sleep(firstList ? 600 : 150);
      firstList = false;
      return summaries();
    },
    'suites.get': async ({ suiteId }) => {
      await sleep(150);
      const entry = entryOf(suiteId);
      // The first load (twice in development's strict mode) shows the problems; a later "Check again" finds them fixed.
      const now = Date.now();
      entry.gets = entry.gets || now;
      if (entry.fix && now - entry.gets > 1000) {
        Object.assign(entry.detail, entry.fix, { problems: [], hasManifest: true });
        entry.fix = null;
        emitSuites(true);
      }
      return detailOf(entry);
    },
    'suites.add': async ({ path }) => {
      await sleep(900);
      if (fixture === 'worst') {
        throw new Error(
          `${path} doesn't hold a suite: it has no suite.yaml, no AGENTS.md and no agents folder. Pick the folder that contains them, not a folder above it, or wait for the importer to bring in other workflows.`,
        );
      }
      const folderName = path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'sample';
      const taken = new Set(entries.map((e) => e.detail.folder));
      let folder = `${home}\\${folderName}`;
      for (let n = 2; taken.has(folder); n++) folder = `${home}\\${folderName}-${n}`;
      added += 1;
      const entry = sampleEntry(`smpl${String(added).padStart(4, '0')}`, folder);
      entry.code = `a${String(added).padStart(3, '0')}`;
      // As the orchestrator does: a new suite joins the list's end (where a Marketplace install's tile waits, M11).
      entries.push(entry);
      emitSuites(true);
      return detailOf(entry);
    },
    'suites.remove': async ({ suiteId }) => {
      await sleep(300);
      const entry = entryOf(suiteId);
      for (const run of entry.runs) halt(run);
      entries.splice(entries.indexOf(entry), 1);
      setActivity(activity.filter((item) => item.suiteId !== suiteId));
      emitSuites(true);
      return {};
    },
    'suites.update': async ({ suiteId, ...change }) => {
      await sleep(250);
      const entry = entryOf(suiteId);
      const settings = entry.detail.settings;
      if (change.mode !== undefined) settings.mode = change.mode;
      if (change.autoApprove !== undefined) settings.autoApprove = change.autoApprove;
      if (change.agentId !== undefined) settings.agentId = change.agentId;
      // M9: null follows the app's level again.
      if (change.ask === null) delete settings.ask;
      else if (change.ask !== undefined) settings.ask = change.ask;
      emitSuites(true);
      return detailOf(entry);
    },
    // M9: a suite's "Allowed without asking" lives in its settings; the ask demo keeps the app chat's and wraps this.
    'ask.forget': async ({ suiteId, ruleId }) => {
      await sleep(200);
      if (suiteId === null) throw new Error('The app chat’s rules are kept by the ask demo.');
      const settings = entryOf(suiteId).detail.settings;
      settings.allowed = (settings.allowed ?? []).filter((rule) => rule.id !== ruleId);
      emitSuites(true);
      return (await context.request('ask.get', {})) as AskState;
    },
    'suites.optimize': async ({ suiteId }) => {
      await sleep(400);
      const entry = entryOf(suiteId);
      if (fixture === 'worst') {
        throw new Error("The suite's chat is busy with another turn. Try again when it finishes, or stop it first.");
      }
      // The chat agent writes suite.yaml; a little later the folder reloads with it.
      void sleep(3500).then(() => {
        if (!entries.includes(entry)) return;
        entry.detail.hasManifest = true;
        emitSuites(true);
      });
      return {};
    },

    'runs.start': async (params) => {
      const { suiteId, inputs, workflow, record } = params;
      await sleep(350);
      const entry = entryOf(suiteId);
      if (entry.detail.problems.length > 0) throw new Error("This suite doesn't load, so it can't run. Fix the problems listed, then try again.");
      if (workflow && !workflowOf(entry, workflow)) throw new Error(`This suite has no workflow named “${workflow}”.`);
      const number = (entry.runs[0]?.number ?? 0) + 1;
      const run = blankRun(entry, number, Date.now(), inputs ?? {}, workflow ?? null);
      run.record = record ?? null;
      run.startedBy = startedByOf(params);
      return startRun(entry, run);
    },
    'runs.task': async (params) => {
      const { suiteId, title, prompt, tier, agents, inputs, maxTurns, record } = params;
      await sleep(350);
      const entry = entryOf(suiteId);
      if (entry.detail.problems.length > 0) throw new Error("This suite doesn't load, so it can't run a task. Fix the problems listed, then try again.");
      const unknown = (agents ?? []).filter((name) => !entry.detail.agents.some((a) => a.name === name));
      if (unknown.length > 0) throw new Error(`There's no subagent named ${unknown.map((name) => `“${name}”`).join(', ')} in agents/.`);
      const number = (entry.runs[0]?.number ?? 0) + 1;
      const run = blankRun(entry, number, Date.now(), inputs ?? {});
      const limit = maxTurns ?? 20;
      Object.assign(run, {
        kind: 'task',
        workflow: null,
        steps: [],
        task: { title, instruction: prompt, agents: agents && agents.length > 0 ? agents : null, tier: tier ?? null, maxTurns: limit },
        record: record ?? null,
        startedBy: startedByOf(params),
        messages: [],
        messageCount: 0,
        agentsUsed: [],
        turns: { used: 0, limit },
        actions: [],
      } satisfies Partial<RunInfo>);
      return startRun(entry, run);
    },
    'runs.stop': async ({ runId }) => {
      await sleep(300);
      const { run } = runOf(runId);
      if (run.status !== 'running' && run.status !== 'waiting') throw new Error(`Run ${run.number} isn't running.`);
      halt(run);
      for (const request of run.requests) emitAgent(run, request.stepId, { type: 'requestCancelled', requestId: request.requestId });
      for (const step of run.steps) {
        if (step.status === 'running' || (step.status === 'waiting' && !run.gates.some((g) => g.stepId === step.id && g.state === 'pending'))) {
          step.status = 'stopped';
          step.endedAt = Date.now();
          step.waitingFor = null;
        }
      }
      run.requests = [];
      run.status = 'stopped';
      run.endedAt = Date.now();
      run.canResume = true;
      run.usage = total(run.steps);
      idle(run);
      emitRun(run);
      return structuredClone(run);
    },
    'runs.resume': async ({ runId }) => {
      await sleep(300);
      const { entry, run } = runOf(runId);
      if (!run.canResume) throw new Error(`Run ${run.number} can't be resumed.`);
      for (const step of run.steps) {
        if (step.status !== 'done' && step.status !== 'waiting') {
          step.status = 'pending';
          step.error = null;
          step.startedAt = null;
          step.endedAt = null;
        }
      }
      run.status = 'running';
      run.pausedMs = (run.pausedMs ?? 0) + (run.endedAt === null ? 0 : Math.max(0, Date.now() - run.endedAt));
      run.endedAt = null;
      run.error = null;
      run.canResume = false;
      emitRun(run);
      void drive(entry, run);
      return structuredClone(run);
    },
    'runs.list': async ({ suiteId }) => {
      await sleep(200);
      return structuredClone(entryOf(suiteId).runs);
    },
    'runs.get': async ({ runId }) => {
      await sleep(120);
      return structuredClone(runOf(runId).run);
    },
    'runs.answer': async ({ runId, requestId, answer }) => {
      await sleep(200);
      const { entry, run } = runOf(runId);
      const request = run.requests.find((r) => r.requestId === requestId);
      if (!request) throw new Error('That request was already answered or withdrawn.');
      // M9: Always allow is remembered for the suite, as the orchestrator does, so its settings list it.
      if (answer.type === 'permission' && answer.decision === 'allow' && answer.always && request.type === 'permission') {
        remember(entry, toolRule(request.toolName, request.kind === 'execute' ? request.detail : null, request.kind));
      }
      const waiter = lives.get(run.id)?.waiters.get(`request:${requestId}`);
      if (waiter) {
        lives.get(run.id)!.waiters.delete(`request:${requestId}`);
        waiter.resolve(answer);
        return {};
      }
      // A request from before a restart (seeded): the step carries on from here.
      const allowed = answer.type === 'permission' ? answer.decision === 'allow' : true;
      asked.set(run.id, new Map([...(asked.get(run.id) ?? []), [request.stepId, allowed]]));
      run.requests = run.requests.filter((r) => r.requestId !== requestId);
      run.status = 'running';
      void drive(entry, run);
      emitRun(run);
      return {};
    },
    'runs.decide': async ({ runId, stepId, decision, comment }) => {
      await sleep(300);
      const { entry, run } = runOf(runId);
      const gate = run.gates.find((g) => g.stepId === stepId && g.state === 'pending');
      if (!gate) throw new Error('That gate was already answered.');
      gate.state = decision === 'approve' ? 'approved' : 'rejected';
      gate.comment = comment?.trim() || null;
      gate.decidedAt = Date.now();
      gate.decidedBy = 'host';
      const live = lives.get(run.id);
      const waiter = live?.waiters.get(`gate:${stepId}`);
      if (decision === 'reject') {
        halt(run);
        const step = run.steps.find((s) => s.id === stepId);
        if (step) {
          step.status = 'stopped';
          step.waitingFor = null;
        }
        run.status = 'stopped';
        run.endedAt = Date.now();
        run.canResume = false;
        run.error = `You rejected “${gate.spec.label ?? stepId}”${gate.comment ? `: ${gate.comment}` : '.'}`;
        idle(run);
      } else if (waiter) {
        live!.waiters.delete(`gate:${stepId}`);
        waiter.resolve('approve');
      } else {
        // Waiting from before a restart (seeded): the run carries on from the gated step.
        run.status = 'running';
        void drive(entry, run);
      }
      emitRun(run);
      return structuredClone(run);
    },
    'runs.feedback': async ({ runId, verdict, comment }) => {
      await sleep(250);
      const { run } = runOf(runId);
      const feedback: Feedback = { verdict, comment: comment?.trim() || null, at: Date.now() };
      run.feedback.push(feedback);
      emitRun(run);
      return structuredClone(run);
    },
    'runs.outcome': async ({ runId, values }) => {
      await sleep(300);
      const { entry, run } = runOf(runId);
      const fields = entry.detail.declares.outcomes ?? [];
      if (fields.length === 0) throw new Error('This suite declares no outcomes. Add them under outcomes: in suite.yaml.');
      const next = { ...run.outcome };
      for (const [id, value] of Object.entries(values)) {
        if (!fields.some((f) => f.id === id)) throw new Error(`“${id}” isn’t one of this suite’s outcomes.`);
        if (value === null) delete next[id];
        else next[id] = value;
      }
      run.outcome = Object.keys(next).length > 0 ? next : null;
      emitRun(run);
      return structuredClone(run);
    },
    'runs.undo': async ({ suiteId, runId }) => {
      await sleep(900);
      const entry = entryOf(suiteId);
      applyUndo(entry);
      const run = runId ? entry.runs.find((r) => r.id === runId) : entry.runs.find((r) => r.canUndo);
      if (!run?.canUndo) throw new Error((run && undoState(run, entry.runs).note) ?? 'No run of this suite has changes left to undo.');
      run.status = 'undone';
      // D12, as the orchestrator does it: an overlapped run's file changes can't be told apart, so only its records go.
      if (run.overlapped) run.error = `Run ${run.number} ran alongside another run, so its file changes can't be told apart and stay as they are. Its record changes were undone.`;
      else run.outputs = run.outputs.map((file) => (file.change === 'added' ? { ...file, exists: false } : file));
      emitRun(run);
      return structuredClone(run);
    },
    'runs.estimate': async ({ suiteId, workflow }) => {
      await sleep(250);
      const entry = entryOf(suiteId);
      const plan = planOf(entry, workflow);
      return plan.map((turn, index): StepEstimate => ({
        stepId: turn.id,
        estimate: estimateFor(entry, index, plan),
        price: turn.gate?.cost ?? null,
      }));
    },

    'activity.list': async () => {
      await sleep(200);
      return activity;
    },
    'activity.show': async ({ runId, stepId }) => {
      emit({ name: 'activity.show', payload: { runId: runId ?? null, stepId: stepId ?? null } });
      return {};
    },
    'runs.transcript': async ({ runId, stepId }) => {
      runOf(runId);
      // Read at once, like the orchestrator: events streamed after this answer aren't in it.
      return { events: joinText(transcripts.get(`${runId}:${stepId}`) ?? []), truncated: false };
    },

    'files.open': async () => {
      await sleep(150);
      if (fixture === 'worst') throw new Error('No app is set to open .md files. Choose one in Settings > Apps > Default apps, then try again.');
      return {};
    },
    'files.reveal': async () => {
      await sleep(150);
      return {};
    },
    'files.pickFolder': async () => {
      await sleep(400);
      return { path: 'C:\\Users\\you\\Downloads\\sample-suite' };
    },
  } satisfies Handlers;

  // ---- Estimates (the orchestrator's job; here only believable figures) ----

  function estimateFor(entry: Entry, index: number, plan: Turn[] = entry.plan): CostEstimate {
    const spec = plan[index];
    if (!spec) return { basis: 'none', runs: 0, costUsd: null, tokens: null, durationMs: null };
    const done = entry.runs.filter((run) => run.status !== 'undone' && run.steps.some((s) => s.id === spec.id && s.status === 'done'));
    const base = usageFor(index, 0, entry.scale);
    const figures = { costUsd: base.costUsd, tokens: (base.inputTokens ?? 0) + (base.outputTokens ?? 0), durationMs: base.durationMs };
    if (done.length > 0 && entry.changed.includes(spec.id)) return { basis: 'olderVersion', runs: 1, ...figures };
    if (done.length > 0) return { basis: 'sameVersion', runs: Math.min(3, done.length), ...figures };
    const elsewhere = entries.some((other) => other !== entry && other.runs.some((run) => run.steps.some((s) => s.status === 'done')));
    return elsewhere ? { basis: 'similarSteps', runs: 0, ...figures } : { basis: 'none', runs: 0, costUsd: null, tokens: null, durationMs: null };
  }

  return handlers;
}

// ---- Building blocks ----

function detailOf(entry: Entry): SuiteDetail {
  return { ...structuredClone(entry.detail), ...summaryOf(entry) };
}

function summaryOf(entry: Entry): SuiteSummary {
  const { detail } = entry;
  const latest = entry.runs[0];
  const state =
    // A run held for the agent's plan limit (M6) is idle: nothing works and nothing waits for the user.
    latest?.status === 'running' && !latest.held ? 'running' : latest?.status === 'waiting' ? 'waiting' : latest?.status === 'failed' ? 'failed' : 'idle';
  return {
    id: detail.id,
    name: detail.name,
    description: detail.description,
    folder: detail.folder,
    settings: structuredClone(detail.settings),
    state,
    lastRunAt: latest?.startedAt ?? null,
    problems: structuredClone(detail.problems),
    hasDashboard: detail.declares.hasDashboard,
  };
}

function field(id: string, type: InputField['type'], title: string, extra: Partial<InputField> = {}): InputField {
  return { id, type, title, description: null, required: false, default: null, options: [], ...extra };
}

function turn(id: string, title: string, extra: Partial<Turn> = {}): Turn {
  return { id, agent: id, title, tier: 'standard', gate: null, outputs: [], locks: [], ...extra };
}

function agentTurn(id: string, agent: string, title: string): Turn {
  return turn(id, title, { agent, tier: 'fast' });
}

function suite(
  id: string,
  name: string,
  folder: string,
  extra: Partial<Omit<SuiteDetail, 'settings' | 'declares'>> & {
    settings?: Partial<SuiteDetail['settings']>;
    declares?: Partial<SuiteDeclares>;
  } = {},
): SuiteDetail {
  const { settings, declares, ...rest } = extra;
  return {
    id,
    name,
    description: null,
    folder: `${home}\\${folder}`,
    settings: { mode: 'acceptEdits', autoApprove: false, agentId: null, ...settings },
    state: 'idle',
    lastRunAt: null,
    problems: [],
    hasDashboard: declares?.hasDashboard ?? false,
    declares: {
      author: null,
      license: null,
      minTier: null,
      keys: [],
      domains: [],
      requirements: { tools: [], gpu: 'none', notes: null },
      setup: [],
      skills: [],
      mcpServers: [],
      hooks: [],
      hasBin: false,
      parameters: [],
      hasDashboard: false,
      ...declares,
    },
    source: null,
    needsSetup: false,
    hasManifest: true,
    inputs: [],
    agents: [],
    workflows: [],
    ...rest,
  };
}

/**
 * A seeded entry. Its turns give the suite its subagents when it lists none, and a gated turn's gate becomes its
 * subagent's policy. A suite that loads gets the default workflow (the SOP) when it has none.
 */
function entry(detail: SuiteDetail, extra: Partial<Omit<Entry, 'detail'>> = {}): Entry {
  const made: Entry = {
    detail,
    runs: [],
    summaries: {},
    plan: [],
    flows: {},
    changed: [],
    extraChanges: [],
    failAt: null,
    scale: 1,
    code: detail.id.slice(0, 4),
    fix: null,
    gets: 0,
    ...extra,
  };
  const turns = [...made.plan, ...Object.values(made.flows).flat()].filter((t) => t.agent !== 'orchestrator');
  if (detail.problems.length === 0 && detail.agents.length === 0) detail.agents = agentsOf(made.plan);
  const policies = detail.declares.agentPolicies ?? [];
  for (const t of turns) {
    if (!t.gate || policies.some((p) => p.agent === t.agent)) continue;
    policies.push({ agent: t.agent, gate: t.gate, tier: null, locks: t.locks, keys: [], mcp: [] });
  }
  if (policies.length > 0) detail.declares.agentPolicies = policies;
  if (detail.problems.length === 0 && !detail.workflows.some((w) => w.id === 'default')) detail.workflows.unshift(defaultWorkflow(detail));
  return made;
}

/** The subagents a list of turns uses, each once, described by its first turn. */
function agentsOf(turns: Turn[]): SuiteDetail['agents'] {
  const seen = new Map<string, string>();
  for (const t of turns) if (t.agent !== 'orchestrator' && !seen.has(t.agent)) seen.set(t.agent, t.title);
  return [...seen].map(([name, description]) => ({ name, description }));
}

/** The default workflow: the SOP (AGENTS.md) with the top-level inputs, over every subagent, titled as the orchestrator lists it. */
function defaultWorkflow(detail: Pick<SuiteDetail, 'inputs' | 'agents'>): WorkflowInfo {
  return workflow('default', 'Run the SOP', { inputs: detail.inputs, agents: detail.agents.map((a) => a.name) });
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Believable usage for a step: later steps do more. `scale` blows it up for the worst case. */
function usageFor(index: number, number: number, scale: number): Usage {
  const wobble = 1 + (((number * 7 + index * 3) % 5) - 2) * 0.06;
  return {
    inputTokens: Math.round((3200 + index * 2100) * wobble * scale),
    outputTokens: Math.round((420 + index * 260) * wobble * scale),
    costUsd: round((0.0041 + index * 0.0043) * wobble * scale, 4),
    durationMs: Math.round((11_000 + index * 13_500) * wobble * Math.min(scale, 400)),
  };
}

function total(steps: RunStep[]): Usage {
  const used = steps.map((s) => s.usage).filter((u): u is Usage => u !== null);
  const add = (pick: (u: Usage) => number | null) =>
    used.some((u) => pick(u) !== null) ? used.reduce((sum, u) => sum + (pick(u) ?? 0), 0) : null;
  return {
    inputTokens: add((u) => u.inputTokens),
    outputTokens: add((u) => u.outputTokens),
    costUsd: add((u) => u.costUsd),
    durationMs: used.reduce((sum, u) => sum + u.durationMs, 0),
  };
}

function newStep(spec: Turn): RunStep {
  return {
    id: spec.id,
    agent: spec.agent,
    title: spec.title,
    status: 'pending',
    summary: null,
    error: null,
    usage: null,
    startedAt: null,
    endedAt: null,
    waitingFor: null,
  };
}

/**
 * M6e QA, as the orchestrator does it: which run can be undone (`undoState`). The demo counts a completed run as having
 * changed files, and a stopped or failed one by its outputs (none). Returns the runs whose `canUndo` changed.
 */
function applyUndo(entry: Entry): RunInfo[] {
  for (const run of entry.runs) {
    if (run.status === 'running' || run.status === 'waiting') continue;
    run.madeChanges = run.status === 'completed' || run.status === 'undone' || run.outputs.length > 0;
  }
  return entry.runs.filter((run) => {
    const canUndo = undoState(run, entry.runs).canUndo;
    if (run.canUndo === canUndo) return false;
    run.canUndo = canUndo;
    return true;
  });
}

function runId(entry: Entry, number: number): string {
  return `${entry.code}${String(number).padStart(4, '0')}`;
}

/** A new orchestrator run of a workflow: its turns appear as the orchestrator starts them. */
function blankRun(entry: Entry, number: number, startedAt: number, inputs: RunInfo['inputs'], workflow: string | null = null): RunInfo {
  const { detail } = entry;
  return {
    id: runId(entry, number),
    suiteId: detail.id,
    kind: 'suite',
    workflow: workflow ?? 'default',
    startedBy: 'host',
    messages: [],
    messageCount: 0,
    agentsUsed: [],
    actions: [],
    turns: { used: 0, limit: workflowOf(entry, workflow ?? 'default')?.maxTurns ?? 20 },
    number,
    status: 'running',
    agentId: detail.settings.agentId ?? 'claude',
    mode: detail.settings.mode,
    inputs,
    startedAt,
    endedAt: null,
    steps: [],
    gates: [],
    requests: [],
    usage: { inputTokens: null, outputTokens: null, costUsd: null, durationMs: 0 },
    outputs: [],
    feedback: [],
    error: null,
    canResume: false,
    canUndo: false,
  };
}

/** The turns a run of this workflow takes in the demo; none for a workflow it runs like a task. */
function planOf(entry: Entry, workflow?: string | null): Turn[] {
  const id = workflow || 'default';
  return id === 'default' ? entry.plan : (entry.flows[id] ?? []);
}

function workflowOf(entry: Entry, id: string | null | undefined): WorkflowInfo | null {
  if (!id) return null;
  return entry.detail.workflows.find((w) => w.id === id) ?? null;
}

/** The demo can't tell callers apart; the dashboards demo passes `startedBy` for its frame's calls. */
function startedByOf(params: object): StartedBy {
  const by = (params as { startedBy?: StartedBy }).startedBy;
  return by ?? 'host';
}

function actionOf(spec: Turn, approvedBy: GatedAction['approvedBy'], at: number): GatedAction {
  return {
    gateId: spec.id,
    target: `agent:${spec.agent}`,
    kind: spec.gate!.kind,
    label: spec.gate!.label,
    approvedBy,
    at,
  };
}

/** One message in a run's thread, through the orchestrator. */
function say(run: RunInfo, from: string, to: string, text: string | null, stepId: string | null) {
  run.messages = [...(run.messages ?? []), { from, to, text: text ?? 'Done.', at: Date.now(), stepId }].slice(-200);
  run.messageCount = (run.messageCount ?? 0) + 1;
}

const briefs: Record<string, string> = {
  'topic-finder': 'Find a topic with search demand that we haven’t covered yet. Check topics before you pick.',
  writer: 'Write the post as posts/<slug>.md, about 800 words, in the house style.',
  editor: 'Check the draft for accuracy and tone. Approve it, or say exactly what to change.',
  publisher: 'Publish the approved draft to the blog with its title and slug.',
  outreach: 'Pitch the post to the two most relevant backlinks in Backlinks. Keep each pitch under 100 words.',
};
const replies: Record<string, string> = {
  'topic-finder': 'Picked “Cold brew ratios”: 2,400 searches a month and nothing on our blog yet.',
  writer: 'Drafted posts/cold-brew-ratios.md: 812 words with a ratio table.',
  editor: 'Approved, after one fix: the intro is two sentences now.',
  publisher: 'Published “Cold brew ratios” to the blog.',
  outreach: 'Drafted 2 pitches and set both rows in Backlinks to pitched.',
  orchestrator: 'Done: wrote notes/task.md with the result.',
};
const briefFor = (agent: string) => briefs[agent] ?? `Take the next part of the task: ${agent}.`;
const replyFor = (agent: string) => replies[agent] ?? `Finished my part as ${agent}.`;

function outputsOf(entry: Entry, run: RunInfo, first: boolean): OutputFile[] {
  const specs = planOf(entry, run.workflow);
  const declared = specs
    .filter((spec) => run.steps.some((s) => s.id === spec.id && s.status === 'done'))
    .flatMap((spec) => spec.outputs)
    .map((path): OutputFile => ({ path, change: first ? 'added' : 'modified', declared: true, exists: true }));
  const extra = entry.extraChanges.map((path): OutputFile => ({ path, change: 'modified', declared: false, exists: true }));
  return [...declared, ...extra];
}

function joinPath(folder: string, relative: string): string {
  return `${folder}\\${relative.split('/').join('\\')}`;
}

type Ending =
  | { kind: 'completed' }
  | { kind: 'gate'; at: number }
  | { kind: 'permission'; at: number }
  | { kind: 'lock'; at: number; waitingFor: string }
  | { kind: 'failed'; at: number; error: string }
  | { kind: 'stopped'; at: number };

/** A scheduled run held before its first turn until the agent's plan limit resets (M6): idle, nothing waits for the user. */
function heldRun(
  entry: Entry,
  number: number,
  startedAt: number,
  workflow: string,
  inputs: RunInfo['inputs'],
  scheduleId: string,
  held: NonNullable<RunInfo['held']>,
): RunInfo {
  const run = blankRun(entry, number, startedAt, inputs, workflow);
  return { ...run, startedBy: 'schedule', scheduleId, held, usage: total([]) };
}

/** A run from history, finished or paused where `ending` says. */
function pastRun(
  entry: Entry,
  number: number,
  startedAt: number,
  ending: Ending,
  extra: {
    inputs?: RunInfo['inputs'];
    feedback?: Feedback[];
    undone?: boolean;
    first?: boolean;
    workflow?: string;
    patch?: Partial<RunInfo>;
  } = {},
): RunInfo {
  const run = blankRun(entry, number, startedAt, extra.inputs ?? {}, extra.workflow ?? null);
  const specs = planOf(entry, extra.workflow);
  const stop = ending.kind === 'completed' ? specs.length : ending.at;
  let clock = startedAt;
  run.steps = specs.slice(0, stop + 1).map(newStep);
  for (const [index, spec] of specs.entries()) {
    const target = run.steps[index];
    if (!target) break;
    if (spec.gate && index <= stop && !(ending.kind === 'gate' && index === stop)) {
      run.gates.push({
        stepId: spec.id,
        spec: spec.gate,
        state: 'approved',
        comment: index === 2 && number % 2 === 0 ? 'Looks right.' : null,
        decidedAt: clock,
        byDashboard: false,
        estimate: null,
      });
    }
    if (index < stop) {
      const usage = usageFor(index, number, entry.scale);
      Object.assign(target, {
        status: 'done',
        summary: entry.summaries[spec.id] ?? null,
        usage,
        startedAt: clock,
        endedAt: clock + usage.durationMs,
      });
      clock += usage.durationMs;
    } else if (index === stop) {
      target.startedAt = clock;
      switch (ending.kind) {
        case 'gate':
          target.status = 'waiting';
          target.startedAt = null;
          run.gates.push({ stepId: spec.id, spec: spec.gate!, state: 'pending', comment: null, decidedAt: null, byDashboard: false, estimate: null });
          break;
        case 'permission':
          target.status = 'waiting';
          run.requests.push({
            type: 'permission',
            requestId: `${run.id}-${spec.id}-write`,
            stepId: spec.id,
            toolName: 'Write',
            kind: 'edit',
            title: `Write ${spec.outputs[0] ?? 'the result'}`,
            detail: `Create ${spec.outputs[0] ?? 'the result'} with this turn's result.`,
            paths: [joinPath(entry.detail.folder, spec.outputs[0] ?? `${spec.id}.md`)],
          });
          break;
        case 'lock':
          target.status = 'waiting';
          target.waitingFor = ending.waitingFor;
          break;
        case 'failed':
          target.status = 'failed';
          target.error = ending.error;
          target.usage = usageFor(index, number, entry.scale * 0.4);
          target.endedAt = clock + target.usage.durationMs;
          clock = target.endedAt;
          break;
        case 'stopped':
          target.status = 'stopped';
          target.endedAt = clock + 9_000;
          clock = target.endedAt;
          break;
      }
    }
  }
  run.usage = total(run.steps);
  switch (ending.kind) {
    case 'completed':
      run.status = extra.undone ? 'undone' : 'completed';
      run.endedAt = clock;
      run.outputs = outputsOf(entry, run, extra.first ?? false);
      if (extra.undone) run.outputs = run.outputs.map((file) => (file.change === 'added' ? { ...file, exists: false } : file));
      break;
    case 'gate':
    case 'permission':
      run.status = 'waiting';
      break;
    case 'lock':
      run.status = 'running';
      break;
    case 'failed':
      run.status = 'failed';
      run.endedAt = clock;
      run.error = `“${specs[ending.at]?.title ?? ''}” failed.`;
      run.canResume = true;
      break;
    case 'stopped':
      run.status = 'stopped';
      run.endedAt = clock;
      run.canResume = true;
      break;
  }
  run.feedback = extra.feedback ?? [];
  run.actions = specs.flatMap((spec) =>
    run.gates.some((g) => g.stepId === spec.id && g.state === 'approved') && run.steps.some((s) => s.id === spec.id && s.status === 'done')
      ? [actionOf(spec, 'host', run.gates.find((g) => g.stepId === spec.id)!.decidedAt ?? startedAt)]
      : [],
  );
  // The orchestrator's thread: a brief to each subagent, and its reply once its turn is done.
  const taken = run.steps.filter((s) => s.agent !== 'orchestrator');
  run.messages = taken.flatMap((s): RunMessage[] => [
    { from: 'orchestrator', to: s.agent, text: briefFor(s.agent), at: s.startedAt ?? startedAt, stepId: s.id },
    ...(s.status === 'done' ? [{ from: s.agent, to: 'orchestrator', text: s.summary ?? replyFor(s.agent), at: s.endedAt ?? startedAt, stepId: s.id }] : []),
  ]);
  run.messageCount = run.messages.length;
  run.agentsUsed = [...new Set(taken.map((s) => s.agent))];
  run.turns = { used: taken.filter((s) => s.status === 'done').length, limit: run.turns?.limit ?? 20 };
  Object.assign(run, extra.patch);
  return run;
}

interface TaskSeed {
  /** A task's title and instruction; absent for a workflow's run. */
  title?: string;
  instruction?: string;
  workflow?: string;
  agents: string[] | null;
  maxTurns: number;
  turns: Array<{ agent: string; summary: string }>;
  messages: Array<[from: string, to: string, text: string]>;
  /** More than `messages` when the thread was longer than the 200 kept. */
  messageCount?: number;
  startedBy: StartedBy;
  ending: { kind: 'completed' } | { kind: 'gate'; agent: string; spec: GateSpec } | { kind: 'failed'; error: string };
  /** Gates passed before a turn (by its index), with who approved them. */
  gates?: Array<{ turn: number; spec: GateSpec; approvedBy: NonNullable<GatedAction['approvedBy']> }>;
  /** M6d: per-tool gates of the MCP proxy waiting for you (`mcp:<server>/<tool>`, `#<n>` per call). */
  toolGates?: Array<{ id: string; spec: GateSpec }>;
  overlapped?: boolean;
  record?: RecordLink;
  feedback?: Feedback[];
}

/** A task or free-workflow run from history (M5b): subagent turns, the thread, turns used, gates and the audit. */
function taskRun(entry: Entry, number: number, startedAt: number, seed: TaskSeed): RunInfo {
  const run = blankRun(entry, number, startedAt, {});
  let clock = startedAt + 6_000;
  const steps: RunStep[] = seed.turns.map((turn, index) => {
    const usage = usageFor(index % 4, number, entry.scale);
    const done: RunStep = {
      ...newStep(agentTurn(`turn-${index + 1}-${turn.agent}`, turn.agent, `Turn for ${turn.agent}`)),
      status: 'done',
      summary: turn.summary,
      usage,
      startedAt: clock,
      endedAt: clock + usage.durationMs,
    };
    clock += usage.durationMs + 4_000;
    return done;
  });
  const gates: RunInfo['gates'] = [];
  const actions: GatedAction[] = [];
  for (const gate of seed.gates ?? []) {
    const target = steps[gate.turn];
    if (!target) continue;
    gates.push({ stepId: target.id, spec: gate.spec, state: 'approved', comment: null, decidedAt: target.startedAt, byDashboard: gate.approvedBy === 'dashboard', estimate: null });
    actions.push({ gateId: target.id, target: `agent:${target.agent}`, kind: gate.spec.kind, label: gate.spec.label, approvedBy: gate.approvedBy, at: target.startedAt ?? clock });
  }
  let status: RunStatus = 'completed';
  if (seed.ending.kind === 'gate') {
    const id = `turn-${steps.length + 1}-${seed.ending.agent}`;
    steps.push({ ...newStep(agentTurn(id, seed.ending.agent, `Turn for ${seed.ending.agent}`)), status: 'waiting' });
    gates.push({ stepId: id, spec: seed.ending.spec, state: 'pending', comment: null, decidedAt: null, byDashboard: false, estimate: null });
    status = 'waiting';
  } else if (seed.ending.kind === 'failed') {
    status = 'failed';
  }
  for (const gate of seed.toolGates ?? []) {
    gates.push({ stepId: gate.id, spec: gate.spec, state: 'pending', comment: null, decidedAt: null, byDashboard: false, estimate: null });
    status = 'waiting';
  }
  const span = Math.max(clock - startedAt, 60_000);
  const messages: RunMessage[] = seed.messages.map(([from, to, text], index) => ({
    from,
    to,
    text,
    at: Math.round(startedAt + (span * (index + 1)) / (seed.messages.length + 1)),
    stepId: steps[Math.min(steps.length - 1, Math.floor(index / 2))]?.id ?? null,
  }));
  Object.assign(run, {
    kind: seed.workflow ? 'suite' : 'task',
    workflow: seed.workflow ?? null,
    task: seed.workflow ? null : { title: seed.title ?? '', instruction: seed.instruction ?? '', agents: seed.agents, tier: null, maxTurns: seed.maxTurns },
    steps,
    gates,
    actions,
    messages: messages.slice(-200),
    messageCount: seed.messageCount ?? messages.length,
    agentsUsed: [...new Set(seed.turns.map((turn) => turn.agent))],
    turns: { used: seed.turns.length, limit: seed.maxTurns },
    startedBy: seed.startedBy,
    record: seed.record ?? null,
    overlapped: seed.overlapped ?? false,
    status,
    endedAt: status === 'waiting' ? null : clock,
    error: seed.ending.kind === 'failed' ? seed.ending.error : null,
    canResume: seed.ending.kind === 'failed',
    feedback: seed.feedback ?? [],
  } satisfies Partial<RunInfo>);
  run.usage = total(run.steps);
  return run;
}

/** A tracked action's run (M6d), started from a dashboard button: one step, no agent and no turns. */
function actionRun(entry: Entry, number: number, startedAt: number, name: string, inputs: RunInfo['inputs'], summary: string): RunInfo {
  const run = blankRun(entry, number, startedAt, inputs);
  const usage: Usage = { inputTokens: null, outputTokens: null, costUsd: null, durationMs: 14_000 };
  Object.assign(run, {
    kind: 'action',
    workflow: null,
    action: { name },
    startedBy: 'dashboard',
    turns: null,
    agentsUsed: [],
    steps: [{ ...newStep(turn('action', `Run ${name}`, { agent: name })), status: 'done', summary, usage, startedAt, endedAt: startedAt + usage.durationMs }],
    status: 'completed',
    endedAt: startedAt + usage.durationMs,
    usage,
  } satisfies Partial<RunInfo>);
  return run;
}

function workflow(id: string, title: string, extra: Partial<WorkflowInfo> = {}): WorkflowInfo {
  return { id, title, description: null, inputs: [], instructions: id === 'default' ? null : '', agents: [], maxTurns: 20, tier: null, model: null, ...extra };
}

/** Gives the pending gates of seeded runs their estimate, now that the history they're based on exists. */
function withGateEstimates(entry: Entry): Entry {
  const specs = (run: RunInfo) => planOf(entry, run.workflow);
  for (const run of entry.runs) {
    for (const gate of run.gates) {
      if (gate.state !== 'pending') continue;
      const index = specs(run).findIndex((spec) => spec.id === gate.stepId);
      if (index < 0) continue;
      const done = entry.runs.filter((r) => r.status !== 'undone' && r.steps.some((s) => s.id === gate.stepId && s.status === 'done')).length;
      const base = usageFor(index, 0, entry.scale);
      gate.estimate = {
        basis: done > 0 ? 'sameVersion' : 'none',
        runs: Math.min(3, done),
        costUsd: done > 0 ? base.costUsd : null,
        tokens: done > 0 ? (base.inputTokens ?? 0) + (base.outputTokens ?? 0) : null,
        durationMs: done > 0 ? base.durationMs : null,
      };
    }
  }
  applyUndo(entry);
  const latest = entry.runs[0];
  entry.detail.lastRunAt = latest?.startedAt ?? null;
  return entry;
}

function sampleEntry(id: string, folder: string): Entry {
  const detail = suite(id, 'Sample suite', folder.split('\\').at(-1) ?? 'sample', {
    description: 'Three subagents that write text files, with a gate before the note is published.',
    inputs: [field('topic', 'text', 'Topic', { required: true, default: 'Tea', description: 'What the three subagents write about.' })],
  });
  detail.folder = folder;
  return entry(detail, {
    plan: [
      turn('ideas', 'Find ideas', { tier: 'fast', outputs: ['out/ideas.md'] }),
      turn('draft', 'Write the draft', { tier: 'fast', outputs: ['out/draft.md'] }),
      turn('publish', 'Publish the note', {
        tier: 'fast',
        gate: { kind: 'publish', label: 'Publish the note', cost: { amount: 0.1, currency: 'USD', per: null } },
        outputs: ['out/published.md'],
      }),
    ],
    summaries: { ideas: 'Listed 5 ideas.', draft: 'Drafted 180 words.', publish: 'Pretended to publish the note.' },
  });
}

// ---- Demo: one suite of each kind ----

function demoEntries(now: number): Entry[] {
  const newsletter = entry(
    suite('nwslttr1', 'Weekly newsletter', 'weekly-newsletter', {
      description: 'Researches a topic, drafts the issue and publishes it to the mailing list.',
      inputs: [
        field('topic', 'text', 'Topic', { required: true, default: 'Tea', description: "What this week's issue is about." }),
        field('audience', 'choice', 'Audience', { required: true, default: 'Customers', options: ['Customers', 'Team', 'Investors'] }),
        field('length', 'number', 'Length in words', { default: 300 }),
        field('links', 'toggle', 'Include links', { default: true }),
      ],
    }),
    {
      plan: [
        turn('ideas', 'Find ideas', { tier: 'fast', outputs: ['out/ideas.md'] }),
        turn('draft', 'Write the draft', { outputs: ['out/draft.md'] }),
        turn('publish', 'Publish the note', {
          tier: 'fast',
          gate: { kind: 'publish', label: 'Publish the issue to 1,240 subscribers', cost: { amount: 0.1, currency: 'USD', per: null } },
          outputs: ['out/published.md'],
        }),
      ],
      summaries: {
        ideas: 'Found 8 angles on tea; picked the history of the tea clipper.',
        draft: 'Drafted 312 words with 3 links.',
        publish: 'Queued the issue for 1,240 subscribers.',
      },
      extraChanges: ['notes/sources.md'],
    },
  );
  const tea = { topic: 'Tea', audience: 'Customers', length: 300, links: true };
  newsletter.runs = [
    taskRun(newsletter, 13, now - 3 * minute, {
      title: 'Send a teaser for the tea issue to the team',
      instruction: 'Write a two-line teaser for this week’s tea issue and send it to the Team list before the issue goes out.',
      agents: ['draft', 'publish'],
      maxTurns: 20,
      turns: [{ agent: 'draft', summary: 'Wrote a two-line teaser about the tea clipper.' }],
      messages: [
        ['orchestrator', 'draft', 'Write a two-line teaser for the tea issue, for the Team list. Friendly, no links.'],
        ['draft', 'orchestrator', 'Done: “This week: how the tea clippers raced from China to London. Out Thursday.”'],
        ['orchestrator', 'publish', 'Send the teaser to the Team list.'],
      ],
      startedBy: 'dashboard',
      ending: { kind: 'gate', agent: 'publish', spec: { kind: 'send', label: 'Send the teaser to the Team list (14 people)', cost: null } },
      toolGates: [
        {
          id: 'mcp:mail/send_email#1',
          spec: { kind: 'send', label: 'mail: send_email · to: team@brewlab.example; subject: This week: the tea clippers; body: This week: how the tea clippers raced from China to London. Out Thursday.', cost: null },
        },
      ],
      overlapped: true,
    }),
    pastRun(newsletter, 12, now - 6 * minute, { kind: 'gate', at: 2 }, { inputs: tea, patch: { overlapped: true, startedBy: 'schedule', scheduleId: 'sch00011' } }),
    pastRun(newsletter, 11, now - 2 * day, { kind: 'completed' }, {
      inputs: { ...tea, topic: 'Coffee' },
      feedback: [{ verdict: 'approve', comment: 'Good tone. Keep the links short.', at: now - 2 * day + 20 * minute }],
    }),
    pastRun(newsletter, 10, now - 9 * day, { kind: 'completed' }, { inputs: { ...tea, topic: 'Matcha' } }),
    pastRun(newsletter, 9, now - 16 * day, { kind: 'completed' }, { inputs: { ...tea, topic: 'Cocoa' }, undone: true }),
    pastRun(newsletter, 8, now - 23 * day, {
      kind: 'failed',
      at: 1,
      error: 'Claude subscription stopped: the usage limit for this window was reached. Try again after it resets, or pick another agent for this suite.',
    }, { inputs: { ...tea, topic: 'Chai' } }),
  ];

  const support = entry(
    suite('support1', 'Support inbox triage', 'support-triage', {
      description: 'Sorts new support mail, drafts replies and sends them once you approve.',
      settings: {
        mode: 'manual',
        // M9: what Always allow remembered for this suite.
        allowed: [
          { id: 'rsup01', kind: 'tool', name: 'Bash', prefix: 'npm test', label: 'Commands that start with npm test', at: now - 3 * day },
          { id: 'rsup02', kind: 'action', name: 'records.delete', prefix: null, label: 'Delete rows from your collections', at: now - 50 * minute },
        ],
      },
      inputs: [
        field('inbox', 'choice', 'Inbox', { required: true, default: 'support@', options: ['support@', 'billing@'] }),
        field('since', 'text', 'Since', { default: 'yesterday', description: 'How far back to read, in plain words.' }),
      ],
    }),
    {
      plan: [
        turn('sort', 'Sort new messages', { tier: 'fast', outputs: ['triage/sorted.md'] }),
        turn('draft', 'Draft replies', { outputs: ['replies/drafts.md'] }),
        turn('send', 'Send the replies', { tier: 'fast', gate: { kind: 'send', label: 'Send 14 replies', cost: null }, outputs: ['replies/sent.md'] }),
      ],
      summaries: { sort: 'Sorted 23 messages: 14 need a reply.', draft: 'Drafted 14 replies.', send: 'Sent 14 replies.' },
    },
  );
  support.runs = [
    pastRun(support, 7, now - 2 * minute, { kind: 'permission', at: 1 }, { inputs: { inbox: 'support@', since: 'yesterday' } }),
    pastRun(support, 6, now - 1 * day, { kind: 'completed' }, { inputs: { inbox: 'support@', since: 'Monday' } }),
    pastRun(support, 5, now - 4 * day, { kind: 'completed' }, { inputs: { inbox: 'billing@', since: 'last week' } }),
  ];

  const photos = entry(
    suite('photos01', 'Product photos', 'product-photos', {
      description: 'Plans the shoot list, retouches the photos and uploads them to the shop.',
      // M9: this suite asks before nothing (Full auto), whatever the app's level.
      settings: { mode: 'auto', agentId: 'opencode', ask: 'nothing' },
      hasManifest: false,
      agents: [
        { name: 'shoot-list', description: 'Plans which photos each product needs.' },
        { name: 'retouch', description: 'Crops, levels and names the photos.' },
        { name: 'upload', description: 'Uploads the finished photos to the shop.' },
      ],
    }),
    {
      plan: [
        turn('shoot-list', 'Plan the shoot list', { outputs: ['photos/shoot-list.md'] }),
        turn('retouch', 'Retouch the photos', { outputs: ['photos/final/'] }),
        turn('upload', 'Upload to the shop', {
          gate: { kind: 'publish', label: 'Upload 24 photos to the shop', cost: { amount: 4.5, currency: 'EUR', per: 'per upload batch' } },
          outputs: ['photos/uploaded.md'],
        }),
      ],
      summaries: { 'shoot-list': 'Planned 24 photos for 8 products.', retouch: 'Retouched 24 photos.', upload: 'Uploaded 24 photos.' },
    },
  );
  photos.runs = [
    pastRun(photos, 3, now - 3 * hour, {
      kind: 'failed',
      at: 1,
      error: "Retouch couldn't open IMG_0412.HEIC: the format isn't supported. Convert it to JPEG, then resume the run.",
    }),
    pastRun(photos, 2, now - 6 * day, { kind: 'completed' }),
    pastRun(photos, 1, now - 13 * day, { kind: 'completed' }, { first: true }),
  ];

  const social = entry(
    suite('socials1', 'Social posts', 'social-posts', {
      description: 'Writes the week’s posts, picks images and boosts the best one.',
      settings: { agentId: 'codex' },
      inputs: [
        field('theme', 'text', 'Theme', { required: true, default: 'Spring launch' }),
        field('channels', 'choice', 'Channels', { required: true, default: 'Both', options: ['LinkedIn', 'Bluesky', 'Both'] }),
      ],
    }),
    {
      plan: [
        turn('write', 'Write the posts', { outputs: ['posts/linkedin.md', 'posts/bluesky.md'] }),
        turn('images', 'Pick images', { tier: 'fast', locks: ['gpu'], outputs: ['posts/images.md'] }),
        turn('boost', 'Boost the best post', {
          tier: 'fast',
          gate: { kind: 'money', label: 'Boost the LinkedIn post', cost: { amount: 5, currency: 'EUR', per: 'per post' } },
          outputs: ['posts/boosted.md'],
        }),
      ],
      summaries: {
        write: 'Wrote 2 posts: 186 and 240 characters.',
        images: 'Picked 3 images from the media folder.',
        boost: 'Boosted the LinkedIn post for 7 days.',
      },
      changed: ['images'],
      extraChanges: ['media/picked.txt'],
    },
  );
  const spring = { theme: 'Spring launch', channels: 'Both' };
  social.runs = [
    pastRun(social, 4, now - 1 * hour, { kind: 'completed' }, {
      inputs: spring,
      feedback: [
        { verdict: 'approve', comment: 'Ship these.', at: now - 40 * minute },
        { verdict: 'comment', comment: 'The LinkedIn one runs a little long. Aim for under 200 characters next time.', at: now - 35 * minute },
      ],
    }),
    pastRun(social, 3, now - 8 * day, { kind: 'completed' }, { inputs: { theme: 'Customer stories', channels: 'LinkedIn' } }),
    pastRun(social, 2, now - 15 * day, { kind: 'completed' }, { inputs: { theme: 'Hiring', channels: 'Both' } }),
    pastRun(social, 1, now - 22 * day, { kind: 'stopped', at: 1 }, { inputs: { theme: 'Hiring', channels: 'Both' } }),
  ];
  social.runs[0]!.outputs.push({ path: 'posts/draft-old.md', change: 'deleted', declared: false, exists: false });

  const reportFix: Pick<SuiteDetail, 'workflows' | 'inputs' | 'agents'> = {
    inputs: [field('quarter', 'choice', 'Quarter', { required: true, options: ['Q3 2026', 'Q4 2026'] })],
    agents: [
      { name: 'numbers', description: 'Pull the numbers' },
      { name: 'charts', description: 'Draw the charts' },
    ],
    workflows: [],
  };
  reportFix.workflows = [defaultWorkflow(reportFix)];
  const report = entry(
    suite('qreport1', 'Quarterly report', 'quarterly-report', {
      description: 'Pulls the quarter’s numbers into a report with charts.',
      hasManifest: true,
      problems: [
        { file: 'suite.yaml', line: 12, message: 'Unknown key “workflow”. Did you mean “workflows”?' },
        { file: 'agents/charts.md', line: 3, message: 'tier must be strong, standard or fast, not “quick”.' },
      ],
    }),
    {
      fix: reportFix,
      plan: [
        turn('numbers', 'Pull the numbers', { outputs: ['report/numbers.md'] }),
        turn('charts', 'Draw the charts', { tier: 'fast', outputs: ['report/charts.md'] }),
      ],
      summaries: { numbers: 'Pulled 412 rows from the finance export.', charts: 'Drew 4 charts.' },
    },
  );

  return [newsletter, seoEntry(now), support, photos, social, report].map(withGateEstimates);
}

// ---- M5b: an SEO-like suite with workflows, subagents, scripts and collections ----

const seoAgents = [
  { name: 'topic-finder', description: 'Finds topics with search demand that the blog hasn’t covered.' },
  { name: 'writer', description: 'Writes posts in the house style.' },
  { name: 'editor', description: 'Checks drafts for accuracy and tone.' },
  { name: 'publisher', description: 'Publishes approved posts to the blog.' },
  { name: 'outreach', description: 'Pitches posts to sites that might link to them.' },
];
const publishGate: GateSpec = { kind: 'publish', label: 'Publish a post to the blog', cost: null };
const sendGate: GateSpec = { kind: 'send', label: 'Send the pitch', cost: null };

function seoEntry(now: number): Entry {
  const topic = field('topic', 'text', 'Topic', { required: true, default: 'Cold brew for beginners', description: 'What the post is about.' });
  const seo = entry(
    suite('seostdo1', 'SEO studio', 'seo-studio', {
      description: 'Finds topics, writes and publishes posts, pitches them to backlinks and tracks rankings.',
      inputs: [topic],
      agents: seoAgents,
      workflows: [
        workflow('default', 'Run the SOP', {
          inputs: [topic],
          agents: ['writer', 'editor', 'publisher'],
        }),
        workflow('outreach', 'Pitch a backlink', {
          description: 'Writes a pitch for one backlink, then sends it once you approve.',
          inputs: [
            field('url', 'text', 'Page', { required: true, description: 'A row in Backlinks: the page that might link to a post.' }),
            field('post', 'choice', 'Post to pitch', { required: true, default: 'Cold brew ratios', options: ['Cold brew ratios', 'Matcha at home', 'Oolong, explained'] }),
          ],
          instructions: 'Have outreach write a pitch for {{url}} about “{{post}}”, under 120 words, then send it with the send action.\n',
          agents: ['outreach'],
          maxTurns: 6,
          tier: 'fast',
        }),
        workflow('track-rankings', 'Check rankings', {
          description: 'Checks where each keyword ranks today and saves it to Rankings.',
          inputs: [field('day', 'number', 'Day', { default: 1, description: 'The day number the check is saved under.' })],
          instructions: 'Run the rank-check action for day {{day}}, then save where each keyword ranks to Rankings.\n',
          maxTurns: 4,
          tier: 'fast',
        }),
        workflow('growth', 'Grow traffic', {
          description: 'Find a topic, write and publish a post, then pitch it to two backlinks.',
          instructions:
            'Grow the blog’s organic traffic this week.\n\n1. Have the topic finder pick one topic.\n2. Have the writer draft it and the editor approve it.\n3. Publish it.\n4. Pitch it to two backlink prospects from Backlinks.\n',
          agents: seoAgents.map((agent) => agent.name),
          maxTurns: 30,
          tier: 'standard',
        }),
      ],
      declares: {
        collections: seoCollections,
        outcomes: [
          field('replied', 'toggle', 'Got a reply', { description: 'The site answered the pitch.' }),
          field('linked', 'choice', 'Linked back', { options: ['yes', 'no', 'pending'] }),
        ],
        actions: [
          { name: 'publish', title: 'Publish to the blog', gate: { kind: 'publish', label: 'Publish to the blog', cost: null }, keys: ['SINK_TOKEN'], quick: false },
          { name: 'send', title: 'Send a pitch', gate: sendGate, keys: [], quick: false },
          { name: 'rank-check', title: 'Check rankings', gate: null, keys: [], quick: false },
        ],
        agentPolicies: [{ agent: 'publisher', gate: publishGate, tier: 'fast', locks: [], keys: [], mcp: ['blog'] }],
      },
    }),
    {
      plan: [
        turn('writer', 'Write the post', { outputs: ['posts/draft.md'] }),
        turn('editor', 'Edit the post', { tier: 'fast' }),
        turn('publisher', 'Publish the post', { tier: 'fast', gate: publishGate, outputs: ['posts/published.md'] }),
      ],
      flows: {
        outreach: [turn('outreach', 'Write and send the pitch', { tier: 'fast', gate: sendGate })],
        'track-rankings': [agentTurn('rank-check', 'orchestrator', 'Check the rankings')],
      },
      summaries: {
        writer: 'Drafted 812 words with a ratio table.',
        editor: 'Approved after one fix to the intro.',
        publisher: 'Published the post to the blog.',
        outreach: 'Wrote a 90-word pitch to the site’s editor and sent it through the outbox.',
        'rank-check': 'Checked 6 keywords: 2 moved up.',
      },
      code: 'seos',
    },
  );
  const brewing = 'https://www.teaforum.example/threads/cold-brew-ratios';
  seo.runs = [
    taskRun(seo, 9, now - 4 * minute, {
      title: 'Write a cold brew post and publish it',
      instruction: 'Write a post on cold brew for beginners. Have the editor check it, then publish it to the blog.',
      agents: ['writer', 'editor', 'publisher'],
      maxTurns: 20,
      turns: [
        { agent: 'writer', summary: 'Drafted posts/cold-brew.md: 840 words.' },
        { agent: 'editor', summary: 'Asked for a shorter intro and a ratio table.' },
        { agent: 'writer', summary: 'Shortened the intro and added the ratio table.' },
        { agent: 'editor', summary: 'Approved the draft.' },
      ],
      messages: [
        ['orchestrator', 'writer', 'Write a beginner’s post on cold brew, about 800 words. Topic notes are in topics/cold-brew.md.'],
        ['writer', 'orchestrator', 'Drafted posts/cold-brew.md, 840 words. The intro runs long; the editor may want it shorter.'],
        ['orchestrator', 'editor', 'Check posts/cold-brew.md for accuracy and tone. Keep it friendly.'],
        ['editor', 'orchestrator', 'Two fixes: cut the intro to two sentences, and add a table of coffee-to-water ratios under “Strength”.'],
        ['orchestrator', 'writer', 'The editor asks for a two-sentence intro and a ratio table. Update the draft.'],
        ['writer', 'orchestrator', 'Done. The intro is two sentences and the ratio table is under “Strength”.'],
        ['orchestrator', 'editor', 'Here’s the revision. Approve it, or say what’s left.'],
        ['editor', 'orchestrator', 'Approved. Ready to publish.'],
        ['orchestrator', 'publisher', 'Publish posts/cold-brew.md to the blog as “Cold brew for beginners”.'],
      ],
      startedBy: 'dashboard',
      ending: { kind: 'gate', agent: 'publisher', spec: { ...publishGate, label: 'Publish “Cold brew for beginners” to the blog' } },
      toolGates: [
        {
          id: 'mcp:mail/send_email#1',
          spec: { kind: 'send', label: 'mail: send_email · to: editor@brewlab.example; subject: Cold brew for beginners is ready; body: Hi Sam, the post is ready for a last look before it goes out on Tuesday.', cost: null },
        },
      ],
      overlapped: true,
    }),
    pastRun(seo, 8, now - 9 * minute, { kind: 'completed' }, {
      workflow: 'outreach',
      inputs: { url: brewing, post: 'Cold brew ratios' },
      patch: {
        startedBy: 'schedule',
        scheduleId: 'sch00002',
        record: { collection: 'backlinks', id: brewing },
        overlapped: true,
        outcome: { replied: true, linked: 'pending' },
      },
    }),
    pastRun(seo, 7, now - 1 * day, { kind: 'completed' }, { workflow: 'track-rankings', inputs: { day: 3 }, patch: { startedBy: 'dashboard' } }),
    actionRun(seo, 6, now - 2 * day, 'rank-check', { day: 2 }, 'Checked 6 keywords: 3 moved up, 1 moved down.'),
    pastRun(seo, 5, now - 3 * day, { kind: 'completed' }, {
      workflow: 'default',
      inputs: { topic: 'Matcha at home' },
      feedback: [{ verdict: 'approve', comment: 'Good post. Keep the tables.', at: now - 3 * day + 30 * minute }],
    }),
    taskRun(seo, 4, now - 5 * day, {
      title: 'Find five backlink prospects for the matcha guide',
      instruction: 'Find five sites that write about matcha and might link to our guide. Add each to Backlinks with a rating.',
      agents: ['topic-finder', 'outreach'],
      maxTurns: 20,
      turns: [
        { agent: 'topic-finder', summary: 'Listed 9 sites; 5 link out to guides.' },
        { agent: 'outreach', summary: 'Added 5 rows to Backlinks with ratings.' },
      ],
      messages: [
        ['orchestrator', 'topic-finder', 'List sites that write about matcha and link to other guides.'],
        ['topic-finder', 'orchestrator', 'Found 9 sites. 5 of them link out to guides; the others only sell tea.'],
        ['orchestrator', 'outreach', 'Add those 5 to Backlinks with a rating out of 100, status found.'],
        ['outreach', 'orchestrator', 'Added 5 rows. The best is matcha-journal.example at 71.'],
      ],
      startedBy: 'chat',
      ending: { kind: 'completed' },
    }),
    taskRun(seo, 3, now - 8 * day, {
      workflow: 'growth',
      agents: null,
      maxTurns: 30,
      turns: [
        { agent: 'topic-finder', summary: 'Picked “Oolong, explained”.' },
        { agent: 'writer', summary: 'Drafted 760 words.' },
        { agent: 'editor', summary: 'Approved after two fixes.' },
        { agent: 'publisher', summary: 'Published “Oolong, explained”.' },
        { agent: 'outreach', summary: 'Pitched 2 backlinks.' },
      ],
      messages: Array.from({ length: 10 }, (_, i): [string, string, string] =>
        i % 2 === 0
          ? ['orchestrator', seoAgents[(i / 2) % 5]!.name, briefs[seoAgents[(i / 2) % 5]!.name]!]
          : [seoAgents[((i - 1) / 2) % 5]!.name, 'orchestrator', replies[seoAgents[((i - 1) / 2) % 5]!.name]!],
      ),
      startedBy: 'host',
      gates: [{ turn: 3, spec: publishGate, approvedBy: 'host' }],
      ending: { kind: 'completed' },
    }),
    taskRun(seo, 2, now - 12 * day, {
      title: 'Rewrite every post’s meta description',
      instruction: 'Rewrite the meta description of every post under posts/ to under 155 characters.',
      agents: ['writer', 'editor'],
      maxTurns: 4,
      turns: [
        { agent: 'writer', summary: 'Rewrote 6 of 14 descriptions.' },
        { agent: 'editor', summary: 'Asked for 2 changes.' },
        { agent: 'writer', summary: 'Rewrote 4 more.' },
        { agent: 'editor', summary: 'Approved 10.' },
      ],
      messages: [
        ['orchestrator', 'writer', 'Rewrite the meta descriptions under posts/ to under 155 characters.'],
        ['writer', 'orchestrator', 'Rewrote 6 of 14 so far.'],
      ],
      startedBy: 'host',
      ending: { kind: 'failed', error: 'The task used all 4 turns before it finished. Resume it with a higher limit, or narrow the instruction.' },
    }),
    pastRun(seo, 1, now - 20 * day, { kind: 'completed' }, { workflow: 'default', inputs: { topic: 'Green tea basics' }, first: true }),
  ];
  // M6: this morning's scheduled rankings check waits for Claude Code's plan limit to reset.
  const resets = Math.ceil((now + 2 * hour) / (5 * minute)) * 5 * minute;
  seo.runs.unshift(heldRun(seo, 10, now - 25 * minute, 'track-rankings', { day: 4 }, 'sch00001', { until: resets, agentId: 'claude', reason: 'Claude subscription’s 5-hour limit is used up' }));
  return seo;
}

function demoActivity(now: number): ActivityItem[] {
  return [
    { id: 'supp0007-draft', kind: 'step', agentId: 'claude', suiteId: 'support1', label: 'Support inbox triage · draft', since: now - 90_000, runId: 'supp0007', stepId: 'draft' },
    {
      id: 'supp0007-orchestrator',
      kind: 'coordinator',
      agentId: 'claude',
      suiteId: 'support1',
      label: 'Support inbox triage · orchestrator',
      since: now - 2 * 60_000,
      runId: 'supp0007',
      stepId: 'orchestrator',
    },
    { id: 'chat-app', kind: 'chat', agentId: 'claude', suiteId: null, label: 'Chat · “Which suites ran overnight?”', since: now - 20_000, chatId: 'app' },
  ];
}

/** Text and thinking joined, as `runs.transcript` returns them. */
function joinText(events: AgentEvent[]): AgentEvent[] {
  const joined: AgentEvent[] = [];
  for (const event of events) {
    const last = joined.at(-1);
    if ((event.type === 'text' || event.type === 'thinking') && last?.type === event.type) {
      joined[joined.length - 1] = { ...last, delta: last.delta + event.delta };
    } else {
      joined.push(event);
    }
  }
  return joined;
}

/** What the demo run waiting on its permission card said so far. */
function demoTranscripts(): Array<[string, AgentEvent[]]> {
  return [
    [
      'supp0007:orchestrator',
      [
        { type: 'started', sessionId: null, model: 'sonnet' },
        { type: 'thinking', delta: 'The inbox is support@ since yesterday. Sort first, then hand the replies to the drafting agent.' },
        { type: 'tool', id: 'o-read', name: 'Read', kind: 'read', title: 'Read AGENTS.md and the inputs', status: 'done' },
        { type: 'text', delta: 'Sorted 23 messages: 14 need a reply. Asking the drafting agent for replies in the house style.' },
      ],
    ],
    [
      'supp0007:draft',
      [
        { type: 'started', sessionId: null, model: 'sonnet' },
        { type: 'tool', id: 'd-read', name: 'Read', kind: 'read', title: 'Read triage/sorted.md', status: 'done' },
        { type: 'tool', id: 'd-style', name: 'Read', kind: 'read', title: 'Read context/house-style.md', status: 'done' },
        {
          type: 'text',
          delta:
            'I have drafted 14 replies. Three are refunds over the limit, so I flagged them for a person instead of promising anything.\n\nWriting them to replies/drafts.md now.',
        },
        { type: 'tool', id: 'draft-write', name: 'Write', kind: 'edit', title: 'Write replies/drafts.md', status: 'running' },
        {
          type: 'permission',
          requestId: 'supp0007-draft-write',
          toolName: 'Write',
          kind: 'edit',
          title: 'Write replies/drafts.md',
          detail: 'Create replies/drafts.md with this turn’s result.',
          paths: ['replies/drafts.md'],
        },
      ],
    ],
  ];
}

// ---- Worst case: long names, many runs, failures, huge numbers ----

const longName =
  'Wiśniewska-Kowalczyk quarterly investor update with board-approved figures, translated into German, French and Japanese (draft for legal review)';
const longError =
  'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_011CUqA9f8e7d6c5b4a4c3d8e2f1a0b9c8d7e6f"} The model is overloaded. Try again in a few minutes, or pick another model on OpenRouter.';

function worstEntries(now: number): Entry[] {
  const titles = [
    'Collect every figure from the finance exports and reconcile them against the board pack',
    'Translate',
    'Draft the investor letter in the house style with the approved disclaimers',
    'Übersetzung ins Deutsche mit Fachbegriffen aus dem Glossar',
    'Traduction en français',
    '日本語への翻訳とレビュー',
    'Check every number against the source spreadsheet, cell by cell, and list differences',
    'Render the charts on the GPU',
    'Build the PDF',
    'Ask legal',
    'Write the summary for the board',
    'Send to 18,000 investors',
    'Archive',
    'Delete the working copies from the shared drive',
  ];
  const steps = titles.map((title, index) =>
    turn(`step-${String(index + 1).padStart(2, '0')}-${title.toLowerCase().replace(/[^a-z]+/g, '-').slice(0, 24).replace(/-$/, '')}`, title, {
      tier: index % 3 === 0 ? 'strong' : 'standard',
      outputs: [`out/${String(index + 1).padStart(2, '0')}/${title.toLowerCase().replace(/[^a-z]+/g, '-').slice(0, 60)}.md`],
      locks: index === 7 ? ['gpu'] : [],
      gate:
        index === 11
          ? {
              kind: 'send',
              label: 'Send the investor letter to 18,000 recipients in 41 countries, including the confidential appendix for institutional holders',
              cost: { amount: 12345.678, currency: 'USD', per: 'per 10,000 recipients in the EU and the UK, billed monthly by the mailing provider' },
            }
          : index === 13
            ? { kind: 'delete', label: null, cost: null }
            : index === 9
              ? { kind: 'approval', label: 'Legal sign-off', cost: { amount: 1_250_000, currency: 'JPY', per: null } }
              : null,
    }),
  );
  const big = entry(
    suite('wrst0001', longName, 'wisniewska-kowalczyk-quarterly-investor-update-with-board-approved-figures', {
      description:
        'Collects the quarter’s figures from 14 finance exports, reconciles them, drafts the investor letter, translates it into three languages, renders the charts, gets legal sign-off and sends it to every investor on the list.',
      settings: { mode: 'manual', agentId: 'opencode' },
      inputs: [
        field('quarter', 'choice', 'Quarter', { required: true, options: ['Q1 2026', 'Q2 2026', 'Q3 2026', 'Q4 2026 (preliminary, before the audit closes)'] }),
        field('company', 'text', 'Company name as it appears on the letterhead, including the legal form', {
          required: true,
          default: 'Wiśniewska-Kowalczyk & Fitzgerald-Montgomery Industrial Holdings, Logistics and Precision Engineering Group GmbH & Co. KGaA',
          description: 'Used in the greeting, the footer and the legal disclaimer of every translation. Must match the commercial register exactly.',
        }),
        field('notes', 'longText', 'Notes for the writer', {
          description: 'Anything the letter must mention. Plain words are fine; the writer turns them into the house style.',
          default: 'Mention the new plant in Gdańsk.\nDon’t mention the delayed order from Osaka until legal clears it.\n\n\nKeep it under two pages.',
        }),
        field('recipients', 'number', 'Recipients', { required: true, default: 18000 }),
        field('threshold', 'number', 'Difference threshold', { description: 'In euros. Differences above it stop the run.' }),
        field('confidential', 'toggle', 'Include the confidential appendix for institutional holders and the board observers', { default: false }),
        field('j', 'text', 'J'),
        field('tone', 'choice', 'Tone', { options: ['Formal', 'Warm', 'Benachrichtigungseinstellungen-konform'] }),
      ],
    }),
    {
      plan: steps,
      scale: 3000,
      summaries: Object.fromEntries(
        steps.map((s, index) => [
          s.id,
          index % 4 === 0
            ? `Reconciled 1,284,331 rows across 14 exports; 3 differences above the threshold in C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Finance\\Q4\\exports\\very-long-folder-name-without-any-spaces-that-keeps-going\\ledger.xlsx`
            : index % 4 === 1
              ? 'OK'
              : `Wrote ${s.outputs[0]}.`,
        ]),
      ),
      changed: [steps[2]!.id],
      extraChanges: Array.from(
        { length: 46 },
        (_, i) => `archive/2026/q4/working-copies/very-long-folder-name-without-any-spaces-that-keeps-going/file-${String(i).padStart(3, '0')}-Übersicht.xlsx`,
      ),
      failAt: { stepId: steps[2]!.id, error: longError },
      code: 'wbig',
    },
  );
  const quarter = { quarter: 'Q4 2026 (preliminary, before the audit closes)', company: 'Wiśniewska-Kowalczyk', recipients: 18000, confidential: true };
  const history: RunInfo[] = [];
  for (let number = 239; number >= 1; number--) {
    // Worst-case steps take hours each, so older runs start far enough back to have ended by now.
    const at = now - (241 - number) * 5 * day;
    const kind = number % 11 === 0 ? 'failed' : number % 7 === 0 ? 'stopped' : 'completed';
    history.push(
      kind === 'failed'
        ? pastRun(big, number, at, { kind: 'failed', at: 6, error: longError }, { inputs: quarter })
        : kind === 'stopped'
          ? pastRun(big, number, at, { kind: 'stopped', at: 4 }, { inputs: quarter })
          : pastRun(big, number, at, { kind: 'completed' }, {
              inputs: quarter,
              undone: number % 5 === 0,
              feedback:
                number === 239
                  ? Array.from({ length: 12 }, (_, i) => ({
                      verdict: (['approve', 'reject', 'comment'] as const)[i % 3]!,
                      comment:
                        i % 2 === 0
                          ? 'The German translation uses „Geschäftsjahr“ where the glossary says „Wirtschaftsjahr“; the French one drops the disclaimer on page 2. Fix both before the next run, and keep the appendix out of the retail version.'
                          : null,
                      at: at + (i + 1) * hour,
                    }))
                  : [],
            }),
    );
  }
  big.runs = [pastRun(big, 240, now - 3 * day - 7 * hour, { kind: 'gate', at: 11 }, { inputs: quarter }), ...history];
  const latest = big.runs[0]!;
  latest.steps[3]!.status = 'failed';
  latest.steps[3]!.error = longError;
  latest.steps[4]!.summary = null;
  latest.requests.push({
    type: 'question',
    requestId: 'wrst0240-q',
    stepId: steps[11]!.id,
    questions: [
      {
        question: 'Which list should the letter go to? The CRM has two lists named “Investors” for C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\CRM.',
        header: 'List',
        multiSelect: false,
        options: [
          { label: 'Investors (18,000, updated yesterday)', description: 'The list the suite used last quarter.' },
          { label: 'Investors — OLD (do not use) [archived by legal] v12', description: null },
          { label: 'J', description: null },
        ],
      },
    ],
  });
  latest.outputs = Array.from({ length: 60 }, (_, i): OutputFile => ({
    path: `out/${String(i).padStart(2, '0')}/very-long-folder-name-without-any-spaces-that-keeps-going-and-going/übersicht-${i}.md`,
    change: (['added', 'modified', 'deleted', null] as const)[i % 4]!,
    declared: i % 2 === 0,
    exists: i % 4 !== 2,
  }));
  big.runs[1]!.outputs = latest.outputs;

  const broken = entry(
    suite('wrst0002', 'Broken suite with a very long list of problems that someone copied from an old repo', 'broken', {
      description: null,
      hasManifest: true,
      problems: Array.from({ length: 30 }, (_, i): SuiteProblem => ({
        file: i % 3 === 0 ? 'suite.yaml' : `agents/very-long-agent-file-name-without-any-spaces-${i}.md`,
        line: i % 4 === 0 ? null : i * 7 + 1,
        message:
          i % 5 === 0
            ? `Unknown key “${'x'.repeat(60)}”. Unknown keys are an error so typos show up; remove it or fix its spelling.`
            : `agents.publisher-${i}.gate.cost.currency must be a three-letter code such as USD or EUR, not “dollars”.`,
      })),
    }),
    { code: 'wbrk' },
  );

  const oneLetter = entry(suite('wrst0003', 'J', 'j'), { plan: [turn('only', 'J', { tier: 'fast' })], summaries: { only: 'J' }, code: 'wone' });
  // J's dashboard History lists its runs at their worst: the latest overlapped another, so its undo reverts only its
  // records; long and unbreakable titles, a failed run, an undone one, and more runs than the panel lists.
  const jTask = (number: number, at: number, title: string, startedBy: StartedBy, overlapped = false) =>
    taskRun(oneLetter, number, at, {
      title,
      instruction: title,
      agents: null,
      maxTurns: 20,
      turns: [{ agent: 'orchestrator', summary: 'J' }],
      messages: [],
      startedBy,
      ending: { kind: 'completed' },
      overlapped,
    });
  const jAction = actionRun(oneLetter, 13, now - 9 * minute, 'publish-quarterly-investor-update-to-every-shareholder-in-41-markets', {}, 'J');
  jAction.overlapped = true;
  oneLetter.runs = [
    jTask(14, now - 6 * minute, 'Reconcile every figure from the fourteen finance exports against the board pack, then list each difference', 'dashboard', true),
    jAction,
    pastRun(oneLetter, 12, now - 3 * hour, { kind: 'failed', at: 0, error: longError }, { patch: { startedBy: 'schedule' } }),
    pastRun(oneLetter, 11, now - 1 * day, { kind: 'completed' }, { undone: true, patch: { startedBy: 'chat' } }),
    jTask(10, now - 2 * day, 'J', 'host'),
    pastRun(oneLetter, 9, now - 3 * day, { kind: 'stopped', at: 0 }),
    ...Array.from({ length: 8 }, (_, i) => pastRun(oneLetter, 8 - i, now - (4 + i) * day, { kind: 'completed' }, { patch: { startedBy: i % 2 ? 'schedule' : 'dashboard' } })),
  ];

  const japanese = entry(
    suite('wrst0004', '四半期レポートの自動作成と配信', 'shihanki', {
      description: '数値を集計し、グラフを作成して、取締役会に送信します。',
      settings: { mode: 'auto', agentId: 'antigravity', ask: 'everything', allowed: worstRules(now) },
    }),
    {
      plan: [
        turn('collect', '数値の集計'),
        turn('render', 'グラフの作成', { locks: ['gpu'] }),
        turn('send', '送信', {
          gate: {
            kind: 'send',
            label: '取締役会と全株主（18,000名）に四半期レポートを送信し、IR サイトにも掲載する',
            cost: { amount: 1_250_000, currency: 'JPY', per: 'per send to every shareholder, billed by the mailing provider' },
          },
        }),
      ],
      code: 'wjap',
    },
  );
  japanese.runs = [
    ...Array.from({ length: 5 }, (_, i) =>
      pastRun(japanese, 7 - i, now - (i + 1) * 47 * minute, { kind: 'gate', at: 2 }, { patch: { overlapped: true, startedBy: (['dashboard', 'schedule', 'chat', 'host', 'dashboard'] as const)[i] } }),
    ),
    pastRun(japanese, 2, now - 26 * hour, {
      kind: 'lock',
      at: 1,
      waitingFor:
        'the gpu lock (used by Wiśniewska-Kowalczyk quarterly investor update with board-approved figures, translated into German, French and Japanese, run 240)',
    }),
  ];

  const arabic = entry(suite('wrst0005', 'تقرير المبيعات الأسبوعي', 'arabic'), { plan: [turn('write', 'كتابة التقرير')], code: 'wara' });
  arabic.runs = [pastRun(arabic, 1, now - 400 * day, { kind: 'failed', at: 0, error: longError })];

  const filler = Array.from({ length: 19 }, (_, i) => {
    const filled = entry(
      suite(`wfil${String(i).padStart(4, '0')}`, `Client onboarding ${i + 6} for Fitzgerald-Montgomery Logistics`, `onboarding-${i}`, {
        description: i % 2 === 0 ? 'Sends the welcome pack, sets up the shared folder and books the kickoff call.' : null,
        settings: { mode: (['manual', 'acceptEdits', 'auto'] as const)[i % 3]!, agentId: (['claude', 'codex', null] as Array<AgentId | null>)[i % 3]! },
      }),
      { plan: [turn('welcome', 'Send the welcome pack', { gate: { kind: 'send', label: null, cost: null } })], code: `wf${String(i).padStart(2, '0')}` },
    );
    if (i % 4 !== 3) {
      filled.runs = [
        pastRun(filled, 1000 + i, now - i * 37 * hour, i % 4 === 1 ? { kind: 'failed', at: 0, error: longError } : { kind: 'completed' }),
      ];
    }
    return filled;
  });

  return [big, worstSeo(now), broken, oneLetter, japanese, arabic, ...filler].map(withGateEstimates);
}

function worstSeo(now: number): Entry {
  const names = [
    'competitor-backlink-gap-analyst-for-dach-and-nordic-markets',
    'w',
    'writer',
    'Übersetzer-für-Fachbegriffe',
    'editor-in-chief-with-house-style-and-legal-disclaimers',
    'publisher',
    'outreach',
    'serp-feature-and-people-also-ask-harvester',
    'rank-tracker',
    'link-reclamation-for-broken-and-moved-pages',
    'schema-markup-checker',
    'internal-linking-planner',
    '日本語ライター',
    'image-alt-text-writer',
  ];
  const agents = names.map((name, i) => ({ name, description: i % 3 === 0 ? `${name.replace(/-/g, ' ')}: works across every market, with notes kept in research/${name}/notes.md and a summary for the orchestrator after each turn.` : null }));
  const longGate: GateSpec = {
    kind: 'publish',
    label: 'Publish 41 localized posts to the blog, the newsletter archive and the partner portal, including the German, French and Japanese versions',
    cost: { amount: 12345.678, currency: 'USD', per: 'per market per month, billed by the translation and hosting providers' },
  };
  const many = Array.from({ length: 6 }, (_, i) =>
    field(`f${i}`, i % 3 === 0 ? 'text' : i % 3 === 1 ? 'number' : 'choice', i === 0 ? 'Target page URL, including the protocol and any tracking parameters the partner asked for' : `Field ${i + 1}`, {
      required: i < 2,
      options: ['DACH', 'Nordics', 'Benelux und Schweiz (deutschsprachig)'],
    }),
  );
  const flows = [
    workflow('default', 'Run the SOP', { inputs: many.slice(0, 2), agents: ['writer', 'publisher'] }),
    workflow('outreach-dach-nordics', 'Pitch every backlink prospect in the DACH and Nordic markets with a localized email and a follow-up after five working days', {
      inputs: many,
      instructions: `${'Write a localized pitch for every prospect in Backlinks, send it with the send-localized-pitches action, and follow up after five working days. '.repeat(3)}\n`,
      agents: ['outreach'],
    }),
    workflow('a', 'A', { instructions: 'Run the rank-tracker action.\n', agents: ['rank-tracker'], maxTurns: 1 }),
    workflow('everything', 'Grow organic traffic across all 41 markets', { instructions: 'Grow organic traffic in every market.\n', agents: names, maxTurns: 100, description: 'Every subagent, with the whole library.' }),
    ...Array.from({ length: 5 }, (_, i) => workflow(`flow-${i}`, `Workflow ${i + 5} for Fitzgerald-Montgomery`, { instructions: 'Write.\n', agents: ['writer'] })),
  ];
  const seo = entry(
    suite('wrst0006', 'SEO studio for Fitzgerald-Montgomery Logistics und Präzisionstechnik: backlinks, rankings and outreach in 41 markets', 'seo-worst', {
      description: 'Every SEO job at once.',
      settings: { mode: 'auto', agentId: 'codex' },
      inputs: many.slice(0, 2),
      agents,
      workflows: flows,
      declares: {
        collections: worstSeoCollections,
        outcomes: [
          field('replied', 'toggle', 'Got a reply from the editor, the partner manager or anyone else at the site within ten working days'),
          field('linked', 'choice', 'Linked', { options: ['yes', 'no', 'pending', 'linked to a competitor instead, after reading our pitch'] }),
          field('value', 'number', 'Deal value (EUR)'),
          field('contact', 'text', 'Contact'),
          field('notes', 'longText', 'Notes'),
          field('n', 'toggle', 'N'),
        ],
        actions: [
          { name: 'send-localized-pitches', title: 'Send the localized pitches', gate: { kind: 'send', label: null, cost: null }, keys: [], quick: false },
          { name: 'rank-tracker', title: 'Track rankings for all markets and devices', gate: null, keys: [], quick: false },
        ],
        agentPolicies: [{ agent: 'publisher', gate: longGate, tier: 'fast', locks: [], keys: ['SINK_TOKEN'], mcp: ['blog'] }],
      },
    }),
    {
      plan: [turn('writer', 'Write'), turn('publisher', 'Publish', { gate: longGate })],
      flows: {
        'outreach-dach-nordics': [turn('outreach', 'Write and send the pitches', { gate: { kind: 'send', label: null, cost: null } })],
        a: [turn('rank-tracker', 'Track')],
      },
      code: 'wseo',
      scale: 40,
    },
  );
  const thread = Array.from({ length: 200 }, (_, i): [string, string, string] => {
    const agent = names[i % names.length]!;
    const long = i % 7 === 0;
    const text = long
      ? `Checked ${i * 37} pages in https://www.fitzgerald-montgomery-logistics-und-praezisionstechnik.example/de-at/ratgeber/kaltgetraenke/very-long-path-without-any-spaces-that-keeps-going-and-going/${i}. Three of them link to competitors but not to us; the details are in research/${agent}/notes.md, with the anchor texts, the dates and who to contact at each site.\n\nNext: draft the pitches.`
      : i % 5 === 0
        ? 'OK'
        : `Turn ${i + 1}: done.`;
    return i % 2 === 0 ? ['orchestrator', agent, text] : [agent, 'orchestrator', text];
  });
  const history: RunInfo[] = [];
  for (let number = 59; number >= 1; number--) {
    const at = now - (61 - number) * 9 * hour;
    const which = number % 4;
    history.push(
      which === 0
        ? actionRun(seo, number, at, 'rank-tracker', { markets: 'all', devices: 'desktop,mobile,tablet' }, 'Checked 4,120 keywords in 41 markets.')
        : which === 1
          ? taskRun(seo, number, at, {
              title: number % 8 === 1 ? 'J' : `Find backlink prospects for the cold drinks guide in the ${['DACH', 'Nordic', 'Benelux'][number % 3]} market, with contact names and the best anchor text for each`,
              instruction: 'Find prospects.',
              agents: names.slice(0, 3),
              maxTurns: 20,
              turns: [{ agent: names[0]!, summary: 'Found 41.' }],
              messages: thread.slice(0, 2),
              startedBy: (['host', 'chat', 'dashboard', 'schedule'] as const)[number % 4]!,
              ending: number % 11 === 1 ? { kind: 'failed', error: longError } : { kind: 'completed' },
            })
          : pastRun(seo, number, at, { kind: 'completed' }, { workflow: which === 2 ? 'default' : 'a', patch: { startedBy: 'schedule' } }),
    );
  }
  seo.runs = [
    taskRun(seo, 61, now - 2 * hour, {
      title:
        'Audit every backlink in all 41 markets, reclaim the broken ones, pitch the best fifty prospects with localized emails, publish the localized posts, then report what changed in rankings',
      instruction: 'Do all of it.\n\nTake as many turns as you need, up to the limit.',
      agents: names,
      maxTurns: 100,
      turns: Array.from({ length: 99 }, (_, i) => ({ agent: names[i % names.length]!, summary: i % 9 === 0 ? 'OK' : `Finished turn ${i + 1}.` })),
      messages: thread,
      messageCount: 412,
      startedBy: 'schedule',
      gates: Array.from({ length: 9 }, (_, i) => ({ turn: i * 10 + 5, spec: i % 2 ? longGate : { kind: (['money', 'send', 'delete'] as const)[i % 3]!, label: null, cost: null }, approvedBy: (['host', 'chat', 'dashboard'] as const)[i % 3]! })),
      ending: { kind: 'gate', agent: 'publisher', spec: longGate },
      toolGates: [
        {
          id: 'mcp:fitzgerald-montgomery-partner-crm-production/send_partner_outreach_email_with_tracking_and_attachments#7',
          spec: {
            kind: 'send',
            label: `fitzgerald-montgomery-partner-crm-production: send_partner_outreach_email_with_tracking_and_attachments · ${Array.from({ length: 11 }, (_, i) => `${['to', 'cc', 'subject', 'body', 'locale', 'tracking_campaign_identifier', 'attachments'][i % 7]}${i > 6 ? `_${i}` : ''}: ${i === 3 ? 'Sehr geehrte Damen und Herren, wir möchten Ihnen unseren Ratgeber zu Kaltgetränken im Büro vorstellen, der seit dieser Woche online ist und sich gut als Ergänzung zu Ihrem Artikel eignet…' : i === 0 ? 'aleksandra.wisniewska-kowalczyk@fitzgerald-montgomery-logistics-und-praezisionstechnik.example' : `value ${i + 1}`}`).join('; ')}`,
            cost: null,
          },
        },
        { id: 'mcp:dataforseo/api_request', spec: { kind: 'approval', label: 'dataforseo: api_request', cost: null } },
      ],
      overlapped: true,
      record: { collection: 'backlinks', id: 'https://www.fitzgerald-montgomery-logistics-und-praezisionstechnik.example/de-at/ratgeber/kaltgetraenke/cold-brew-im-buero-ohne-maschine-so-gelingt-es-jedem-team?utm_source=partner&utm_medium=referral' },
    }),
    taskRun(seo, 60, now - 5 * hour, {
      title: 'Translate',
      instruction: 'Translate.',
      agents: null,
      maxTurns: 100,
      turns: Array.from({ length: 100 }, (_, i) => ({ agent: names[i % 3]!, summary: 'OK' })),
      messages: [],
      startedBy: 'host',
      ending: { kind: 'failed', error: 'The task used all 100 turns before it finished. Resume it with a higher limit, or narrow the instruction.' },
      overlapped: true,
    }),
    ...history,
  ];
  // M6: held with no reset time (the agent didn't give one).
  seo.runs.unshift(
    heldRun(seo, 62, now - 10 * minute, 'a', {}, 'wsch0001', {
      until: null,
      agentId: 'codex',
      reason: 'OpenAI subscription’s weekly limit is used up, and it didn’t say when it resets. The run continues once a reading shows room again',
    }),
  );
  return seo;
}

function worstActivity(now: number): ActivityItem[] {
  return Array.from({ length: 14 }, (_, i) => ({
    id: `worst-${i}`,
    kind: (['step', 'coordinator', 'chat', 'test'] as const)[i % 4]!,
    agentId: (['claude', 'codex', 'opencode', 'antigravity'] as const)[i % 4]!,
    suiteId: i % 4 === 3 ? null : 'wrst0001',
    label: `${longName} · step-${String(i + 1).padStart(2, '0')}`,
    since: now - (i + 1) * 3 * day,
  }));
}

/** M9 worst case: many rules, long labels, a command with non-Latin words, and one with no label. */
function worstRules(now: number): AllowRule[] {
  const long =
    'Commands that start with pwsh -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\Documents\\Halfdesk\\scripts\\render-every-chart-for-the-board-pack.ps1';
  return [
    { id: 'rw01', kind: 'tool', name: 'Bash', prefix: 'pwsh', label: long, at: now - 10_000 },
    { id: 'rw02', kind: 'tool', name: 'mcp__northwind_warehouse__query_reporting_warehouse_with_row_level_security_and_audit', prefix: null, label: '', at: now - 3_600_000 },
    { id: 'rw03', kind: 'action', name: 'market.submit', prefix: null, label: 'Send a suite to the Marketplace for review', at: now - 86_400_000 },
    { id: 'rw04', kind: 'tool', name: 'Bash', prefix: 'グラフ 作成', label: 'Commands that start with グラフ 作成', at: now - 9 * 86_400_000 },
    ...Array.from({ length: 12 }, (_, i): AllowRule => ({
      id: `rw1${i}`,
      kind: i % 2 ? 'action' : 'tool',
      name: i % 2 ? 'records.delete' : 'Edit',
      prefix: null,
      label: i % 2 ? `Delete rows from the collection number ${i + 1}` : 'Edit, any use',
      at: now - (10 + i) * 86_400_000,
    })),
  ];
}
