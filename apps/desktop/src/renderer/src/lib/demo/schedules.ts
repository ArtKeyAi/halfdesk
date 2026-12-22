import type {
  ActionInfo,
  ActionResult,
  AppEvent,
  AttentionItem,
  DamagedSchedules,
  PendingReview,
  SuiteDetail,
  SuiteSummary,
  RunInfo,
  SafetyState,
  Schedule,
  ScheduleCreator,
  ScheduleEvent,
  SchedulePreview,
  ScheduleTarget,
  SuiteDefinition,
} from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: schedules and what waits for you (M6), in memory.
 * - Demo: SEO studio has a daily rankings check (its run is held for Claude Code's plan limit), a weekday pitch whose
 *   Skip approval paused because the workflow changed, a schedule that's off, and an agent's proposal. The Weekly
 *   newsletter has its weekly issue (its run waits at the publish gate) and a dashboard's proposal. Support inbox
 *   triage has a fire that couldn't start.
 * - Worst case: 200 schedules across the worst suites, with long titles, a cron that never fires (`0 0 31 2 *`),
 *   failed fires with long reasons and a proposal with a very long title.
 * - Attention is worked out from the runs, the safety settings, the schedules and the chat reviews, and sent again
 *   whenever one of them changes, as the orchestrator does.
 * Next fires come from a small cron reader, stepping a day at a time for at most five years, so a cron that never
 * fires answers at once.
 */

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

export function schedulesDemo(context: DemoContext, previous: Record<string, Handler>): Record<string, Handler> {
  const { emit, sleep, fixture, request } = context;
  const now = Date.now();
  let schedules: Schedule[] = fixture === 'demo' ? demoSchedules(now) : fixture === 'worst' ? worstSchedules(now) : [];
  let paused = false;
  let made = 0;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  // ---- Schedules ----

  const withNext = (schedule: Schedule): Schedule => {
    const spec = parseCron(schedule.cron);
    const fires = schedule.on && !paused && schedule.proposal === null && typeof spec !== 'string' ? nextFires(spec, Date.now(), 1) : [];
    return structuredClone({ ...schedule, nextFireAt: fires[0] ?? null });
  };
  const find = (scheduleId: string): Schedule => {
    const found = schedules.find((s) => s.id === scheduleId);
    if (!found) throw new Error('That schedule was removed.');
    return found;
  };
  const changed = (suiteId: string | null) => emit({ name: 'schedules.changed', payload: { suiteId } });
  const update = (scheduleId: string, change: Partial<Schedule>): Schedule => {
    const next = { ...find(scheduleId), ...change };
    schedules = schedules.map((s) => (s.id === scheduleId ? next : s));
    changed(next.suiteId);
    return withNext(next);
  };
  const checkCron = (cron: string) => {
    const spec = parseCron(cron);
    if (typeof spec === 'string') throw new Error(spec);
  };
  const checkTarget = async (suiteId: string, target: ScheduleTarget): Promise<SuiteDetail> => {
    const detail = (await request('suites.get', { suiteId })) as SuiteDetail;
    const workflows = detail.workflows ?? [];
    if (target.kind === 'action') return detail;
    if (target.workflow !== 'default' && !workflows.some((w) => w.id === target.workflow)) {
      throw new Error(`${detail.name} has no workflow named “${target.workflow}”. Pick one of its workflows.`);
    }
    return detail;
  };

  // ---- Attention: what waits for you, across suites ----

  let attention: AttentionItem[] = [];
  let sent = '';
  let computing: Promise<void> | null = null;
  let again = false;

  const gather = async (): Promise<AttentionItem[]> => {
    const items: AttentionItem[] = [];
    const suites = ((await request('suites.list', {}).catch(() => [])) as SuiteSummary[]) ?? [];
    await Promise.all(
      suites.map(async (suite) => {
        const base = { suiteId: suite.id, suiteName: suite.name };
        const [runs, safety, reviews] = await Promise.all([
          request('runs.list', { suiteId: suite.id }).catch(() => []) as Promise<RunInfo[]>,
          request('suites.safety', { suiteId: suite.id }).catch(() => null) as Promise<SafetyState | null>,
          request('suites.reviews', { suiteId: suite.id }).catch(() => []) as Promise<PendingReview[]>,
        ]);
        for (const run of runs) {
          if (run.status !== 'waiting') continue;
          const scheduled = run.startedBy === 'schedule';
          for (const gate of run.gates.filter((g) => g.state === 'pending')) {
            const step = run.steps.find((s) => s.id === gate.stepId);
            items.push({
              ...base,
              id: `gate:${run.id}:${gate.stepId}`,
              kind: 'gate',
              title: `${gate.spec.label ?? step?.title ?? gate.stepId} · Run ${run.number}`,
              runId: run.id,
              scheduleId: run.scheduleId ?? null,
              scheduled,
              since: step?.startedAt ?? run.startedAt,
            });
          }
          for (const ask of run.requests) {
            items.push({
              ...base,
              id: `request:${run.id}:${ask.requestId}`,
              kind: 'request',
              title: `${ask.type === 'permission' ? ask.title : 'A question from the agent'} · Run ${run.number}`,
              runId: run.id,
              scheduleId: run.scheduleId ?? null,
              scheduled,
              since: run.startedAt,
            });
          }
        }
        if (safety && safety.changes.length > 0) {
          items.push({ ...base, id: `safety:${suite.id}`, kind: 'safety', title: 'Safety settings changed', runId: null, scheduleId: null, scheduled: false, since: safety.pinnedAt ?? now - hour });
        }
        for (const review of reviews.filter((r) => r.state === 'pending')) {
          items.push({ ...base, id: `review:${review.id}`, kind: 'review', title: review.summary, runId: null, scheduleId: null, scheduled: false, since: review.at });
        }
      }),
    );
    const names = new Map(suites.map((p) => [p.id, p.name]));
    for (const schedule of schedules) {
      const base = { suiteId: schedule.suiteId, suiteName: names.get(schedule.suiteId) ?? schedule.suiteId, scheduleId: schedule.id, scheduled: true, runId: null };
      if (schedule.proposal === 'pending') {
        items.push({ ...base, id: `proposal:${schedule.id}`, kind: 'proposal', title: `Turn on “${schedule.title}”?`, since: schedule.createdAt });
      }
      const failed = schedule.events.findLast((event) => event.kind === 'failed');
      if (failed && schedule.problem && schedule.on) {
        items.push({ ...base, id: `fire:${schedule.id}:${failed.at}`, kind: 'fireFailed', title: `“${schedule.title}” couldn’t start`, since: failed.at });
      }
    }
    return items.sort((a, b) => a.since - b.since);
  };

  const refresh = (): Promise<void> => {
    if (computing) {
      again = true;
      return computing;
    }
    computing = (async () => {
      do {
        again = false;
        attention = await gather();
        const next = JSON.stringify(attention);
        if (next !== sent) {
          sent = next;
          emit({ name: 'attention.changed', payload: structuredClone(attention) });
        }
      } while (again);
    })().finally(() => {
      computing = null;
    });
    return computing;
  };

  // Attention follows every change that can add or answer something waiting.
  let timer: ReturnType<typeof setTimeout> | null = null;
  const follows = new Set<AppEvent['name']>(['runs.event', 'suites.changed', 'schedules.changed', 'history.changed']);
  context.tap((event) => {
    if (!follows.has(event.name)) return;
    if (event.name === 'runs.event' && event.payload.event.type !== 'run') return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 120);
  });

  return {
    // M6d: a suite's actions with their inputs (the schedule form picks one), from the editor demo's definition.
    'actions.list': async ({ suiteId }: { suiteId: string }): Promise<ActionInfo[]> => {
      const definition = (await request('suites.definition', { suiteId })) as SuiteDefinition;
      return definition.actions.map((action) => ({
        name: action.name,
        title: action.title,
        description: action.description,
        kind: action.kind,
        inputs: action.inputs,
        quick: action.quick,
        gate: action.gate,
        ...(action.mcp ? { server: action.mcp.server, tool: action.mcp.tool } : {}),
      }));
    },
    'schedules.list': async ({ suiteId }: { suiteId?: string }) => {
      await sleep(fixture === 'worst' ? 500 : 180);
      return schedules.filter((s) => !suiteId || s.suiteId === suiteId).map(withNext);
    },
    'schedules.create': async (params: {
      suiteId: string;
      title?: string;
      target: ScheduleTarget;
      cron: string;
      timezone?: string;
      on?: boolean;
      skipApproval?: boolean;
      approveAll?: boolean;
    }) => {
      await sleep(400);
      checkCron(params.cron);
      const detail = await checkTarget(params.suiteId, params.target);
      const target = params.target;
      const workflow = target.kind === 'action' ? undefined : detail.workflows?.find((w) => w.id === target.workflow);
      const schedule: Schedule = {
        id: `new${String(++made).padStart(5, '0')}`,
        suiteId: params.suiteId,
        // The default workflow's schedule goes by the suite's name, as the orchestrator names it.
        title: params.title?.trim() || (workflow && workflow.id !== 'default' ? workflow.title : detail.name),
        target: structuredClone(params.target),
        cron: params.cron.trim(),
        timezone: params.timezone ?? zone,
        on: params.on ?? true,
        preApproved: params.skipApproval === true || params.approveAll === true,
        ...(params.approveAll ? { approveAll: true } : {}),
        preApprovalPaused: false,
        createdBy: 'you',
        proposal: null,
        createdAt: Date.now(),
        nextFireAt: null,
        lastFireAt: null,
        lastRunId: null,
        problem: null,
        events: [],
      };
      schedules = [...schedules, schedule];
      changed(schedule.suiteId);
      return withNext(schedule);
    },
    'schedules.update': async (params: {
      scheduleId: string;
      title?: string;
      target?: ScheduleTarget;
      cron?: string;
      timezone?: string;
      skipApproval?: boolean;
      approveAll?: boolean;
    }) => {
      await sleep(350);
      const current = find(params.scheduleId);
      if (params.cron !== undefined) checkCron(params.cron);
      if (params.target) await checkTarget(current.suiteId, params.target);
      if ((params.skipApproval || params.approveAll) && current.createdBy !== 'you') {
        throw new Error('Only schedules you made can skip approval. A proposed schedule’s gates always wait for you.');
      }
      return update(params.scheduleId, {
        ...(params.title !== undefined ? { title: params.title.trim() } : {}),
        ...(params.target ? { target: structuredClone(params.target) } : {}),
        ...(params.cron !== undefined ? { cron: params.cron.trim() } : {}),
        ...(params.timezone ? { timezone: params.timezone } : {}),
        ...(params.skipApproval !== undefined ? { preApproved: params.skipApproval, preApprovalPaused: false } : {}),
        ...(params.approveAll !== undefined ? { approveAll: params.approveAll && params.skipApproval !== false } : {}),
        ...(params.approveAll && params.skipApproval !== false ? { preApproved: true, preApprovalPaused: false } : {}),
        ...(params.skipApproval === false ? { approveAll: false } : {}),
      });
    },
    'schedules.setOn': async ({ scheduleId, on }: { scheduleId: string; on: boolean }) => {
      await sleep(200);
      const current = find(scheduleId);
      // Switching on a proposal accepts it.
      return update(scheduleId, { on, ...(on && current.proposal ? { proposal: null } : {}) });
    },
    // Run now: the target once, as the schedule, logged as a manual fire; refused while its last run goes or waits.
    'schedules.runNow': async ({ scheduleId }: { scheduleId: string }): Promise<ActionResult> => {
      await sleep(fixture === 'worst' ? 900 : 400);
      const current = find(scheduleId);
      if (current.proposal !== null) throw new Error('A proposed schedule runs once you turn it on.');
      const runs = (await request('runs.list', { suiteId: current.suiteId }).catch(() => [])) as RunInfo[];
      const last = runs.find((run) => run.id === current.lastRunId);
      if (last?.held) throw new Error(`Run ${last.number} is held until the plan limit resets.`);
      if (last?.status === 'waiting') throw new Error(`Run ${last.number} is still waiting for you.`);
      if (last?.status === 'running') throw new Error(`Run ${last.number} is still going.`);
      const { target } = current;
      const logged = (runId: string | null) => [...current.events, event(Date.now(), 'fired', { runId, manual: true })].slice(-50);
      if (target.kind === 'action') {
        const summary = 'Checked 24 keywords: 3 moved up, 1 moved down.';
        update(scheduleId, { problem: null, events: logged(null) });
        return { kind: 'quick', ok: true, summary, output: null, records: 0, error: null };
      }
      const run = (await request('runs.start', {
        suiteId: current.suiteId,
        workflow: target.workflow === 'default' ? undefined : target.workflow,
        inputs: target.inputs,
        record: target.record ?? undefined,
        startedBy: 'schedule',
      })) as RunInfo;
      update(scheduleId, { lastRunId: run.id, problem: null, events: logged(run.id) });
      return { kind: 'run', run };
    },
    'schedules.remove': async ({ scheduleId }: { scheduleId: string }) => {
      await sleep(250);
      const current = find(scheduleId);
      schedules = schedules.filter((s) => s.id !== scheduleId);
      changed(current.suiteId);
      return {};
    },
    // A removed suite's schedules go with it, as the orchestrator stops listing and firing them.
    'suites.remove': async (params: { suiteId: string }) => {
      const result = await (previous['suites.remove'] as (params: { suiteId: string }) => Promise<unknown>)(params);
      schedules = schedules.filter((s) => s.suiteId !== params.suiteId);
      changed(params.suiteId);
      return result;
    },
    'schedules.accept': async ({ scheduleId }: { scheduleId: string }) => {
      await sleep(350);
      const current = find(scheduleId);
      if (current.proposal !== 'pending') throw new Error('That proposal was already answered.');
      return update(scheduleId, { proposal: null, on: true });
    },
    'schedules.decline': async ({ scheduleId }: { scheduleId: string }) => {
      await sleep(250);
      const current = find(scheduleId);
      if (current.proposal !== 'pending') throw new Error('That proposal was already answered.');
      return update(scheduleId, { proposal: 'declined', on: false });
    },
    'schedules.pauseAll': async ({ paused: next }: { paused: boolean }) => {
      await sleep(250);
      paused = next;
      changed(null);
      return { paused };
    },
    'schedules.paused': async () => {
      await sleep(100);
      return { paused };
    },
    'schedules.damaged': async (): Promise<DamagedSchedules[]> => [],
    'schedules.dismissDamaged': async () => ({}),
    'schedules.preview': async ({ cron, count }: { cron: string; timezone?: string; count?: number }): Promise<SchedulePreview> => {
      await sleep(fixture === 'worst' ? 450 : 90);
      const spec = parseCron(cron);
      if (typeof spec === 'string') return { valid: false, error: spec, next: [] };
      return { valid: true, error: null, next: nextFires(spec, Date.now(), count ?? 3) };
    },
    'attention.list': async () => {
      await sleep(150);
      await refresh();
      return structuredClone(attention);
    },
  };
}

