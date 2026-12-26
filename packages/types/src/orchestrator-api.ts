import { z } from 'zod';
import { AskLevel, AskState } from './ask';
import {
  AgentEvent,
  AgentId,
  AgentInfo,
  AgentInstall,
  DownloadProgress,
  Effort,
  PermissionMode,
  RequestAnswer,
  Tier,
  Tiers,
  UsageLimits,
} from './agents';
import {
  CompanyBasics,
  KeyInfo,
  KeyName,
  McpServer,
  McpTestResult,
  McpTransport,
  McpFind,
  AgentServerMatch,
  ConfigAgent,
  RegistryEntry,
  TerminalLaunch,
  ToolCheck,
  ToolId,
} from './environment';
import {
  ActivityItem,
  ChatSession,
  ChatAnswer,
  ChatAttachment,
  ChatId,
  ChatInfo,
  ChatItem,
  ChatModelPick,
  ChatRef,
  ChatState,
  FeedbackVerdict,
  InputValues,
  SuiteDetail,
  SuiteId,
  SuiteSettings,
  SuiteSummary,
  RequirementItem,
  RunEvent,
  RunId,
  RunInfo,
  OutcomeValues,
  RecordLink,
  SafetyState,
  ShortId,
  StepEstimate,
} from './suites';
import { RecordsChanged, recordsApi } from './records';
import { SchedulesChanged, schedulesApi } from './schedules';
import { LearningJob, learningApi } from './learning';
import { AttentionItem, attentionApi } from './attention';
import { modelsApi, ModelsChanged } from './models';
import { suggestionsApi, SuggestionsChanged } from './suggestions';
import { contextApi, ContextChanged } from './context';
import { editingApi, HistoryChanged } from './editing';
import { ImportId, ImportInfo, ImportIntent, ImportSource, SuiteSetup } from './imports';
import { actionsApi } from './actions';
import { filesApi, FilesChanged } from './bundles';
import { capabilitiesApi } from './capabilities';
import { exportApi } from './export';
import { desktopApi, SuiteDesktopRequest } from './desktop';
import { FilesAsk, transferApi } from './transfer';
import { providersApi, ProvidersChanged } from './providers';
import { marketApi, marketEvents } from './market';
import { marketSubmitApi, marketSubmitEvents } from './market-submit';
import { updatesApi, UpdateRequest } from './updates';
import { appSettingsApi, AppSettingsRequest } from './app-settings';
import { devApi, devEvents } from './devmode';
import { AgentAccess, agentAccessApi } from './agent-access';
import { browserApi, BrowserStatus } from './browser';
import { servicesApi, SiteRead } from './services';
import { clisApi, CliStatus } from './clis';
import { DashboardFrameEvent, DashboardInfo, EditJob, SuiteChange, SuiteParameters } from './dashboards';
import type { Contract, EventContract } from './rpc';

/**
 * What the app (Electron main) can ask the orchestrator. Main forwards every method except
 * `system.shutdown` to the UI unchanged, and in M3 the chat calls the same methods.
 */

export const SystemInfo = z.object({
  version: z.string(),
  pid: z.number().int().positive(),
  nodeVersion: z.string(),
  platform: z.string(),
  arch: z.string(),
  uptimeMs: z.number().nonnegative(),
  /** M6d: the one-line notice after the old (pre-M6d) suites' app data was removed on first start; null when nothing was. */
  legacyNotice: z.string().nullable().optional(),
});
export type SystemInfo = z.infer<typeof SystemInfo>;

const none = z.object({});
const agent = z.object({ agentId: AgentId });
const suite = z.object({ suiteId: SuiteId });
/** M6b: a model id the user picked from the agent's list (a pin for that job). */
const modelId = z.string().min(1).max(200);
/** M6f: the thinking level picked with that model, one of its `efforts`; null or absent: Automatic. */
const effort = Effort.nullable().optional();
const run = z.object({ runId: RunId });
const chat = z.object({ chatId: ChatId });
/**
 * The user skips approval for a run they start themselves: its gates are approved as they come. App only (never in the
 * dashboard SDK); honoured from the app's own UI or a chat turn the user typed, refused from anything else.
 */
const skipApproval = z.boolean().optional();
/**
 * "Approve everything": with `skipApproval`, the run also answers the agents' own permission cards and script cards as
 * Allow, so it goes through without a click. The same rule: only the user's own input counts.
 */
const approveAll = z.boolean().optional();

