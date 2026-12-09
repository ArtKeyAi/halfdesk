import type { AgentAsk, MethodName, OrchestratorApi } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import { shortId } from '../suites/store';

/**
 * What waits for a click in Halfdesk when another agent asks for it, and how that agent checks back.
 *
 * Every such wait has an approval id the agent passes to `approvals_check`:
 * - `gate:<runId>:<stepId>`: a run's money or delete gate (it waits in the app's approvals, as every gate does);
 * - `ask:<id>`: an agent's request to delete a record, approved or declined in the app's waiting list;
 * - `review:<suiteId>:<reviewId>`: a suite change that deletes files, kept or discarded in the app;
 * - `safety:<suiteId>`: changed gates, keys, domains or MCP servers, confirmed in the app ("Safety settings changed");
 * - `import:<importId>`: an import that runs scripts or adds MCP servers or keys, accepted in the app's review.
 */

/** The `status` of a result that waits for a click in Halfdesk. Stable: `langchain-halfdesk` and the docs rely on it. */
export const WAITING = 'waiting_for_approval';

export interface Waiting {
  status: typeof WAITING;
  /** Pass it to `approvals_check`. */
  approvalId: string;
  where: 'halfdesk';
  what: string;
  message: string;
}

/** The result a tool returns instead of acting: the person approves it in Halfdesk. */
export function waiting(approvalId: string, what: string, why: string): Waiting {
  return {
    status: WAITING,
    approvalId,
    where: 'halfdesk',
    what,
    message: `Waiting for approval in Halfdesk: ${why} Tell the person to approve it in the Halfdesk app (it's in the waiting list at the top). Then call approvals_check with this approvalId (waitSeconds up to 100) to wait for it, or check back later.`,
  };
}

/** An approval's state, as `approvals_check` reports it. */
export type Checked =
  | { status: typeof WAITING; approvalId: string; what: string }
  | { status: 'approved'; approvalId: string; what: string; result?: unknown; note?: string }
  | { status: 'rejected'; approvalId: string; what: string; note?: string }
  | { status: 'failed'; approvalId: string; what: string; error: string }
  | { status: 'gone'; approvalId: string; message: string };

type Method = MethodName<OrchestratorApi>;

interface AskEntry extends AgentAsk {
  method: Method;
  params: unknown;
  result?: unknown;
}

/** How long a decided request stays, so the agent can still read how it went. */
const KEEP_DECIDED_MS = 60 * 60_000;
const MAX_PENDING = 50;

/**
 * Requests waiting for your click (deleting a record): in memory only, so a restart drops them and the agent asks
 * again. Approving runs the request as yours, from the app.
 */
export function createAsks(context: ServiceContext, changed: () => void, now: () => number = Date.now) {
  const asks = new Map<string, AskEntry>();
  const shown = ({ method: _m, params: _p, result: _r, ...ask }: AskEntry): AgentAsk => ask;

  const prune = () => {
    for (const [id, ask] of asks) if (ask.state !== 'pending' && now() - ask.at > KEEP_DECIDED_MS) asks.delete(id);
  };

  return {
    add(ask: { client: string; suiteId: string; title: string; detail: string | null; verb: string; method: Method; params: unknown }): AgentAsk {
      prune();
      if ([...asks.values()].filter((item) => item.state === 'pending').length >= MAX_PENDING) {
        throw new Error('Too many requests are waiting for a click in Halfdesk already. Wait for the person to answer them.');
      }
      const id = shortId((taken) => asks.has(taken));
      const entry: AskEntry = { ...ask, id, state: 'pending', error: null, at: now() };
      asks.set(id, entry);
      changed();
      return shown(entry);
    },
    pending: (): AgentAsk[] => [...asks.values()].filter((ask) => ask.state === 'pending').sort((a, b) => a.at - b.at).map(shown),
    get: (id: string) => asks.get(id) ?? null,
    /** Your click: approving runs the request as yours. */
    async decide(id: string, approve: boolean): Promise<AgentAsk> {
      const ask = asks.get(id);
      if (!ask) throw new Error('That request is no longer waiting.');
      if (ask.state !== 'pending') throw new Error(`That request was ${ask.state} already.`);
      if (!approve) {
        Object.assign(ask, { state: 'declined', at: now() });
        changed();
        return shown(ask);
      }
      try {
        ask.result = await context.call(ask.method, ask.params as never);
        Object.assign(ask, { state: 'approved', at: now() });
      } catch (error) {
        Object.assign(ask, { state: 'failed', error: (error as Error).message, at: now() });
      }
      changed();
      return shown(ask);
    },
    /** Every waiting request goes (the switch went off). */
    clear(): void {
      for (const ask of asks.values()) if (ask.state === 'pending') Object.assign(ask, { state: 'declined', error: 'Other agents were turned off.', at: now() });
      changed();
    },
  };
}
export type Asks = ReturnType<typeof createAsks>;

