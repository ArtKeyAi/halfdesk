import { z } from 'zod';
import { AgentEvent, AgentId, PermissionMode, RequestAnswer, RouteInfo, Tier } from './agents';
import {
  ChatItem,
  FeedbackVerdict,
  InputField,
  OutcomeValues,
  InputValues,
  SuiteId,
  SuiteState,
  RunId,
  RunInfo,
  RecordLink,
  ShortId,
  StepEstimate,
  Usage,
  WorkflowInfo,
} from './suites';
import { ActionInfo, ActionResult } from './actions';
import { SetupState } from './services';
import { BundleDetail, BundleItem, DashboardFile, DocumentInfo } from './bundles';
import { CollectionInfo, CollectionName, RecordFields, RecordId, recordsApi, RecordWhere } from './records';
import { Schedule, ScheduleId, ScheduleTarget } from './schedules';
import { ExportSource, FileAccept, ImportedFile, ImportOptions, IMPORT_FILES_MAX } from './transfer';
import type { Contract } from './rpc';

/**
 * Dashboards and the app's own edits to a suite (M5). "Create dashboard", a dashboard change and a parameter save
 * are edit jobs: an agent works on a staged copy, code checks the result and commits it as one change you can undo.
 */

// ---- Edit jobs and changes --------------------------------------------------------------------

export const EditKind = z.enum(['create', 'dashboard', 'parameters']);
export type EditKind = z.infer<typeof EditKind>;

export const EditJobStatus = z.enum(['working', 'done', 'failed', 'stopped']);
export type EditJobStatus = z.infer<typeof EditJobStatus>;

export const EditJob = z.object({
  id: ShortId,
  suiteId: SuiteId,
  kind: EditKind,
  status: EditJobStatus,
  /** What the user asked for (a dashboard change), or a short description of the parameter change. */
  request: z.string().nullable(),
  agentId: AgentId,
  /** The strength floor the job asked for. M6b shows `modelLabel` instead, never the tier. */
  tier: Tier,
  /** M6b: the model it runs on and why. Absent in older jobs; null for a parameters save code made alone. */
  route: RouteInfo.nullable().optional(),
  /**
   * A parameters save: why an agent works on it, in one line ("Updating 2 lines in the suite that still say the old
   * value."), or null when code saves the values alone (nothing in the suite states an old value).
   */
  updating: z.string().nullable().optional(),
  /** The latest progress lines, oldest first. */
  progress: z.array(z.string()),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  /** Why it failed, in plain words (a system error that writing the suite's folder hit says what to do). */
  error: z.string().nullable(),
  /** The system's own text behind a plain `error` (`EPERM: operation not permitted, open '…'`), for Details. */
  errorDetail: z.string().nullable().optional(),
  /** The change it made, once done. */
  changeId: ShortId.nullable(),
  /** M6: the review a chat change parked (Keep or Discard), instead of a change. */
  reviewId: ShortId.nullable().optional(),
  /** Create only: the agent's dashboard didn't build, so the template stayed. */
  fellBack: z.boolean(),
  /** Create only (M5b): the dashboard has at least one page made for this suite, beyond the template's. */
  tailored: z.boolean().optional(),
  usage: Usage.nullable(),
});
export type EditJob = z.infer<typeof EditJob>;

/**
 * Every kind of change in a suite's history (M6 adds all but M5's three):
 * - `rule`, `consolidate`: the learning loop;
 * - `rules`: your own edit of the rules list;
 * - `edit`: the editor;
 * - `chat`: a chat edit you kept;
 * - `dashboardFiles`: a dashboard's own file writes, gathered into one change.
 * M6b adds:
 * - `suggestion`: a suggested dashboard update you accepted;
 * - `retire`: the app removed a dashboard made from the old generic template (decision 2).
 * M6c adds:
 * - `context`: a change to the suite's or a step's context (notes, files, pages).
 */
export const ChangeKind = z.enum([
  'create',
  'dashboard',
  'parameters',
  'rule',
  'consolidate',
  'rules',
  'edit',
  'chat',
  'dashboardFiles',
  'suggestion',
  'retire',
  'context',
]);
export type ChangeKind = z.infer<typeof ChangeKind>;

/** Who made a change. */
export const ChangeAuthor = z.enum(['you', 'chat', 'dashboard', 'learned', 'agent']);
export type ChangeAuthor = z.infer<typeof ChangeAuthor>;

