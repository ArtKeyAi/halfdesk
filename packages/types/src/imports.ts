import { z } from 'zod';
import { AgentId, PermissionMode, RouteInfo, Tier } from './agents';
import { KeyName } from './environment';
import {
  DeclaredBrowser,
  DeclaredDomain,
  GateKind,
  InputField,
  InputValues,
  MarketOrigin,
  MediaId,
  SuiteId,
  Requirements,
  ShortId,
  SkillInfo,
  SourceKind,
  Usage,
  WorkflowInfo,
} from './suites';
import { ActionInfo } from './actions';

/** Imports (M4): a source becomes a suite in the M3 format, reviewed before it's accepted. */

export const ImportId = ShortId;
export type ImportId = z.infer<typeof ImportId>;

/** What the user points the importer at. The kind is detected from the files. */
export const ImportSource = z.discriminatedUnion('type', [
  z.object({ type: z.literal('folder'), path: z.string().min(1) }),
  /** A single file: a SKILL.md, a recipe, a workflow, a `.zip` or `.plugin`, a `server.json` or `.mcp.json`. */
  z.object({ type: z.literal('file'), path: z.string().min(1) }),
  /** A public github.com URL: a repo, or `/tree/<ref>/<path>` and `/blob/<ref>/<path>` inside one. */
  z.object({ type: z.literal('github'), url: z.string().url().max(2000) }),
  /** An MCP server from the official registry, by its registry name. */
  z.object({ type: z.literal('mcpRegistry'), name: z.string().min(1).max(200) }),
  /** An MCP server config pasted as JSON (`.mcp.json` or a registry `server.json`). */
  z.object({ type: z.literal('mcpConfig'), text: z.string().min(2).max(20000) }),
]);
export type ImportSource = z.infer<typeof ImportSource>;

/**
 * Which of the two ways in an import is. `import` (Import): a suite that's ready (a `.dsuite` file, a suite's folder or
 * repo). No agent reads it, and anything else stops at `needsAgent`. `convert` (Skill to a suite): an agent turns a skill,
 * a plugin, an agent project, a workflow, a recipe or an MCP server into one; a ready suite is still imported at once.
 */
export const ImportIntent = z.enum(['import', 'convert']);
export type ImportIntent = z.infer<typeof ImportIntent>;

export const ImportStatus = z.enum([
  'fetching',
  'reading',
  /** Import found something that isn't a ready suite (`kind` says what): waiting for `imports.convert`, with no agent used. */
  'needsAgent',
  /** A marketplace: waiting for `imports.choose`. */
  'choosing',
  /** The import agent is working. */
  'importing',
  'building',
  'ready',
  /** An update found the source unchanged. Nothing to review. */
  'upToDate',
  'failed',
  'accepted',
  'discarded',
]);
export type ImportStatus = z.infer<typeof ImportStatus>;

/** A plugin listed in a marketplace. */
export const MarketplaceChoice = z.object({
  name: z.string(),
  description: z.string().nullable(),
  /** Where it lives, in words: "this repo, plugins/x", "github.com/o/r". */
  where: z.string(),
  /** False for sources the importer refuses (npm, command, archive). */
  supported: z.boolean(),
  reason: z.string().nullable(),
});
export type MarketplaceChoice = z.infer<typeof MarketplaceChoice>;

/** Something in the source that runs a program. Always found by code, never taken from the agent's word. */
export const ReviewScript = z.object({
  /** Relative to the suite folder (or the source, when dropped). */
  path: z.string(),
  /**
   * `script`: a file that runs (skills' scripts/, scripts/). `hook`: runs on an agent event. `bin`: on the steps' PATH.
   * `mcpCommand`: a stdio MCP server. `shellStep`: a workflow node that runs a shell command (Archon `bash`).
   * `inlineShell`: a `!` command inside a command or skill. `plugin`: other code an agent loads (OpenCode plugins,
   * Claude mods, monitors, workflow scripts, `headersHelper`).
   */
  kind: z.enum(['script', 'hook', 'bin', 'mcpCommand', 'shellStep', 'inlineShell', 'plugin']),
  /** The command line, or the hook's event and command. */
  runs: z.string(),
  /** For hooks: the event, for example PostToolUse. */
  when: z.string().nullable(),
  /** True when the import agent mentioned it. */
  declared: z.boolean(),
  kept: z.boolean(),
  /** M6d: the action that runs it, when one does. */
  action: z.string().nullish(),
  /**
   * M6d: a kept script (scripts/, bin/, helpers/, tools/, a skill's scripts/) that no action runs: the action accept's
   * `makeActions` would add for it, by its name and how it runs. Absent for hooks and anything that isn't a script.
   */
  newAction: z
    .object({ name: z.string(), title: z.string(), quick: z.boolean(), gate: GateKind.nullable() })
    .nullish(),
});
export type ReviewScript = z.infer<typeof ReviewScript>;