/** Reads where an approval stands now. */
export async function checkApproval(context: ServiceContext, asks: Asks, approvalId: string): Promise<Checked> {
  const [kind, ...rest] = approvalId.split(':');
  const gone = (message: string): Checked => ({ status: 'gone', approvalId, message });
  try {
    if (kind === 'gate' && rest.length >= 2) {
      const [runId, ...step] = rest;
      const stepId = step.join(':');
      const run = await context.call('runs.get', { runId: runId! });
      const gate = run.gates.find((item) => item.stepId === stepId);
      if (!gate) return gone('That run has no such gate any more.');
      const what = `${gate.spec.label ?? gate.spec.kind} · Run ${run.number}`;
      if (gate.state === 'pending') {
        if (run.status !== 'waiting' && run.status !== 'running') return gone(`Run ${run.number} is ${run.status}: the gate no longer waits.`);
        return { status: WAITING, approvalId, what };
      }
      return gate.state === 'approved' ? { status: 'approved', approvalId, what } : { status: 'rejected', approvalId, what, ...(gate.comment ? { note: gate.comment } : {}) };
    }
    if (kind === 'ask' && rest.length === 1) {
      const ask = asks.get(rest[0]!);
      if (!ask) return gone('That request is no longer kept (Halfdesk restarted, or it was decided over an hour ago). Ask again if it still matters.');
      if (ask.state === 'pending') return { status: WAITING, approvalId, what: ask.title };
      if (ask.state === 'approved') return { status: 'approved', approvalId, what: ask.title, result: ask.result };
      if (ask.state === 'failed') return { status: 'failed', approvalId, what: ask.title, error: ask.error ?? 'It failed.' };
      return { status: 'rejected', approvalId, what: ask.title, ...(ask.error ? { note: ask.error } : {}) };
    }
    if (kind === 'review' && rest.length === 2) {
      const [suiteId, reviewId] = rest as [string, string];
      const review = (await context.call('suites.reviews', { suiteId })).find((item) => item.id === reviewId);
      if (!review) return gone('That change is no longer listed.');
      if (review.state === 'pending') return { status: WAITING, approvalId, what: review.summary };
      return review.state === 'kept' ? { status: 'approved', approvalId, what: review.summary } : { status: 'rejected', approvalId, what: review.summary };
    }
    if (kind === 'safety' && rest.length === 1) {
      const safety = await context.call('suites.safety', { suiteId: rest[0]! });
      const what = 'Changed safety settings (gates, keys, domains or MCP servers)';
      return safety.changes.length > 0 ? { status: WAITING, approvalId, what } : { status: 'approved', approvalId, what, note: 'Confirmed in Halfdesk, or nothing is left to confirm.' };
    }
    if (kind === 'import' && rest.length === 1) {
      const info = await context.call('imports.get', { importId: rest[0]! });
      const what = `Import ${info.label}`;
      if (info.status === 'ready') return { status: WAITING, approvalId, what };
      if (info.status === 'accepted') return { status: 'approved', approvalId, what, result: { suiteId: info.suiteId } };
      if (info.status === 'discarded') return { status: 'rejected', approvalId, what };
      return gone(`The import is ${info.status}.`);
    }
  } catch (error) {
    return gone((error as Error).message);
  }
  return gone(`${approvalId} isn't an approval id. Use the approvalId a tool returned.`);
}

/** Checks until the approval is decided, `waitMs` passes or the call is dropped. */
export async function waitForApproval(context: ServiceContext, asks: Asks, approvalId: string, waitMs: number, signal: AbortSignal): Promise<Checked> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const checked = await checkApproval(context, asks, approvalId);
    if (checked.status !== WAITING || Date.now() >= deadline || signal.aborted) return checked;
    await new Promise((resolve) => setTimeout(resolve, Math.min(1_000, Math.max(0, deadline - Date.now()))));
  }
}
