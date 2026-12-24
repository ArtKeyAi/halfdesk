import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkInputs, defaultTurns, isAlwaysAsk, loadSuite, ONE_STEP_ID, runFlags, SOP_INSTRUCTION, type Suite, type RunRecord, type Workflow } from '@halfdesk/suite';
import {
  DEFAULT_WORKFLOW,
  effectiveAsk,
  RpcError,
  toolRule,
  type AgentId,
  type FeedbackVerdict,
  type GateKind,
  type InputValues,
  type PermissionMode,
  type RecordLink,
  type RequestAnswer,
  type RunInfo,
  type StepEstimate,
  type Tier,
} from '@halfdesk/types';
import { provideActionRunner } from '../actions';
import { appLevel, remember } from '../ask';
import { HOST_ORIGIN, type CallOrigin, type ServiceContext } from '../context';
import { createSecrets } from '../dashboards/secrets';
import { listChanges } from '../changes';
import { UndoConflictError, type Checkpoints } from '../suites/checkpoints';
import { noteAppWrite } from '../suites/edit/app-writes';
import { checkRequirements, missingRefusal, refuseMissing, requirementsFor, requirementsInput, type ConnectDeps } from '../suites/requirements';
import { shortId, type SuiteEntry } from '../suites/store';
import type { Records } from '../records';
import type { Work } from '../routing';
import { orchestratorWork, taskWork } from '../routing/work';
import { readTranscript } from './transcript';
import { saveRun } from './files';
import { connectable } from './connect';
import { bindKit } from './gates';
import { createHistory } from './history';
import { checkpointsOf, problemText, runIsActive, type Live, type RunKit } from './kit';
import { createLocks } from './locks';
import { launch } from './loop';
import { flushPendingWrites } from '../suites/edit/batch';
import { learningWaits } from './learning-wait';
import { createRunView } from './view';
import { isYours, staysText } from './yours';

export { problemText } from './kit';

/**
 * Runs (M3 "Runs", M5b "Runs", M6d): the `runs.*` methods over the run loop. A run follows a workflow (the SOP by
 * default, or a saved task), or is a task; an orchestrator runs it with its subagents, or it runs solo without any. A
 * tracked action is a run of its own (task 2). The record on disk is the truth between restarts; while a run is live, its in-memory record is, saved after each change. Runs of one
 * suite may overlap (D12); a run that overlapped another can't be undone.
 */

/** Bridge tools answer within this, then say "still waiting, call again" (agents cut calls off at 3 to 5 minutes). */
const TOOL_WAIT_MS = 120_000;

export interface RunsDeps {
  context: ServiceContext;
  entry(suiteId: string): SuiteEntry;
  suiteIds(): string[];
  records: Records;
  /** A run started, waits, ended or was undone: the suites list shows that. */
  onStateChange(): void;
  now?: () => number;
  toolWaitMs?: number;
  /** MCP sign-in and the source project, for the requirements check and the launches. */
  connect?: ConnectDeps;
}

type DecideParams = { runId: string; stepId: string; decision: 'approve' | 'reject'; comment?: string };

/** A gate decision with what the public API doesn't carry: whether a dashboard made it (M5 decision 5). */
export type DecideGate = (params: DecideParams, options: { byDashboard: boolean }) => Promise<RunInfo>;

export const APPROVE_IN_APP = "Approve this in the app's approval sheet.";
/** The gates another agent can't approve (2026-12-10): they wait for a click in Halfdesk. */
export const IN_HALFDESK_KINDS: readonly GateKind[] = ['money', 'delete'];
export const APPROVE_IN_HALFDESK = 'Spending money and deleting always wait for a click in Halfdesk.';
export const SKIP_ONLY_YOU = 'Only you can skip approval, from the app or in your own words in the chat.';
export const ALWAYS_ONLY_YOU = 'Only you can choose "Always allow this", in the app or in your own words in the chat.';

/**
 * Whether a run starts pre-approved (decision 1, after M5b): only when the user asks for it themselves, from the app's
 * own UI or a chat turn they typed. A dashboard, a chat turn a dashboard's message started, or anything else is refused.
 * "Approve everything" (`approveAll`) implies skipping approval, under the same rule, and adds `all`.
 */
