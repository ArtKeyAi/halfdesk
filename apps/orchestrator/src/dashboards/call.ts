import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkCall, type CallFacts, type CheckedCall } from '@halfdesk/dashboard/check';
import { deleteFile, forDashboard, listFiles, netEntry, netFetch, readBytes, readText, scrub, type Secrets, withFields, writeBytes, writeText } from '@halfdesk/host';
import { loadSuite } from '@halfdesk/suite';
import { dashboardSdk, RpcError, type CollectionInfo, type DashboardSuite, type SuiteDetail } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import { effectiveFor, pinSafety, safetyFile } from '../suites/safety';
import { outcomesSpec } from '../records';
import { readSetup } from '../suites/setup';
import type { DecideGate } from '../runs';
import { declaredKeyValues } from '../runs/keys';
import type { DevHooks } from '../devmode/log';

/**
 * `dashboards.call` (M5 "The message path"): a frame's SDK call, checked with `checkCall` against its suite, run on
 * the existing services or the dashboard's own (files, network), and shaped by the SDK's result schema, so nothing
 * the dashboard shouldn't see (folder paths, key values, setup values) gets out. Every service call it makes carries
 * the dashboard as its origin (M5b): runs record `startedBy: dashboard`, records are written by the dashboard, and
 * a gate it decides (any kind, since 2026-11-30) is recorded as decided from the dashboard.
 */

/** Dashboard messages to the chat are marked, so the agent and the user see where they came from. */
export const FROM_DASHBOARD = '[From the dashboard]';
/** The most chat items `chat.get` returns: the latest ones. */
const CHAT_ITEMS = 200;
const DASHBOARD: CallOrigin = { by: 'dashboard' };

