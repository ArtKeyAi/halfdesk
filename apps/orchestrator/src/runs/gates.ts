import { scrub, type Secrets } from '@halfdesk/host';
import { ALLOWED_ACTION_PREFIX, allowedBy, type AllowRule, type ToolKind } from '@halfdesk/types';
import { randomUUID } from 'node:crypto';
import type { GateRecord, RunRecord } from '@halfdesk/suite';
import type { GateSpec, InputValues, RequestAnswer, RunRequest } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import { missingText, requirementsFor } from '../suites/requirements';
import { dashboardStarted, type GateDecision, type Live, type RunKit } from './kit';

/**
 * Gates (M5b D8, D11, M6d): every gated subagent, action and MCP tool passes through `passGate`, whoever starts it. The
 * gate spec comes from the pinned safety settings (`effectiveFor`), so a gate removed from the files still holds.
 */

/** The runs' kit by the service context, so `callUpstreamTool(ctx, …, runId)` can reach a live run's gates (M6d). */
const kits = new WeakMap<ServiceContext, RunKit>();

/** Notes the runs' kit for its context. `runTurn` and `passGate` call it; so should the runs service when it starts. */
export function bindKit(kit: RunKit): void {
  kits.set(kit.context, kit);
}

export const kitOf = (context: ServiceContext): RunKit | null => kits.get(context) ?? null;

/** Waits at a gate while the run is live; a second wait on the same gate shares the first. Stop counts as "stopped". */
export function waitForGate(kit: RunKit, record: RunRecord, state: Live, stepId: string): Promise<GateDecision> {
  const existing = state.gates.get(stepId);
  if (existing) return existing.promise;
  const { signal } = state.abort;
  let resolve!: (decision: GateDecision) => void;
  const promise = new Promise<GateDecision>((done) => (resolve = done));
  const onAbort = () => decide('stopped');
  const decide = (decision: GateDecision) => {
    if (!state.gates.has(stepId)) return;
    state.gates.delete(stepId);
    signal.removeEventListener('abort', onAbort);
    resolve(decision);
    if (decision !== 'stopped') syncWaiting(kit, record, state);
  };
  state.gates.set(stepId, { promise, decide });
  syncWaiting(kit, record, state);
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  return promise;
}

/** A live run is `waiting` while any gate waits, else `running`. */
function syncWaiting(kit: RunKit, record: RunRecord, state: Live): void {
  const next = state.gates.size > 0 ? 'waiting' : 'running';
  if (record.status === next || (record.status !== 'running' && record.status !== 'waiting')) return;
  record.status = next;
  kit.changed(record, true);
}

/**
 * `none`: no gate holds. `auto`: approved by the suite's "Approve all future runs" (`autoApprove`, M6d), which counts
 * as an approval everywhere, a dashboard-started run's reserved keys and servers included (`cleared`).
 */
export type GatePass = 'none' | 'approved' | 'auto' | 'rejected' | 'stopped';

/** What the run records for a gate the suite's setting approved. */
export const AUTO_APPROVED = 'Approved automatically (your setting)';

const passOf = (gate: GateRecord): GatePass => (gate.state === 'pending' ? 'stopped' : gate.state === 'rejected' ? 'rejected' : gate.decidedBy === 'auto' ? 'auto' : 'approved');

/** Why the run must stop before a gate: something it needs went missing since it started. Null when nothing did. */
async function missingBeforeGate(kit: RunKit, record: RunRecord, label: string): Promise<string | null> {
  const checked = await requirementsFor(kit.context, kit.entry(record.suiteId), kit.connect);
  const missing = checked?.items.filter((item) => item.state === 'missing') ?? [];
  return missing.length > 0 ? `Stopped before "${label}": the suite needs ${missingText(missing)}. Connect it, then resume the run.` : null;
}

/**
 * Passes a gate: at once when none holds or it was decided before (an approval survives a restart), else after the
 * user's decision, or at once when the user pre-approved the run or the suite approves automatically (`autoApprove`).
 * `gateId` names the gate in the run (M6d): `agent:<name>` and `mcp:<server>/<tool>` (once per run),
 * `action:<name>#<k>` and `mcp:<server>/<tool>#<k>` (once per call; `nextCallGateId`), or `approval-<n>`. What the
 * run needs is checked again first: when something went missing, the run stops before the gate is offered (or
 * approved), so nothing is approved or spent for something that can't start. Callers refuse changed pinned files first.
 * `onWait` runs only when the gate really waits for the user. `inputs`: an action call's, kept on the gate for its card.
 */
