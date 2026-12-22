import { z } from 'zod';
import { AgentEvent, AgentId, Effort, ModelPick, PermissionMode, Question, RequestAnswer, Role, RouteInfo, Tier, ToolKind } from './agents';
import { AllowRule, AskLevel } from './ask';
import { SuiteOnboarding } from './setup';

/** Suites, runs, chats and agents at work (M3). Shared by the orchestrator, the UI and the chat's tools. */

/** Short ids keep data paths short on Windows. */
export const ShortId = z.string().regex(/^[a-z0-9]{8}$/, 'Expected an 8-character id.');
export const SuiteId = ShortId;
export const RunId = ShortId;
export type RunId = z.infer<typeof RunId>;
export type SuiteId = z.infer<typeof SuiteId>;

// ---- The suite as the app shows it -------------------------------------------------------

export const InputType = z.enum(['text', 'longText', 'number', 'toggle', 'choice']).meta({
  description: "A field's type: `text` (one line), `longText` (several lines), `number`, `toggle` (on or off) or `choice` (one of its options).",
});
export type InputType = z.infer<typeof InputType>;

export const InputValue = z.union([z.string(), z.number(), z.boolean()]).meta({ description: "A field's value: text, a number, or true or false." });
export type InputValue = z.infer<typeof InputValue>;
export const InputValues = z.record(z.string(), InputValue);
export type InputValues = z.infer<typeof InputValues>;

export const InputField = z.object({
  id: z.string(),
  type: InputType,
  title: z.string(),
  description: z.string().nullable(),
  required: z.boolean(),
  default: InputValue.nullable(),
  /** The choices, for `choice` fields. */
  options: z.array(z.string()),
});
export type InputField = z.infer<typeof InputField>;

/** Every gate waits for a decision, unless the suite approves automatically (`autoApprove`, M6d). */
export const GateKind = z.enum(['approval', 'money', 'publish', 'send', 'delete']).meta({
  description: 'What a gate guards: `approval` (a plain check), `money` (it spends money), `publish`, `send` or `delete`.',
});
export type GateKind = z.infer<typeof GateKind>;

/** The always-ask kinds (M5b): code in a dashboard can't decide them. */
export const ALWAYS_ASK_KINDS: readonly GateKind[] = ['money', 'publish', 'send', 'delete'];
export const isAlwaysAskKind = (kind: GateKind): boolean => ALWAYS_ASK_KINDS.includes(kind);

/** A price the suite declares for a paid action. */
export const Price = z.object({
  amount: z.number().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** What the price is for, for example "per voice-over". */
  per: z.string().nullable(),
});
export type Price = z.infer<typeof Price>;

export const GateSpec = z.object({ kind: GateKind, label: z.string().nullable(), cost: Price.nullable() });
export type GateSpec = z.infer<typeof GateSpec>;

// ---- Workflows (M6d): saved tasks over the suite's subagents -----------------------------------

/** The default run: the suite's SOP (`AGENTS.md`) with the top-level `inputs:`. */
export const DEFAULT_WORKFLOW = 'default';

/** A saved task: an orchestrator runs its instructions with the subagents it may use. */
export const WorkflowInfo = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  inputs: z.array(InputField),
  /** The task's instructions. Null for the default workflow, which follows the SOP (`AGENTS.md`). */
  instructions: z.string().nullable(),
  /** The subagents it may use. */
  agents: z.array(z.string()),
  /** Its limit on subagent turns. */
  maxTurns: z.number().int().positive(),
  /** The orchestrator's tier, when it sets one. */
  tier: Tier.nullable(),
  /** M6b: the orchestrator's model hint (`model:`), when it sets one. */
  model: z.string().nullable(),
});
export type WorkflowInfo = z.infer<typeof WorkflowInfo>;

/** A run started from a data row (M5b). */
export const RecordLink = z.object({ collection: z.string().min(1).max(40), id: z.string().min(1).max(500) });
export type RecordLink = z.infer<typeof RecordLink>;

// ---- What a suite declares (M4: `suite.yaml` keys, skills, `.mcp.json`, hooks) ----------

/** A key the suite needs. Steps get it as the environment variable `name`, from the keychain key it's bound to. */
export const DeclaredKey = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  required: z.boolean(),
  /** False for a value that isn't secret (`secret: false`): runs and dashboards show it unmasked. Absent: secret. */
  secret: z.boolean().optional(),
  /** M11: the service (`services:`) whose key fallback it is. Absent: a key of its own. */
  service: z.string().optional(),
});
export type DeclaredKey = z.infer<typeof DeclaredKey>;

export const DeclaredDomain = z.object({ host: z.string(), why: z.string().nullable() });
export type DeclaredDomain = z.infer<typeof DeclaredDomain>;

/**
 * M10: `browser:` in `suite.yaml`: the agents drive the person's own browser (Chrome, Edge or Brave), signed in as them, through
 * Playwright MCP's extension. `vision` adds the tools that click, drag and scroll at a position.
 */
export const DeclaredBrowser = z.object({ why: z.string().nullable(), vision: z.boolean() });
export type DeclaredBrowser = z.infer<typeof DeclaredBrowser>;

export const GpuNeed = z.enum(['none', 'helps', 'required']);
export type GpuNeed = z.infer<typeof GpuNeed>;

/** M6d: a manifest override of an MCP tool's own hints: `read` is never gated; otherwise its gate. */
export const McpToolOverride = z.union([z.literal('read'), z.object({ gate: GateSpec })]);
export type McpToolOverride = z.infer<typeof McpToolOverride>;

/**
 * An MCP server the suite uses (M6d `mcp:`). It's met by the suite's own `.mcp.json` server of the same name, or by
 * a shared server (the Environment page) the user links in setup. Either way it reaches agents under this name, so
 * `mcp__<name>__<tool>` resolves.
 */