/** This suite's run ids: the folders under `<data>/runs/<suiteId>/`. */
export function runIdsOf(dataDir: string, suiteId: string): string[] {
  try {
    return readdirSync(join(dataDir, 'runs', suiteId), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

export function dashboardSuite(detail: SuiteDetail, collections: CollectionInfo[], bundles: NonNullable<DashboardSuite['bundles']> = []): DashboardSuite {
  return {
    id: detail.id,
    name: detail.name,
    description: detail.description,
    state: detail.state,
    mode: detail.settings.mode,
    needsSetup: detail.needsSetup,
    inputs: detail.inputs,
    parameters: detail.declares.parameters,
    keys: detail.declares.keys.map((key) => key.name),
    workflows: detail.workflows,
    agents: detail.agents,
    collections,
    bundles,
  };
}

export interface CallDeps {
  context: ServiceContext;
  /** The runs' own gate decision, which records that a dashboard decided. */
  decide: DecideGate;
  /** The key values to scrub from what goes back to the frame. */
  secrets(suiteId: string): Promise<Secrets>;
  /** A file the dashboard wrote, with its bytes, or deleted (null), by its path in the folder: its frame lists files again. */
  filesChanged(suiteId: string, path: string, data: Buffer | null): void;
  /** M8b: the developer log, which takes each `net.fetch` while the suite is in developer mode. */
  dev?: DevHooks;
}

type Request = { suiteId: string; method: string; params: unknown };

/**
 * What the call is checked against. The safety facts (reserved keys, confirmed key domains) are read for `net.fetch`
 * only, and a run's pending gates for `runs.decide` and `approvals.show` only: the other calls don't need them.
 */
async function callFacts(context: ServiceContext, detail: SuiteDetail, request: Request): Promise<CallFacts> {
  const runIds = runIdsOf(context.dataDir, detail.id);
  const facts: CallFacts = {
    inputs: detail.inputs,
    parameters: detail.declares.parameters,
    keys: detail.declares.keys.map((key) => key.name),
    services: (detail.declares.onboarding?.services ?? []).map((service) => service.id),
    actions: [],
    bundles: [],
    domains: detail.declares.domains.map((domain) => domain.host),
    runIds,
    workflows: detail.workflows.map((workflow) => ({ id: workflow.id, inputs: workflow.inputs })),
    agents: detail.agents.map((agent) => agent.name),
    collections: [
      ...(detail.declares.collections ?? []).map(({ name, title, key, fields }) => ({ name, title, key, fields })),
      // M6: the reserved collection of recorded outcomes, readable like any other (writes go through outcomes.set).
      ...((detail.declares.outcomes ?? []).length > 0 ? [outcomesSpec(detail.declares.outcomes ?? [])] : []),
    ],
    reservedKeys: {},
    keyDomains: [],
    pendingGates: [],
    outcomes: detail.declares.outcomes ?? [],
    schedules: [],
  };
  if (request.method === 'net.fetch') {
    // A suite that doesn't load declares no keys (NO_DECLARES), so every key header is refused already.
    const loaded = await loadSuite(detail.folder);
    if (loaded.ok) {
      const safety = await effectiveFor(context.dataDir, detail.id, loaded.suite);
      facts.reservedKeys = Object.fromEntries(safety.reservedKeys);
      facts.keyDomains = [...safety.keyDomains];
    }
  }
  // M6d: the declared actions (with their inputs) and bundles, read for the calls that name one. A proposed schedule
  // may name an action too (QA 2026-12-02: without them, every action proposal was refused as "no action").
  if (['actions.run', 'schedules.propose', 'bundles.list', 'bundles.get'].includes(request.method)) {
    const loaded = await loadSuite(detail.folder);
    if (loaded.ok) {
      facts.actions = loaded.suite.actions.map(({ name, inputs }) => ({ name, inputs }));
      facts.bundles = loaded.suite.bundles.map((bundle) => bundle.name);
    }
  }
  if (request.method === 'schedules.pause' || request.method === 'schedules.remove') {
    // A schedule id names no suite: checkCall keeps the dashboard to its own suite's schedules.
    facts.schedules = (await context.call('schedules.list', { suiteId: detail.id }, DASHBOARD)).map(({ id, createdBy }) => ({ id, createdBy }));
  }
  const runId = (request.params as { runId?: unknown } | null)?.runId;
  if ((request.method === 'runs.decide' || request.method === 'approvals.show') && typeof runId === 'string' && runIds.includes(runId)) {
    const run = await context.call('runs.get', { runId }, DASHBOARD);
    facts.pendingGates = run.gates.filter((gate) => gate.state === 'pending').map((gate) => ({ runId, stepId: gate.stepId, kind: gate.spec.kind }));
  }
  return facts;
}

/**
 * Pins the safety settings of a suite that has none yet (one from before M5b), before the dashboard can change
 * anything: otherwise a dashboard could add its own host to `domains:` and have it pinned on the first `net.fetch`.
 */
async function ensurePinned(dataDir: string, detail: SuiteDetail): Promise<void> {
  if (existsSync(safetyFile(dataDir, detail.id))) return;
  const loaded = await loadSuite(detail.folder);
  if (loaded.ok) await pinSafety(dataDir, detail.id, loaded.suite);
}

export async function dashboardCall(deps: CallDeps, request: Request): Promise<unknown> {
  const { context } = deps;
  const { suiteId } = request;
  const detail = await context.call('suites.get', { suiteId }, DASHBOARD);
  await ensurePinned(context.dataDir, detail);
  const facts = await callFacts(context, detail, request);
  const checked = checkCall(facts, { method: request.method, params: request.params });
  if (!checked.ok) {
    // M8b: a refused `net.fetch` is a network entry too, with why it was refused.
    const fetch = request.method === 'net.fetch' ? dashboardSdk['net.fetch'].params.safeParse(request.params) : null;
    if (fetch?.success) deps.dev?.write(suiteId, netEntry(fetch.data, { error: checked.reason }, 0));
    throw new Error(checked.reason);
  }
  // Everything that goes back to the frame, results and errors alike, is scrubbed of key values.
  const secrets = await deps.secrets(suiteId);
  try {
    return scrub(dashboardSdk[checked.method].result.parse(await run(deps, detail, facts, checked)), secrets);
  } catch (error) {
    // The code stays, so the app can act on it (`requirements_missing` opens Connect); only the text is scrubbed.
    const message = scrub((error as Error).message, secrets);
    throw error instanceof RpcError ? new RpcError(error.code, message) : new Error(message);
  }
}

async function run(deps: CallDeps, detail: SuiteDetail, facts: CallFacts, checked: Extract<CheckedCall, { ok: true }>): Promise<unknown> {
  const { context } = deps;
  const suiteId = detail.id;
  const { folder } = detail;
  switch (checked.method) {
    case 'suite.get': {
      const collections = facts.collections.length > 0 ? await context.call('records.collections', { suiteId }, DASHBOARD) : [];
      // M6d: the declared bundles, so a dashboard (the run panel's "Open post") knows them without being told.
      const loaded = await loadSuite(detail.folder);
      const bundles = loaded.ok ? loaded.suite.bundles.map(({ name, title, key, collection }) => ({ name, title, key, collection })) : [];
      return dashboardSuite(detail, collections, bundles);
    }
    case 'runs.list':
      return (await context.call('runs.list', { suiteId }, DASHBOARD)).slice(0, checked.params.limit ?? 50);
    case 'runs.get':
      return context.call('runs.get', checked.params, DASHBOARD);
    case 'runs.start':
      return context.call('runs.start', { ...checked.params, suiteId }, DASHBOARD);
    case 'runs.task':
      return context.call('runs.task', { ...checked.params, suiteId }, DASHBOARD);
    case 'runs.stop':
      return context.call('runs.stop', checked.params, DASHBOARD);
    case 'runs.resume':
      return context.call('runs.resume', checked.params, DASHBOARD);
    // Any of the suite's pending gates, money, publish, send and delete included (2026-11-30); recorded as the dashboard's.
    case 'runs.decide':
      return deps.decide(checked.params, { byDashboard: true });
    // The app opens its own approval sheet for this (the renderer answers it); reaching here, there's nothing to do.
    case 'approvals.show':
    case 'connect.show':
    case 'setup.open':
      return {};
    case 'setup.get':
      return context.call('setup.get', { suiteId }, DASHBOARD);
    case 'setup.dismiss':
      return context.call('setup.dismiss', { suiteId, dismissed: checked.params.dismissed }, DASHBOARD);
    case 'setup.expand':
      return context.call('setup.expand', { suiteId, expanded: checked.params.expanded }, DASHBOARD);
    case 'runs.answer':
      return context.call('runs.answer', checked.params, DASHBOARD);
    case 'runs.feedback':
      return context.call('runs.feedback', checked.params, DASHBOARD);
    case 'runs.undo':
      return context.call('runs.undo', { suiteId }, DASHBOARD);
    case 'runs.estimate':
      return context.call('runs.estimate', { suiteId }, DASHBOARD);
    case 'files.list': {
      const files = await forDashboard(checked.params.glob ?? '.', () => listFiles(folder, checked.params.glob));
      return checked.params.fields ? withFields(folder, files) : files;
    }
    // M6d: documents, bundles and actions go to their services (tasks 1 and 2), as the dashboard. A dashboard's own
    // action is your click (`origin: user`): it never asks unless the action is gated.
    case 'documents.get':
      return context.call('documents.get', { ...checked.params, suiteId }, DASHBOARD);
    case 'bundles.list':
      return context.call('bundles.list', { ...checked.params, suiteId }, DASHBOARD);
    case 'bundles.get':
      return context.call('bundles.get', { ...checked.params, suiteId }, DASHBOARD);
    case 'actions.list':
      return context.call('actions.list', { suiteId }, DASHBOARD);
    case 'actions.run':
      return context.call('actions.run', { ...checked.params, suiteId, origin: 'user' }, DASHBOARD);
    case 'files.read': {
      const { path, maxBytes, as } = checked.params;
      return forDashboard(path, () => (as === 'bytes' ? readBytes(folder, path, maxBytes) : readText(folder, path, maxBytes)));
    }
    case 'files.write': {
      const { path, text, base64 } = checked.params;
      const data = base64 !== undefined ? Buffer.from(base64, 'base64') : Buffer.from(text ?? '', 'utf8');
      const file = await forDashboard(path, () => writeBytes(folder, path, data));
      deps.filesChanged(suiteId, file.path, data);
      return file;
    }
    case 'files.delete':
      await forDashboard(checked.params.path, () => deleteFile(folder, checked.params.path));
      deps.filesChanged(suiteId, checked.params.path, null);
      return {};
    case 'net.fetch': {
      // Only the named keys that aren't reserved are read at all (checkCall refused the reserved ones already).
      const named = new Set((checked.params.keyHeaders ?? []).map((header) => header.key));
      const declared = detail.declares.keys.filter((key) => named.has(key.name) && !Object.hasOwn(facts.reservedKeys, key.name));
      const { values } = await declaredKeyValues({ keys: declared }, readSetup(context.dataDir, suiteId), context.keychain);
      const started = performance.now();
      const ms = () => Math.round(performance.now() - started);
      try {
        const response = await netFetch(checked.params, values, facts.domains, facts.keyDomains);
        deps.dev?.write(suiteId, netEntry(checked.params, { status: response.status }, ms()));
        return response;
      } catch (error) {
        deps.dev?.write(suiteId, netEntry(checked.params, { error: (error as Error).message }, ms()));
        throw error;
      }
    }
    case 'files.open':
    case 'files.reveal':
      throw new Error(`${checked.method} is handled by the app: it resolves the path with dashboards.filePath and opens it itself.`);
    // Files from outside the suite go through the app's own dialogs (main), never through here.
    case 'files.import':
    case 'files.importDropped':
    case 'files.export':
    case 'files.openExported':
    case 'files.revealExported':
      throw new Error(`${checked.method} is handled by the app, through its own Open and Save dialogs.`);
    case 'parameters.get':
      return context.call('suites.parameters', { suiteId }, DASHBOARD);
    case 'parameters.save':
      return context.call('suites.setParameters', { suiteId, values: checked.params.values }, DASHBOARD);
    case 'changes.list':
      return context.call('suites.changes', { suiteId }, DASHBOARD);
    case 'changes.undo':
      return context.call('suites.undoChange', { suiteId, changeId: checked.params.changeId }, DASHBOARD);
    // Schedules (M6 decision 2): a dashboard proposes (off, never pre-approved), pauses, and removes only its own.
    case 'schedules.list':
      return context.call('schedules.list', { suiteId }, DASHBOARD);
    case 'schedules.propose':
      return context.call('schedules.create', { ...checked.params, suiteId, on: false }, DASHBOARD);
    case 'schedules.pause':
      return context.call('schedules.setOn', { scheduleId: checked.params.scheduleId, on: false }, DASHBOARD);
    case 'schedules.remove':
      await context.call('schedules.remove', checked.params, DASHBOARD);
      return {};
    case 'outcomes.get': {
      const run = await context.call('runs.get', checked.params, DASHBOARD);
      return { fields: facts.outcomes, values: run.outcome ?? {} };
    }
    case 'outcomes.set':
      return context.call('runs.outcome', checked.params, DASHBOARD);
    case 'rules.list':
      return { rules: (await context.call('rules.list', { suiteId }, DASHBOARD)).rules };
    case 'chat.get': {
      const chat = await context.call('chat.open', { chatId: suiteId }, DASHBOARD);
      return { busy: chat.busy, items: chat.items.slice(-CHAT_ITEMS) };
    }
    case 'chat.send':
      // The chat knows the turn came from a dashboard, so it can't decide an always-ask gate in it (D11).
      await context.call('chat.send', { chatId: suiteId, text: `${FROM_DASHBOARD} ${checked.params.text}` }, DASHBOARD);
      return {};
    case 'records.collections':
      return context.call('records.collections', { suiteId }, DASHBOARD);
    case 'records.list':
      return context.call('records.list', { ...checked.params, suiteId }, DASHBOARD);
    case 'records.get':
      return context.call('records.get', { ...checked.params, suiteId }, DASHBOARD);
    case 'records.upsert':
      return context.call('records.upsert', { ...checked.params, suiteId }, DASHBOARD);
    case 'records.delete':
      return context.call('records.delete', { ...checked.params, suiteId }, DASHBOARD);
    case 'records.history':
      return context.call('records.history', { ...checked.params, suiteId }, DASHBOARD);
  }
}