export const orchestratorApi = {
  'system.info': { params: none, result: SystemInfo },
  'system.shutdown': { params: none, result: none },
  /** Main tells the orchestrator the computer woke up (M6), so missed schedules are checked at once. */
  'system.resumed': { params: none, result: none },

  // Agents and onboarding.
  'agents.list': { params: none, result: z.array(AgentInfo) },
  'agents.scan': { params: none, result: z.array(AgentInfo) },
  /**
   * Runs the agent's official installer inside Halfdesk with no window (`agents.installChanged` follows it), or
   * downloads the private OpenCode. `terminal` opens the installer in a visible terminal instead: the fallback when the
   * in-app install fails or needs a password.
   */
  'agents.install': { params: z.object({ agentId: AgentId, terminal: z.boolean().optional() }), result: TerminalLaunch },
  /** Each agent's in-app install going now, or its last one since the app started. */
  'agents.installs': { params: none, result: z.array(AgentInstall) },
  /** Stops an agent's in-app install. */
  'agents.installStop': { params: agent, result: none },
  /** Checks one agent again (after a terminal install or sign-in), with the folders installers use added to PATH. */
  'agents.check': { params: agent, result: AgentInfo },
  /** Opens the agent's own sign-in in a visible terminal. The app never signs in for the user. */
  'agents.signIn': { params: agent, result: TerminalLaunch },
  /** Links a model provider to a stored key (the private OpenCode, or Codex on an API key). A null key disconnects it. */
  'agents.connect': {
    params: z.object({ agentId: AgentId, provider: z.string().min(1), keyName: KeyName.nullable() }),
    result: AgentInfo,
  },
  'agents.setDefault': { params: agent, result: z.array(AgentInfo) },
  'agents.setTiers': { params: z.object({ agentId: AgentId, tiers: Tiers }), result: AgentInfo },
  'agents.usage': { params: agent, result: UsageLimits.nullable() },

  // Test sessions: a fixed, harmless prompt that shows streaming and the permission card.
  'session.start': {
    params: z.object({ agentId: AgentId, mode: PermissionMode, prompt: z.string().min(1).optional() }),
    /** `model`: the name of the model it runs on, the one Settings → Models picks for quick summaries on that agent. */
    result: z.object({ sessionId: z.string(), model: z.string() }),
  },
  'session.answer': {
    params: z.object({ sessionId: z.string(), requestId: z.string(), answer: RequestAnswer }),
    result: none,
  },
  'session.stop': { params: z.object({ sessionId: z.string() }), result: none },

  // Keys: values go straight to the system keychain and never come back out through the API.
  'keys.list': { params: none, result: z.array(KeyInfo) },
  'keys.set': {
    params: z.object({ name: KeyName, value: z.string().min(1).max(4096), label: z.string().max(200).nullable() }),
    result: KeyInfo,
  },
  'keys.delete': { params: z.object({ name: KeyName }), result: none },
  /**
   * Whether the system keychain answers. `problem` says why not: keys can't be saved or read. On Linux (no keyring, or a
   * locked one) it's one plain sentence with what to do, and `detail` is the system's own words. `tryAgain`: the person
   * asked, so a locked keyring's prompt may show again.
   */
  'keys.keychain': { params: z.object({ tryAgain: z.boolean().optional() }), result: z.object({ problem: z.string().nullable(), detail: z.string().nullable() }) },

  'company.get': { params: none, result: CompanyBasics },
  'company.set': { params: CompanyBasics, result: CompanyBasics },

  // MCP servers.
  'mcp.list': { params: none, result: z.array(McpServer) },
  'mcp.search': {
    params: z.object({ query: z.string().max(200), cursor: z.string().nullable() }),
    result: z.object({ entries: z.array(RegistryEntry), nextCursor: z.string().nullable() }),
  },
  'mcp.add': {
    params: z.object({
      name: McpServer.shape.name,
      title: z.string().nullable(),
      registryName: z.string().nullable(),
      transport: McpTransport,
      /** `oauth` for an HTTP server you sign in to in the browser. */
      auth: z.enum(['none', 'oauth']).optional(),
    }),
    result: McpServer,
  },
  'mcp.remove': { params: z.object({ id: z.string() }), result: none },
  'mcp.test': { params: z.object({ id: z.string() }), result: McpTestResult },
  /**
   * Starts Halfdesk's own sign-in to an `oauth` server: a loopback listener on 127.0.0.1 and the authorization URL,
   * which the app opens in the system browser (`mcp.openUrl`). The result comes as `mcp.changed` (signed in or not).
   */
  'mcp.signIn': { params: z.object({ id: z.string() }), result: z.object({ url: z.string() }) },
  /** Stops a sign-in that's waiting for the browser; its listener closes. */
  'mcp.signInCancel': { params: z.object({ id: z.string() }), result: none },
  /** Forgets the server's stored sign-in (its tokens leave the keychain). */
  'mcp.signOut': { params: z.object({ id: z.string() }), result: none },

  /** True when an HTTP MCP URL answers that it offers sign-in (401 with OAuth metadata), so no key is needed. */
  'mcp.probe': { params: z.object({ url: z.string().min(1).max(2000) }), result: z.object({ signIn: z.boolean() }) },
  /** Starts an agent search for a suite's MCP need ("Find it for me"); follow it with `mcp.findChanged`. */
  'mcp.find': { params: z.object({ suiteId: SuiteId, need: z.string().min(1).max(64) }), result: McpFind },
  'mcp.findGet': { params: z.object({ findId: z.string() }), result: McpFind },
  /** Adds the proposed server to Halfdesk and links it to the need. An HTTP server that offers sign-in is added as `oauth`. */
  'mcp.findAccept': { params: z.object({ findId: z.string() }), result: z.object({ server: McpServer, setup: SuiteSetup }) },
  'mcp.findDiscard': { params: z.object({ findId: z.string() }), result: none },

  // Connecting what a suite needs (onboarding).
  /**
   * Reads, on this call only, the agents' own MCP config (Claude Code's ~/.claude.json and its plugins, Codex,
   * OpenCode, Antigravity) for servers that meet the suite's unmet needs. Names only; sign-in and token files are
   * never read.
   */
  'env.agentServers': { params: z.object({ suiteId: SuiteId, agent: ConfigAgent.optional() }), result: z.array(AgentServerMatch) },
  /** Adds the chosen servers from the agents' config to Halfdesk, their values straight to the keychain, and links them. */
  'env.importFromAgents': {
    params: z.object({ suiteId: SuiteId, items: z.array(z.object({ agent: ConfigAgent, name: z.string(), need: z.string() })).min(1) }),
    result: z.object({ imported: z.array(z.string()), missing: z.array(z.string()), setup: SuiteSetup }),
  },
  /** Links every missing MCP need and key to a same-named shared server or stored key ("Import from Halfdesk"). */
  'env.importFromHalfdesk': { params: z.object({ suiteId: SuiteId }), result: SuiteSetup },
  /**
   * Reads, on this call only, the values the named requirements need from the source project's `.env` and
   * `.mcp.json` (the folder the suite was imported from, up to its repo root), stores them in the keychain and
   * links them. Takes and returns names only.
   */
  'env.importFromSource': {
    params: z.object({ suiteId: SuiteId, items: z.array(z.string()).min(1) }),
    result: z.object({ imported: z.array(z.string()), missing: z.array(z.string()), setup: SuiteSetup }),
  },

  // Shared tools.
  'tools.check': { params: none, result: z.array(ToolCheck) },
  'tools.install': { params: z.object({ id: ToolId }), result: TerminalLaunch },

  // Suites (M3). Each lives in its own folder under the suites folder (~/Halfdesk).
  'suites.list': { params: none, result: z.array(SuiteSummary) },
  'suites.get': { params: suite, result: SuiteDetail },
  /** Copies a folder that already holds a suite into the suites folder (without its `.git`). */
  /**
   * Adds a suite from a folder. `mode`: the one the person picked (the chat's card); with it, the app's "Never" rule
   * applies as for every add (`addedSuite`). Without it, Manual, as before (tests, other callers).
   */
  'suites.add': { params: z.object({ path: z.string().min(1), mode: PermissionMode.optional() }), result: SuiteDetail },
  /** Removes the suite from the app, with its schedules, run history and desktop shortcuts. Its folder stays on disk. */
  'suites.remove': { params: suite, result: none },
  'suites.update': {
    params: z.object({
      suiteId: SuiteId,
      mode: PermissionMode.optional(),
      /** M6d: refused from a dashboard, and from a chat turn a dashboard started; the chat's own turn asks on a confirm card. */
      autoApprove: z.boolean().optional(),
      agentId: AgentId.nullable().optional(),
      /** M6b: your model picks for this suite (per role, or all); replaces the whole set. */
      models: SuiteSettings.shape.models,
      /** M9: how much Halfdesk asks for this suite; null follows the app. From the chat, asking less shows a confirm card. */
      ask: AskLevel.nullable().optional(),
    }),
    result: SuiteDetail,
  },
  // M9: how much Halfdesk asks, app-wide, and the app chat's "Allowed without asking".
  'ask.get': { params: none, result: AskState },
  /** From the app or a slash command; from the chat's agent behind a confirm card when it asks less. Never a dashboard or another agent. */
  'ask.set': { params: z.object({ level: AskLevel }), result: AskState },
  /** Takes a rule off the "Allowed without asking" list: the app chat's (suiteId null) or a suite's. */
  'ask.forget': { params: z.object({ suiteId: SuiteId.nullable(), ruleId: z.string().min(1) }), result: AskState },

  /** Asks the suite's chat agent to write a `suite.yaml` for a suite that has none ("Optimize into steps"). */
  'suites.optimize': { params: suite, result: none },

  /** The suite's onboarding: setup fields, declared keys and what's filled in (M4). */
  'suites.setup': { params: suite, result: SuiteSetup },
  /** Saves setup values and which keychain key each declared key uses (null unbinds). Key values go through `keys.set`. */
  'suites.setSetup': {
    params: z.object({
      suiteId: SuiteId,
      /** Absent: unchanged. */
      values: InputValues.optional(),
      /** Declared key to stored key (null unbinds). Absent: unchanged. */
      keys: z.record(z.string(), KeyName.nullable()).optional(),
      /** MCP need to shared server id (null unlinks). Absent: unchanged. */
      mcp: z.record(z.string(), z.string().nullable()).optional(),
      /** Requirement ids set to "Run without it"; replaces the list. Absent: unchanged. */
      skip: z.array(z.string()).optional(),
    }),
    result: SuiteSetup,
  },
  /** What a run needs, met or not, with the ways to meet each (onboarding's checklist). */
  'suites.requirements': { params: suite, result: z.array(RequirementItem) },
  /** Installs a kept folder's Node dependencies (`npm install --ignore-scripts`) in a visible terminal, after the user's click. */
  'suites.installDeps': { params: z.object({ suiteId: SuiteId, folder: z.string() }), result: TerminalLaunch },
  /** Copies files from where the suite was imported from (outside files switched off at accept), through the import's safety filter. */
  'imports.includeFromSource': {
    params: z.object({ suiteId: SuiteId, paths: z.array(z.string()).min(1) }),
    result: z.object({ included: z.array(z.string()), missing: z.array(z.string()) }),
  },
  /** Reverts the latest update from source. */
  'suites.undoUpdate': { params: suite, result: SuiteDetail },

  // Imports (M4): a source becomes a suite after the user's review.
  /**
   * Starts importing a source. The import runs in the background; follow it with `imports.changed`. Without an `intent`
   * it's `import`, so an agent (which takes time and tokens) only ever reads a source when asked to.
   */
  'imports.start': {
    params: z.object({ source: ImportSource, intent: ImportIntent.optional(), agentId: AgentId.nullable().optional(), tier: Tier.optional(), model: modelId.optional(), effort }),
    result: ImportInfo,
  },
  /** Re-imports a suite from where it came from, for a three-way merge with local edits. */
  'imports.update': {
    params: z.object({ suiteId: SuiteId, agentId: AgentId.nullable().optional(), tier: Tier.optional(), model: modelId.optional(), effort }),
    result: ImportInfo,
  },
  /** Has an agent turn the source into a suite, for an import waiting in `needsAgent`. */
  'imports.convert': { params: z.object({ importId: ImportId }), result: ImportInfo },
  /** Picks a marketplace's plugin, for an import waiting in `choosing`. */
  'imports.choose': { params: z.object({ importId: ImportId, plugin: z.string().min(1) }), result: ImportInfo },
  'imports.get': { params: z.object({ importId: ImportId }), result: ImportInfo },
  /** Imports still open or finished recently, newest first. */
  'imports.list': { params: none, result: z.array(ImportInfo) },
  /** A file of a ready import, for the review. Text only; long files are cut. */
  'imports.file': {
    params: z.object({ importId: ImportId, path: z.string().min(1) }),
    result: z.object({ path: z.string(), text: z.string(), truncated: z.boolean() }),
  },
  /** Accepts a ready import: the suite joins the app (or the update is applied) in the chosen mode. */
  'imports.accept': {
    params: z.object({
      importId: ImportId,
      mode: PermissionMode,
      name: z.string().min(1).max(100).optional(),
      /** Outside files to include, by their suite path (`to`). Absent: every one offered. */
      include: z.array(z.string()).optional(),
      /** Bundled MCP servers to leave out, by name. */
      leaveOut: z.array(z.string()).optional(),
      /** M6d: scripts to make into actions, by their suite path (a review script with `newAction`). */
      makeActions: z.array(z.string()).optional(),
    }),
    result: SuiteDetail,
  },
  /** Stops an import, or throws a ready one away. */
  'imports.discard': { params: z.object({ importId: ImportId }), result: none },

  // Runs.
  /** Runs a workflow (M5b; `default` when absent). `record` links the run to the data row its inputs came from. */
  'runs.start': {
    params: z.object({
      suiteId: SuiteId,
      inputs: InputValues,
      workflow: z.string().min(1).max(40).optional(),
      record: RecordLink.optional(),
      skipApproval,
      approveAll,
    }),
    result: RunInfo,
  },
  'runs.stop': { params: run, result: RunInfo },
  /** Continues a stopped or failed run: the orchestrator gets "Earlier in this run". */
  'runs.resume': { params: run, result: RunInfo },
  /**
   * "Run without it" for a run waiting for the person's browser: this run goes on without it (its browser calls are
   * refused, so its agent does that part another way). Only this run: the next one still asks when it needs the browser.
   */
  'runs.withoutBrowser': { params: run, result: RunInfo },
  /** browser-ready: the person did what the run's agent asked them to do in their browser (`browser_ask_person`). */
  'runs.browserDone': { params: run, result: RunInfo },
  /** Newest first. */
  'runs.list': { params: suite, result: z.array(RunInfo) },
  'runs.get': { params: run, result: RunInfo },
  /** Answers a permission or question request from a running step's agent. */
  'runs.answer': { params: z.object({ runId: RunId, requestId: z.string(), answer: RequestAnswer }), result: none },
  /** Approves or rejects a step's gate. */
  'runs.decide': {
    params: z.object({
      runId: RunId,
      stepId: z.string(),
      decision: z.enum(['approve', 'reject']),
      comment: z.string().max(4000).optional(),
    }),
    result: RunInfo,
  },
  'runs.feedback': {
    params: z.object({ runId: RunId, verdict: FeedbackVerdict, comment: z.string().max(4000).nullable() }),
    result: RunInfo,
  },
  /**
   * Undoes the suite's run that can be undone (`RunInfo.canUndo`): its changes to the folder are reverted. `runId`
   * names the run the user confirmed; the call is refused when it isn't that one.
   */
  'runs.undo': { params: suite.extend({ runId: RunId.optional() }), result: RunInfo },
  /** Records the outcome of a run (M6, the suite's `outcomes:` fields). Null clears a field. */
  'runs.outcome': { params: z.object({ runId: RunId, values: OutcomeValues }), result: RunInfo },
  /** The expected cost of each step of the next run. */
  /** Per step of the workflow's next run (M5b: `default` when absent). */
  'runs.estimate': { params: suite.extend({ workflow: z.string().min(1).max(40).optional() }), result: z.array(StepEstimate) },
  /**
   * An ad-hoc task (M5b): an orchestrator agent runs the instruction (`prompt`) with the subagents it may use, from any
   * workflow, exchanging messages through it. Without `agents`, it works alone, as M5's one-off agent task.
   */
  'runs.task': {
    params: z.object({
      suiteId: SuiteId,
      title: z.string().min(1).max(200),
      /** No length limit: a pasted brief can be long (2026-12-10). */
      prompt: z.string().min(1),
      tier: Tier.optional(),
      agents: z.array(z.string().min(1).max(64)).max(50).optional(),
      inputs: InputValues.optional(),
      maxTurns: z.number().int().min(1).max(100).optional(),
      record: RecordLink.optional(),
      skipApproval,
      approveAll,
    }),
    result: RunInfo,
  },

  // Chats: one per suite, plus the app chat (`app`).
  'chat.open': { params: chat, result: ChatInfo },
  'chat.send': {
    params: z
      .object({
        chatId: ChatId,
        /**
         * No length limit, as in the message box (2026-12-10): the agent's own context window is the only bound. M9: a
         * slash command (`parseCommand`) runs through the app's own calls; `//` sends a message that starts with `/`.
         */
        text: z.string(),
        /** M6b: Adjust in chat: the message is about this suggested update, so the agent revises that one. */
        about: z.object({ suggestionId: ShortId }).optional(),
        /** M9: @mentions: exactly these references go with the message. */
        refs: z.array(ChatRef).max(20).optional(),
        /** M9: files and images dropped or pasted into the message box. */
        attachments: z.array(ChatAttachment).max(10).optional(),
      })
      .refine((params) => params.text.trim().length > 0 || (params.attachments?.length ?? 0) > 0, { message: 'Write a message, or attach a file.' }),
    result: none,
  },
  /**
   * M9: the chat's mode. The app chat remembers its own; a suite's chat changes the suite's mode. From the chat's agent,
   * raising it shows a confirm card; never from a dashboard or another agent.
   */
  'chat.setMode': { params: z.object({ chatId: ChatId, mode: PermissionMode }), result: ChatInfo },
  /** M9: the chat's model and thinking level (null: Automatic), remembered per chat; the next message uses it. */
  'chat.setModel': { params: z.object({ chatId: ChatId, pick: ChatModelPick.nullable() }), result: ChatInfo },
  'chat.stop': { params: chat, result: none },
  'chat.answer': { params: z.object({ chatId: ChatId, requestId: z.string(), answer: ChatAnswer }), result: none },
  /** Starts a new conversation. The old one is kept on disk. */
  'chat.reset': { params: chat, result: ChatInfo },
  /** The chat's conversations: the current one first, then the ones kept from before, newest first. */
  'chat.sessions': { params: chat, result: z.array(ChatSession) },
  /**
   * Opens a kept conversation (`chat.sessions`) in the chat, with its own agent session; the one open now is kept.
   * While the chat's agent is working, it switches when the turn ends (`switched: false`). Then `chat.switched`.
   */
  'chat.switch': { params: z.object({ chatId: ChatId, sessionId: z.string().min(1) }), result: z.object({ switched: z.boolean() }) },

  // Dashboards and the app's own edits (M5). An edit job runs an agent on a staged copy and commits one change.
  /** "Create dashboard": adds the dashboard, the parameters, `rules.md` and `preferences.md`. Runs in the background. */
  'suites.create': {
    params: z.object({ suiteId: SuiteId, agentId: AgentId.nullable().optional(), tier: Tier.optional(), model: modelId.optional(), effort }),
    result: EditJob,
  },
  'dashboards.get': { params: suite, result: DashboardInfo },
  /** Changes the dashboard, or anything else in the suite, as asked ("add a page that…"). Runs in the background. */
  'dashboards.change': {
    params: z.object({
      suiteId: SuiteId,
      request: z.string().min(1).max(4000),
      agentId: AgentId.nullable().optional(),
      tier: Tier.optional(),
      model: modelId.optional(),
      effort,
    }),
    result: EditJob,
  },
  /** Stops the suite's running edit job; nothing it did is kept. */
  'dashboards.stop': { params: suite, result: none },
  /** The current build's script, for main to serve into the frame; a suggestion's draft, or a waiting change's preview. */
  'dashboards.bundle': {
    params: suite.extend({ suggestionId: ShortId.optional(), reviewId: ShortId.optional() }),
    result: z.object({ buildId: z.string(), script: z.string() }),
  },
  /**
   * Shows a dashboard change waiting for review in the app (the chat's way there): the frame runs its proposed version
   * with Keep, Discard and Back to current. Null goes back to the current dashboard.
   */
  'dashboards.preview': { params: suite.extend({ reviewId: ShortId.nullable() }), result: none },
  /** A file inside the suite folder, as an absolute path, for main to serve or open. Refused outside the folder. */
  'dashboards.filePath': {
    params: z.object({ suiteId: SuiteId, path: z.string().min(1).max(500) }),
    result: z.object({ path: z.string() }),
  },
  /** A dashboard's SDK call (`dashboardSdk`), checked against the suite's manifest. The host sets the suite. */
  'dashboards.call': {
    params: z.object({ suiteId: SuiteId, method: z.string().min(1).max(100), params: z.unknown() }),
    result: z.unknown(),
  },
  /** The parameter fields and their values (from `preferences.md`). */
  'suites.parameters': { params: suite, result: SuiteParameters },
  /** Saves parameter values, as one change; an agent rewords a file only when it still states an old value. Runs in the background. */
  'suites.setParameters': {
    params: z.object({ suiteId: SuiteId, values: InputValues, agentId: AgentId.nullable().optional(), tier: Tier.optional() }),
    result: EditJob,
  },
  /** The app's edits to the suite (Create, dashboard changes, parameter saves), newest first. */
  'suites.changes': { params: suite, result: z.array(SuiteChange) },
  /**
   * Undoes a change (M6: any one, by id), or the latest not yet undone. A clash with later edits is refused, with the
   * folder unchanged.
   */
  'suites.undoChange': { params: suite.extend({ changeId: ShortId.optional() }), result: SuiteChange },

  // Agents at work, across steps, coordinators, chats and agent tests.
  'activity.list': { params: none, result: z.array(ActivityItem) },
  /** Opens the app's Agents panel, at a run (and its step) when given. The app answers the `activity.show` event. */
  'activity.show': { params: z.object({ runId: RunId.optional(), stepId: z.string().min(1).optional() }), result: none },
  /** Opens the app's Welcome page (Getting started). The app answers the `welcome.show` event. */
  'welcome.show': { params: none, result: none },
  /**
   * What an agent of a run said and did: the step's agent events so far (text, thinking, tools, requests), oldest
   * first, with text joined. `orchestrator` is the run's coordinator. Live ones follow as `runs.event`.
   */
  'runs.transcript': {
    params: z.object({ runId: RunId, stepId: z.string().min(1) }),
    result: z.object({ events: z.array(AgentEvent), truncated: z.boolean() }),
  },

  // Record collections (M5b).
  ...recordsApi,

  // M6: schedules, the learning loop, what waits for you, and editing without the chat.
  ...schedulesApi,
  ...learningApi,
  ...attentionApi,
  ...modelsApi,
  ...suggestionsApi,
  ...editingApi,
  // M6c: context for the agents (app-wide, a suite, one step).
  ...contextApi,
  // M6d: actions, documents and bundles, capabilities and export.
  ...actionsApi,
  ...filesApi,
  ...capabilitiesApi,
  ...exportApi,
  // M6e: a suite's shortcut and its own window, done by main.
  ...desktopApi,
  // Files from outside a suite (2026-12-03): the chat's import and export, and main's copy into inbox/.
  ...transferApi,
  // M6f: model providers (local servers, presets and custom OpenAI-compatible endpoints) on the app's own engine.
  ...providersApi,
  // M8: the marketplace, and the chat's way to the app's own updates (done by main).
  ...marketApi,
  ...marketSubmitApi,
  ...updatesApi,
  // The app's own settings (start at login, the theme), done by main.
  ...appSettingsApi,
  // M8b: developer mode, for a suite imported from a folder on this computer.
  ...devApi,
  // Other agents controlling Halfdesk through the MCP doorway (2026-12-10).
  ...agentAccessApi,
  // M10: the person's own browser, for suites that declare `browser:`.
  ...browserApi,
  // M11: the services a suite connects to (the connect card), merged with the catalog.
  ...servicesApi,
  // The services' command-line tools (`cli: official`): installed and signed in inside Halfdesk.
  ...clisApi,

  // Safety settings (M5b): gates and reservations are pinned. Confirming is the app's own click: never a chat tool or a dashboard call.
  'suites.safety': { params: suite, result: SafetyState },
  'suites.confirmSafety': { params: suite, result: SafetyState },
} satisfies Contract;
export type OrchestratorApi = typeof orchestratorApi;