export const ReviewKey = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  required: z.boolean(),
  /** Files that reference it, for example `.mcp.json`. */
  foundIn: z.array(z.string()),
  /** True when the import agent declared it; false when only code found it. */
  declared: z.boolean(),
  /** A key with this name is already in the keychain. */
  stored: z.boolean(),
});
export type ReviewKey = z.infer<typeof ReviewKey>;

export const ReviewMcpServer = z.object({
  name: z.string(),
  type: z.enum(['stdio', 'http']),
  /** The URL, or the command line for a server that runs on this computer. */
  target: z.string(),
  keys: z.array(z.string()),
});
export type ReviewMcpServer = z.infer<typeof ReviewMcpServer>;

/** A file the steps use from outside the imported folder, copied in at `to` unless the user switches it off at accept. */
export const ReviewOutsideFile = z.object({
  /** Where it is, relative to the imported folder (`../helpers/x.mjs`). */
  from: z.string(),
  /** Where it lands in the suite folder (`helpers/x.mjs`, `skills/<name>`). */
  to: z.string(),
  /** `file`: one file; `skill`: a whole skill folder; `package`: a script's `package.json` or lockfile. */
  kind: z.enum(['file', 'skill', 'package']),
  bytes: z.number().int().nonnegative(),
  /** Kept files that reference it (empty for a package file brought along by a script). */
  referencedIn: z.array(z.string()),
  /** Set when it builds paths from its own location (`import.meta.url`, `__dirname` plus `..`): worth checking. */
  note: z.string().nullable(),
});
export type ReviewOutsideFile = z.infer<typeof ReviewOutsideFile>;

/** An MCP server the steps use, and how the import can meet it. Never carries a value. */
export const ReviewMcpNeed = z.object({
  name: z.string(),
  title: z.string().nullable(),
  why: z.string().nullable(),
  tools: z.array(z.string()),
  required: z.boolean(),
  /** True when the import agent declared it; false when only code found it. */
  declared: z.boolean(),
  /**
   * `bundled`: the suite's own `.mcp.json` has it. `shared`: a server with this name is already in Halfdesk.
   * `source`: an entry in a project `.mcp.json` above the folder can be added to Halfdesk. `none`: connect it in setup.
   */
  metBy: z.enum(['bundled', 'shared', 'source', 'none']),
  sharedServerId: z.string().nullable(),
  /** The project entry for `source`: its file, transport and URL or command (secrets removed), and its key slots. */
  sourceEntry: z
    .object({
      file: z.string(),
      type: z.enum(['stdio', 'http']),
      target: z.string(),
      slots: z.array(z.string()),
      /** Set when it can't be added for you ("Add by hand: its URL carries a key"); its key part is hidden in `target`. */
      reason: z.string().nullable().optional(),
    })
    .nullable(),
});
export type ReviewMcpNeed = z.infer<typeof ReviewMcpNeed>;

export const ReviewFile = z.object({
  path: z.string(),
  /** `suite` and `agent` are written from the draft; `copied` came from the source; `generated` are per-agent files. */
  kind: z.enum(['suite', 'agent', 'copied', 'generated']),
  bytes: z.number().int().nonnegative(),
});
export type ReviewFile = z.infer<typeof ReviewFile>;

/** An update from source: how the new import meets the folder's local edits. */
export const ReviewMerge = z.object({
  /** Files the source changed, applied cleanly. */
  updated: z.array(z.string()),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  /** Files where both changed the same lines: the local version stays. */
  clashes: z.array(z.string()),
});
export type ReviewMerge = z.infer<typeof ReviewMerge>;