// ---- A small cron reader: five fields, lists, ranges, steps and names; day of month OR day of week, as cron does ----

interface CronSpec {
  minutes: number[];
  hours: number[];
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  anyDay: boolean;
  anyWeekday: boolean;
}

const FIELDS = [
  { name: 'minute', min: 0, max: 59, names: [] as string[] },
  { name: 'hour', min: 0, max: 23, names: [] as string[] },
  { name: 'day of month', min: 1, max: 31, names: [] as string[] },
  { name: 'month', min: 1, max: 12, names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
  { name: 'day of week', min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
];

function parseCron(text: string): CronSpec | string {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 5 || !parts[0]) return 'A cron has five fields: minute, hour, day of month, month and day of week, for example “0 9 * * 1-5”.';
  const sets: number[][] = [];
  for (const [index, field] of FIELDS.entries()) {
    const values = new Set<number>();
    for (const piece of parts[index]!.split(',')) {
      const [range = '', stepText] = piece.split('/');
      const step = stepText === undefined ? 1 : Number(stepText);
      if (!Number.isInteger(step) || step < 1) return `“${piece}” in the ${field.name} field has a step that isn’t a whole number above 0.`;
      const read = (token: string): number | null => {
        const lower = token.toLowerCase();
        const at = field.names.indexOf(lower);
        if (at >= 0) return at + (field.name === 'month' ? 1 : 0);
        return /^\d+$/.test(token) ? Number(token) : null;
      };
      let from: number | null;
      let to: number | null;
      if (range === '*') {
        from = field.min;
        to = field.max;
      } else if (range.includes('-')) {
        const [a = '', b = ''] = range.split('-');
        from = read(a);
        to = read(b);
      } else {
        from = read(range);
        to = stepText === undefined ? from : field.max;
      }
      if (from === null || to === null) return `“${piece}” isn’t a value the ${field.name} field understands.`;
      if (from < field.min || to > field.max || from > to) {
        return `The ${field.name} field takes ${field.min} to ${field.max}; “${piece}” is outside that.`;
      }
      for (let v = from; v <= to; v += step) values.add(field.name === 'day of week' && v === 7 ? 0 : v);
    }
    sets.push([...values].sort((a, b) => a - b));
  }
  return {
    minutes: sets[0]!,
    hours: sets[1]!,
    days: new Set(sets[2]),
    months: new Set(sets[3]),
    weekdays: new Set(sets[4]),
    anyDay: parts[2]!.startsWith('*'),
    anyWeekday: parts[4]!.startsWith('*'),
  };
}

/** The next fires after `from`, in local time. Steps a day at a time for at most five years. */
function nextFires(spec: CronSpec, from: number, count: number): number[] {
  const fires: number[] = [];
  const start = new Date(from);
  for (let offset = 0; offset < 5 * 366 && fires.length < count; offset++) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
    if (!spec.months.has(date.getMonth() + 1)) continue;
    const dom = spec.days.has(date.getDate());
    const dow = spec.weekdays.has(date.getDay());
    const dayOk = spec.anyDay && spec.anyWeekday ? true : spec.anyDay ? dow : spec.anyWeekday ? dom : dom || dow;
    if (!dayOk) continue;
    for (const h of spec.hours) {
      for (const m of spec.minutes) {
        const at = new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m).getTime();
        if (at > from && !fires.includes(at)) fires.push(at);
        if (fires.length >= count) return fires;
      }
    }
  }
  return fires;
}