/** What the orchestrator tells the app without being asked. */
export const orchestratorEvents = {
  'agents.changed': z.array(AgentInfo),
  'agents.download': DownloadProgress,
  /** An agent's in-app install started, said more, or ended (`agents.install`). */
  'agents.installChanged': AgentInstall,
  /** A terminal window opened for an agent's install or sign-in closed (`TerminalLaunch.id`). */
  'agents.terminalClosed': z.object({ id: z.string() }),
  /** M6f: the model providers, after a connect, a save, a remove, or the engine's check. */
  'providers.changed': ProvidersChanged,
  'session.event': z.object({ sessionId: z.string(), agentId: AgentId, event: AgentEvent }),
  'suites.changed': z.array(SuiteSummary),
  /** An import changed: its status, progress or review. */
  'imports.changed': ImportInfo,
  /** The shared MCP servers, after an add, a remove or a sign-in change. */
  'mcp.changed': z.array(McpServer),
  /** M11: a key was saved or deleted (names only): a run waiting for it goes on, and connect cards look again. */
  'keys.changed': z.object({ names: z.array(KeyName) }),
  /** M11: a suite's services or setup changed (a key saved through the card, a sign-in linked, Later, a setup answer). */
  'services.changed': z.object({ suiteId: SuiteId }),
  /** A service's command-line tool was checked, or its install or sign-in started, said more, or ended (`clis.*`). */
  'clis.changed': CliStatus,
  /** A sign-in URL for the app to open in the system browser (https, or http on 127.0.0.1 only). */
  'mcp.openUrl': z.object({ url: z.string() }),
  /** An agent search for an MCP need, as it goes. */
  'mcp.findChanged': McpFind,
  /** M11: a website read for the About you profile, as it goes (`setup.readSite`). */
  'setup.siteChanged': SiteRead,
  'runs.event': z.object({ runId: RunId, suiteId: SuiteId, event: RunEvent }),
  /**
   * A new chat item, or a newer version of a confirm or key card (same request id). `index` is the item's place in
   * the transcript (`ChatInfo.items`), so a UI that opened the chat meanwhile can drop what it already has.
   */
  'chat.event': z.object({ chatId: ChatId, index: z.number().int().nonnegative(), item: ChatItem }),
  /** The chat's agent started or finished a turn. */
  'chat.busy': z.object({ chatId: ChatId, busy: z.boolean() }),
  /** M9: a chat's mode, model or ask level changed (from the composer, a slash command, the chat's agent or a suite's settings). */
  'chat.state': ChatState,
  /** M9: the app-wide ask level or the app chat's "Allowed without asking" changed. */
  'ask.changed': AskState,
  /**
   * M9: an OS notification the app shows while its window isn't in front: a background task the chat started ended.
   * Clicking it opens the chat (and the run's card).
   */
  notify: z.object({ title: z.string(), body: z.string(), chatId: ChatId.nullable(), runId: RunId.nullable() }),
  'activity.changed': z.array(ActivityItem),
  /** Open the Agents panel (`activity.show`, from the chat or a dashboard), at a run and step when given. */
  'activity.show': z.object({ runId: RunId.nullable(), stepId: z.string().nullable() }),
  /** Open the Welcome page (`welcome.show`, from the chat). */
  'welcome.show': z.object({}),
  /** A chat now holds another conversation (`chat.switch`, `chat.reset`): open it again. */
  'chat.switched': z.object({ chatId: ChatId }),
  /** A dashboard's build or edit job changed. */
  'dashboards.changed': DashboardInfo,
  /** Show a waiting change's preview on the suite's dashboard, or (null) go back to the current one (`dashboards.preview`). */
  'dashboards.preview': z.object({ suiteId: SuiteId, reviewId: ShortId.nullable() }),
  /** Something for a suite's dashboard frame; the host forwards it into that frame only. */
  'dashboards.frame': z.object({ suiteId: SuiteId, event: DashboardFrameEvent }),
  /** A collection's rows changed (M5b). */
  'records.changed': RecordsChanged,
  /** M6: a suite's schedules changed, or every schedule was paused or resumed. */
  'schedules.changed': SchedulesChanged,
  /** M6: a learning job was queued, started or ended. */
  'learning.changed': LearningJob,
  /** M6: what waits for you changed. Carries the whole list. */
  'attention.changed': z.array(AttentionItem),
  /** M6: a suite's changes or chat reviews changed. */
  'history.changed': HistoryChanged,
  /** M6b: model picks, moves, nudges or limits changed. */
  'models.changed': ModelsChanged,
  /** M6b: a suite's suggestions changed. */
  'suggestions.changed': SuggestionsChanged,
  /** M6c: a scope's context changed. */
  'context.changed': ContextChanged,
  /** M6d: files in a suite folder changed (debounced): documents and bundles read them again. */
  'files.changed': FilesChanged,
  /** M6e: asks main for a suite's shortcut or window; main answers with `system.desktopDone`. */
  'suites.desktop': SuiteDesktopRequest,
  /** Asks main for the Open or Save dialog on the chat's behalf; main answers with `system.filesDone`. */
  'files.ask': FilesAsk,
  ...marketEvents,
  ...marketSubmitEvents,
  /** M8: asks main for one app-update action (from the chat); main answers with `system.updateDone`. */
  'app.updateRequest': UpdateRequest,
  /** Asks main for the app's own settings, or to change them (from the chat); main answers with `system.settingsDone`. */
  'app.settingsRequest': AppSettingsRequest,
  /** Other agents' access changed: the switch, who is connected, or a request waiting for your click. */
  'agentAccess.changed': AgentAccess,
  /** M10: the browser setup changed: the profile, the token, the extension found, or a test's result. */
  'browser.changed': BrowserStatus,
  ...devEvents,
} satisfies EventContract;
export type OrchestratorEvents = typeof orchestratorEvents;