export function preApprovalOf(skipApproval: boolean | undefined, origin: CallOrigin = HOST_ORIGIN, approveAll?: boolean): RunRecord['preApproved'] {
  if (!skipApproval && !approveAll) return undefined;
  const all = approveAll ? { all: true } : {};
  // M6: the scheduler passes a schedule's pre-approval, naming the schedule, only when you set it and its target is
  // unchanged. A schedule a dashboard or an agent made (`fromDashboard`) never carries one.
  if (origin.by === 'schedule' && !origin.fromDashboard && origin.scheduleId) return { by: 'schedule', ...all };
  if (!usersOwn(origin)) throw new Error(SKIP_ONLY_YOU);
  return { by: origin.by === 'chat' ? 'chat' : 'host', ...all };
}

/** The app's own UI, or a chat turn the user typed: the only callers that act on the user's own word. */
const usersOwn = (origin: CallOrigin) => (origin.by === 'host' || origin.by === 'chat') && !origin.fromDashboard;

/**
 * M6: the scheduler continuing its own schedule's run (after a usage hold), vouching that the schedule's pre-approval
 * still holds (its target unchanged). It sends no `scheduleId` when it can't vouch, and the run's skip ends.
 */
const schedulersOwn = (origin: CallOrigin, record: RunRecord) =>
  origin.by === 'schedule' && !origin.fromDashboard && !!origin.scheduleId && origin.scheduleId === record.scheduleId;