// ---- Seeds ----

const event = (at: number, kind: ScheduleEvent['kind'], extra: Partial<ScheduleEvent> = {}): ScheduleEvent => ({
  at,
  kind,
  runId: null,
  count: null,
  reason: null,
  ...extra,
});

function schedule(
  id: string,
  suiteId: string,
  title: string,
  cron: string,
  target: { workflow: string; inputs?: ScheduleTarget['inputs']; record?: ScheduleTarget['record'] },
  extra: Partial<Schedule> & { createdBy?: ScheduleCreator } = {},
): Schedule {
  return {
    id,
    suiteId,
    title,
    target: { inputs: {}, record: null, ...target },
    cron,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    on: true,
    preApproved: false,
    preApprovalPaused: false,
    createdBy: 'you',
    proposal: null,
    createdAt: Date.now() - 20 * day,
    nextFireAt: null,
    lastFireAt: null,
    lastRunId: null,
    problem: null,
    events: [],
    ...extra,
  };
}

/** Today at hh:mm, or yesterday's when that's still ahead. */
function lastAt(now: number, h: number, m: number): number {
  const date = new Date(now);
  const at = new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m).getTime();
  return at <= now ? at : at - day;
}

function demoSchedules(now: number): Schedule[] {
  const brewing = 'https://www.teaforum.example/threads/cold-brew-ratios';
  const matcha = 'https://matcha-journal.example/guides';
  const tea ={ topic: 'Tea', audience: 'Customers', length: 300, links: true };
  const support = lastAt(now, 8, 0);
  return [
    schedule('sch00001', 'seostdo1', 'Check rankings', '0 7 * * *', { workflow: 'track-rankings', inputs: { day: 4 } }, {
      lastFireAt: now - 25 * minute,
      lastRunId: 'seos0010',
      events: [
        event(now - day - 25 * minute, 'fired', { runId: 'seos0007' }),
        event(now - 25 * minute, 'fired', { runId: 'seos0010' }),
        event(now - 24 * minute, 'held', { runId: 'seos0010', reason: 'Claude subscription’s 5-hour limit is used up' }),
      ],
    }),
    schedule(
      'sch00002',
      'seostdo1',
      'Pitch the cold brew thread',
      '30 9 * * 1-5',
      { workflow: 'outreach', inputs: { url: brewing, post: 'Cold brew ratios' }, record: { collection: 'backlinks', id: brewing } },
      {
        preApproved: true,
        preApprovalPaused: true,
        lastFireAt: now - 9 * minute,
        lastRunId: 'seos0008',
        events: [event(now - 9 * minute, 'fired', { runId: 'seos0008' })],
      },
    ),
    schedule('sch00003', 'seostdo1', 'Write a post', '0 10 * * 1,4', { workflow: 'default', inputs: { topic: 'Seasonal tea' } }, {
      on: false,
      lastFireAt: now - 3 * day,
      lastRunId: 'seos0005',
      events: [event(now - 3 * day, 'fired', { runId: 'seos0005' })],
    }),
    schedule('sch00004', 'seostdo1', 'Grow traffic', '0 8 * * 1', { workflow: 'growth' }, {
      on: false,
      createdBy: 'agent',
      proposal: 'pending',
      createdAt: now - 50 * minute,
    }),
    // A proposal that runs with a data row, so the popup names it.
    schedule(
      'sch00005',
      'seostdo1',
      'Follow up with Matcha Journal',
      '0 9 * * 1',
      { workflow: 'outreach', inputs: { url: matcha, post: 'Matcha at home' }, record: { collection: 'backlinks', id: matcha } },
      { on: false, createdBy: 'dashboard', proposal: 'pending', createdAt: now - 30 * minute },
    ),
    // M6d: an action on a schedule, with its own inputs.
    schedule('sch00006', 'seostdo1', 'Morning rank check', '30 6 * * 1-5', { workflow: 'default' }, {
      target: { kind: 'action', name: 'rank-check', inputs: { day: 1 }, record: null },
      lastFireAt: now - 2 * hour,
      events: [event(now - 2 * hour, 'fired')],
    }),
    schedule('sch00011', 'nwslttr1', 'Weekly issue', '0 8 * * 4', { workflow: 'default', inputs: tea }, {
      lastFireAt: now - 6 * minute,
      lastRunId: 'nwsl0012',
      events: [event(now - 7 * day, 'fired', { runId: 'nwsl0010' }), event(now - 6 * minute, 'fired', { runId: 'nwsl0012' })],
    }),
    schedule(
      'sch00012',
      'nwslttr1',
      'Daily customer digest',
      '0 9 * * *',
      { workflow: 'default', inputs: { topic: 'This week’s orders', audience: 'Customers', length: 150, links: false } },
      { on: false, createdBy: 'dashboard', proposal: 'pending', createdAt: now - 12 * minute },
    ),
    schedule('sch00021', 'support1', 'Triage the inbox', '0 8 * * 1-5', { workflow: 'default', inputs: { inbox: 'support@', since: 'yesterday' } }, {
      lastFireAt: support,
      problem: 'Claude subscription is signed out. Sign in on the Agents page, and the next fire runs.',
      events: [
        event(support - day, 'fired', { runId: 'supp0003' }),
        event(support, 'failed', { reason: 'Claude subscription is signed out. Sign in on the Agents page, and the next fire runs.' }),
      ],
    }),
    schedule('sch00022', 'support1', 'Billing inbox', '15 */2 * * *', { workflow: 'default', inputs: { inbox: 'billing@', since: 'two hours ago' } }, {
      lastFireAt: now - 40 * minute,
      events: [event(now - 40 * minute, 'missed', { count: 4 }), event(now - 39 * minute, 'fired', { runId: 'supp0002' })],
    }),
    schedule('sch00031', 'qreport1', 'Quarterly report', '0 9 1 1,4,7,10 *', { workflow: 'default' }, {
      lastFireAt: now - 56 * day,
      events: [event(now - 56 * day, 'fired', { runId: 'qrep0001' })],
    }),
  ];
}