export const McpNeed = z.object({
  name: z.string(),
  title: z.string().nullable(),
  why: z.string().nullable(),
  /** Per-tool overrides of the server's own hints, by tool name (without the `mcp__<name>__` prefix). */
  tools: z.record(z.string(), McpToolOverride),
  required: z.boolean(),
});
export type McpNeed = z.infer<typeof McpNeed>;

export const Requirements = z.object({
  tools: z.array(z.string()),
  gpu: GpuNeed,
  notes: z.string().nullable(),
  /** Files the agents read that must exist in the suite folder before a run. */
  files: z.array(z.string()).optional(),
  /** MCP servers the suite uses: its `mcp:` entries (M6d). */
  mcp: z.array(McpNeed).optional(),
});
export type Requirements = z.infer<typeof Requirements>;

/** What a run needs before it starts: setup fields, keys, MCP servers, tools, files and installed dependencies. */
export const RequirementKind = z.enum(['setup', 'key', 'mcp', 'tool', 'file', 'deps', 'browser']);
export type RequirementKind = z.infer<typeof RequirementKind>;

/**
 * One way to meet a requirement, in the order onboarding offers them. `target` names what it acts on: a shared
 * server id (`useShared` for an MCP need, `signIn`), a stored key name (`useShared` for a key), a tool, a file or a
 * folder; null when the action needs none.
 */
export const RequirementFix = z.object({
  /** `browser` (M10): the browser setup's steps, inline under the row. */
  action: z.enum(['useShared', 'importSource', 'importAgent', 'find', 'signIn', 'pasteKey', 'registry', 'install', 'include', 'fill', 'skip', 'browser']),
  label: z.string(),
  target: z.string().nullable(),
});
export type RequirementFix = z.infer<typeof RequirementFix>;

export const RequirementItem = z.object({
  /** `<kind>:<name>`, for example `mcp:tinyfish`, `key:DATAFORSEO_LOGIN`, `file:helpers/x.mjs`. */
  id: z.string(),
  kind: RequirementKind,
  name: z.string(),
  title: z.string(),
  why: z.string().nullable(),
  required: z.boolean(),
  /** `skipped`: the user chose "Run without it". `warning`: optional and missing. */
  state: z.enum(['met', 'missing', 'skipped', 'warning']),
  /** What's wrong, in words, when it isn't met ("Not signed in", "Not linked"). */
  detail: z.string().nullable(),
  fixes: z.array(RequirementFix),
});
export type RequirementItem = z.infer<typeof RequirementItem>;

/** A skill in `skills/<name>/SKILL.md`. */
export const SkillInfo = z.object({ name: z.string(), description: z.string().nullable(), path: z.string() });
export type SkillInfo = z.infer<typeof SkillInfo>;

/** An MCP server from the suite's `.mcp.json`. Values may hold `${NAME}` references to declared keys. */
export const SuiteMcpServer = z.discriminatedUnion('type', [
  z.object({ name: z.string(), type: z.literal('stdio'), command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()) }),
  z.object({ name: z.string(), type: z.literal('http'), url: z.string(), headers: z.record(z.string(), z.string()) }),
]);
export type SuiteMcpServer = z.infer<typeof SuiteMcpServer>;

/** A hook from `hooks/hooks.json` (Claude's format): a command that runs on an agent event, without asking. */
export const SuiteHook = z.object({
  event: z.string(),
  matcher: z.string().nullable(),
  command: z.string(),
});
export type SuiteHook = z.infer<typeof SuiteHook>;

/** M6d: a declared action as the suite's declares list it: its gate and the keys it reserves (only its own run gets them, after its gate). */
export const DeclaredAction = z.object({
  name: z.string(),
  title: z.string(),
  gate: GateSpec.nullable(),
  keys: z.array(z.string()),
  quick: z.boolean(),
});
export type DeclaredAction = z.infer<typeof DeclaredAction>;

/** A subagent's policy wherever it runs (M5b `agents:`). Keys and MCP servers it reserves reach only its sessions, after its gate. */
export const AgentPolicy = z.object({
  agent: z.string(),
  gate: GateSpec.nullable(),
  tier: Tier.nullable(),
  locks: z.array(z.string()),
  keys: z.array(z.string()),
  mcp: z.array(z.string()),
  /** M6b: `role:` and `model:` (a hint) wherever the subagent runs. */
  role: Role.nullable().optional(),
  model: z.string().nullable().optional(),
});
export type AgentPolicy = z.infer<typeof AgentPolicy>;

/** A record collection (M5b `collections:`). */
export const DeclaredCollection = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  /** The field whose value names a row, or null when the app makes ids. */
  key: z.string().nullable(),
  fields: z.array(InputField),
});
export type DeclaredCollection = z.infer<typeof DeclaredCollection>;

/** Everything a suite declares beyond its agents and workflows, for the review, the settings and the runner. */
export const SuiteDeclares = z.object({
  author: z.string().nullable(),
  license: z.string().nullable(),
  minTier: Tier.nullable(),
  keys: z.array(DeclaredKey),
  domains: z.array(DeclaredDomain),
  requirements: Requirements,
  /** Onboarding fields, asked once and shown to every agent under "Setup". */
  setup: z.array(InputField),
  skills: z.array(SkillInfo),
  mcpServers: z.array(SuiteMcpServer),
  hooks: z.array(SuiteHook),
  /** True when the folder has a top-level `bin/`, which goes on the steps' PATH. */
  hasBin: z.boolean(),
  /** Taste settings the dashboard edits (M5). Their values live in `preferences.md`. */
  parameters: z.array(InputField),
  /** True when the folder has a `dashboard/` (M5): the suite is Created and opens on its dashboard. */
  hasDashboard: z.boolean(),
  /** M6d: the actions from `actions:`, with their gates and the keys they reserve. */
  actions: z.array(DeclaredAction).optional(),
  /** Per-subagent policy from `agents:` (M5b): gates, tiers and reserved keys and MCP servers. */
  agentPolicies: z.array(AgentPolicy).optional(),
  /** Record collections from `collections:` (M5b). */
  collections: z.array(DeclaredCollection).optional(),
  /** Outcome fields from `outcomes:` (M6): what you record on a run (a reply, a signature). */
  outcomes: z.array(InputField).optional(),
  /** M10: `browser:`, when the suite drives the person's own browser. Absent otherwise. */
  browser: DeclaredBrowser.optional(),
  /** M11: what the shared setup chat runs (`profile`, `features`, `services`, `setup.questions`, `setup.firstWin`). Absent when the suite declares none of it. */
  onboarding: SuiteOnboarding.optional(),
});
export type SuiteDeclares = z.infer<typeof SuiteDeclares>;

