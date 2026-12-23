import { checkCall, type CallFacts, type CheckedCall } from '@halfdesk/dashboard/check';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  deleteFile,
  existingPath,
  forDashboard,
  importFiles,
  listFiles,
  netEntry,
  netFetch,
  readBytes,
  readParameters,
  readText,
  safeFileName,
  scrub,
  summarize,
  withFields,
  writeBytes,
  writeText,
  type Secrets,
} from '@halfdesk/host';
import {
  actionInfo,
  bundleItem,
  listBundle,
  loadSuite,
  OUTCOMES_COLLECTION,
  parseRules,
  readAppFiles,
  readDocument,
  workflowInfo,
  type CollectionSpec,
  type Suite,
  setupState,
} from '@halfdesk/suite';
import { BUNDLED_CATALOG, catalogService, dashboardSdk, FileAccept, type DashboardFrameEvent, type DevLogInput, type ImportedFile, type InputValues, type RecordLink, type SetupState } from '@halfdesk/types';
import { z } from 'zod';
import { executeAction, prepareAction, safetyOf, type ActionOutcome, type PreparedAction } from './actions';
import type { DevKeys } from './keys';
import { createDevRecords, outcomesSpec } from './records';
import { createRuns, DEV_SUITE_ID, type PendingGate } from './runs';
import { createSimulated } from './simulated';

/**
 * The dev host: answers a dashboard's SDK calls the way the app's `dashboardCall` does
 * (`apps/orchestrator/src/dashboards/call.ts`): the call's facts from `loadSuite`, the same `checkCall`, the method,
 * then the result parsed with `dashboardSdk`'s schema and scrubbed of key values. Data methods are real, on the
 * scratch copy; workflows, tasks, chat, schedules and changes are simulated. Every call is logged.
 */

export interface DevHostOptions {
  /** The scratch copy. */
  folder: string;
  /** Where exports are saved: the app's Save dialog stands in here (`.halfdesk-dev/exports`). */
  exports: string;
  /** Key values for the declared keys (placeholders unless keys.env sets them). */
  keys: (declared: readonly string[]) => DevKeys;
  log: (entry: DevLogInput) => void;
  /** An event for the frame. */
  emit: (event: DashboardFrameEvent) => void;
  /** The pending gates changed: the page's approval sheet shows them. */
  gatesChanged?: (pending: PendingGate[]) => void;
  /** `approvals.show`: the page brings its approval sheet up on that gate. */
  showSheet?: (gate: { runId: string; stepId: string }) => void;
  /** One simulated beat, in ms. */
  pace?: number;
}

type Checked = Extract<CheckedCall, { ok: true }>;

const DASHBOARD_AUTHOR = { kind: 'dashboard' as const, runId: null, stepId: null };