function worstSchedules(now: number): Schedule[] {
  const suites = ['wrst0001', 'wrst0004', 'wrst0005', 'wrst0006', 'wrst0003'];
  const crons = ['*/5 * * * *', '0 * * * *', '30 9 * * *', '0 8 * * 1-5', '0 7 * * 1,3,5', '0 9 1 * *', '17 3 * * 0', '* * * * *', '0 0 31 2 *', '0 9 1 1,4,7,10 *'];
  const titles = [
    'Reconcile every finance export against the board pack and list each difference cell by cell for the auditors',
    'J',
    '四半期レポートの自動作成と配信',
    'تقرير المبيعات الأسبوعي',
    'Übersetzung ins Deutsche mit Fachbegriffen aus dem Glossar',
    'Pitch every backlink prospect in the DACH and Nordic markets',
  ];
  const workflows: Record<string, string[]> = {
    wrst0006: ['default', 'outreach-dach-nordics', 'a', 'everything', 'flow-0'],
  };
  const reason =
    'The suite doesn’t load: suite.yaml line 214: steps[13].gate.cost.currency must be a three-letter code such as USD, and the agent file agents/übersetzer-für-fachbegriffe.md is missing. Fix the folder, then the next fire runs.';
  const list: Schedule[] = [];
  for (let i = 0; i < 200; i++) {
    const suiteId = suites[i % suites.length]!;
    const flows = workflows[suiteId] ?? ['default'];
    const cron = crons[i % crons.length]!;
    const failed = i % 23 === 4;
    const events: ScheduleEvent[] =
      i % 7 === 0
        ? Array.from({ length: 50 }, (_, n) => event(now - (50 - n) * hour, (['fired', 'skipped', 'missed', 'held'] as const)[n % 4]!, { runId: n % 4 === 2 ? null : 'wseo0061', count: n % 4 === 2 ? 1_284 : null, reason: n % 4 === 1 ? 'Run 61 is still waiting for you at “Publish 41 localized posts to the blog, the newsletter archive and the partner portal”.' : n % 4 === 3 ? 'Codex’s weekly limit is used up' : null }))
        : failed
          ? [event(now - (i + 1) * minute, 'failed', { reason })]
          : i % 5 === 0
            ? []
            : [event(now - (i + 1) * 13 * minute, 'fired', { runId: 'wseo0061' })];
    list.push(
      schedule(`ws${String(i).padStart(6, '0')}`, suiteId, i === 3 ? 'J' : `${titles[i % titles.length]} ${i + 1}`, cron, { workflow: flows[i % flows.length]!, inputs: i % 2 ? { f0: 'https://www.fitzgerald-montgomery-logistics-und-praezisionstechnik.example/de-at/ratgeber', f1: 1_284_331 } : {} }, {
        on: i % 6 !== 5,
        preApproved: i % 9 === 1,
        preApprovalPaused: i % 18 === 1,
        createdBy: i % 31 === 2 ? 'dashboard' : 'you',
        lastFireAt: events.at(-1)?.at ?? null,
        problem: failed ? reason : null,
        events,
        createdAt: now - (200 - i) * hour,
      }),
    );
  }
  list.push(
    schedule(
      'wsprop01',
      'wrst0004',
      'Collect the views, plays, saves, shares and comments of every post, video and newsletter issue in all 41 markets, then chart them per market and per week against the same week last year',
      '0 0 31 2 *',
      { workflow: 'default', inputs: { f0: 'https://www.fitzgerald-montgomery-logistics-und-praezisionstechnik.example/de-at/ratgeber/kaltgetraenke/cold-brew-im-buero-ohne-maschine-so-gelingt-es-jedem-team?utm_source=partner', f1: 1_284_331, f2: 'Benelux und Schweiz (deutschsprachig)', f3: true } },
      { on: false, createdBy: 'dashboard', proposal: 'pending', createdAt: now - 3 * hour },
    ),
    schedule('wsprop02', 'wrst0006', 'J', '*/1 * * * *', { workflow: 'everything' }, { on: false, createdBy: 'agent', proposal: 'pending', createdAt: now - 2 * hour }),
    schedule('wsprop03', 'wrst0001', 'Declined digest', '0 9 * * *', { workflow: 'default' }, { on: false, createdBy: 'dashboard', proposal: 'declined', createdAt: now - 4 * day }),
  );
  return list;
}