// ---- Safety settings (M5b): gates and reservations are pinned; a change waits for the user's click in the app ----

export const SafetyChange = z.object({
  /** For example "Gate on the script publish", or "Key headers to api.example.com". */
  what: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
export type SafetyChange = z.infer<typeof SafetyChange>;

export const SafetyState = z.object({
  suiteId: SuiteId,
  pinnedAt: z.number().nullable(),
  /** Differences from the pinned settings. Empty when they match. Affected gated items wait until confirmed. */
  changes: z.array(SafetyChange),
});
export type SafetyState = z.infer<typeof SafetyState>;

export const SuiteSettings = z.object({
  mode: PermissionMode,
  /**
   * M6d: "Approve all future runs": every gate of this suite is approved as it comes, recorded as "Approved
   * automatically (your setting)". False by default. Neither a dashboard nor a chat turn a dashboard started can change it.
   */
  autoApprove: z.boolean(),
  /** Null runs on the app's default agent. */
  agentId: AgentId.nullable(),
  /** M6b: the user's model picks for this suite, per role or for `all` its work. They pin what they cover. */
  models: z.partialRecord(z.enum([...Role.options, 'all']), ModelPick).optional(),
  /** M9: how much Halfdesk asks for this suite; absent: the app's level (`ask.get`). */
  ask: AskLevel.optional(),
  /** M9: "Allowed without asking": what "Always allow this" remembered for this suite's chat and runs. */
  allowed: z.array(AllowRule).optional(),
});
export type SuiteSettings = z.infer<typeof SuiteSettings>;

export const SuiteProblem = z.object({
  /** Relative to the suite folder. */
  file: z.string(),
  line: z.number().int().nullable(),
  message: z.string(),
});
export type SuiteProblem = z.infer<typeof SuiteProblem>;

/** Where the suite's latest run stands, for lists. */
export const SuiteState = z.enum(['idle', 'running', 'waiting', 'failed']);
export type SuiteState = z.infer<typeof SuiteState>;

export const SuiteSummary = z.object({
  id: SuiteId,
  name: z.string(),
  description: z.string().nullable(),
  /** The suite's folder, an absolute path. */
  folder: z.string(),
  settings: SuiteSettings,
  state: SuiteState,
  lastRunAt: z.number().nullable(),
  /** Why the folder doesn't load as a suite. A suite with problems can't run. */
  problems: z.array(SuiteProblem),
  /** True when the folder has a `dashboard/` (Created), as `declares.hasDashboard` says. */
  hasDashboard: z.boolean(),
});
export type SuiteSummary = z.infer<typeof SuiteSummary>;

/** What an import reads (M4). Detected from the files, in `packages/importer`. */
export const SourceKind = z.enum([
  'suite',
  'agentProject',
  'claudePlugin',
  'claudeMarketplace',
  'codexPlugin',
  'codexMarketplace',
  'skill',
  'mcpServer',
  'gooseRecipe',
  'archonWorkflow',
]);
export type SourceKind = z.infer<typeof SourceKind>;

/**
 * M8: a suite installed from the marketplace, by its slug and the version installed. Plain strings here: the
 * marketplace's own schemas (`market.ts`) import this file.
 */
export const MarketOrigin = z.object({ slug: z.string().max(64), version: z.string().max(40) });
export type MarketOrigin = z.infer<typeof MarketOrigin>;

/** A stored marketplace image (an icon, an avatar or a screenshot), served at `GET /v1/media/<id>`. */
export const MediaId = z.string().regex(/^[0-9a-f]{32}\.(png|jpg|webp)$/);
export type MediaId = z.infer<typeof MediaId>;

/** Where an imported suite came from, for "Update from source". */
export const SuiteSource = z.object({
  kind: SourceKind,
  /** A folder, a file or a GitHub URL, as the user gave it. */
  label: z.string(),
  /** The commit a GitHub source was read at. */
  ref: z.string().nullable(),
  /** A marketplace's plugin. */
  plugin: z.string().nullable(),
  importedAt: z.number(),
  updatedAt: z.number().nullable(),
  /** True while the latest update from source can still be undone. */
  canUndoUpdate: z.boolean(),
  /** M8: set for a suite installed from the marketplace (its updates come from there; it can be rated). */
  market: MarketOrigin.nullable().optional(),
});
export type SuiteSource = z.infer<typeof SuiteSource>;

export const SuiteDetail = SuiteSummary.extend({
  declares: SuiteDeclares,
  /** Null for a suite added from a folder that already held one (M3). */
  source: SuiteSource.nullable(),
  /** True while a required setup field or key is missing: runs can't start. */
  needsSetup: z.boolean(),
  /** True when the folder has a `suite.yaml`. */
  hasManifest: z.boolean(),
  /** The default run's inputs (the top-level `inputs:`). */
  inputs: z.array(InputField),
  /** Every subagent file in `agents/`. */
  agents: z.array(z.object({ name: z.string(), description: z.string().nullable(), tier: Tier.nullable().optional() })),
  /** The workflows (saved tasks), `default` (the SOP) first when the suite has one. */
  workflows: z.array(WorkflowInfo),
});
export type SuiteDetail = z.infer<typeof SuiteDetail>;

// ---- Runs -------------------------------------------------------------------------------------

export const RunStatus = z.enum(['running', 'waiting', 'stopped', 'failed', 'completed', 'undone']);
export type RunStatus = z.infer<typeof RunStatus>;

export const StepStatus = z.enum(['pending', 'waiting', 'running', 'done', 'failed', 'stopped']);
export type StepStatus = z.infer<typeof StepStatus>;

/** What an agent used. Tokens and dollars only when the agent reports them. */
export const Usage = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  /** The agent's own figure. On a plan, it's notional. */
  costUsd: z.number().nullable(),
  durationMs: z.number().nonnegative(),
});
export type Usage = z.infer<typeof Usage>;

