import { connectNames, isDashboardReview, type AttentionItem, type RunInfo } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { readRuns } from '../runs/files';
import { readSchedules, scheduleSuites, type StoredSchedule } from '../schedules/store';

/**
 * What waits for you across suites (M6), for the tray, the top bar, notifications and the suite list. Built
 * once on first use from what's on disk, then kept up to date from events:
 * - `runs.event`: a run's pending gates and open cards;
 * - `schedules.changed`: proposals and fires that couldn't start;
 * - `history.changed`: chat edits waiting for Keep or Discard (`suites.reviews`);
 * - `suites.changed` (and the others): "Safety settings changed" (`suites.safety`), read again shortly after;
 * - `agentAccess.changed`: another agent's request waiting for your click (deleting a record).
 *
 * Item ids are stable while an item waits (`gate:<run>:<gate>`, `proposal:<schedule>`…), so a notification fires once
 * per item. `attention.changed` carries the whole list, and is sent only when the set of ids changes.
 */

const SAFETY_DELAY_MS = 1_000;

/** A run as an event carries it (`RunInfo`), or as its record on disk has it. */
interface RunLike {
  id: string;
  suiteId: string;
  number: number;
  status: RunInfo['status'];
  startedBy?: RunInfo['startedBy'];
  gates: Array<{ stepId: string; state: string; spec: { kind: string; label?: string | null } }>;
  requests: RunInfo['requests'];
  held?: RunInfo['held'];
  scheduleId?: RunInfo['scheduleId'];
  connect?: RunInfo['connect'];
}

const GATE_KINDS: Record<string, string> = { approval: 'Approval', money: 'Spends money', publish: 'Publishes', send: 'Sends', delete: 'Deletes' };