export const ChangedPath = z.object({ path: z.string(), change: z.enum(['added', 'modified', 'deleted']) });
export type ChangedPath = z.infer<typeof ChangedPath>;

/** One versioned edit the app made to a suite's folder. Newest first in lists. */
export const SuiteChange = z.object({
  id: ShortId,
  kind: ChangeKind,
  /** M6. Absent in older records. */
  by: ChangeAuthor.optional(),
  /** What changed, in a sentence (from the agent, or the app). */
  summary: z.string(),
  request: z.string().nullable(),
  files: z.array(ChangedPath),
  at: z.number(),
  agentId: AgentId.nullable(),
  tier: Tier.nullable(),
  /** M6b: the model's name, for changes an agent made. Absent in older records. */
  modelLabel: z.string().nullable().optional(),
  /** The model's id, which names its provider on the model providers' engine ("ollama/qwen3:8b"). Absent in older records. */
  model: z.string().nullable().optional(),
  usage: Usage.nullable(),
  undone: z.boolean(),
  /** True while it can be undone (M6: any change not undone yet; a clash with later edits is refused then). */
  canUndo: z.boolean(),
});
export type SuiteChange = z.infer<typeof SuiteChange>;

export const SuiteParameters = z.object({ fields: z.array(InputField), values: InputValues });
export type SuiteParameters = z.infer<typeof SuiteParameters>;

// ---- The dashboard's build --------------------------------------------------------------------

export const BuildProblem = z.object({
  /** Relative to the suite folder. */
  file: z.string(),
  line: z.number().int().nullable(),
  message: z.string(),
});
export type BuildProblem = z.infer<typeof BuildProblem>;

/** `none`: no `dashboard/` folder (the suite is Imported, not Created). `failed` may still show an older good build. */
export const DashboardStatus = z.enum(['none', 'building', 'ready', 'failed']);
export type DashboardStatus = z.infer<typeof DashboardStatus>;

export const DashboardInfo = z.object({
  suiteId: SuiteId,
  status: DashboardStatus,
  /** The build the frame shows: the last one that compiled. */
  buildId: z.string().nullable(),
  builtAt: z.number().nullable(),
  /** Why the latest build failed. */
  problems: z.array(BuildProblem),
  /** Things the latest build allowed but the agent should fix, such as unknown style classes. */
  warnings: z.array(BuildProblem),
  /** The edit job running on this suite, or the last one while it's fresh. */
  job: EditJob.nullable(),
  /** Nothing reaches the frame until the keyring's unlock prompt is answered (Linux): a key in it may be shown otherwise. */
  waitingForKeyring: z.boolean().optional(),
});
export type DashboardInfo = z.infer<typeof DashboardInfo>;

// ---- What a dashboard may ask (the SDK's calls) -----------------------------------------------

/** The suite as a dashboard sees it: no folder path, no keys, no setup values. */
export const DashboardSuite = z.object({
  id: SuiteId,
  name: z.string(),
  description: z.string().nullable(),
  state: SuiteState,
  mode: PermissionMode,
  needsSetup: z.boolean(),
  inputs: z.array(InputField),
  parameters: z.array(InputField),
  /** The keys the suite declares, by name only. `net.fetch` can put their values into a request's headers. */
  keys: z.array(z.string()),
  /** The workflows (saved tasks), `default` (the SOP) first when there is one. */
  workflows: z.array(WorkflowInfo).optional(),
  /** M5b: the subagents a task may use, from every workflow. */
  agents: z.array(z.object({ name: z.string(), description: z.string().nullable() })).optional(),
  /** M5b: the record collections, with their row counts. */
  collections: z.array(CollectionInfo).optional(),
  /**
   * M6d: the declared bundles: `name` for `useBundles`, `title`, `key` (the `{key}` segment's name, such as `slug`) and
   * the record collection whose rows are the items, if any.
   */
  bundles: z.array(z.object({ name: z.string(), title: z.string(), key: z.string(), collection: z.string().nullable() })).optional(),
});
export type DashboardSuite = z.infer<typeof DashboardSuite>;

/** The most a dashboard reads or writes in one call, and the most `net.fetch` returns. */
export const DASHBOARD_FILE_LIMIT = 5_000_000;
/** Base64 of `DASHBOARD_FILE_LIMIT` bytes: a binary `files.write` on the wire. */
export const DASHBOARD_BASE64_LIMIT = Math.ceil(DASHBOARD_FILE_LIMIT / 3) * 4;