export const EstimateBasis = z.enum(['sameVersion', 'olderVersion', 'similarSteps', 'none']);
export type EstimateBasis = z.infer<typeof EstimateBasis>;

/** A step's expected agent usage, from earlier runs (see M3 "Cost"). */
export const CostEstimate = z.object({
  basis: EstimateBasis,
  /** How many earlier runs the figure comes from. */
  runs: z.number().int().nonnegative(),
  costUsd: z.number().nullable(),
  tokens: z.number().nullable(),
  durationMs: z.number().nullable(),
});
export type CostEstimate = z.infer<typeof CostEstimate>;

/**
 * Who decided a gate: the app's sheet (`host`), the chat on the user's words, a dashboard (approval-kind gates only),
 * `preapproved`: the user skipped approval for the run when they started it, or `auto` (M6d): the suite's
 * `autoApprove` setting ("Approved automatically (your setting)"), or `agent`: another agent through the MCP doorway,
 * for an everyday gate (never money or delete).
 */
export const GateDecider = z.enum(['host', 'chat', 'dashboard', 'preapproved', 'auto', 'agent']);
export type GateDecider = z.infer<typeof GateDecider>;

export const GateState = z.object({
  stepId: z.string(),
  spec: GateSpec,
  state: z.enum(['pending', 'approved', 'rejected']),
  comment: z.string().nullable(),
  decidedAt: z.number().nullable(),
  /** True when a dashboard made the decision (M5 decision 5: a dashboard may approve). */
  byDashboard: z.boolean(),
  /** Who decided it; null while pending, and for records from before it was kept. */
  decidedBy: GateDecider.nullable().optional(),
  /** The agent usage expected for the gated step. */
  estimate: CostEstimate.nullable(),
  /** An action call's inputs, for its approval card (`gatePayload`): stored key values scrubbed, long text cut. */
  inputs: InputValues.optional(),
});
export type GateState = z.infer<typeof GateState>;

/** A step's agent asking for permission or answering a question. Answered with `runs.answer`. */
export const RunRequest = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('permission'),
    requestId: z.string(),
    stepId: z.string(),
    toolName: z.string(),
    kind: ToolKind,
    title: z.string(),
    detail: z.string().nullable(),
    paths: z.array(z.string()),
    /** What the asking call does, when `kind` is about where it works (`AgentEvent`'s `callKind`). */
    callKind: ToolKind.optional(),
  }),
  z.object({ type: z.literal('question'), requestId: z.string(), stepId: z.string(), questions: z.array(Question) }),
]);
export type RunRequest = z.infer<typeof RunRequest>;

