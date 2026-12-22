import { z } from 'zod';
import { ActionResult } from './actions';
import type { PermissionMode } from './agents';
import { InputValues, SuiteId, RecordLink, RunId, ShortId } from './suites';
import type { Contract } from './rpc';

/**
 * Schedules (M6): a suite's workflows (M6d: or actions) run on a timetable, with the window closed, from the tray. They live in app
 * data (never the suite folder, which a dashboard may write), because a schedule can carry the user's pre-approval.
 * The orchestrator works out each next fire with croner and starts the run itself, as `startedBy: schedule`.
 */

export const ScheduleId = ShortId;
export type ScheduleId = z.infer<typeof ScheduleId>;

/** A workflow on a schedule (`default` is the SOP), with fixed inputs or a data row. `kind` is optional, as in M6. */
export const WorkflowScheduleTarget = z.object({
  kind: z.literal('workflow').optional(),
  workflow: z.string().min(1).max(40),
  inputs: InputValues,
  record: RecordLink.nullable(),
});
export type WorkflowScheduleTarget = z.infer<typeof WorkflowScheduleTarget>;

/** M6d: an action on a schedule, by name, with its inputs (and the data row its templates read, if any). */
export const ActionScheduleTarget = z.object({
  kind: z.literal('action'),
  name: z.string().min(1).max(64),
  inputs: InputValues,
  record: RecordLink.nullable(),
});
export type ActionScheduleTarget = z.infer<typeof ActionScheduleTarget>;

/** What a schedule runs: a workflow or an action. */
export const ScheduleTarget = z.union([ActionScheduleTarget, WorkflowScheduleTarget]);
export type ScheduleTarget = z.infer<typeof ScheduleTarget>;

/** What a scheduled run's agents stop and ask for while nobody is there: every change or command, or each command. */
export type ScheduleAsks = 'changes' | 'commands';

/**
 * What a schedule's runs stop for until you answer, by its suite's mode: Manual asks before every change or command,
 * Accept edits before each command, Auto never. "Approve everything" answers them, and an action asks for neither.
 * Gates aren't counted: they wait by design unless Skip approval. The schedule form warns and the chat says so.
 */
export function scheduleAsks(mode: PermissionMode, target: { kind?: ScheduleTarget['kind'] }, approveAll: boolean): ScheduleAsks | null {
  if (approveAll || target.kind === 'action') return null;
  if (mode === 'manual') return 'changes';
  return mode === 'acceptEdits' ? 'commands' : null;
}

/** Who made a schedule. Only `you` (the app, or a chat turn you typed) can switch one on directly or pre-approve it. */
export const ScheduleCreator = z.enum(['you', 'dashboard', 'agent']);
export type ScheduleCreator = z.infer<typeof ScheduleCreator>;

/**
 * Something that happened to a schedule, newest last (the latest 50 are kept):
 * - `fired`: a run started (`manual`: by Run now, not by the timetable);
 * - `missed`: fires that passed while the computer slept or the app was off (`count` of them; the latest ran once);
 * - `skipped`: the schedule's previous run was still going;
 * - `failed`: the run couldn't start (setup missing, the suite doesn't load, the agent is signed out…);
 * - `held`: the run waits for the agent's plan limit to reset.
 */
export const ScheduleEventKind = z.enum(['fired', 'missed', 'skipped', 'failed', 'held']);
export type ScheduleEventKind = z.infer<typeof ScheduleEventKind>;

export const ScheduleEvent = z.object({
  at: z.number(),
  kind: ScheduleEventKind,
  runId: RunId.nullable(),
  count: z.number().int().positive().nullable(),
  reason: z.string().nullable(),
  /** A `fired` that Run now started (you, in the app or the chat). Absent for the timetable's fires. */
  manual: z.boolean().optional(),
});
export type ScheduleEvent = z.infer<typeof ScheduleEvent>;

export const Schedule = z.object({
  id: ScheduleId,
  suiteId: SuiteId,
  title: z.string(),
  target: ScheduleTarget,
  /** A 5-field cron expression. The form's presets (hourly, daily at…) are stored as cron too. */
  cron: z.string(),
  /** An IANA time zone, the system's when the schedule was made. */
  timezone: z.string(),
  /** Off: it doesn't fire. A proposal stays off until you accept it. */
  on: z.boolean(),
  /** You set "Skip approval": its runs' gates are approved as they come, recorded as pre-approved by you. */
  preApproved: z.boolean(),
  /** Its runs answer every card, not just gates ("Approve everything"). Absent: gates only. */
  approveAll: z.boolean().optional(),
  /**
   * The workflow, AGENTS.md, its subagents or actions, the safety settings or the inputs changed since you pre-approved it, so its
   * runs wait at their gates until you switch Skip approval on again.
   */
  preApprovalPaused: z.boolean(),
  createdBy: ScheduleCreator,
  /** A dashboard's or an agent's proposal, waiting for your Turn on or Decline in the app. Null once decided, or for yours. */
  proposal: z.enum(['pending', 'declined']).nullable(),
  createdAt: z.number(),
  /** Null when off, paused, or when the cron never fires again. */
  nextFireAt: z.number().nullable(),
  lastFireAt: z.number().nullable(),
  lastRunId: RunId.nullable(),
  /** Why it can't fire right now (the workflow or action is gone, setup is missing…), or null. */
  problem: z.string().nullable(),
  events: z.array(ScheduleEvent),
});
export type Schedule = z.infer<typeof Schedule>;