export function createRuns({ context, entry, suiteIds, records, onStateChange, now = Date.now, toolWaitMs = TOOL_WAIT_MS, connect = {} }: RunsDeps) {
  const { dataDir, registry } = context;
  const history = createHistory({ dataDir, suiteIds, now });
  const live = new Map<string, Live>();
  const undoing = new Set<string>();
  /** Shutdown has begun: no run starts or continues after `closeAll` took its list of live runs. */
  let closing = false;
  const notClosing = () => {
    if (closing) throw new Error('The app is closing.');
  };
  const view = createRunView({ context, entry, history, live });
  const { info } = view;
  const waitForLearning = learningWaits(context);

  /**
   * M6e QA: a run that starts, ends or is undone can change which other run can be undone: those are sent too. A run
   * that ends is going until its loop has wound down, so that waits.
   */
  const refreshUndo = (suiteId: string, record?: RunRecord) =>
    void Promise.resolve(record && live.get(record.id)?.done)
      .then(() => view.refreshUndo(suiteId))
      .catch((error: unknown) => console.error(`[orchestrator] Couldn't update the runs' undo:`, error));
  const changed = (record: RunRecord, stateChange = false) => {
    saveRun(dataDir, record);
    view.emitRun(record);
    if (stateChange) {
      onStateChange();
      refreshUndo(record.suiteId, record);
    }
  };
  const finish: RunKit['finish'] = (record, status, error) => {
    Object.assign(record, { status, error, endedAt: now() });
    delete record.held;
    changed(record, true);
  };
  const kit: RunKit = {
    context,
    dataDir,
    now,
    entry,
    history,
    live,
    locks: createLocks(),
    records,
    secrets: createSecrets(context, now),
    toolWaitMs,
    connect,
    emitRun: view.emitRun,
    changed,
    finish,
  };
  // M6d: `callUpstreamTool(ctx, …)` finds the runs through their context, before any run or gate has bound it.
  bindKit(kit);

  /**
   * M9: the mode and "Approve all future runs" a new run of the suite gets. Under "Nothing" (the suite's level, else the
   * app's) every run goes in Auto and approves every gate, whatever the suite's own settings say.
   */
  function runSettings(item: SuiteEntry): { mode: PermissionMode; autoApprove: boolean } {
    const fullAuto = effectiveAsk(appLevel(context), item.settings.ask) === 'nothing';
    return { mode: fullAuto ? 'auto' : item.settings.mode, autoApprove: fullAuto || item.settings.autoApprove };
  }

  /** The run's agent (M6b): where its first agent session would run now. An orchestrator keeps it for the whole run. */
  async function runAgent(work: Work): Promise<AgentId> {
    return (await context.routing.pick(work)).agentId;
  }

  /** A workflow's run as routing sees it: its orchestrator, or (with no subagents) its solo session. */
  function workflowWork(item: SuiteEntry, suite: Suite, workflow: Workflow): Work {
    const base = { suite, suiteId: item.id, agentId: item.settings.agentId, mode: runSettings(item).mode, title: workflow.title, instruction: workflow.instructions ?? SOP_INSTRUCTION, tier: workflow.tier };
    return workflow.agents.length > 0 ? orchestratorWork({ ...base, workflow }) : taskWork(base);
  }

  /** M6: a scheduled run starts on a fresh usage reading (one older than 5 minutes is read again), which its schedule logs. */
  async function freshForSchedule(agentId: AgentId, origin: CallOrigin | undefined): Promise<void> {
    if (origin?.by === 'schedule') await registry.limits.fresh(agentId).catch(() => null);
  }

  const isActive = (record: RunRecord) => runIsActive(live, record);

  /**
   * The suite, once it loads and has what it needs: setup, tools, files and dependencies. M11: a missing key or MCP
   * sign-in (M12: or the person's browser) doesn't refuse the start; the run waits for the user to connect it (`connect.ts`).
   */
  async function loadRunnable(item: SuiteEntry): Promise<Suite> {
    const loaded = await loadSuite(item.folder);
    if (!loaded.ok) throw new Error(`This suite can't run: ${problemText(loaded.problems)}`);
    const items = checkRequirements(await requirementsInput(context, item.id, loaded.suite, connect));
    refuseMissing(items.filter((requirement) => !connectable(requirement)));
    return loaded.suite;
  }

  /** A run started from a data row names a collection the suite has. */
  function checkLink(suite: Suite, link: RecordLink | undefined): RecordLink | null {
    if (!link) return null;
    if (!suite.collections.some((collection) => collection.name === link.collection)) throw new Error(`This suite has no collection "${link.collection}".`);
    return link;
  }

  type BeginFields = Pick<RunRecord, 'kind' | 'agentId' | 'inputs' | 'plan'> &
    Partial<Pick<RunRecord, 'task' | 'action' | 'workflow' | 'record' | 'turns' | 'preApproved'>>;

  /**
   * Creates the run's record and starts its loop. Runs of a suite may overlap (D12): both are marked, and neither
   * can be undone, because each run's checkpoint commit takes in whatever else changed meanwhile.
   */
  function begin(item: SuiteEntry, fields: BeginFields, origin: CallOrigin = HOST_ORIGIN): RunRecord {
    const suiteId = item.id;
    notClosing();
    if (undoing.has(suiteId)) throw new Error('A run of this suite is being undone.');
    const runs = history.runsOf(suiteId);
    const active = [...runs.values()].filter(isActive);
    const previous = history.latest(suiteId);
    const record: RunRecord = {
      version: 1,
      id: shortId((id) => runs.has(id)),
      suiteId,
      number: (previous?.number ?? 0) + 1,
      status: 'running',
      ...runSettings(item),
      startedAt: now(),
      endedAt: null,
      gates: [],
      feedback: [],
      checkpoints: { before: null, run: null, undo: null },
      error: null,
      startedBy: origin.by,
      ...(origin.fromDashboard ? { fromDashboard: true } : {}),
      ...(origin.by === 'schedule' && origin.scheduleId ? { scheduleId: origin.scheduleId } : {}),
      ...(active.length > 0 ? { overlappedWith: active.map((other) => other.number) } : {}),
      ...fields,
    };
    if (!record.preApproved) delete record.preApproved;
    for (const other of active) {
      other.overlappedWith = [...(other.overlappedWith ?? []), record.number];
      changed(other);
    }
    runs.set(record.id, record);
    saveRun(dataDir, record);
    refreshUndo(suiteId);

    launch(kit, record, async (checkpoints) => {
      // A dashboard's pending file writes become their own change first, with their own undo (M6).
      await flushPendingWrites(record.suiteId);
      // A stopped or failed run gets its one commit now, so runs never mix.
      if (previous && !previous.checkpoints.run && (previous.status === 'stopped' || previous.status === 'failed')) {
        previous.checkpoints.run = await checkpoints.checkpoint(`Run ${previous.number}`);
        saveRun(dataDir, previous);
      }
      await checkpoints.checkpoint(`Changes before run ${record.number}`);
      record.checkpoints.before = await checkpoints.head();
      changed(record);
    });
    onStateChange();
    return record;
  }

  /**
   * Runs a workflow: `default` (the SOP) when none is named (M6d). With subagents, the orchestrator runs it; without,
   * it runs solo.
   */
  async function start(
    params: { suiteId: string; inputs: InputValues; workflow?: string; record?: RecordLink; skipApproval?: boolean; approveAll?: boolean },
    origin?: CallOrigin,
  ): Promise<RunInfo> {
    const preApproved = preApprovalOf(params.skipApproval, origin, params.approveAll);
    const item = entry(params.suiteId);
    const suite = await loadRunnable(item);
    const workflowId = params.workflow ?? DEFAULT_WORKFLOW;
    const workflow = suite.workflows.find((candidate) => candidate.id === workflowId);
    if (!workflow) throw new Error(`This suite has no workflow "${workflowId}".`);
    const link = checkLink(suite, params.record);
    const checked = checkInputs(workflow.inputs, params.inputs);
    if (!checked.ok) throw new Error(checked.problems.map((problem) => problem.message).join(' '));
    await waitForLearning(item.id);
    const agentId = await runAgent(workflowWork(item, suite, workflow));
    await freshForSchedule(agentId, origin);
    const orchestrated = workflow.agents.length > 0;
    const record = begin(
      item,
      {
        kind: 'suite',
        agentId,
        inputs: checked.values,
        // A solo run's one step is planned up front; an orchestrator's turns are planned as they start.
        plan: orchestrated ? [] : [{ id: ONE_STEP_ID.task, agent: ONE_STEP_ID.task }],
        workflow: workflow.id,
        record: link,
        turns: orchestrated ? { used: 0, limit: workflow.maxTurns } : null,
        preApproved,
      },
      origin,
    );
    return info(record, suite);
  }

  /**
   * A task (D2). With `agents`, an orchestrator runs it with those subagents, on the suite's agent and mode. Without,
   * it's M5's one-off task: one agent with the suite's whole context.
   */
  async function task(
    params: {
      suiteId: string;
      title: string;
      prompt: string;
      tier?: Tier;
      agents?: string[];
      inputs?: InputValues;
      maxTurns?: number;
      record?: RecordLink;
      skipApproval?: boolean;
      approveAll?: boolean;
    },
    origin?: CallOrigin,
  ): Promise<RunInfo> {
    const preApproved = preApprovalOf(params.skipApproval, origin, params.approveAll);
    const item = entry(params.suiteId);
    const suite = await loadRunnable(item);
    const link = checkLink(suite, params.record);
    const agents = params.agents?.length ? [...new Set(params.agents)] : null;
    for (const agent of agents ?? []) {
      if (!suite.agents.some((file) => file.name === agent)) throw new Error(`There is no agents/${agent}.md.`);
    }
    await waitForLearning(item.id);
    const base = { suite, suiteId: item.id, agentId: item.settings.agentId, mode: runSettings(item).mode, title: params.title.trim(), instruction: params.prompt, tier: params.tier ?? null };
    const agentId = await runAgent(agents ? orchestratorWork({ ...base, workflow: null }) : taskWork(base));
    const maxTurns = params.maxTurns ?? defaultTurns(agents?.length ?? 0);
    const record = begin(
      item,
      {
        kind: 'task',
        agentId,
        inputs: params.inputs ?? {},
        plan: agents ? [] : [{ id: ONE_STEP_ID.task, agent: ONE_STEP_ID.task }],
        task: { title: params.title.trim(), prompt: params.prompt, tier: params.tier ?? 'standard', ...(agents ? { agents, maxTurns } : {}) },
        record: link,
        turns: agents ? { used: 0, limit: maxTurns } : null,
        preApproved,
      },
      origin,
    );
    return info(record, suite);
  }

  // M6d: a tracked action is a run of kind `action`; `callAction` (task 2) starts it here.
  provideActionRunner(context, {
    applyEdits: records.applyEdits,
    async start({ suiteId, name, inputs, record: link, skipApproval, approveAll }, origin) {
      // A pre-approved schedule (or your own "Approve everything") carries into the action's gate.
      const preApproved = preApprovalOf(skipApproval, origin, approveAll);
      const item = entry(suiteId);
      const suite = await loadRunnable(item);
      return begin(
        item,
        {
          kind: 'action',
          action: { name },
          agentId: item.settings.agentId ?? registry.defaultAgent() ?? 'claude',
          inputs,
          plan: [{ id: ONE_STEP_ID.action, agent: ONE_STEP_ID.action }],
          record: checkLink(suite, link ?? undefined),
          preApproved,
        },
        origin,
      );
    },
  });

  /**
   * "Run without it" for the browser, for this run only: its wait ends (when the browser was all it waited for) and its
   * browser calls are refused from now on, so its agent does that part another way. The next run asks again.
   */
  async function withoutBrowser({ runId }: { runId: string }): Promise<RunInfo> {
    const record = history.findRun(runId);
    const state = live.get(runId);
    if (!state) throw new Error(`Run ${record.number} isn't going.`);
    if (!record.withoutBrowser) {
      record.withoutBrowser = true;
      changed(record);
    }
    state.recheck?.();
    return info(record);
  }

  /** The person did what the agent asked in their browser and pressed Done: the agent's `browser_ask_person` returns. */
  async function browserDone({ runId }: { runId: string }): Promise<RunInfo> {
    const record = history.findRun(runId);
    const state = live.get(runId);
    if (!state?.browserDone) throw new Error(`Run ${record.number} isn't waiting for you in your browser.`);
    state.browserDone();
    return info(record);
  }

  async function stop({ runId }: { runId: string }): Promise<RunInfo> {
    const record = history.findRun(runId);
    const state = live.get(runId);
    if (state) {
      state.abort.abort();
      await state.done;
      // Held just as it was stopped: Stop wins.
      if (record.held) finish(record, 'stopped', null);
    } else if (record.status === 'running' || record.status === 'waiting') {
      finish(record, 'stopped', null);
    } else {
      throw new Error(`Run ${record.number} isn't running.`);
    }
    return info(record);
  }

  /**
   * Resumes a stopped or failed run (the latest). M6: the scheduler also continues a run the usage guard held, keeping
   * its pre-approval when it vouches for its own schedule (`schedulersOwn`); nothing else continues a held run.
   */
  async function resume({ runId }: { runId: string }, origin: CallOrigin = HOST_ORIGIN): Promise<RunInfo> {
    const record = history.findRun(runId);
    notClosing();
    const held = !!record.held && record.status === 'running' && !live.has(runId);
    if (held) {
      if (origin.by !== 'schedule') throw new Error(`Run ${record.number} is held until the plan limit resets; it continues on its own.`);
    } else {
      const { canResume } = runFlags(record, history.latest(record.suiteId)?.id === record.id, live.has(runId));
      if (!canResume) throw new Error(`Run ${record.number} can't be resumed.`);
    }
    // Nothing continues while something it needs is missing, except what the user can connect now: the run waits for
    // that (M11). A held run that can't go on ends here, rather than waiting.
    const checked = await requirementsFor(context, entry(record.suiteId), connect);
    const refusal = checked ? missingRefusal(checked.items.filter((requirement) => !connectable(requirement))) : null;
    if (refusal) {
      if (held) finish(record, 'failed', refusal);
      throw new RpcError('requirements_missing', refusal);
    }
    // A skip of approval was the user's, for the run they started: resumed by anything else, its gates wait again.
    if (record.preApproved && !usersOwn(origin) && !schedulersOwn(origin, record)) delete record.preApproved;
    // A gate that was rejected asks again. The orchestrator's own approvals stay, so asking again gets the same answer.
    const gates = record.gates.filter((gate) => gate.state !== 'rejected' || gate.stepId.startsWith('approval-'));
    // M6e QA: the time it stood stopped isn't part of its time.
    const paused = record.endedAt === null ? 0 : Math.max(0, now() - record.endedAt);
    Object.assign(record, { status: 'running', error: null, endedAt: null, gates, pausedMs: (record.pausedMs ?? 0) + paused });
    delete record.held;
    delete record.needsKey;
    changed(record, true);
    launch(kit, record);
    return info(record);
  }

  /**
   * Decides a gate. A suite's own dashboard may decide any of its gates, money, publish, send and delete included
   * (the user's decision of 2026-11-30, replacing M5b D11 for dashboards), recorded as the dashboard's. A chat turn a
   * dashboard's message started still can't decide those kinds (D11): that's an agent, not the dashboard's code.
   */
  async function decide(params: DecideParams, origin: CallOrigin = HOST_ORIGIN): Promise<RunInfo> {
    const record = history.findRun(params.runId);
    const gate = record.gates.find((item) => item.stepId === params.stepId);
    if (!gate || gate.state !== 'pending') throw new Error("That step isn't waiting for approval.");
    if (isAlwaysAsk(gate.spec.kind) && origin.fromDashboard && origin.by !== 'dashboard') throw new Error(APPROVE_IN_APP);
    // Another agent approves everyday gates; spending money and deleting always wait for a click in Halfdesk (2026-12-10).
    if (origin.by === 'agent' && params.decision === 'approve' && IN_HALFDESK_KINDS.includes(gate.spec.kind)) throw new Error(APPROVE_IN_HALFDESK);
    const decision = params.decision === 'approve' ? 'approved' : 'rejected';
    Object.assign(gate, { state: decision, comment: params.comment?.trim() || null, decidedAt: now(), byDashboard: origin.by === 'dashboard', decidedBy: origin.by });
    const reason = `Rejected at "${gate.spec.label ?? params.stepId}"${gate.comment ? `: ${gate.comment.replace(/[.!?]+$/, '')}` : ''}.`;

    const state = live.get(record.id);
    const waiter = state?.gates.get(params.stepId);
    if (waiter) {
      // The orchestrator (or the action's own call) hears the decision and goes on.
      changed(record);
      waiter.decide(decision);
    } else if (record.status === 'waiting' && !state) {
      // Nothing is live after a restart: approving starts the loop again; rejecting stops the run.
      if (decision === 'approved') {
        record.status = 'running';
        changed(record, true);
        launch(kit, record);
      } else {
        finish(record, 'stopped', reason);
      }
    } else {
      changed(record);
    }
    return info(record);
  }

  /**
   * Answers a step's card. M9: "Always allow this" with Allow also remembers the tool (and a command's first words) for
   * the suite, so its later prompts are allowed at once (`allowedRule`); a chained command, or one with no command
   * shown, is never remembered. Only the user chooses it.
   */
  async function answer({ runId, requestId, answer: reply }: { runId: string; requestId: string; answer: RequestAnswer }, origin: CallOrigin = HOST_ORIGIN) {
    const record = history.findRun(runId);
    const state = live.get(runId);
    const open = state?.requests.find(({ request }) => request.requestId === requestId);
    if (!state || !open) throw new Error('That request is no longer open.');
    const asked = open.request;
    const always = reply.type === 'permission' && reply.decision === 'allow' && reply.always === true && asked.type === 'permission';
    if (always && !usersOwn(origin)) throw new Error(ALWAYS_ONLY_YOU);
    await open.answer(reply);
    if (always) {
      const command = asked.kind === 'execute' ? (asked.detail?.trim() ?? '') : null;
      const rule = command === '' ? null : toolRule(asked.toolName, command, asked.callKind ?? asked.kind);
      if (rule) await remember(context, record.suiteId, rule);
    }
    state.requests = state.requests.filter((entry) => entry !== open);
    // M6: a reason given on a step's card is kept, so the learning loop can turn it into a rule.
    if (reply.type === 'permission' && reply.message?.trim()) {
      const kept = { requestId, stepId: open.request.stepId, decision: reply.decision, message: reply.message.trim(), at: now() };
      record.answers = [...(record.answers ?? []), kept];
      changed(record);
    } else {
      view.emitRun(record);
    }
    return {};
  }

  async function feedback({ runId, verdict, comment }: { runId: string; verdict: FeedbackVerdict; comment: string | null }, origin: CallOrigin = HOST_ORIGIN) {
    const record = history.findRun(runId);
    // M6: where it was given (the learning loop counts every source; a schedule never gives feedback).
    const by = origin.by === 'dashboard' || origin.fromDashboard ? 'dashboard' : origin.by === 'chat' ? 'chat' : 'host';
    record.feedback = [...record.feedback, { verdict, comment: comment?.trim() || null, at: now(), by }];
    changed(record);
    return info(record);
  }

  /**
   * Undoes the suite's run that can be undone (`undoState`, M6e QA): the newest that changed files or records and still
   * stands, while nothing is going. Its commit is reverted. A run that overlapped another keeps its file changes (they
   * can't be told apart) and loses only its record changes; the returned run's `error` says so. `runId` is the run the
   * user confirmed: anything else is refused, with the reason. What the user changed themself while it ran, rows and
   * files, stays as they left it, and the returned run's `error` says what.
   */
  async function undo({ suiteId, runId }: { suiteId: string; runId?: string }): Promise<RunInfo> {
    const item = entry(suiteId);
    if (undoing.has(suiteId)) throw new Error('A run of this suite is already being undone.');
    // Held from here, so no run starts between the check and the undo.
    undoing.add(suiteId);
    try {
      const runs = [...history.runsOf(suiteId).values()].sort((a, b) => b.number - a.number);
      if (runs.length === 0) throw new Error('This suite has no runs to undo.');
      const states = await view.undoStates(suiteId, { notes: true });
      // Unnamed: the run that can be undone, else the newest that ended, for the reason none can.
      const ended = runs.find((run) => !isActive(run) && run.status !== 'undone');
      const record = runId ? runs.find((run) => run.id === runId) : (runs.find((run) => states.get(run.id)?.canUndo) ?? ended ?? runs[0]);
      if (!record) throw new Error('That run is no longer in the app.');
      const state = states.get(record.id);
      if (!state?.canUndo) {
        if (isActive(record)) throw new Error(`Run ${record.number} is still going. Stop it first.`);
        if (record.status === 'undone') throw new Error(runId ? `Run ${record.number} is already undone.` : 'No run of this suite has changes left to undo.');
        throw new Error(state?.note ?? `Run ${record.number} can't be undone.`);
      }
      const checkpoints = checkpointsOf(dataDir, item);
      await checkpoints.ensureRepo();
      await flushPendingWrites(suiteId);
      await records.hold(suiteId, () => revert(item, record, checkpoints, record.id === runs[0]?.id));
      record.status = 'undone';
      changed(record, true);
      // The run's record logs went, so every collection is read again.
      await records.changedAll(suiteId);
      return await info(record);
    } finally {
      undoing.delete(suiteId);
    }
  }

  /** The undo itself: the run's commit reverted, its record logs with it, and `error` set to what stays, if anything. */
  async function revert(item: SuiteEntry, record: RunRecord, checkpoints: Checkpoints, latest: boolean): Promise<void> {
    const suiteId = item.id;
    const { logs, yours } = await records.undoPlan(suiteId, record, record.startedAt, record.endedAt ?? now());
    const files = listChanges(dataDir, suiteId)
      .filter((change) => !change.undone && change.at >= record.startedAt && change.at <= (record.endedAt ?? now()) && change.by !== 'learned')
      .flatMap((change) => change.files.map((file) => file.path));
    const stays = staysText(yours, [...new Set(files)]);
    if (record.overlappedWith?.length) {
      // Its file changes can't be told apart from the other runs', so they stay; its own record logs are its alone (D7, D12).
      const paths = [...logs.keys()];
      noteAppWrite(suiteId, paths);
      for (const [path, text] of logs) {
        const file = join(item.folder, ...path.split('/'));
        if (text === null) rmSync(file, { force: true });
        else writeFileSync(file, text, 'utf8');
      }
      record.checkpoints.undo = paths.length > 0 ? await checkpoints.commitPaths(paths, `Undo the records of run ${record.number}`) : null;
      const others = record.overlappedWith.map((number) => `run ${number}`).join(', ');
      record.error = [`Run ${record.number} ran alongside ${others}, so its file changes can't be told apart and stay as they are. Its record changes were undone.`, stays].filter(Boolean).join(' ');
      return;
    }
    // The latest run's changes become its commit now; an earlier one's did when the next run began.
    if (!record.checkpoints.run && record.status !== 'completed' && latest) {
      record.checkpoints.run = await checkpoints.checkpoint(`Run ${record.number}`);
    }
    if (record.checkpoints.run) {
      // The app's own write (M6): the chat's after-turn sweep leaves the files the revert puts back alone.
      const reverted = await checkpoints.changedFiles(`${record.checkpoints.run}~1`, record.checkpoints.run).catch(() => []);
      noteAppWrite(
        suiteId,
        reverted.map((file) => file.path),
      );
      const rewrite = new Map([...logs].flatMap(([path, text]) => (text === null ? [] : [[path, text] as const])));
      try {
        record.checkpoints.undo = await checkpoints.undo(record.checkpoints.run, `Undo run ${record.number}`, { keep: isYours, rewrite });
      } catch (error) {
        if (!(error instanceof UndoConflictError)) throw error;
        saveRun(dataDir, record);
        throw new Error(`Can't undo run ${record.number}: ${error.files.join(', ') || 'some files'} changed since, in ways that clash with the run's changes.`);
      }
    }
    if (stays) record.error = stays;
  }

  async function list({ suiteId }: { suiteId: string }): Promise<RunInfo[]> {
    const suite = await view.suiteOf(suiteId);
    const undo = await view.undoStates(suiteId);
    const runs = [...history.runsOf(suiteId).values()].sort((a, b) => b.number - a.number);
    return Promise.all(runs.map((record) => info(record, suite, undo)));
  }

  /**
   * The expected cost of a workflow's next run (M6d): the average of its last five completed runs, as one entry named
   * after the workflow (`basis: 'none'` before its first). Unnamed, the SOP's; none when the suite has no SOP.
   */
  async function estimate({ suiteId, workflow }: { suiteId: string; workflow?: string }): Promise<StepEstimate[]> {
    const loaded = await loadSuite(entry(suiteId).folder);
    if (!loaded.ok) throw new Error(`This suite can't run: ${problemText(loaded.problems)}`);
    const id = workflow ?? DEFAULT_WORKFLOW;
    if (!loaded.suite.workflows.some((candidate) => candidate.id === id)) {
      if (!workflow) return [];
      throw new Error(`This suite has no workflow "${workflow}".`);
    }
    return [{ stepId: id, estimate: view.estimateFor(suiteId, { workflow: id }), price: null }];
  }

  return {
    latest: history.latest,
    /** For the dashboard service, through `service.ts`: `byDashboard` is a dashboard origin. */
    decide: ((params, { byDashboard }) => decide(params, byDashboard ? { by: 'dashboard' } : HOST_ORIGIN)) satisfies DecideGate,
    isActive: (suiteId: string) => [...history.runsOf(suiteId).values()].some(isActive),
    /** M6: true while any run of the suite waits for you (a gate, or a step's card), not only the latest. */
    waiting: (suiteId: string) =>
      [...history.runsOf(suiteId).values()].some((record) => record.status === 'waiting' || (live.get(record.id)?.requests.length ?? 0) > 0),
    /** A suite's key links changed: its runs that failed for a key are sent again, so each says whether it's set up now. */
    keysChanged(suiteId: string): void {
      for (const record of history.runsOf(suiteId).values()) if (record.needsKey && record.status === 'failed') view.emitRun(record);
    },
    /** M6: keeps the outcome you recorded on the run (the outcomes service checks the fields first). Null clears a field. */
    async setOutcome(runId: string, values: Record<string, string | number | boolean | null>): Promise<RunInfo> {
      const record = history.findRun(runId);
      const merged = { ...(record.outcome ?? {}) };
      for (const [field, value] of Object.entries(values)) {
        if (value === null) delete merged[field];
        else merged[field] = value;
      }
      record.outcome = Object.keys(merged).length > 0 ? merged : null;
      changed(record);
      return info(record);
    },
    handlers: {
      'runs.start': start,
      'runs.stop': stop,
      'runs.resume': resume,
      'runs.withoutBrowser': withoutBrowser,
      'runs.browserDone': browserDone,
      'runs.list': list,
      'runs.get': ({ runId }: { runId: string }) => info(history.findRun(runId)),
      'runs.answer': answer,
      'runs.decide': (params: DecideParams, origin?: CallOrigin) => decide(params, origin),
      'runs.feedback': feedback,
      'runs.undo': undo,
      'runs.estimate': estimate,
      'runs.task': task,
      'runs.transcript': ({ runId, stepId }: { runId: string; stepId: string }) => {
        const record = history.findRun(runId);
        return readTranscript(dataDir, record.suiteId, record.id, stepId);
      },
    },
    /**
     * Ends every agent the runs started, for shutdown. Records keep their status, for startup to label; M6e QA: each
     * one still going or waiting notes when it stopped going, so the time the app is closed never counts.
     */
    async closeAll(): Promise<void> {
      closing = true;
      const states = [...live.values()];
      for (const state of states) {
        state.closing = true;
        state.abort.abort();
      }
      await Promise.all(states.map((state) => state.done));
      const at = now();
      for (const record of history.loaded()) {
        if (record.status !== 'running' && record.status !== 'waiting') continue;
        record.endedAt = at;
        saveRun(dataDir, record);
      }
      await view.settled();
    },
  };
}

export type Runs = ReturnType<typeof createRuns>;