export const RunStep = z.object({
  id: z.string(),
  agent: z.string(),
  title: z.string(),
  status: StepStatus,
  /** The agent's one-line result. */
  summary: z.string().nullable(),
  error: z.string().nullable(),
  usage: Usage.nullable(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  /** What a waiting step waits for, for example "the gpu lock (used by Weekly video)". */
  waitingFor: z.string().nullable(),
  /** M6b: the agent and model it ran on (or will), and why. Null for a script; absent in older runs. */
  route: RouteInfo.nullable().optional(),
});
export type RunStep = z.infer<typeof RunStep>;

export const OutputFile = z.object({
  /** Relative to the suite folder, with forward slashes. */
  path: z.string(),
  /** How the run changed it; null for a declared output it didn't touch. */
  change: z.enum(['added', 'modified', 'deleted']).nullable(),
  /** Listed in the step's `outputs`. */
  declared: z.boolean(),
  exists: z.boolean(),
});
export type OutputFile = z.infer<typeof OutputFile>;

export const FeedbackVerdict = z.enum(['approve', 'reject', 'comment']);
export type FeedbackVerdict = z.infer<typeof FeedbackVerdict>;

export const Feedback = z.object({
  verdict: FeedbackVerdict,
  comment: z.string().nullable(),
  at: z.number(),
  /** M6: where it was given. Absent in older records. */
  by: z.enum(['host', 'chat', 'dashboard']).optional(),
});
export type Feedback = z.infer<typeof Feedback>;

/** Outcome values (M6): a field that is absent was never set; null clears it. */
export const OutcomeValues = z.record(z.string(), InputValue.nullable());
export type OutcomeValues = z.infer<typeof OutcomeValues>;

/** M6d: a run of a workflow (the SOP or a saved task), an ad-hoc task, or a tracked action. */
export const RunKind = z.enum(['suite', 'task', 'action']);
export type RunKind = z.infer<typeof RunKind>;

/** Who started a run (M5b). `host` is the app's own UI; `agent` another agent through the MCP doorway (2026-12-10). */
export const StartedBy = z.enum(['host', 'chat', 'dashboard', 'schedule', 'agent']);
export type StartedBy = z.infer<typeof StartedBy>;

/** One message in a task or free workflow, through the orchestrator (M5b). */
export const RunMessage = z.object({
  /** `orchestrator`, `user`, or a subagent's name. */
  from: z.string(),
  to: z.string(),
  text: z.string(),
  at: z.number(),
  /** The subagent turn that sent or got it. */
  stepId: z.string().nullable(),
});
export type RunMessage = z.infer<typeof RunMessage>;

/** A gated subagent, action or tool that ran in this run, for the audit and the undo warning (M5b). */
export const GatedAction = z.object({
  /** The gate, or `allow:<request>` for a card "Approve everything" answered (`ALLOWED_ACTION_PREFIX`). */
  gateId: z.string(),
  /** `agent:<name>`, `action:<name>` or `mcp:<server>/<tool>` (M6d). */
  target: z.string(),
  kind: GateKind,
  label: z.string().nullable(),
  /**
   * Where the approval came from: the app's sheet, the chat on the user's words, a dashboard (approval-kind gates only),
   * or the user's skip of approval for this run (`preapproved`). Null when no gate held.
   */
  approvedBy: GateDecider.nullable(),
  at: z.number(),
});
export type GatedAction = z.infer<typeof GatedAction>;

/**
 * A key a run needed and didn't have (the brief "Open Connect must land on the key"): one the action declares under
 * `needs` that isn't set up, or a declared key the script's own failure names. Read live, so once the key is saved
 * anywhere its state is `ready` and the run can be tried again.
 */
export const KeyNeed = z.object({
  /** The declared key, by its environment variable name, such as `AHREFS_API_KEY`. */
  name: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  /** Where to get one: the first https link in its description. */
  link: z.string().nullable(),
  /** `notLinked`: no keychain key chosen; `notStored`: linked to one that isn't in the keychain; `ready`: set up since. */
  state: z.enum(['notLinked', 'notStored', 'ready']),
  /** The keychain key it's linked to. */
  boundTo: z.string().nullable(),
  /** The actions that need it: those that declare it under `needs`, and the one that failed for it. */
  actions: z.array(z.object({ name: z.string(), title: z.string() })),
});
export type KeyNeed = z.infer<typeof KeyNeed>;

/**
 * M11 just in time: something a run needs that the user can connect on the spot: a service (`services:`, connected by
 * its MCP sign-in or its key), or a key or an MCP server of the suite's own, or (M12) the person's browser for a suite
 * with `browser:`. `id`: `service:elevenlabs`, or the requirement's (`key:ELEVENLABS_API_KEY`, `mcp:notes`,
 * `browser:browser`).
 */
export const ConnectNeed = z.object({
  id: z.string(),
  kind: z.enum(['service', 'key', 'mcp', 'browser']),
  name: z.string(),
  title: z.string(),
  why: z.string().nullable(),
  /**
   * browser-ready: the agent asks the person to do something themselves in their browser (sign in, a CAPTCHA, a code,
   * a consent): what (`task`), and the tab group it's in. The person presses Done (`runs.browserDone`) when it's done.
   */
  ask: z.object({ task: z.string().max(300), group: z.string() }).optional(),
});
export type ConnectNeed = z.infer<typeof ConnectNeed>;

/**
 * A run waiting for the user to connect what it needs, instead of failing ("Waiting for ElevenLabs"). The app shows the
 * connect card in a popup and a notification; once everything in `needs` is connected, the run goes on by itself.
 * `before`: the gate or action it waits in front of, if any.
 */
export const ConnectWait = z.object({ needs: z.array(ConnectNeed).min(1), since: z.number(), before: z.string().nullable() });
export type ConnectWait = z.infer<typeof ConnectWait>;

/** The services a wait names, in words: "ElevenLabs", "ElevenLabs and YouTube", "Ahrefs, Gmail and YouTube". */
export function connectNames(needs: readonly Pick<ConnectNeed, 'title'>[]): string {
  const titles = [...new Set(needs.map((need) => need.title))];
  return titles.length <= 1 ? (titles[0] ?? '') : `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}`;
}

/**
 * A waiting run's line ("Needs ElevenLabs to continue"); browser-ready: what the person is asked to do in their
 * browser, and where ("Sign in to GitHub in your browser, in the “Sales desk” tab group, then press Done").
 */
export function connectTitle(needs: readonly ConnectNeed[]): string {
  const ask = needs.find((need) => need.ask)?.ask;
  return ask ? `${ask.task.replace(/[.\s]+$/, '')} in your browser, in the “${ask.group}” tab group, then press Done` : `Needs ${connectNames(needs)} to continue`;
}

/** An ad-hoc task (M5b): an instruction, inputs and the subagents it may use. No subagents: the orchestrator works alone (M5's task). */
export const RunTask = z.object({
  title: z.string(),
  instruction: z.string(),
  /** Null when the task may use no subagents. */
  agents: z.array(z.string()).nullable(),
  tier: Tier.nullable(),
  maxTurns: z.number().int().nullable(),
});
export type RunTask = z.infer<typeof RunTask>;

export const RunInfo = z.object({
  id: RunId,
  suiteId: SuiteId,
  kind: RunKind,
  /** M5b, all optional so older producers stay valid. The workflow a suite run follows. */
  workflow: z.string().nullable().optional(),
  task: RunTask.nullable().optional(),
  /** M6d: a tracked action's run: the action's name and title (its inputs are the run's). */
  action: z.object({ name: z.string(), title: z.string().optional() }).nullable().optional(),
  /** The data row the run was started from. */
  record: RecordLink.nullable().optional(),
  startedBy: StartedBy.nullable().optional(),
  /** The latest messages (at most 200), oldest first, and how many there are in all. */
  messages: z.array(RunMessage).optional(),
  messageCount: z.number().int().nonnegative().optional(),
  /** Subagents that took a turn, in first-use order. */
  agentsUsed: z.array(z.string()).optional(),
  /** Subagent turns used and the limit, for tasks and free workflows. */
  turns: z.object({ used: z.number().int().nonnegative(), limit: z.number().int().positive() }).nullable().optional(),
  actions: z.array(GatedAction).optional(),
  /** True when another run of the suite ran at the same time; its undo is refused. */
  overlapped: z.boolean().optional(),
  /**
   * The user skipped approval for this run when they started it, in the app or in their own words in the chat, or
   * (M6) when they pre-approved the schedule that started it.
   */
  preApproved: z
    .object({
      by: z.enum(['host', 'chat', 'schedule']),
      /** "Approve everything": the agents' permission cards and script cards were answered too, not just gates. */
      all: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  /**
   * The suite's "Approve all future runs" was on when it started: every gate approves itself, money, publish, send and
   * delete included (each recorded as approved automatically). Scripts and tools changed since your review run too,
   * each logged (your "Skip it too", 2026-11-30).
   */
  autoApprove: z.boolean().optional(),
  /** M6: the schedule that started it. */
  scheduleId: ShortId.nullable().optional(),
  /** M6: a scheduled run waiting for the agent's plan limit to reset. `until` is null when the agent gave no reset time. */
  held: z.object({ until: z.number().nullable(), agentId: AgentId, reason: z.string() }).nullable().optional(),
  /** M6: the outcome you recorded (`outcomes:` fields). */
  outcome: OutcomeValues.nullable().optional(),
  /** 1, 2, 3… per suite. */
  number: z.number().int().positive(),
  status: RunStatus,
  agentId: AgentId,
  mode: PermissionMode,
  /** An action run's text inputs are cut past 32,000 characters here; its script gets them whole. */
  inputs: InputValues,
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  /** In order: the subagent turns as the orchestrator starts them, or a solo run's one step. */
  steps: z.array(RunStep),
  gates: z.array(GateState),
  /** Open permission and question requests from the running step. */
  requests: z.array(RunRequest),
  /** Totals across the run's steps. */
  usage: Usage,
  outputs: z.array(OutputFile),
  feedback: z.array(Feedback),
  error: z.string().nullable(),
  /** A key it failed for: the app offers a field for it in place, and Connect opens on it. Absent: none. */
  needsKey: KeyNeed.nullable().optional(),
  /** M11: what it waits for the user to connect, while it waits. Absent: nothing. */
  connect: ConnectWait.nullable().optional(),
  canResume: z.boolean(),
  /** See `undoState`: at most one run of a suite can be undone at a time. */
  canUndo: z.boolean(),
  /**
   * M6e QA: time between its start and its last (re)start when it wasn't going: stopped before a resume, or the app
   * closed. See `runElapsedMs`. Absent: none.
   */
  pausedMs: z.number().nonnegative().optional(),
  /** M6e QA: it changed files or records in the suite's folder. Absent in older producers: treated as true. */
  madeChanges: z.boolean().optional(),
});
export type RunInfo = z.infer<typeof RunInfo>;

/**
 * A run that ended because you rejected one of its gates: "Declined", in the calm idle tone, never a red "Failed" or
 * "didn't finish". A failed run counts only when no step started after the rejection: an orchestrated run whose agent
 * gave up then was declined, but one whose later step broke failed on its own, and keeps its error and Try again.
 */
export function isDeclined(run: Pick<RunInfo, 'status' | 'gates' | 'steps'>): boolean {
  if (run.status !== 'stopped' && run.status !== 'failed') return false;
  const rejected = run.gates.filter((gate) => gate.state === 'rejected');
  if (rejected.length === 0) return false;
  if (run.status === 'stopped') return true;
  const at = Math.max(...rejected.map((gate) => gate.decidedAt ?? 0));
  return !run.steps.some((step) => step.startedAt !== null && step.startedAt > at);
}

/** How long a run has been going: from its start to its end (or now), less its pauses, so a closed app never counts. */
export function runElapsedMs(run: { startedAt: number; endedAt: number | null; pausedMs?: number | null }, now: number): number {
  return Math.max(0, (run.endedAt ?? now) - run.startedAt - (run.pausedMs ?? 0));
}

/** What the undo rule reads of a run. An active run has the status `running` or `waiting`. */
export type UndoFacts = Pick<RunInfo, 'number' | 'status' | 'overlapped' | 'madeChanges'>;

const isGoing = (run: Pick<RunInfo, 'status'>) => run.status === 'running' || run.status === 'waiting';
const runList = (numbers: number[]) => `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;

/**
 * Whether a finished run can be undone now, among all its suite's runs, and if not, why, in one line (M6e QA). Runs undo
 * newest first, so a later run that changed files or records, and still stands, goes first; one that changed nothing
 * doesn't stand in the way. An overlapped run's undo leaves its file changes (D12), so it still stands once undone.
 * Nothing is undone while a run is going. `note` is null when there's nothing to say: the run is going or undone.
 */
export function undoState(run: UndoFacts, runs: readonly UndoFacts[]): { canUndo: boolean; note: string | null } {
  if (isGoing(run) || run.status === 'undone') return { canUndo: false, note: null };
  const going = runs.filter((other) => other.number !== run.number && isGoing(other)).sort((a, b) => b.number - a.number)[0];
  if (going) return { canUndo: false, note: `Nothing can be undone while run ${going.number} is going.` };
  if (run.madeChanges === false) return { canUndo: false, note: `Run ${run.number} changed no files or records, so there's nothing to undo.` };
  const later = runs
    .filter((other) => other.number > run.number && other.madeChanges !== false && (other.status !== 'undone' || other.overlapped))
    .map((other) => other.number)
    .sort((a, b) => a - b);
  const kept = runs.find((other) => later.includes(other.number) && other.status === 'undone');
  if (kept) {
    return { canUndo: false, note: `Run ${run.number} can't be undone: run ${kept.number} ran alongside another run, and its file changes stayed when it was undone.` };
  }
  if (later.length === 1) return { canUndo: false, note: `Run ${later[0]} changed files or records after run ${run.number}. Undo run ${later[0]} first.` };
  if (later.length > 1) {
    const which = later.length <= 3 ? `Runs ${runList(later)}` : `${later.length} later runs`;
    return { canUndo: false, note: `${which} changed files or records after run ${run.number}. Undo them first, newest first.` };
  }
  return { canUndo: true, note: null };
}

export const RunEvent = z.discriminatedUnion('type', [
  /** The run's state changed. Carries the whole run. */
  z.object({ type: z.literal('run'), run: RunInfo }),
  /** A step's agent (or the orchestrator, step id `orchestrator`) streamed something. */
  z.object({ type: z.literal('agent'), stepId: z.string(), event: AgentEvent }),
]);
export type RunEvent = z.infer<typeof RunEvent>;

export const StepEstimate = z.object({ stepId: z.string(), estimate: CostEstimate, price: Price.nullable() });
export type StepEstimate = z.infer<typeof StepEstimate>;

// ---- Chats ------------------------------------------------------------------------------------

/** `app` for the app chat; a suite's chat uses the suite's id. */
export const ChatId = z.union([z.literal('app'), SuiteId]);
export type ChatId = z.infer<typeof ChatId>;

/**
 * M9: an @mention: exactly this reference goes with the message (the app adds what it is to the agent's prompt).
 * `label` is what the chip shows.
 */
export const ChatRef = z.discriminatedUnion('type', [
  z.object({ type: z.literal('suite'), suiteId: SuiteId, label: z.string().max(200) }),
  z.object({ type: z.literal('file'), suiteId: SuiteId, path: z.string().min(1).max(1000), label: z.string().max(200) }),
  z.object({ type: z.literal('record'), suiteId: SuiteId, collection: z.string().min(1).max(100), id: z.string().min(1).max(200), label: z.string().max(200) }),
  z.object({ type: z.literal('run'), runId: RunId, label: z.string().max(200) }),
]);
export type ChatRef = z.infer<typeof ChatRef>;

/**
 * M9: a file sent with a message: one on this computer (dropped or picked; main gives its path), or pasted bytes
 * (base64, 10 MB at most), which the app saves in the chat's folder first.
 */
export const ChatAttachment = z.union([
  z.object({ name: z.string().min(1).max(255), path: z.string().min(1).max(4096) }),
  z.object({ name: z.string().min(1).max(255), mime: z.string().max(100), data: z.string().max(14_000_000) }),
]);
export type ChatAttachment = z.infer<typeof ChatAttachment>;

/** M9: a file a message carried, as the transcript keeps it. Images go to the agent as images where it takes them. */
export const ChatFile = z.object({ name: z.string(), path: z.string(), size: z.number().int().nonnegative(), image: z.boolean() });
export type ChatFile = z.infer<typeof ChatFile>;

/** M9: the model and thinking level picked for a chat; `effort` null: Automatic for that model. */
export const ChatModelPick = z.object({ model: z.string().min(1).max(200), effort: Effort.nullable() });
export type ChatModelPick = z.infer<typeof ChatModelPick>;

export const ChatItem = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('user'),
    id: z.string(),
    text: z.string(),
    /** M9: the @mentions and files sent with it. */
    refs: z.array(ChatRef).optional(),
    files: z.array(ChatFile).optional(),
    at: z.number(),
  }),
  /** One agent event, in order. The UI folds them into messages, tool cards and request cards. */
  z.object({ type: z.literal('agent'), event: AgentEvent, at: z.number() }),
  /** How the user answered a permission or question card, so history shows it exactly. */
  z.object({ type: z.literal('answer'), requestId: z.string(), answer: RequestAnswer, at: z.number() }),
  /** A run started in this suite: the UI shows its live card here. */
  z.object({ type: z.literal('run'), runId: RunId, at: z.number() }),
  /**
   * M6: a chat edit waiting for Keep or Discard (`suites.reviews`); the UI shows its live review card here.
   * `suiteId` is the review's suite (the app chat's reviews belong to any); absent in older transcripts.
   */
  z.object({ type: z.literal('review'), reviewId: ShortId, suiteId: SuiteId.optional(), at: z.number() }),
  /** A deleting action the chat agent asked for, waiting for the user's click. Later items with the same id replace it. */
  z.object({
    type: z.literal('confirm'),
    requestId: z.string(),
    title: z.string(),
    detail: z.string().nullable(),
    /** `failed`: confirmed, but what it confirmed didn't work (`error` says why); the card never shows it as done. */
    state: z.enum(['pending', 'confirmed', 'cancelled', 'failed']),
    error: z.string().optional(),
    /** M9: the card offers "Always allow this" (remembered for the suite, or the app chat); on a confirmed card, it was chosen. */
    always: z.boolean().optional(),
    /**
     * The card holds the mode chooser for a suite being added (the chat's folder add), starting at this mode; on a
     * confirmed card, the mode it was added in.
     */
    mode: PermissionMode.optional(),
    at: z.number(),
  }),
  /** The chat agent asked to store a key: the user types the value into this card, never into the chat. */
  z.object({
    type: z.literal('keyInput'),
    requestId: z.string(),
    name: z.string(),
    label: z.string().nullable(),
    /** A suite's declared key: the card says what it's for, and links the saved key to the suite. */
    suite: z.object({ id: SuiteId, name: z.string(), why: z.string().nullable() }).optional(),
    state: z.enum(['pending', 'saved', 'cancelled']),
    at: z.number(),
  }),
  /** Something the app says in the chat, for example that the agent couldn't start. */
  z.object({ type: z.literal('notice'), level: z.enum(['info', 'error']), text: z.string(), at: z.number() }),
  /** M6b: a suggested dashboard update (`suggestions.list`); the UI shows its live card here. */
  z.object({ type: z.literal('suggestion'), suggestionId: ShortId, suiteId: SuiteId, at: z.number() }),
  /**
   * M10: the browser setup card (`browser.status`): the stepper, live, with its secure token field. Null suite: the app
   * chat's (its test tab group is "Halfdesk").
   */
  z.object({ type: z.literal('browserSetup'), suiteId: SuiteId.nullable(), at: z.number() }),
  /** M11: the connect card for one of a suite's services (`services_connect`), live. */
  z.object({ type: z.literal('connect'), suiteId: SuiteId, service: z.string(), at: z.number() }),
  /**
   * M9: several steps the chat proposes, on one card: Approve all runs exactly these, in order, as the user's click.
   * Later items with the same id replace it.
   */
  z.object({
    type: z.literal('plan'),
    requestId: z.string(),
    title: z.string(),
    steps: z.array(z.object({ title: z.string(), detail: z.string().nullable() })),
    state: z.enum(['pending', 'approved', 'cancelled']),
    at: z.number(),
  }),
  /**
   * M9: something done at once ("Done · Undo"), with Undo when it can be undone (`chat.answer` with `undo`). Later items
   * with the same id replace it.
   */
  z.object({ type: z.literal('done'), id: z.string(), title: z.string(), undo: z.boolean(), state: z.enum(['done', 'undone']), at: z.number() }),
  /**
   * M9: buttons the agent offers after an answer ("Run it", "Schedule it", "Add it to the dashboard"); a click calls the
   * app (`chat.answer` with `button`). Later items with the same id replace it, with the button chosen.
   */
  z.object({
    type: z.literal('buttons'),
    requestId: z.string(),
    buttons: z.array(z.object({ id: z.string(), label: z.string().max(60) })).min(1).max(4),
    chosen: z.string().nullable(),
    at: z.number(),
  }),
]);
export type ChatItem = z.infer<typeof ChatItem>;