export const SchedulePreview = z.object({
  valid: z.boolean(),
  /** Why the cron or time zone doesn't parse. */
  error: z.string().nullable(),
  /** The next fire times, epoch ms. */
  next: z.array(z.number()),
});
export type SchedulePreview = z.infer<typeof SchedulePreview>;

/** Schedules, or the app-wide pause, that couldn't be read from disk, until you dismiss it. */
export const DamagedSchedules = z.object({
  id: z.string(),
  /** Null: whether every schedule is paused. */
  suiteId: SuiteId.nullable(),
  /** One plain sentence or two: what couldn't be read, what that means, and where the copy is. */
  message: z.string(),
  /** The copy of the damaged file, an absolute path. */
  path: z.string(),
});
export type DamagedSchedules = z.infer<typeof DamagedSchedules>;

const scheduleRef = z.object({ scheduleId: ScheduleId });
const cron = z.string().min(9).max(200);
const timezone = z.string().min(1).max(100);

export const schedulesApi = {
  /** One suite's schedules, or every suite's when `suiteId` is left out. */
  'schedules.list': { params: z.object({ suiteId: SuiteId.optional() }), result: z.array(Schedule) },
  /**
   * Makes a schedule. From the app or a chat turn you typed it's yours, and `skipApproval` pre-approves it. On by
   * default.
   */
  'schedules.create': {
    params: z.object({
      suiteId: SuiteId,
      title: z.string().min(1).max(200).optional(),
      target: ScheduleTarget,
      cron,
      timezone: timezone.optional(),
      on: z.boolean().optional(),
      skipApproval: z.boolean().optional(),
      /** With `skipApproval`: also answer the agents' permission cards and script cards in its runs. */
      approveAll: z.boolean().optional(),
    }),
    result: Schedule,
  },
  'schedules.update': {
    params: z.object({
      scheduleId: ScheduleId,
      title: z.string().min(1).max(200).optional(),
      target: ScheduleTarget.optional(),
      cron: cron.optional(),
      timezone: timezone.optional(),
      skipApproval: z.boolean().optional(),
      /** With `skipApproval`: also answer the agents' permission cards and script cards in its runs. */
      approveAll: z.boolean().optional(),
    }),
    result: Schedule,
  },
  /** Switches a schedule on or off. Switching on a proposal accepts it. */
  'schedules.setOn': { params: scheduleRef.extend({ on: z.boolean() }), result: Schedule },
  /**
   * Run now: starts the schedule's target once, as a fire does (as the schedule, with its pre-approval only while its
   * target is unchanged), logged as `fired` with `manual`. Its next fire stays. On or off; refused for a proposal and
   * while its last run is still going, waiting or held. Only you (the app, or a chat turn you typed); not in the
   * dashboard SDK. A workflow's run comes back as `{ kind: 'run' }`.
   */
  'schedules.runNow': { params: scheduleRef, result: ActionResult },
  'schedules.remove': { params: scheduleRef, result: z.object({}) },
  /** Turns on a dashboard's or an agent's proposal: the app's popup, or the chat behind a confirm card. */
  'schedules.accept': { params: scheduleRef, result: Schedule },
  'schedules.decline': { params: scheduleRef, result: Schedule },
  /** Pauses (or resumes) every schedule at once: the tray menu, the Schedules page and the chat. */
  'schedules.pauseAll': { params: z.object({ paused: z.boolean() }), result: z.object({ paused: z.boolean() }) },
  'schedules.paused': { params: z.object({}), result: z.object({ paused: z.boolean() }) },
  /** What couldn't be read from disk (a damaged entry or file), with where its copy is kept: one suite's, or every one's, and the app-wide pause. */
  'schedules.damaged': { params: z.object({ suiteId: SuiteId.optional() }), result: z.array(DamagedSchedules) },
  /** Takes one off that list. The copy stays on disk. */
  'schedules.dismissDamaged': { params: z.object({ id: z.string().min(1).max(100) }), result: z.object({}) },
  /** Checks a cron and gives its next fire times, for the form. */
  'schedules.preview': {
    params: z.object({ cron, timezone: timezone.optional(), count: z.number().int().min(1).max(10).optional() }),
    result: SchedulePreview,
  },
} satisfies Contract;
export type SchedulesApi = typeof schedulesApi;

/** A suite's schedules changed (null: every schedule was paused or resumed): read them again. */
export const SchedulesChanged = z.object({ suiteId: SuiteId.nullable() });
export type SchedulesChanged = z.infer<typeof SchedulesChanged>;