export function createDevHost(options: DevHostOptions) {
  const { folder, log, emit } = options;
  const pace = options.pace ?? 600;
  let suite: Suite | null = null;
  let declared: string[] = [];

  const specsOf = (loaded: Suite): CollectionSpec[] => {
    const outcomes = loaded.declares.outcomes ?? [];
    return outcomes.length > 0 ? [...loaded.collections, outcomesSpec(outcomes)] : loaded.collections;
  };
  const loadedSuite = () => {
    if (!suite) throw new Error("The suite hasn't loaded yet.");
    return suite;
  };

  const records = createDevRecords({ folder, specs: () => (suite ? specsOf(suite) : []), changed: (collection) => emit({ type: 'records', collection }) });
  const runs = createRuns({
    suite: loadedSuite,
    emit,
    log,
    gatesChanged: (pending) => options.gatesChanged?.(pending),
    removeRunLogs: (run) => records.removeRunLogs(run),
    pace,
  });
  const simulated = createSimulated({ folder, emit, pace });
  /** What this session's exports wrote: open and reveal take only these. */
  const exported = new Set<string>();

  async function load(): Promise<Suite> {
    const loaded = await loadSuite(folder);
    if (!loaded.ok) throw new Error(`The suite doesn't load: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
    suite = loaded.suite;
    declared = suite.declares.keys.map((key) => key.name);
    return suite;
  }

  const keys = () => options.keys(declared);

  function factsOf(loaded: Suite, method: string, params: unknown): CallFacts {
    const safety = safetyOf(loaded);
    const runId = (params as { runId?: unknown } | null)?.runId;
    const gated = (method === 'runs.decide' || method === 'approvals.show') && typeof runId === 'string' && runs.ids().includes(runId);
    return {
      inputs: loaded.inputs,
      parameters: loaded.declares.parameters,
      keys: declared,
      services: (loaded.declares.onboarding?.services ?? []).map((service) => service.id),
      domains: loaded.declares.domains.map((domain) => domain.host),
      actions: loaded.actions.map(({ name, inputs }) => ({ name, inputs })),
      bundles: loaded.bundles.map((bundle) => bundle.name),
      runIds: runs.ids(),
      workflows: loaded.workflows.map((workflow) => ({ id: workflow.id, inputs: workflow.inputs })),
      agents: loaded.agents.map((agent) => agent.name),
      collections: specsOf(loaded),
      reservedKeys: Object.fromEntries(safety.reservedKeys),
      // No pins in dev: every declared domain counts as confirmed.
      keyDomains: [...safety.keyDomains],
      pendingGates: gated ? runs.get(runId).gates.filter((gate) => gate.state === 'pending').map((gate) => ({ runId, stepId: gate.stepId, kind: gate.spec.kind })) : [],
      outcomes: loaded.declares.outcomes ?? [],
      schedules: simulated.schedules().map(({ id, createdBy }) => ({ id, createdBy })),
    };
  }

  /** Runs an action as the dashboard's click: quick inline, otherwise as a run that waits at its gate, if any. */
  async function runAction(loaded: Suite, name: string, inputs: InputValues, record: RecordLink | undefined) {
    const prepared = prepareAction(loaded, records, { name, inputs, record });
    if (prepared.quick) {
      const outcome = await execute(loaded, prepared, { approved: false, run: null });
      return { kind: 'quick', ok: outcome.ok, summary: outcome.summary, output: outcome.output, records: outcome.changes.length, error: outcome.error };
    }
    const run = runs.startAction({
      name,
      title: prepared.action.title,
      gate: prepared.gate,
      inputs: prepared.inputs,
      record: record ?? null,
      work: async (current, approved) => {
        const outcome = await execute(loadedSuite(), prepared, { approved, run: { id: current.id, number: current.number } });
        return { ok: outcome.ok, summary: outcome.summary, error: outcome.error, changed: outcome.changes.length > 0 };
      },
    });
    return { kind: 'run', run };
  }

  function execute(loaded: Suite, prepared: PreparedAction, { approved, run }: { approved: boolean; run: { id: string; number: number } | null }): Promise<ActionOutcome> {
    const by = run ? { kind: 'script' as const, runId: run.id, stepId: 'action' } : DASHBOARD_AUTHOR;
    return executeAction({ folder, suite: loaded, prepared, keys: keys(), records, approved, run, by, log });
  }

  async function fetchFor(params: Extract<Checked, { method: 'net.fetch' }>, facts: CallFacts) {
    const named = new Set((params.params.keyHeaders ?? []).map((header) => header.key));
    const values = Object.fromEntries(Object.entries(keys().values).filter(([name]) => named.has(name) && !Object.hasOwn(facts.reservedKeys, name)));
    const started = Date.now();
    try {
      const result = await netFetch(params.params, values, facts.domains, facts.keyDomains);
      log(netEntry(params.params, { status: result.status }, Date.now() - started));
      return result;
    } catch (error) {
      log(netEntry(params.params, { error: (error as Error).message }, Date.now() - started));
      throw error;
    }
  }

  async function dispatch(loaded: Suite, facts: CallFacts, checked: Checked): Promise<unknown> {
    switch (checked.method) {
      case 'suite.get':
        return {
          id: DEV_SUITE_ID,
          name: loaded.name,
          description: loaded.description,
          state: 'idle',
          mode: 'manual',
          needsSetup: false,
          inputs: loaded.inputs,
          parameters: loaded.declares.parameters,
          keys: declared,
          workflows: loaded.workflows.map(workflowInfo),
          agents: loaded.agents.map(({ name, description }) => ({ name, description })),
          collections: records.collections(),
          bundles: loaded.bundles.map(({ name, title, key, collection }) => ({ name, title, key, collection })),
        };
      case 'runs.list':
        return runs.list(checked.params.limit);
      case 'runs.get':
        return runs.get(checked.params.runId);
      case 'runs.start':
        return runs.startWorkflow(checked.params);
      case 'runs.task':
        return runs.startTask(checked.params);
      case 'runs.stop':
        return runs.stop(checked.params.runId);
      case 'runs.resume':
        return runs.resume(checked.params.runId);
      case 'approvals.show':
        options.showSheet?.(checked.params);
        return {};
      // The app's Connect, where the user pastes a key: the dev page has none (keys come from keys.env).
      case 'connect.show':
        return {};
      // M11: the setup as a first open shows it, with services connected by key from keys.env. The dev page's /setup
      // previews the chat itself; opening it and dismissing the checklist show in the calls log only.
      case 'setup.get':
        return devSetup(loaded, new Set(keys().real));
      case 'setup.open':
      case 'setup.dismiss':
      case 'setup.expand':
        return {};
      case 'runs.decide':
        return runs.decide(checked.params.runId, checked.params.stepId, checked.params.decision, checked.params.comment, 'dashboard');
      case 'runs.answer':
        runs.answer(checked.params.runId, checked.params.requestId);
        return {};
      case 'runs.feedback':
        return runs.feedback(checked.params.runId, checked.params.verdict, checked.params.comment);
      case 'runs.undo':
        return runs.undo();
      case 'runs.estimate':
        return runs.estimate(checked.params.workflow);
      case 'files.list': {
        const files = await forDashboard(checked.params.glob ?? '.', () => listFiles(folder, checked.params.glob));
        return checked.params.fields ? withFields(folder, files) : files;
      }
      case 'documents.get':
        return forDashboard(checked.params.path, () => readDocument(folder, checked.params.path, checked.params.maxBytes));
      case 'bundles.list':
      case 'bundles.get': {
        const spec = loaded.bundles.find((bundle) => bundle.name === checked.params.name);
        if (!spec) throw new Error(`There is no bundle "${checked.params.name}" in suite.yaml.`);
        const rows = spec.collection ? records.rows(spec.collection) : undefined;
        return checked.method === 'bundles.list' ? listBundle(folder, spec, rows) : bundleItem(folder, spec, checked.params.key, rows);
      }
      case 'actions.list':
        return loaded.actions.map(actionInfo);
      case 'actions.run':
        return runAction(loaded, checked.params.name, checked.params.inputs, checked.params.record);
      case 'files.read': {
        const { path, maxBytes, as } = checked.params;
        return forDashboard(path, () => (as === 'bytes' ? readBytes(folder, path, maxBytes) : readText(folder, path, maxBytes)));
      }
      case 'files.write': {
        const { path, text, base64 } = checked.params;
        const file = await forDashboard(path, () => (base64 !== undefined ? writeBytes(folder, path, Buffer.from(base64, 'base64')) : writeText(folder, path, text ?? '')));
        emit({ type: 'changed', what: 'files' });
        return file;
      }
      case 'files.delete':
        await forDashboard(checked.params.path, () => deleteFile(folder, checked.params.path));
        emit({ type: 'changed', what: 'files' });
        return {};
      case 'net.fetch':
        return fetchFor(checked, facts);
      // The app opens the file or its folder; dev only logs the call.
      case 'files.open':
      case 'files.reveal':
        return {};
      // The page picks or takes the drop and sends the bytes to `importUploads`; a call that gets here has none.
      case 'files.import':
      case 'files.importDropped':
        throw new Error(`${checked.method} goes through the dev page, which sends the files' bytes.`);
      // No Save dialog in dev: an export is saved in .halfdesk-dev/exports, under its suggested name.
      case 'files.export': {
        const { name, text, base64, from } = checked.params;
        mkdirSync(options.exports, { recursive: true });
        const target = join(options.exports, safeFileName(name));
        if (from !== undefined) await forDashboard(from, () => copyFileSync(existingPath(folder, from), target));
        else writeFileSync(target, base64 !== undefined ? Buffer.from(base64, 'base64') : (text ?? ''));
        exported.add(resolve(target));
        return { path: target };
      }
      case 'files.openExported':
      case 'files.revealExported':
        if (!exported.has(resolve(checked.params.path))) throw new Error('Only a file this dashboard exported can be opened or shown.');
        return {};
      case 'parameters.get':
        return readParameters(folder, loaded.declares.parameters);
      case 'parameters.save':
        return simulated.saveParameters(checked.params.values);
      case 'changes.list':
        return simulated.changes();
      case 'changes.undo':
        return simulated.undoChange(checked.params.changeId);
      case 'schedules.list':
        return simulated.schedules();
      case 'schedules.propose':
        return simulated.proposeSchedule(checked.params);
      case 'schedules.pause':
        return simulated.pauseSchedule(checked.params.scheduleId);
      case 'schedules.remove':
        simulated.removeSchedule(checked.params.scheduleId);
        return {};
      case 'outcomes.get':
        return { fields: facts.outcomes, values: runs.get(checked.params.runId).outcome ?? {} };
      case 'outcomes.set': {
        const run = runs.setOutcome(checked.params.runId, checked.params.values);
        const meta = { ...(run.workflow ? { _workflow: run.workflow } : {}), ...(run.record ? { _record: `${run.record.collection}/${run.record.id}` } : {}) };
        await records.write(OUTCOMES_COLLECTION, { op: 'upsert', id: run.id, fields: { ...checked.params.values, ...meta } }, DASHBOARD_AUTHOR, null, true);
        return run;
      }
      case 'rules.list':
        return { rules: parseRules(readAppFiles(folder).rules ?? '').rules };
      case 'chat.get':
        return simulated.chat();
      case 'chat.send':
        simulated.chatSend(checked.params.text);
        return {};
      case 'records.collections':
        return records.collections();
      case 'records.list':
        return records.list(checked.params);
      case 'records.get':
        return records.get(checked.params.collection, checked.params.id);
      case 'records.upsert':
        return records.write(checked.params.collection, { op: 'upsert', id: checked.params.id, fields: checked.params.fields }, DASHBOARD_AUTHOR, null);
      case 'records.delete':
        await records.write(checked.params.collection, { op: 'delete', id: checked.params.id }, DASHBOARD_AUTHOR, null);
        return {};
      case 'records.history':
        return records.history(checked.params);
    }
  }

  return {
    /** One SDK call from the dashboard: checked, answered, parsed, scrubbed and logged. Throws with the message the frame gets. */
    async call(method: string, params: unknown): Promise<unknown> {
      const started = Date.now();
      let secrets: Secrets = keys().secrets;
      try {
        const loaded = await load();
        secrets = keys().secrets;
        const facts = factsOf(loaded, method, params);
        const checked = checkCall(facts, { method, params });
        if (!checked.ok) {
          const fetch = method === 'net.fetch' ? dashboardSdk['net.fetch'].params.safeParse(params ?? {}) : null;
          if (fetch?.success) log(netEntry(fetch.data, { error: checked.reason }, 0));
          throw new Error(checked.reason);
        }
        const result = scrub(dashboardSdk[checked.method].result.parse(await dispatch(loaded, facts, checked)), secrets);
        log({ type: 'call', method, params: summarize(params ?? {}), ok: true, result: summarize(result), error: null, ms: Date.now() - started });
        return result;
      } catch (error) {
        const message = scrub(error instanceof Error ? error.message : String(error), secrets);
        log({ type: 'call', method, params: summarize(params ?? {}), ok: false, result: null, error: message, ms: Date.now() - started });
        throw new Error(message);
      }
    },
    /**
     * The dev page's stand-in for the app's Open dialog and a drop: the files the person picked or dropped there, as
     * base64, copied into the scratch copy's inbox/ the way the app imports them (safe names, never overwriting).
     */
    async importUploads(method: string, files: unknown, accept: unknown): Promise<ImportedFile[]> {
      const started = Date.now();
      const dir = mkdtempSync(join(tmpdir(), 'halfdesk-import-'));
      const params = { files: [] as string[], accept: [] as string[] };
      try {
        const uploads = z.array(z.object({ name: z.string().min(1).max(255), base64: z.string() })).max(100).parse(files);
        params.files = uploads.map((upload) => upload.name);
        params.accept = FileAccept.parse(accept ?? []);
        // Each in a folder of its own, so two files with one name both arrive under it.
        const sources = uploads.map((upload, index) => {
          const source = join(dir, String(index), basename(upload.name.replaceAll('\\', '/')) || 'file');
          mkdirSync(join(dir, String(index)));
          writeFileSync(source, Buffer.from(upload.base64, 'base64'));
          return source;
        });
        const imported = await importFiles(folder, sources, params.accept);
        emit({ type: 'changed', what: 'files' });
        log({ type: 'call', method, params: summarize(params), ok: true, result: summarize(imported), error: null, ms: Date.now() - started });
        return imported;
      } catch (error) {
        const message = error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message;
        log({ type: 'call', method, params: summarize(params), ok: false, result: null, error: message, ms: Date.now() - started });
        throw new Error(message);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    /** A person's click in the dev page's approval sheet. */
    decide(runId: string, stepId: string, decision: 'approve' | 'reject'): void {
      runs.decide(runId, stepId, decision, undefined, 'host');
    },
    pending: () => runs.pending(),
    /** The key values to keep out of the log and the page. */
    secrets: (): Secrets => keys().secrets,
    /** For `run`: the action checked and ready, without running it. */
    async prepare(name: string, inputs: InputValues, record: RecordLink | undefined): Promise<{ suite: Suite; prepared: PreparedAction }> {
      const loaded = await load();
      return { suite: loaded, prepared: prepareAction(loaded, records, { name, inputs, record }) };
    },
    /** For `run`: runs a prepared action that isn't gated, its record changes going to the day's edits log. */
    execute: (loaded: Suite, prepared: PreparedAction) => execute(loaded, prepared, { approved: false, run: null }),
    dispose(): void {
      runs.dispose();
      simulated.dispose();
    },
  };
}

export type DevHost = ReturnType<typeof createDevHost>;

/**
 * M11: the setup a first open shows, with no progress yet and a service connected when keys.env has all its keys. M12:
 * the browser shows as not connected yet (the dev server doesn't drive one).
 */
export function devSetup(loaded: Suite, real: ReadonlySet<string>): SetupState {
  const onboarding = loaded.declares.onboarding;
  const services = (onboarding?.services ?? []).map((service) => {
    const entry = catalogService(BUNDLED_CATALOG, service.id);
    const via = service.keys.length > 0 && service.keys.every((name) => real.has(name)) ? ('key' as const) : null;
    return { service, entry, title: service.title ?? entry?.title ?? service.id, via };
  });
  const store = { later: [], done: [], laterSteps: [], answers: {}, features: null, opened: false, skipped: false, dismissed: false };
  const profile = { name: '', website: '', description: '', country: '', currency: '', language: '' };
  return setupState({ suiteId: DEV_SUITE_ID, onboarding, services, store, profile, browser: loaded.declares.browser ? { connected: false } : null });
}