export const ChatInfo = z.object({
  id: ChatId,
  suiteId: SuiteId.nullable(),
  agentId: AgentId.nullable(),
  /** M9: the app chat's own mode (remembered per chat; else what the ask level implies), or the suite's. */
  mode: PermissionMode,
  /** M9: how much Halfdesk asks in this chat: the suite's level, or the app's. */
  ask: AskLevel,
  /** M9: the model picked for this chat; null: Automatic (the smart route's pick). */
  model: ChatModelPick.nullable(),
  /** M9: the smart route's pick for this chat (the menu's "Default"); null until the chat's agent is known. */
  route: z.object({ model: z.string(), effort: Effort.nullable() }).nullable(),
  /** True while the agent works on a turn. */
  busy: z.boolean(),
  items: z.array(ChatItem),
});
export type ChatInfo = z.infer<typeof ChatInfo>;

/** M9: a chat's state without its transcript (`chat.state`, after a mode, model or ask level change). */
export const ChatState = ChatInfo.omit({ items: true });
export type ChatState = z.infer<typeof ChatState>;

export const ChatAnswer = z.union([
  RequestAnswer,
  /** M9: `always` with ok: "Always allow this", remembered for the suite (or the app chat) by the card's kind of action. */
  z.object({ type: z.literal('confirm'), ok: z.boolean(), always: z.boolean().optional(), mode: PermissionMode.optional() }),
  /** After the card stored the key itself with `keys.set`, or the user cancelled. */
  z.object({ type: z.literal('keyInput'), saved: z.boolean() }),
  /** M9: a plan card's Approve all (ok) or Cancel. */
  z.object({ type: z.literal('plan'), ok: z.boolean() }),
  /** M9: Undo on a "Done" line (the request id is the line's id). */
  z.object({ type: z.literal('undo') }),
  /** M9: a button the agent offered. */
  z.object({ type: z.literal('button'), buttonId: z.string() }),
]);
export type ChatAnswer = z.infer<typeof ChatAnswer>;