/** A `File` (a drop's), where the platform has one: the frame and the host do, and Node 20+ too. */
const isFile = (value: unknown): value is File => typeof File !== 'undefined' && value instanceof File;

const none = z.object({});
const run = z.object({ runId: RunId });
/** A path inside the suite folder, with forward slashes. Dashboards reach no file outside it. */
const path = z.object({ path: z.string().min(1).max(500) });

/** A header whose value comes from one of the suite's keys, so the key never enters the frame. */
const KeyHeader = z.object({
  header: z.string().min(1).max(100),
  key: z.string().min(1).max(64),
  /** How the value is written, with `{key}` for the key, for example `Bearer {key}`. Default `{key}`. */
  format: z.string().max(200).optional(),
});

/**
 * Every call a dashboard can make, over its port. The host adds the suite id (the frame never names one), and the
 * orchestrator checks each call against the suite's manifest (`checkCall` in `@halfdesk/dashboard/protocol`).
 */
export const dashboardSdk = {
  'suite.get': { params: none, result: DashboardSuite },
  /** Newest first. */
  'runs.list': { params: z.object({ limit: z.number().int().min(1).max(200).optional() }), result: z.array(RunInfo) },
  'runs.get': { params: run, result: RunInfo },
  /** Runs a workflow (M5b; `default` when absent), optionally from a data row. */
  'runs.start': {
    params: z.object({ inputs: InputValues, workflow: z.string().min(1).max(40).optional(), record: RecordLink.optional() }),
    result: RunInfo,
  },
  /**
   * A one-off agent task in the suite's folder, with its rules, preferences, skills, setup, keys and MCP servers:
   * a run with one step, kept in history and undoable like any run.
   */
  'runs.task': {
    params: z.object({
      title: z.string().min(1).max(200),
      prompt: z.string().min(1),
      tier: Tier.optional(),
      /** M5b: the subagents the task may use, from any workflow. Without them, the agent works alone. */
      agents: z.array(z.string().min(1).max(64)).max(50).optional(),
      inputs: InputValues.optional(),
      maxTurns: z.number().int().min(1).max(100).optional(),
      record: RecordLink.optional(),
    }),
    result: RunInfo,
  },
  'runs.stop': { params: run, result: RunInfo },
  'runs.resume': { params: run, result: RunInfo },
  /**
   * M5b: opens the app's own approval sheet on the gate, where the user's click decides (the run panel's Review).
   * Handled by the host. A dashboard may also decide any of its gates itself with `runs.decide` (2026-11-30).
   */
  'approvals.show': { params: z.object({ runId: RunId, stepId: z.string() }), result: none },
  /**
   * Opens the suite's Connect in the app, on one declared key when `key` names it (a run that failed for it): the
   * user pastes it in the app's own field, never in the dashboard. Handled by the host.
   */
  'connect.show': { params: z.object({ key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/).optional() }), result: none },
  /** M11: the suite's setup: the shared setup chat's steps, its progress and what's left (`useSetup`, `<SetupChecklist/>`). */
  'setup.get': { params: none, result: SetupState },
  /**
   * M11: opens the app's setup chat, at one thing left (`SetupLeft.id`: its connect card or its question) when `item`
   * names one. Keys go in only there. Handled by the host.
   */
  'setup.open': { params: z.object({ item: z.string().min(1).max(120).optional() }), result: none },
  /** M11: hides the checklist (true), or shows it again. It never answers setup. */
  'setup.dismiss': { params: z.object({ dismissed: z.boolean() }), result: none },
  /** Opens the checklist (true) or folds it to its one line; the suite keeps it that way. It never answers setup. */
  'setup.expand': { params: z.object({ expanded: z.boolean() }), result: none },
  'runs.decide': {
    params: z.object({ runId: RunId, stepId: z.string(), decision: z.enum(['approve', 'reject']), comment: z.string().max(4000).optional() }),
    result: RunInfo,
  },
  'runs.answer': { params: z.object({ runId: RunId, requestId: z.string(), answer: RequestAnswer }), result: none },
  'runs.feedback': {
    params: z.object({ runId: RunId, verdict: FeedbackVerdict, comment: z.string().max(4000).nullable() }),
    result: RunInfo,
  },
  /** Undoes the suite's run that can be undone (`canUndo`): the last one that changed files or records. */
  'runs.undo': { params: none, result: RunInfo },
  'runs.estimate': { params: z.object({ workflow: z.string().min(1).max(40).optional() }), result: z.array(StepEstimate) },
  /** Files the dashboard may read, optionally narrowed by a glob. M6d: with `fields`, each document's fields too. */
  'files.list': { params: z.object({ glob: z.string().max(200).optional(), fields: z.boolean().optional() }), result: z.array(DashboardFile) },
  /** M6d: a document with its fields (frontmatter, then `meta.json`) and its body. */
  'documents.get': { params: path.extend({ maxBytes: z.number().int().min(1).max(DASHBOARD_FILE_LIMIT).optional() }), result: DocumentInfo },
  /** M6d: a declared bundle's items, one host call per bundle. */
  'bundles.list': { params: z.object({ name: z.string().min(1).max(40) }), result: z.array(BundleItem) },
  'bundles.get': { params: z.object({ name: z.string().min(1).max(40), key: z.string().min(1).max(200) }), result: BundleDetail },
  /** M6d: the suite's declared actions. */
  'actions.list': { params: none, result: z.array(ActionInfo) },
  /** M6d: runs a declared action, as your click (`origin: user`): it never asks unless the action is gated. */
  'actions.run': {
    params: z.object({ name: z.string().min(1).max(40), inputs: InputValues, record: RecordLink.optional() }),
    result: ActionResult,
  },
  /**
   * A file, cut at the limit, or at `maxBytes` for a preview: as text (UTF-8), or with `as: 'bytes'` as `base64` (and
   * `text` empty). The SDK's `readFile` turns base64 into a `Uint8Array`.
   */
  'files.read': {
    params: path.extend({ maxBytes: z.number().int().min(1).max(DASHBOARD_FILE_LIMIT).optional(), as: z.enum(['text', 'bytes']).optional() }),
    result: z.object({
      path: z.string(),
      text: z.string(),
      base64: z.string().optional(),
      truncated: z.boolean(),
      size: z.number().int().nonnegative(),
    }),
  },
  /**
   * Writes a file (folders are created): `text` (UTF-8), or bytes as `base64` (the SDK's `writeFile` takes a
   * `Uint8Array` or `ArrayBuffer`). It's committed with the next checkpoint.
   */
  'files.write': {
    params: path
      .extend({ text: z.string().max(DASHBOARD_FILE_LIMIT).optional(), base64: z.string().max(DASHBOARD_BASE64_LIMIT).optional() })
      .refine((params) => (params.text === undefined) !== (params.base64 === undefined), { message: 'Give text or base64 (bytes), not both.' }),
    result: DashboardFile,
  },
  'files.delete': { params: path, result: none },
  /** An HTTP request made by the app, not the frame: no CORS, and key values never reach the dashboard. */
  'net.fetch': {
    params: z.object({
      url: z.string().url().max(4000),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).optional(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.string().max(DASHBOARD_FILE_LIMIT).optional(),
      keyHeaders: z.array(KeyHeader).max(10).optional(),
      timeoutMs: z.number().int().min(1000).max(300_000).optional(),
    }),
    result: z.object({
      status: z.number().int(),
      headers: z.record(z.string(), z.string()),
      body: z.string(),
      truncated: z.boolean(),
    }),
  },
  /** Opens a file in the system's app. Handled by the host after the orchestrator checks the path. */
  'files.open': { params: path, result: none },
  'files.reveal': { params: path, result: none },
  // Files from outside the suite (2026-12-03), handled by the host through the app's own dialogs: no path outside the
  // suite folder is ever named by the dashboard.
  /** The app's Open dialog; the picks are copied into `inbox/` with names that never overwrite. Cancel: `[]`. */
  'files.import': { params: ImportOptions, result: z.array(ImportedFile) },
  /**
   * Files dropped on the dashboard (from a drop's `dataTransfer.files`), copied into `inbox/` like an import. Only
   * files from the computer: a File made in code has no place on disk and is refused.
   */
  'files.importDropped': {
    params: z.object({ files: z.array(z.custom<File>(isFile, 'a File from a drop')).min(1).max(IMPORT_FILES_MAX), accept: FileAccept.optional() }),
    result: z.array(ImportedFile),
  },
  /** The app's Save dialog, with `name` suggested; writes `text`, bytes (`base64`) or a suite file (`from`). Cancel: null. */
  'files.export': { params: ExportSource, result: z.object({ path: z.string().nullable() }) },
  /** Opens a file this dashboard's export wrote, in its default app. Any other path is refused. */
  'files.openExported': { params: z.object({ path: z.string().min(1).max(4000) }), result: none },
  /** Shows a file this dashboard's export wrote in Explorer, Finder or the file manager. Any other path is refused. */
  'files.revealExported': { params: z.object({ path: z.string().min(1).max(4000) }), result: none },
  'parameters.get': { params: none, result: SuiteParameters },
  /** Saves the values; an agent then updates the instruction files that need it (an edit job). */
  'parameters.save': { params: z.object({ values: InputValues }), result: EditJob },
  'changes.list': { params: none, result: z.array(SuiteChange) },
  /** Undoes a change (M6: any one, by id), or the latest not undone. */
  'changes.undo': { params: z.object({ changeId: ShortId.optional() }), result: SuiteChange },
  // Schedules (M6). A dashboard proposes; only you switch a proposal on, in the app. It never pre-approves.
  'schedules.list': { params: none, result: z.array(Schedule) },
  /** A proposal: it stays off until you accept it in the app's popup. Its runs count as dashboard-started. */
  'schedules.propose': {
    params: z.object({
      title: z.string().min(1).max(200).optional(),
      target: ScheduleTarget,
      cron: z.string().min(9).max(200),
      timezone: z.string().min(1).max(100).optional(),
    }),
    result: Schedule,
  },
  'schedules.pause': { params: z.object({ scheduleId: ScheduleId }), result: Schedule },
  /** Only a schedule this suite's dashboard proposed. */
  'schedules.remove': { params: z.object({ scheduleId: ScheduleId }), result: none },
  // Outcomes (M6): the `outcomes:` fields you record on a run.
  'outcomes.get': { params: run, result: z.object({ fields: z.array(InputField), values: OutcomeValues }) },
  'outcomes.set': { params: z.object({ runId: RunId, values: OutcomeValues }), result: RunInfo },
  /** The learned rules, one line each (M6). Read only. */
  'rules.list': { params: none, result: z.object({ rules: z.array(z.string()) }) },
  /** The suite's chat: its latest items and whether the agent is working. */
  'chat.get': { params: none, result: z.object({ busy: z.boolean(), items: z.array(ChatItem) }) },
  /** Sends a message to the suite's chat agent, marked as coming from the dashboard. */
  'chat.send': { params: z.object({ text: z.string().min(1) }), result: none },
  // Record collections (M5b): the same calls as the app's `records.*`, for this suite.
  'records.collections': { params: none, result: recordsApi['records.collections'].result },
  'records.list': {
    params: z.object({
      collection: CollectionName,
      where: RecordWhere.optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      cursor: RecordId.optional(),
    }),
    result: recordsApi['records.list'].result,
  },
  'records.get': { params: z.object({ collection: CollectionName, id: RecordId }), result: recordsApi['records.get'].result },
  'records.upsert': {
    params: z.object({ collection: CollectionName, id: RecordId.optional(), fields: RecordFields }),
    result: recordsApi['records.upsert'].result,
  },
  'records.delete': { params: z.object({ collection: CollectionName, id: RecordId }), result: none },
  'records.history': {
    params: z.object({
      collection: CollectionName,
      id: RecordId.optional(),
      field: z.string().optional(),
      since: z.number().optional(),
      limit: z.number().int().min(1).max(5000).optional(),
    }),
    result: recordsApi['records.history'].result,
  },
} satisfies Contract;
export type DashboardSdk = typeof dashboardSdk;

/** What the host forwards into a dashboard frame. */
export const DashboardFrameEvent = z.discriminatedUnion('type', [
  /** A run of this suite changed. Carries the whole run. */
  z.object({ type: z.literal('run'), run: RunInfo }),
  /** A step's agent streamed something (for live stages). */
  z.object({ type: z.literal('step'), runId: RunId, stepId: z.string(), event: AgentEvent }),
  /** Something the dashboard reads changed: fetch it again. */
  z.object({ type: z.literal('changed'), what: z.enum(['suite', 'parameters', 'changes', 'files', 'schedules', 'rules', 'setup']) }),
  z.object({ type: z.literal('chat'), item: ChatItem }),
  z.object({ type: z.literal('chatBusy'), busy: z.boolean() }),
  z.object({ type: z.literal('job'), job: EditJob.nullable() }),
  /** A collection's rows changed (M5b): read it again. */
  z.object({ type: z.literal('records'), collection: CollectionName }),
  /** M6d: files in the suite folder changed (`files.changed`): documents, bundles and file lists read them again. */
  z.object({ type: z.literal('files'), paths: z.array(z.string()) }),
]);
export type DashboardFrameEvent = z.infer<typeof DashboardFrameEvent>;
