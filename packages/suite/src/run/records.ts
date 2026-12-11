import {
  AgentId,
  ConnectWait,
  Feedback,
  GatedAction,
  GateDecider,
  GateSpec,
  InputValues,
  OutcomeValues,
  PermissionMode,
  SuiteId,
  RunId,
  ShortId,
  RunKind,
  RecordLink,
  RunStatus,
  StartedBy,
  Tier,
  Usage,
} from '@halfdesk/types';
import { z } from 'zod';

/**
 * What the runner keeps on disk, in app data, outside the suite folder:
 * `<data>/runs/<suiteId>/<runId>/run.json` and one `steps/<stepId>.json` per finished step (a subagent's turn, a
 * solo run's one step, or the orchestrator's own usage).
 * Read back through these schemas, so a damaged file is reported, not trusted.
 */

/** One finished step. Written atomically by the runner when the step's turn ends. */
export const StepResult = z.object({
  version: z.literal(1),
  stepId: z.string(),
  agent: z.string(),
  ok: z.boolean(),
  /** The agent's one-line result. */
  summary: z.string().nullable(),
  error: z.string().nullable(),
  /** Declared outputs that exist after the step (none since M6d; kept for the run view). */
  outputs: z.array(z.string()),
  usage: Usage,
  agentId: AgentId,
  model: z.string().nullable(),
  /** See `stepVersion`: estimates only trust runs of the same version. */
  stepVersion: z.string(),
  startedAt: z.number(),
  endedAt: z.number(),
});
export type StepResult = z.infer<typeof StepResult>;

export const GateRecord = z.object({
  stepId: z.string(),
  spec: GateSpec,
  state: z.enum(['pending', 'approved', 'rejected']),
  comment: z.string().nullable(),
  decidedAt: z.number().nullable(),
  /** M5: set when a dashboard decided it. Missing in older records. */
  byDashboard: z.boolean().optional(),
  /** M5b: who decided it (`preapproved`: the user skipped approval for the run). Missing in older records. */
  decidedBy: z.union([GateDecider, StartedBy]).nullable().optional(),
  /** An action call's inputs, for its approval card: scrubbed of stored key values, long text cut. */
  inputs: InputValues.optional(),
});
export type GateRecord = z.infer<typeof GateRecord>;

/**
 * A task. M5: its one step, `task`, runs this prompt with the suite's context. M5b: with `agents`, an orchestrator
 * runs it with those subagents (the run's steps are their turns), within `maxTurns`.
 */
export const TaskSpec = z.object({
  title: z.string(),
  prompt: z.string(),
  tier: Tier,
  agents: z.array(z.string()).nullable().optional(),
  maxTurns: z.number().int().positive().nullable().optional(),
});
export type TaskSpec = z.infer<typeof TaskSpec>;

/** M6d: a tracked action's run: the action, by name. Its inputs are the run's. */
export const ActionSpec = z.object({ name: z.string() });
export type ActionSpec = z.infer<typeof ActionSpec>;

/** M6: a step card (a permission or question) answered with a message, kept in the run record. */
export const StepAnswer = z.object({
  requestId: z.string(),
  stepId: z.string(),
  decision: z.enum(['allow', 'deny']),
  message: z.string().nullable(),
  at: z.number(),
});
export type StepAnswer = z.infer<typeof StepAnswer>;

/** The step id of a one-step run: a solo task (a task, or a workflow with no subagents) or an action. */
export const ONE_STEP_ID = { task: 'task', action: 'action' } as const;

export const RunRecord = z.object({
  version: z.literal(1),
  id: RunId,
  suiteId: SuiteId,
  /** A workflow's run (the SOP or a saved task), an ad-hoc task, or a tracked action (M6d). */
  kind: RunKind,
  /** Set for a task run. */
  task: TaskSpec.optional(),
  /** Set for an action run. */
  action: ActionSpec.optional(),
  number: z.number().int().positive(),
  status: RunStatus,
  agentId: AgentId,
  mode: PermissionMode,
  /** M6d: the suite's "Approve all future runs" when the run started: every gate is approved as it comes. */
  autoApprove: z.boolean(),
  inputs: InputValues,
  startedAt: z.number(),
  /** When it ended, or stopped going: a stop, or the app closing (its shutdown, else its last write). Null while live. */
  endedAt: z.number().nullable(),
  /**
   * M6e QA: time between its start and its last (re)start when it wasn't going (stopped before a resume, the app closed),
   * so its time (`runElapsedMs`) counts only the time it was going or waiting for you. Absent: none.
   */
  pausedMs: z.number().nonnegative().optional(),
  /** The run's steps in order: the subagent turns the orchestrator has started so far, or a solo run's one step. */
  plan: z.array(z.object({ id: z.string(), agent: z.string() })),
  gates: z.array(GateRecord),
  feedback: z.array(Feedback),
  /** Commits in the suite's checkpoint history: before the run, the run's own changes, and its undo. */
  checkpoints: z.object({ before: z.string().nullable(), run: z.string().nullable(), undo: z.string().nullable() }),
  error: z.string().nullable(),
  /** The declared key it failed for (`needs`, or named by the script's own failure). Cleared when it goes on. */
  needsKey: z.string().optional(),
  // M5b, all optional so older records read unchanged.
  /** The workflow a suite run follows (`default` for the SOP). */
  workflow: z.string().nullable().optional(),
  /** The data row the run was started from. */
  record: RecordLink.nullable().optional(),
  startedBy: StartedBy.nullable().optional(),
  /** A chat turn that a dashboard's message started: the run counts as dashboard-started for keys. */
  fromDashboard: z.boolean().optional(),
  /** Subagent turns used and the limit: set for every orchestrator run (one with subagents). */
  turns: z.object({ used: z.number().int().nonnegative(), limit: z.number().int().positive() }).nullable().optional(),
  /** Subagents that took a turn, in first-use order. */
  agentsUsed: z.array(z.string()).optional(),
  /** Gated subagents, actions and tools that ran. */
  actions: z.array(GatedAction).optional(),
  /** Numbers of the runs that were active at the same time: such a run can't be undone. */
  overlappedWith: z.array(z.number().int().positive()).optional(),
  /**
   * The user skipped approval for this run when they started it, or (M6) when they pre-approved the schedule that
   * started it: every gate is approved as it comes.
   */
  preApproved: z
    .object({
      by: z.enum(['host', 'chat', 'schedule']),
      /** "Approve everything": the agents' permission cards and script cards are answered Allow too, not just gates. */
      all: z.boolean().optional(),
    })
    .optional(),
  // M6, all optional so older records read unchanged.
  /** The schedule that started the run. */
  scheduleId: ShortId.nullable().optional(),
  /** A scheduled run waiting for the agent's plan limit to reset. `until` is null when the agent gave no reset time. */
  held: z.object({ until: z.number().nullable(), agentId: AgentId, reason: z.string() }).nullable().optional(),
  /** M11: what the run waits for the user to connect (a key, an MCP sign-in), while it waits. */
  connect: ConnectWait.nullable().optional(),
  /** The person chose "Run without it" when the run waited for their browser: this run's browser calls are refused. */
  withoutBrowser: z.boolean().optional(),
  /** The outcome you recorded (`outcomes:` fields). A null field was cleared. */
  outcome: OutcomeValues.nullable().optional(),
  /** Step-card answers given with a message (a deny's reason): kept for the learning loop. */
  answers: z.array(StepAnswer).optional(),
});
export type RunRecord = z.infer<typeof RunRecord>;
