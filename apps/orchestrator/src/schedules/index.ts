import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CATCH_UP_MS, dueFires, fireAction, LATE_MS, MISSED_CAP, skipReason } from '@halfdesk/suite';
import { RpcError, Schedule, type ActionResult, type RunInfo, type ScheduleEvent } from '@halfdesk/types';
import { callAction } from '../actions';
import { HOST_ORIGIN, type CallOrigin, type ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { readRuns } from '../runs/files';
import { SKIP_ONLY_YOU } from '../runs';
import { readingText, timeText } from '../usage/text';
import { addSchedule, checkCron, checkTarget, loadTargetSuite, targetHash } from './create';
import { cronOf, cronProblem, previewFires, systemZone } from './cron';
import {
  damagedCopies,
  findSchedule,
  markSeen,
  readPaused,
  readSchedules,
  scheduleSuites,
  updateSchedule,
  updateSchedules,
  withEvent,
  writePaused,
  type DamagedCopy,
  type StoredSchedule,
} from './store';

/**
 * Schedules (M6): workflows on a timetable, kept in app data and fired by the orchestrator as `startedBy: schedule`.
 *
 * - **One timer** for the soonest fire, at most 60 s ahead, checked again on start, on wake (`system.resumed`) and on
 *   any change. It compares wall-clock times, so sleep and clock changes are handled.
 * - **Missed** (decision 3): a fire more than 2 minutes late runs once, 60 s after start or wake (the latest one); the
 *   older ones are logged as `missed`, with a count.
 * - **No pile-up:** while the schedule's last run is still going, waiting or held, its fire is skipped.
 * - **Run now** starts the target once as a fire does, logged as `fired` with `manual`; the timetable doesn't move.
 * - **Who may do what:** you (the app, or a chat turn you typed) make, change, switch on, accept and pre-approve. A
 *   dashboard (or a chat turn a dashboard started) proposes, pauses any, and removes only a dashboard's proposals. An
 *   agent in a run proposes through `schedule_propose`.
 * - **Pre-approval is pinned** to the target's hash: a change pauses it until you switch it on again. "Approve
 *   everything" (`approveAll`) rides on it: its runs answer the agents' permission and script cards too.
 * - **Held runs** (the usage guard, `runs/hold.ts`) are continued here at their reset, or every 15 minutes when none
 *   is known, across a restart too.
 */
export type ScheduleMethods =
  | 'schedules.list'
  | 'schedules.create'
  | 'schedules.update'
  | 'schedules.setOn'
  | 'schedules.runNow'
  | 'schedules.remove'
  | 'schedules.accept'
  | 'schedules.decline'
  | 'schedules.pauseAll'
  | 'schedules.paused'
  | 'schedules.damaged'
  | 'schedules.dismissDamaged'
  | 'schedules.preview'
  | 'system.resumed';

/** The delays, as an object so tests can shorten them. */
export const scheduleTimings = {
  /** A fire later than this is missed. */
  lateMs: LATE_MS,
  /** The latest missed fire runs this long after start or wake. */
  catchUpMs: CATCH_UP_MS,
  /** The timer never sleeps longer than this, so a wall-clock jump is noticed within a minute. */
  maxWaitMs: 60_000,
  /** A held run with no known reset is tried again this often. */
  heldRecheckMs: 15 * 60_000,
  /** A held run still closing its loop when its time comes is tried again this soon. */
  heldRetryMs: 1_000,
};

export const ONLY_YOU_SCHEDULE = 'Only you can do that, in the app or in your own words in the chat.';

/** The app's own UI, or a chat turn the user typed. */
const yours = (origin: CallOrigin) => (origin.by === 'host' || origin.by === 'chat') && !origin.fromDashboard;
const byDashboard = (origin: CallOrigin) => origin.by === 'dashboard' || origin.fromDashboard === true;

const shownFields = Schedule.omit({ nextFireAt: true });

/** What a damaged file means, in plain words, and where its copy is. */
function damagedText({ suiteId, lost, path }: DamagedCopy, suite: string | null): string {
  const kept = `A copy of the damaged file is at ${path}.`;
  if (suiteId === null) return `Halfdesk couldn't read whether your schedules were paused, so they're all paused now. Resume them when you're ready. ${kept}`;
  const of = suite ?? 'a suite';
  if (lost === null) return `The schedules of ${of} couldn't be read, so none of them run. Make them again. ${kept}`;
  if (lost.length > 1) return `${lost.length} schedules of ${of} couldn't be read, so they don't run. Make them again. ${kept}`;
  return `${lost[0] ? `The schedule “${lost[0]}” of ${of}` : `A schedule of ${of}`} couldn't be read, so it doesn't run. Make it again. ${kept}`;
}

interface HeldRun {
  suiteId: string;
  scheduleId: string | null;
  at: number;
}

export function createScheduleService(context: ServiceContext, now: () => number = Date.now): HandlerGroup<ScheduleMethods> & { closeAll(): Promise<void> } {
  const { dataDir } = context;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  /** Late schedules waiting for their one catch-up fire, by id. */
  const catchUps = new Map<string, number>();
  const firing = new Set<string>();
  const held = new Map<string, HeldRun>();
  /** Holds already logged on their schedule, as `runId:until`. */
  const loggedHolds = new Set<string>();
  /** The suites in the app; a removed suite's schedules are left alone. */
  let known: Set<string> | null = null;

  const changed = (suiteId: string | null) => context.emit({ name: 'schedules.changed', payload: { suiteId } });

  async function suites(): Promise<Set<string>> {
    known ??= new Set((await context.call('suites.list', {})).map((item) => item.id));
    return known;
  }

  /** Fires are counted from the later of the last fire and when it was armed. */
  const base = (schedule: StoredSchedule) => Math.max(schedule.lastFireAt ?? 0, schedule.armedAt);
  const live = (schedule: StoredSchedule) => schedule.on && schedule.proposal === null;

  function nextFire(schedule: StoredSchedule, paused: boolean): number | null {
    if (!live(schedule) || paused) return null;
    const catchUp = catchUps.get(schedule.id);
    if (catchUp !== undefined) return catchUp;
    try {
      return cronOf(schedule.cron, schedule.timezone).next(base(schedule));
    } catch {
      return null;
    }
  }

  /** As the API shows it: the store-only fields dropped, the next fire worked out. */
  function toSchedule(schedule: StoredSchedule, paused = readPaused(dataDir)): Schedule {
    return { ...shownFields.parse(schedule), nextFireAt: nextFire(schedule, paused) };
  }

  function stored(suiteIds: Iterable<string>): StoredSchedule[] {
    return [...suiteIds].flatMap((suiteId) => readSchedules(dataDir, suiteId));
  }

  /** The damaged files' copies not dismissed yet. Every file is read first, so one damaged just now is among them. */
  async function damaged(suiteId?: string): Promise<DamagedCopy[]> {
    const ids = suiteId ? [suiteId] : [...(await suites())];
    readPaused(dataDir);
    stored(ids);
    return damagedCopies(dataDir, ids);
  }

  // ---- The timer ----------------------------------------------------------------------------------

  function plan(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    if (closed) return;
    if (!known) {
      void suites().then(plan, () => {});
      return;
    }
    const paused = readPaused(dataDir);
    let at = Infinity;
    for (const schedule of stored(scheduleSuites(dataDir).filter((id) => known?.has(id)))) {
      const next = nextFire(schedule, paused);
      if (next !== null && !firing.has(schedule.id)) at = Math.min(at, next);
    }
    for (const run of held.values()) at = Math.min(at, run.at);
    if (at === Infinity) return;
    timer = setTimeout(() => void check(), Math.min(Math.max(0, at - now()), scheduleTimings.maxWaitMs));
    timer.unref?.();
  }

  /** Fires what's due, starts catch-ups for what's late, continues held runs whose time came, then arms the timer. */
  async function check(): Promise<void> {
    if (closed) return;
    try {
      const ids = await suites();
      const at = now();
      if (!readPaused(dataDir)) {
        for (const schedule of stored(scheduleSuites(dataDir).filter((id) => ids.has(id)))) {
          if (!live(schedule) || firing.has(schedule.id)) continue;
          let times;
          try {
            times = cronOf(schedule.cron, schedule.timezone);
          } catch {
            continue;
          }
          const due = dueFires(times.next, base(schedule), at, MISSED_CAP, times.last);
          if (due.count === 0 || due.latest === null) {
            catchUps.delete(schedule.id);
            continue;
          }
          const catchUp = catchUps.get(schedule.id);
          if (catchUp !== undefined) {
            if (at >= catchUp) {
              catchUps.delete(schedule.id);
              void fire(schedule, due.latest, due.count - 1);
            }
            continue;
          }
          const action = fireAction(due, at, scheduleTimings.lateMs);
          if (action === 'fire') void fire(schedule, due.latest, due.count - 1);
          else if (action === 'late') catchUps.set(schedule.id, at + scheduleTimings.catchUpMs);
        }
      }
      for (const [runId, run] of held) {
        if (at < run.at) continue;
        held.delete(runId);
        void continueHeld(runId, run);
      }
    } catch (error) {
      if (!closed) console.error("[orchestrator] Couldn't check the schedules:", error);
    }
    plan();
  }

  // ---- Firing -------------------------------------------------------------------------------------

  /** Whether the schedule's pre-approval still holds: yours, on, and its target unchanged. A change pauses it. */
  async function vouch(schedule: StoredSchedule): Promise<boolean> {
    if (schedule.createdBy !== 'you' || !schedule.preApproved || schedule.preApprovalPaused) return false;
    let hash: string | null = null;
    try {
      hash = await targetHash(await loadTargetSuite(context, schedule.suiteId), schedule.target);
    } catch {
      // A suite that doesn't load can't be vouched for; the run's start says why.
      return false;
    }
    if (hash !== null && hash === schedule.approvedHash) return true;
    updateSchedule(dataDir, schedule, (item) => ({ ...item, preApprovalPaused: true }));
    changed(schedule.suiteId);
    return false;
  }

  const event = (kind: ScheduleEvent['kind'], fields: Partial<ScheduleEvent> = {}): ScheduleEvent => ({ at: now(), kind, runId: null, count: null, reason: null, ...fields });

  /** The schedule's last run while it's still going, waiting for you or held, with why a fire skips (no pile-up). */
  async function stillGoing(schedule: StoredSchedule): Promise<{ run: RunInfo; reason: string } | null> {
    const previous = schedule.lastRunId ? await context.call('runs.get', { runId: schedule.lastRunId }).catch(() => null) : null;
    const reason = skipReason(previous && { number: previous.number, status: previous.status, held: previous.held ?? null }, (time) => timeText(time, now()));
    return previous && reason ? { run: previous, reason } : null;
  }

  /** Runs the schedule's target once for the fire at `at`, logging `missed` older fires first. */
  async function fire(schedule: StoredSchedule, at: number, missed: number): Promise<void> {
    firing.add(schedule.id);
    try {
      // The fire is recorded first, so no other check fires it again.
      let current = updateSchedule(dataDir, schedule, (item) => {
        const next = { ...item, lastFireAt: at };
        return missed > 0 ? withEvent(next, event('missed', { count: missed })) : next;
      });
      const busy = await stillGoing(current);
      if (busy) {
        updateSchedule(dataDir, current, (item) => withEvent(item, event('skipped', { runId: busy.run.id, reason: busy.reason })));
        return;
      }
      const skipApproval = await vouch(current);
      current = findSchedule(dataDir, current.id);
      if (closed) {
        // The app is quitting: this fire is left for the next start, which counts it as due again.
        updateSchedule(dataDir, current, (item) => ({ ...item, lastFireAt: schedule.lastFireAt }));
        return;
      }
      try {
        await start(current, skipApproval, false);
      } catch (error) {
        const reason = (error as Error).message;
        updateSchedule(dataDir, current, (item) => withEvent({ ...item, problem: reason }, event('failed', { reason })));
      }
    } catch (error) {
      // The schedule was removed meanwhile.
      if (!closed) console.error(`[orchestrator] Schedule ${schedule.id} couldn't fire:`, error);
    } finally {
      firing.delete(schedule.id);
      if (!closed) {
        changed(schedule.suiteId);
        plan();
      }
    }
  }

  /**
   * Starts the schedule's target once, as the schedule, logged as fired (`manual`: by Run now). A workflow starts a run.
   * An action (M6d) goes through `callAction` like every caller's: a tracked one is a run, a quick one answers at once,
   * fired with its summary. A pre-approval the schedule still vouches for (`skipApproval`, its target unchanged) carries
   * into the run, and "Approve everything" rides on it. Throws when nothing could start. A quick action that fails
   * answers with its error: a fire logs it as failed, and Run now leaves it to the caller, who sees it.
   */
  async function start(schedule: StoredSchedule, skipApproval: boolean, manual: boolean): Promise<ActionResult> {
    const caller: CallOrigin = { by: 'schedule', scheduleId: schedule.id, fromDashboard: schedule.createdBy !== 'you' };
    const approval = skipApproval ? { skipApproval, ...(schedule.approveAll ? { approveAll: true } : {}) } : {};
    const fired = (fields: Partial<ScheduleEvent>) => event('fired', { ...fields, ...(manual ? { manual } : {}) });
    const { target } = schedule;
    if (target.kind === 'action') {
      const result = await callAction(context, { suiteId: schedule.suiteId, name: target.name, inputs: target.inputs, record: target.record, origin: 'schedule', caller, ...approval });
      if (result.kind === 'quick' && !result.ok && manual) return result;
      updateSchedule(dataDir, schedule, (item) => {
        if (result.kind === 'run') return withEvent({ ...item, lastRunId: result.run.id, problem: null }, fired({ runId: result.run.id }));
        return result.ok
          ? withEvent({ ...item, problem: null }, fired({ reason: result.summary }))
          : withEvent({ ...item, problem: result.error }, event('failed', { reason: result.error }));
      });
      return result;
    }
    const params = { suiteId: schedule.suiteId, workflow: target.workflow, inputs: target.inputs, ...(target.record ? { record: target.record } : {}), ...approval };
    const run = await context.call('runs.start', params, caller);
    // M6b: a run that held at once names the agent it holds on (a step's routed agent), else its first agent.
    const reading = readingText(context.registry.limits.get(run.held?.agentId ?? run.agentId));
    updateSchedule(dataDir, schedule, (item) => {
      const next = withEvent({ ...item, lastRunId: run.id, problem: null }, fired({ runId: run.id, reason: `Started under ${reading}.` }));
      // A run that held at its start may log its hold before `runs.start` returns: keep "fired" before that "held", so
      // the schedule's last event is still the hold.
      const [held, firedEvent] = next.events.slice(-2);
      return held?.kind === 'held' && held.runId === run.id && firedEvent ? { ...next, events: [...next.events.slice(0, -2), firedEvent, held] } : next;
    });
    return { kind: 'run', run };
  }

  // ---- Held runs ----------------------------------------------------------------------------------

  /** Continues a held run as its scheduler, vouching for its pre-approval only while the schedule's target is unchanged. */
  async function continueHeld(runId: string, run: HeldRun): Promise<void> {
    let schedule: StoredSchedule | null = null;
    try {
      schedule = run.scheduleId ? findSchedule(dataDir, run.scheduleId) : null;
    } catch {
      schedule = null;
    }
    const vouched = schedule ? await vouch(schedule) : false;
    const origin: CallOrigin = { by: 'schedule', ...(vouched && schedule ? { scheduleId: schedule.id } : {}), ...(schedule && schedule.createdBy !== 'you' ? { fromDashboard: true } : {}) };
    // Quitting: the run stays held on disk, and the next start continues it.
    if (closed) return;
    try {
      await context.call('runs.resume', { runId }, origin);
    } catch (error) {
      // Something it needs went missing: the run ended, and the schedule says why (an attention item), like a fire.
      if (error instanceof RpcError && error.code === 'requirements_missing') {
        if (!schedule) return;
        try {
          updateSchedule(dataDir, schedule, (item) => withEvent({ ...item, problem: error.message }, event('failed', { runId, reason: error.message })));
          changed(schedule.suiteId);
        } catch {
          // The schedule is gone; the run has ended either way.
        }
        return;
      }
      // Still closing its loop: try again in a moment. Stopped or gone: nothing to continue.
      const info = await context.call('runs.get', { runId }).catch(() => null);
      if (info?.held && info.status === 'running' && !closed) {
        held.set(runId, { ...run, at: now() + scheduleTimings.heldRetryMs });
        plan();
      }
    }
  }

  /** When a run is held, it's continued at its reset (or rechecked); a hold is logged once on its schedule. */
  function trackHeld(run: RunInfo): void {
    if (!run.held || run.status !== 'running') {
      if (held.delete(run.id)) plan();
      return;
    }
    if (!held.has(run.id)) {
      held.set(run.id, { suiteId: run.suiteId, scheduleId: run.scheduleId ?? null, at: run.held.until ?? now() + scheduleTimings.heldRecheckMs });
      plan();
    }
    const key = `${run.id}:${run.held.until ?? 'none'}`;
    if (run.scheduleId && !loggedHolds.has(key)) {
      loggedHolds.add(key);
      try {
        const schedule = findSchedule(dataDir, run.scheduleId);
        const until = run.held.until ? ` Held until ${timeText(run.held.until, now())}.` : '';
        updateSchedule(dataDir, schedule, (item) => withEvent(item, event('held', { runId: run.id, reason: `${run.held?.reason ?? ''}${until}`.trim() })));
        changed(schedule.suiteId);
      } catch {
        // The schedule is gone; the run still continues.
      }
    }
  }

  /** At start: runs held when the app closed, read from their records, to continue at their reset. */
  function heldOnDisk(): Array<[string, HeldRun]> {
    const dir = join(dataDir, 'runs');
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) =>
        readRuns(dataDir, entry.name).flatMap((record): Array<[string, HeldRun]> =>
          record.status === 'running' && record.held
            ? [[record.id, { suiteId: record.suiteId, scheduleId: record.scheduleId ?? null, at: record.held.until ?? now() + scheduleTimings.heldRecheckMs }]]
            : [],
        ),
      );
  }

  const off = context.on((emitted) => {
    if (closed) return;
    if (emitted.name === 'suites.changed') {
      known = new Set(emitted.payload.map((item) => item.id));
      plan();
    } else if (emitted.name === 'schedules.changed') {
      plan();
    } else if (emitted.name === 'runs.event' && emitted.payload.event.type === 'run') {
      trackHeld(emitted.payload.event.run);
    }
  });

  // Checked once start-up is over (services call each other only then), and only when there's anything to do.
  const starting = setTimeout(() => {
    void (async () => {
      try {
        const holding = heldOnDisk();
        if (scheduleSuites(dataDir).length === 0 && holding.length === 0) return;
        const ids = await suites();
        for (const [runId, run] of holding) if (ids.has(run.suiteId) && !held.has(runId)) held.set(runId, run);
        await check();
      } catch (error) {
        if (!closed) console.error("[orchestrator] Couldn't start the schedules:", error);
      }
    })();
  }, 0);
  starting.unref?.();

  // ---- The API ------------------------------------------------------------------------------------

  function mustBeYours(origin: CallOrigin): void {
    if (!yours(origin)) throw new Error(ONLY_YOU_SCHEDULE);
  }

  /** Saves a change made by `origin`, and arms the timer again. */
  function save(schedule: StoredSchedule, change: (item: StoredSchedule) => StoredSchedule): Schedule {
    const saved = updateSchedule(dataDir, schedule, change);
    changed(schedule.suiteId);
    return toSchedule(saved);
  }

  return {
    'schedules.list': async ({ suiteId }) => {
      const ids = await suites();
      const paused = readPaused(dataDir);
      const from = suiteId ? [suiteId] : scheduleSuites(dataDir).filter((id) => ids.has(id));
      return stored(from).map((schedule) => toSchedule(schedule, paused));
    },

    'schedules.create': async (params, origin: CallOrigin = HOST_ORIGIN) => {
      if ((params.skipApproval || params.approveAll) && !yours(origin)) throw new Error(SKIP_ONLY_YOU);
      const schedule = await addSchedule(context, params, yours(origin) ? 'you' : 'dashboard', now());
      return toSchedule(schedule);
    },

    'schedules.update': async (params, origin: CallOrigin = HOST_ORIGIN) => {
      mustBeYours(origin);
      const schedule = findSchedule(dataDir, params.scheduleId);
      // "Approve everything" implies Skip approval, unless this same edit turns Skip approval off (which clears both).
      const skipOn = params.skipApproval === true || (params.approveAll === true && params.skipApproval !== false);
      if (skipOn && schedule.createdBy !== 'you') throw new Error("A schedule a dashboard or an agent proposed can't skip approval.");
      const timezone = params.timezone ?? schedule.timezone;
      const cron = params.cron?.trim() ?? schedule.cron;
      if (params.cron !== undefined || params.timezone !== undefined) checkCron(cron, timezone);
      const suite = params.target || skipOn ? await loadTargetSuite(context, schedule.suiteId) : null;
      const target = suite && params.target ? checkTarget(suite, params.target).target : schedule.target;
      const approvedHash = skipOn && suite ? await targetHash(suite, target) : null;
      const timing = cron !== schedule.cron || timezone !== schedule.timezone;
      if (timing) catchUps.delete(schedule.id);
      return save(schedule, (item) => ({
        ...item,
        title: params.title?.trim() || item.title,
        target,
        cron,
        timezone,
        ...(timing ? { armedAt: now() } : {}),
        ...(skipOn ? { preApproved: true, preApprovalPaused: false, approvedHash } : {}),
        ...(params.approveAll !== undefined ? { approveAll: params.approveAll } : {}),
        ...(params.skipApproval === false ? { preApproved: false, preApprovalPaused: false, approvedHash: null, approveAll: false } : {}),
        problem: null,
      }));
    },

    'schedules.setOn': async ({ scheduleId, on }, origin: CallOrigin = HOST_ORIGIN) => {
      const schedule = findSchedule(dataDir, scheduleId);
      if (on) {
        mustBeYours(origin);
        // Switching on a proposal accepts it; counting starts now, so the time it was off isn't "missed".
        return save(schedule, (item) => ({ ...item, on: true, proposal: null, armedAt: now(), problem: null }));
      }
      catchUps.delete(scheduleId);
      // Anyone may pause. A pause by anyone but you is their edit, so it ends your pre-approval (decision 1).
      return save(schedule, (item) => ({
        ...item,
        on: false,
        ...(yours(origin) ? {} : { preApproved: false, preApprovalPaused: false, approvedHash: null, approveAll: false }),
      }));
    },

    'schedules.runNow': async ({ scheduleId }, origin: CallOrigin = HOST_ORIGIN) => {
      mustBeYours(origin);
      const schedule = findSchedule(dataDir, scheduleId);
      if (schedule.proposal !== null) throw new Error('A proposed schedule runs once you turn it on.');
      // Held like a fire, so a fire due meanwhile waits and then finds this run still going.
      if (firing.has(scheduleId)) throw new Error('It is starting a run right now.');
      firing.add(scheduleId);
      try {
        const busy = await stillGoing(schedule);
        if (busy) throw new Error(busy.reason);
        const skipApproval = await vouch(schedule);
        // Its last fire and counting start stay as they are: the timetable doesn't move.
        return await start(findSchedule(dataDir, scheduleId), skipApproval, true);
      } finally {
        firing.delete(scheduleId);
        if (!closed) {
          changed(schedule.suiteId);
          plan();
        }
      }
    },

    'schedules.remove': async ({ scheduleId }, origin: CallOrigin = HOST_ORIGIN) => {
      const schedule = findSchedule(dataDir, scheduleId);
      if (!yours(origin) && !(byDashboard(origin) && schedule.createdBy === 'dashboard')) {
        throw new Error('A dashboard removes only the schedules it proposed. Pause this one instead.');
      }
      catchUps.delete(scheduleId);
      updateSchedules(dataDir, schedule.suiteId, (list) => list.filter((item) => item.id !== scheduleId));
      changed(schedule.suiteId);
      return {};
    },

    'schedules.accept': async ({ scheduleId }, origin: CallOrigin = HOST_ORIGIN) => {
      mustBeYours(origin);
      const schedule = findSchedule(dataDir, scheduleId);
      if (schedule.proposal === null) throw new Error("That schedule isn't a proposal.");
      return save(schedule, (item) => ({ ...item, on: true, proposal: null, armedAt: now(), problem: null }));
    },

    'schedules.decline': async ({ scheduleId }, origin: CallOrigin = HOST_ORIGIN) => {
      mustBeYours(origin);
      const schedule = findSchedule(dataDir, scheduleId);
      if (schedule.proposal === null) throw new Error("That schedule isn't a proposal.");
      catchUps.delete(scheduleId);
      return save(schedule, (item) => ({ ...item, on: false, proposal: 'declined' }));
    },

    'schedules.pauseAll': async ({ paused }, origin: CallOrigin = HOST_ORIGIN) => {
      // Anyone may pause everything; only you resume.
      if (!paused) mustBeYours(origin);
      const was = readPaused(dataDir);
      writePaused(dataDir, paused);
      // You decided, so what the damaged file said no longer matters.
      if (yours(origin)) damagedCopies(dataDir, []).forEach(markSeen);
      if (was && !paused) {
        // Fires while paused were paused, not missed: counting starts again now.
        const at = now();
        for (const suiteId of scheduleSuites(dataDir)) updateSchedules(dataDir, suiteId, (list) => list.map((item) => ({ ...item, armedAt: at })));
      }
      catchUps.clear();
      changed(null);
      return { paused };
    },

    'schedules.paused': () => ({ paused: readPaused(dataDir) }),

    'schedules.damaged': async ({ suiteId }) => {
      const copies = await damaged(suiteId);
      if (copies.length === 0) return [];
      const names = new Map((await context.call('suites.list', {})).map((suite) => [suite.id, suite.name]));
      return copies.map((copy) => ({ id: copy.id, suiteId: copy.suiteId, path: copy.path, message: damagedText(copy, copy.suiteId ? (names.get(copy.suiteId) ?? null) : null) }));
    },

    'schedules.dismissDamaged': async ({ id }) => {
      const copy = (await damaged()).find((item) => item.id === id);
      if (copy) markSeen(copy);
      changed(copy?.suiteId ?? null);
      return {};
    },

    'schedules.preview': ({ cron, timezone, count }) => {
      const zone = timezone ?? systemZone();
      const error = cronProblem(cron, zone);
      return error ? { valid: false, error, next: [] } : { valid: true, error: null, next: previewFires(cron, zone, count ?? 3, now()) };
    },

    'system.resumed': async () => {
      await check();
      return {};
    },

    closeAll: async () => {
      closed = true;
      off();
      clearTimeout(starting);
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