export async function passGate(
  kit: RunKit,
  record: RunRecord,
  state: Live,
  gateId: string,
  spec: GateSpec | null,
  onWait?: () => void,
  inputs?: InputValues,
): Promise<GatePass> {
  bindKit(kit);
  if (!spec) return 'none';
  const decided = record.gates.find((gate) => gate.stepId === gateId);
  if (decided?.state === 'approved' || decided?.state === 'rejected') return passOf(decided);
  const blocked = await missingBeforeGate(kit, record, spec.label ?? gateId);
  if (blocked) {
    state.blocked = blocked;
    state.abort.abort();
    return 'stopped';
  }
  // Looked up again after the wait: a call side by side may have offered (or had decided) this per-run gate meanwhile.
  const existing = record.gates.find((gate) => gate.stepId === gateId);
  if (existing?.state === 'approved' || existing?.state === 'rejected') return passOf(existing);
  const gate = existing ?? { stepId: gateId, spec, state: 'pending' as const, comment: null, decidedAt: null, ...(inputs ? { inputs } : {}) };
  if (!existing) record.gates.push(gate);
  if (preApprove(kit, record, gate)) {
    kit.changed(record);
    return passOf(gate);
  }
  if (!existing) kit.changed(record);
  onWait?.();
  return waitForGate(kit, record, state, gateId);
}

/**
 * In a run the user started with approval skipped, a pending gate is approved as it comes, recorded as pre-approved
 * (the caller saves the record). Only the user's own start sets `preApproved`; nothing an agent writes can. M6d: in a
 * run of a suite set to "Approve all future runs" (`autoApprove`, read when the run started), it's approved too,
 * recorded as "Approved automatically (your setting)".
 */
export function preApprove(kit: RunKit, record: RunRecord, gate: GateRecord): boolean {
  if (gate.state !== 'pending') return false;
  if (record.preApproved) {
    Object.assign(gate, { state: 'approved', decidedAt: kit.now(), byDashboard: false, decidedBy: 'preapproved' });
    logApproved(record, gate, 'approvals skipped for this run');
    return true;
  }
  if (record.autoApprove) {
    Object.assign(gate, { state: 'approved', comment: AUTO_APPROVED, decidedAt: kit.now(), byDashboard: false, decidedBy: 'auto' });
    logApproved(record, gate, 'Approve all future runs');
    return true;
  }
  return false;
}

/** Every gate approved without a click goes in the log too (the run's record keeps it for History). */
function logApproved(record: RunRecord, gate: GateRecord, why: string): void {
  console.log(`[orchestrator] Approved automatically (${why}): the ${gate.spec.kind} gate ${gate.stepId} of run ${record.id}.`);
}

/**
 * "Approve everything" (Connect round 2): in a run the user started with it, the agents' own permission cards and the
 * action cards are answered Allow by code as they come, each kept in the run's actions so History shows it. Only the
 * user's own start sets `all` (`preApprovalOf`), and a resume by anything else drops it with the rest of the skip.
 * Questions are never answered for the user: they ask for the user's own words, so they still wait.
 */
export const approvesAll = (record: RunRecord): boolean => record.preApproved?.all === true;

/** An auto-answered card's id in the run's actions, so History can tell it from a gated subagent or action. */
export const ALLOWED_PREFIX = ALLOWED_ACTION_PREFIX;
const ALLOWED_DETAIL_MAX = 160;

/**
 * Keeps an auto-answered card in the run's actions: what it allowed (`target`, the tool or action, and a short detail),
 * scrubbed of stored key values before it is cut, so a cut key can't slip past the scrub.
 */
export function noteAllowed(kit: RunKit, record: RunRecord, card: { requestId: string; target: string; title: string; detail: string | null }, secrets: Secrets): void {
  const parts = [card.title, card.detail ?? ''].map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const text = scrub([...new Set(parts)].join(' · '), secrets);
  const label = text.length > ALLOWED_DETAIL_MAX ? `${text.slice(0, ALLOWED_DETAIL_MAX - 1)}…` : text;
  const action = { gateId: `${ALLOWED_PREFIX}${card.requestId}`, target: card.target, kind: 'approval' as const, label: label || null, approvedBy: 'preapproved' as const, at: kit.now() };
  record.actions = [...(record.actions ?? []), action];
  kit.changed(record);
}