export function createAttention(context: ServiceContext, now: () => number = Date.now): HandlerGroup<'attention.list'> {
  const { dataDir } = context;
  /** Items by source: a run, a schedule, a suite's reviews, a suite's safety. */
  const groups = new Map<string, AttentionItem[]>();
  const names = new Map<string, string>();
  /** When each id was first seen, so `since` stays put. */
  const seen = new Map<string, number>();
  let seeded: Promise<void> | null = null;
  /** Nothing is sent before the first build is done, so the first list sent is complete. */
  let built = false;
  let lastIds = '';
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;

  /** Oldest first, each with its suite's current name. */
  const list = (): AttentionItem[] =>
    [...groups.values()]
      .flat()
      .map((item) => ({ ...item, suiteName: nameOf(item.suiteId) }))
      .sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
  const since = (id: string, at?: number) => {
    if (!seen.has(id)) seen.set(id, at ?? now());
    return seen.get(id)!;
  };
  const nameOf = (suiteId: string) => names.get(suiteId) ?? 'A suite';

  function set(group: string, items: AttentionItem[]): void {
    if (items.length > 0) groups.set(group, items);
    else groups.delete(group);
  }

  /** Sends the list when the set of ids changed (only once the first build is done). */
  function publish(): void {
    if (!built) return;
    const items = list();
    const ids = items.map((item) => item.id).join('\n');
    if (ids === lastIds) return;
    lastIds = ids;
    const current = new Set(items.map((item) => item.id));
    for (const id of seen.keys()) if (!current.has(id)) seen.delete(id);
    context.emit({ name: 'attention.changed', payload: items });
  }

  function fromRun(run: RunLike): void {
    const scheduled = run.startedBy === 'schedule';
    // A run the usage guard held waits for its plan's reset, not for you.
    const going = (run.status === 'running' || run.status === 'waiting') && !run.held;
    const base = { suiteId: run.suiteId, suiteName: '', runId: run.id, scheduleId: run.scheduleId ?? null, scheduled };
    const gates = going
      ? run.gates
          .filter((gate) => gate.state === 'pending')
          .map((gate): AttentionItem => {
            const id = `gate:${run.id}:${gate.stepId}`;
            return { ...base, id, kind: 'gate', title: `${gate.spec.label ?? GATE_KINDS[gate.spec.kind] ?? gate.spec.kind} · Run ${run.number}`, since: since(id) };
          })
      : [];
    const requests = going
      ? run.requests.map((request): AttentionItem => {
          const id = `request:${run.id}:${request.requestId}`;
          const what = request.type === 'permission' ? request.title : (request.questions[0]?.question ?? 'A question');
          return { ...base, id, kind: 'request', title: `${what.slice(0, 120)} · Run ${run.number}`, since: since(id) };
        })
      : [];
    // M11: one item while the run waits to connect something, whichever needs are still missing.
    const id = `connect:${run.id}`;
    const connect: AttentionItem[] =
      going && run.connect
        ? [{ ...base, id, kind: 'connect', title: `Needs ${connectNames(run.connect.needs)} to continue · Run ${run.number}`, since: since(id, run.connect.since), connect: run.connect.needs }]
        : [];
    set(`run:${run.id}`, [...connect, ...gates, ...requests]);
  }

  function fromSchedules(suiteId: string): void {
    const items = readSchedules(dataDir, suiteId).flatMap((schedule: StoredSchedule): AttentionItem[] => {
      const base = { suiteId, suiteName: '', runId: null, scheduleId: schedule.id, scheduled: true };
      const out: AttentionItem[] = [];
      if (schedule.proposal === 'pending') {
        const id = `proposal:${schedule.id}`;
        const who = schedule.createdBy === 'agent' ? 'an agent' : 'the dashboard';
        out.push({ ...base, id, kind: 'proposal', title: `${schedule.title} · proposed by ${who}`, since: since(id, schedule.createdAt) });
      }
      // One item while the schedule can't start, however many fires fail meanwhile; a later failure is a new one.
      if (schedule.problem) {
        const id = `fireFailed:${schedule.id}`;
        const failed = schedule.events.findLast((event) => event.kind === 'failed');
        // The reason goes with it, so the toast and the waiting list say what to fix ("Connect what this suite needs first: …").
        const reason = schedule.problem.length > 180 ? `${schedule.problem.slice(0, 179)}…` : schedule.problem;
        out.push({ ...base, id, kind: 'fireFailed', title: `${schedule.title} · couldn't start. ${reason}`, since: since(id, failed?.at) });
      }
      return out;
    });
    set(`schedules:${suiteId}`, items);
  }

  async function fromReviews(suiteId: string): Promise<void> {
    const reviews = await context.call('suites.reviews', { suiteId }).catch(() => []);
    set(
      `reviews:${suiteId}`,
      reviews
        .filter((review) => review.state === 'pending')
        .map((review): AttentionItem => {
          const id = `review:${review.id}`;
          return {
            id,
            kind: 'review',
            suiteId,
            suiteName: '',
            title: review.summary,
            runId: null,
            scheduleId: null,
            scheduled: false,
            since: since(id, review.at),
            review: { id: review.id, dashboard: isDashboardReview(review) },
          };
        }),
    );
  }

  async function fromSafety(suiteId: string): Promise<void> {
    const safety = await context.call('suites.safety', { suiteId }).catch(() => null);
    const id = `safety:${suiteId}:${safety?.pinnedAt ?? 0}`;
    set(
      `safety:${suiteId}`,
      safety && safety.changes.length > 0
        ? [{ id, kind: 'safety', suiteId, suiteName: '', title: 'Safety settings changed', runId: null, scheduleId: null, scheduled: false, since: since(id) }]
        : [],
    );
  }

  /** Every suite's safety, read again a moment after things settle (it hashes files). */
  function safetySoon(): void {
    if (!built || safetyTimer) return;
    safetyTimer = setTimeout(() => {
      safetyTimer = null;
      void Promise.all([...names.keys()].map(fromSafety)).then(publish, () => {});
    }, SAFETY_DELAY_MS);
    safetyTimer.unref?.();
  }

  /** The first build: the suites, their waiting runs (a gate waiting across a restart sends no event), schedules, reviews and safety. */
  function seed(): Promise<void> {
    seeded ??= (async () => {
      const suites = await context.call('suites.list', {}).catch(() => []);
      for (const item of suites) names.set(item.id, item.name);
      for (const suiteId of names.keys()) {
        for (const record of readRuns(dataDir, suiteId)) {
          // Cards live only while their run does; after a restart only gates still wait (a connection's wait ends with the app).
          if (record.status === 'waiting' && !groups.has(`run:${record.id}`)) fromRun({ ...record, requests: [] });
        }
      }
      for (const suiteId of scheduleSuites(dataDir)) if (names.has(suiteId)) fromSchedules(suiteId);
      await Promise.all([...names.keys()].flatMap((suiteId) => [fromReviews(suiteId), fromSafety(suiteId)]));
      built = true;
    })();
    return seeded;
  }

  context.on((event) => {
    switch (event.name) {
      case 'runs.event':
        if (event.payload.event.type !== 'run') return;
        fromRun(event.payload.event.run);
        break;
      case 'schedules.changed':
        for (const suiteId of event.payload.suiteId ? [event.payload.suiteId] : scheduleSuites(dataDir)) if (names.has(suiteId)) fromSchedules(suiteId);
        break;
      case 'history.changed':
        if (!built) return;
        void fromReviews(event.payload.suiteId).then(publish, () => {});
        safetySoon();
        return;
      case 'suites.changed': {
        const ids = new Set(event.payload.map((item) => item.id));
        for (const item of event.payload) names.set(item.id, item.name);
        for (const id of [...names.keys()]) if (!ids.has(id)) names.delete(id);
        // A removed suite's items go with it.
        for (const [group, items] of groups) if (items.some((item) => !ids.has(item.suiteId))) set(group, items.filter((item) => ids.has(item.suiteId)));
        safetySoon();
        break;
      }
      case 'dashboards.changed':
        safetySoon();
        return;
      case 'agentAccess.changed':
        set(
          'agentAsks',
          event.payload.asks.map((ask): AttentionItem => {
            const id = `agentAsk:${ask.id}`;
            return {
              id,
              kind: 'agentAsk',
              suiteId: ask.suiteId,
              suiteName: '',
              title: `${ask.title} · asked by ${ask.client}`,
              runId: null,
              scheduleId: null,
              scheduled: false,
              since: since(id, ask.at),
              ask: { id: ask.id, verb: ask.verb },
            };
          }),
        );
        break;
      default:
        return;
    }
    publish();
  });

  return {
    'attention.list': async () => {
      await seed();
      publish();
      return list();
    },
  };
}