export const ImportReview = z.object({
  name: z.string(),
  description: z.string().nullable(),
  version: z.string().nullable(),
  author: z.string().nullable(),
  license: z.string().nullable(),
  kind: SourceKind,
  minTier: Tier.nullable(),
  /** M6d: the workflows (saved tasks), `default` (the SOP) first. */
  workflows: z.array(WorkflowInfo),
  /**
   * The source's file the SOP (the suite's `AGENTS.md`) is written from: `AGENTS.md`, `CLAUDE.md`, a Goose recipe or
   * an Archon workflow. Null when the source has none. Absent in older reviews.
   */
  sopFrom: z.string().nullable().optional(),
  agents: z.array(z.object({ name: z.string(), description: z.string().nullable() })),
  inputs: z.array(InputField),
  setup: z.array(InputField),
  skills: z.array(SkillInfo),
  scripts: z.array(ReviewScript),
  keys: z.array(ReviewKey),
  domains: z.array(DeclaredDomain.extend({ foundIn: z.array(z.string()) })),
  /** M6d: the declared actions, with their gates. */
  actions: z.array(ActionInfo),
  mcpServers: z.array(ReviewMcpServer),
  requirements: Requirements,
  files: z.array(ReviewFile),
  /** Source files left out, and why (a secret, a symlink, too big…). */
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
  /** Literal secrets replaced by a `${NAME}` reference. */
  secretsRemoved: z.array(z.object({ path: z.string(), name: z.string() })),
  /** What the user should know: the agent's notes and the importer's warnings. */
  notes: z.array(z.string()),
  merge: ReviewMerge.nullable(),
  /** Files from outside the imported folder, offered to include. Absent in older reviews. */
  outside: z.array(ReviewOutsideFile).optional(),
  /** MCP servers the steps use. Absent in older reviews. */
  mcpNeeds: z.array(ReviewMcpNeed).optional(),
  /** The source carries a `dashboard/` (M5): code that runs in a sandboxed frame, can use the network, read and write the suite folder, start runs and approve any of its gates (money, publish, send and delete included). */
  hasDashboard: z.boolean(),
  /** M10: `browser:`, when the suite drives the person's own browser, signed in as them. Absent otherwise. */
  browser: DeclaredBrowser.optional(),
});
export type ImportReview = z.infer<typeof ImportReview>;

/**
 * M11: a one-click Marketplace install's phase, as its tile on the Suites page shows it: the download, the checks
 * (sha256, signature, every file's hash), then reading, building and adding it, then added.
 */
export const InstallPhase = z.enum(['downloading', 'checking', 'settingUp', 'ready']);
export type InstallPhase = z.infer<typeof InstallPhase>;

export const MarketInstall = z.object({
  /** The suite's name and icon as its Marketplace listing has them. */
  name: z.string(),
  icon: MediaId.nullable(),
  phase: InstallPhase,
  /** The download's whole percent while downloading; null in the other phases. */
  percent: z.number().int().min(0).max(100).nullable(),
  /** The mode the suite is added in (Auto unless the user picked another), so Try again keeps it. Absent: Auto. */
  mode: PermissionMode.optional(),
});
export type MarketInstall = z.infer<typeof MarketInstall>;

export const ImportInfo = z.object({
  id: ImportId,
  source: ImportSource,
  /** Import or Skill to a suite. Absent in older imports, which had one way in. */
  intent: ImportIntent.optional(),
  /** The source in words: a path or URL, and the chosen plugin. */
  label: z.string(),
  kind: SourceKind.nullable(),
  status: ImportStatus,
  /** Set for an update from source. */
  updateOf: SuiteId.nullable(),
  /** The agent and tier that ran (or run) the import; null for imports that need no agent. */
  agentId: AgentId.nullable(),
  tier: Tier,
  /** M6b: the model it runs on and why; null for imports that need no agent. Absent in older imports. */
  route: RouteInfo.nullable().optional(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  /** Short lines, newest last: what the import is doing. */
  progress: z.array(z.string()),
  choices: z.array(MarketplaceChoice),
  error: z.string().nullable(),
  review: ImportReview.nullable(),
  usage: Usage.nullable(),
  /** The suite, once accepted. A Marketplace install sets it as the suite joins the app, a moment before. */
  suiteId: SuiteId.nullable(),
  /** M8: an install or update from the marketplace, its signature and hashes checked before it's read. */
  market: MarketOrigin.nullable().optional(),
  /**
   * M11: set for a one-click Marketplace install, which has no review: it adds itself once ready, asking only for
   * important things. Updates keep their review.
   */
  install: MarketInstall.nullable().optional(),
});
export type ImportInfo = z.infer<typeof ImportInfo>;

/** A suite's onboarding: the setup fields and the keys it declares, with what's filled in. */
export const SuiteSetup = z.object({
  fields: z.array(InputField),
  values: InputValues,
  keys: z.array(
    z.object({
      name: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      required: z.boolean(),
      /** The keychain key this suite uses for it; null when none is picked yet. */
      boundTo: KeyName.nullable(),
      /** True when the bound key is in the keychain. */
      stored: z.boolean(),
    }),
  ),
  /** MCP servers the steps use, and the shared server each is linked to. Absent before this was added. */
  mcp: z
    .array(
      z.object({
        name: z.string(),
        title: z.string(),
        why: z.string().nullable(),
        required: z.boolean(),
        /** The shared server (Environment page) it's linked to; null when none is picked yet. */
        linkedTo: z.string().nullable(),
        /** True when the suite's own `.mcp.json` has a server of this name, which meets it without a link. */
        bundled: z.boolean(),
      }),
    )
    .optional(),
  /** Requirement ids the user set to "Run without it" (`mcp:tinyfish`). */
  skip: z.array(z.string()).optional(),
  /** True when every required field and key is filled in. */
  complete: z.boolean(),
});
export type SuiteSetup = z.infer<typeof SuiteSetup>;