// ---- Agents at work ---------------------------------------------------------------------------

export const ActivityItem = z.object({
  id: z.string(),
  kind: z.enum(['step', 'coordinator', 'chat', 'test', 'import', 'edit', 'suggestion', 'learning']),
  agentId: AgentId,
  suiteId: SuiteId.nullable(),
  /** For example "Sample suite · draft". */
  label: z.string(),
  /** M6b: the model's name ("Sonnet"), when known. */
  modelLabel: z.string().nullable().optional(),
  /** The model's id, which names its provider on the model providers' engine ("ollama/qwen3:8b"), when known. */
  model: z.string().nullable().optional(),
  since: z.number(),
  /** Where its messages live: a run's step (`orchestrator` for a run's coordinator; `runs.transcript`), or a chat. */
  runId: RunId.nullable().optional(),
  stepId: z.string().nullable().optional(),
  chatId: ChatId.nullable().optional(),
});
export type ActivityItem = z.infer<typeof ActivityItem>;

/** One conversation of a chat: the one open now (`current`), or one kept from before (`chat.sessions`). */
export const ChatSession = z.object({
  id: z.string(),
  current: z.boolean(),
  /** The first thing the user wrote, cut short; null for a conversation with nothing from the user yet. */
  title: z.string().nullable(),
  /** The last item's time, or when it started. */
  at: z.number(),
  /** How many messages the user sent in it. */
  messages: z.number().int().nonnegative(),
});
export type ChatSession = z.infer<typeof ChatSession>;

/** The `gateId` prefix of an action "Approve everything" allowed (a permission or script card, not a gate). */
export const ALLOWED_ACTION_PREFIX = 'allow:';