/**
 * The next per-call gate id of a target (`action:<name>` or `mcp:<server>/<tool>`): one more than the highest so far,
 * so a rejected-and-dropped one is never reused. `taken`: ids handed out but not on the record yet (calls side by side).
 */
export function nextCallGateId(record: RunRecord, target: string, taken: Iterable<string> = []): string {
  const prefix = `${target}#`;
  const numbers = [...record.gates.map((gate) => gate.stepId), ...taken].map((id) => (id.startsWith(prefix) ? Number(id.slice(prefix.length)) || 0 : 0));
  return `${prefix}${Math.max(0, ...numbers) + 1}`;
}

/**
 * Whether a holder may now get its own reserved keys and servers: once its gate is approved, by a click or by "Approve
 * all future runs" (the user's decision of 2026-11-30: Approve all covers a dashboard-started run too), or when no gate
 * holds, except in a dashboard-started run.
 */
export function cleared(record: RunRecord, pass: GatePass): boolean {
  return pass === 'approved' || pass === 'auto' || (pass === 'none' && !dashboardStarted(record));
}

/** Audits a gated subagent or action that runs (M5b D7): the undo confirm names it. */
export function noteAction(kit: RunKit, record: RunRecord, options: { gateId: string; target: string; spec: GateSpec | null; pass: GatePass }): void {
  const { gateId, target, spec, pass } = options;
  if (!spec || (record.actions ?? []).some((action) => action.gateId === gateId)) return;
  const decidedBy = pass === 'approved' || pass === 'auto' ? record.gates.find((gate) => gate.stepId === gateId)?.decidedBy : null;
  const approvedBy = decidedBy === 'schedule' ? null : (decidedBy ?? null);
  record.actions = [...(record.actions ?? []), { gateId, target, kind: spec.kind, label: spec.label, approvedBy, at: kit.now() }];
  kit.changed(record);
}

/**
 * M9: the suite's "Allowed without asking" rule that answers an agent's permission prompt at once, or null. A command is
 * matched by its first words (a chained one never matches); any other tool by its name.
 */
export function allowedRule(kit: RunKit, record: RunRecord, request: { toolName: string; kind: ToolKind; detail: string | null }): AllowRule | null {
  const command = request.kind === 'execute' ? request.detail : null;
  return allowedBy(kit.entry(record.suiteId).settings.allowed, { kind: 'tool', name: request.toolName, command });
}

/** What the run's actions keep for a prompt a rule allowed: what was asked, and the rule's label. */
export const allowedCard = (requestId: string, request: { toolName: string; title: string; detail: string | null }, rule: AllowRule) => ({
  requestId,
  target: `tool:${request.toolName}`,
  title: request.title,
  detail: [request.detail, `allowed without asking (${rule.label})`].filter(Boolean).join(' · '),
});

/**
 * A card in the run that asks before something runs (M5b D6: an agent's tracked action in Manual), answered through
 * `runs.answer`. Resolves with the answer, or "stopped". M9: one the suite's "Allowed without asking" covers is allowed
 * at once, and kept in the run's actions.
 */
export function askCard(kit: RunKit, record: RunRecord, state: Live, request: Omit<Extract<RunRequest, { type: 'permission' }>, 'requestId'>): Promise<RequestAnswer | 'stopped'> {
  const { signal } = state.abort;
  if (signal.aborted) return Promise.resolve('stopped');
  const rule = allowedRule(kit, record, request);
  if (rule) {
    // The card is scrubbed already.
    noteAllowed(kit, record, allowedCard(`${request.stepId}:${randomUUID().slice(0, 8)}`, request, rule), []);
    return Promise.resolve({ type: 'permission', decision: 'allow' });
  }
  return new Promise((resolve) => {
    const open = {
      request: { ...request, requestId: `${request.stepId}:${randomUUID().slice(0, 8)}` },
      session: null,
      agentRequestId: null,
      answer: async (reply: RequestAnswer) => settle(reply),
    };
    const onAbort = () => settle('stopped');
    const settle = (reply: RequestAnswer | 'stopped') => {
      signal.removeEventListener('abort', onAbort);
      state.requests = state.requests.filter((entry) => entry !== open);
      kit.emitRun(record);
      resolve(reply);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    state.requests.push(open);
    kit.emitRun(record);
  });
}
