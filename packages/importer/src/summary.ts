import type { InputField, SuiteMcpServer, ReviewScript, SourceKind, Tier } from '@halfdesk/types';
import type { Draft } from './draft';
import type { SourceFolder } from './paths';
import type { Proposals } from './read/proposals';

/**
 * What a reader learned from a source: one normalized shape for every kind. Paths are relative to the source root
 * (the folder the reader read), with forward slashes. Everything here comes from code, never from the import agent.
 */

export type Harness = 'claude' | 'codex' | 'opencode' | 'antigravity' | 'goose' | 'archon' | 'halfdesk';

export interface SourceAgent {
  name: string;
  description: string | null;
  /** From the file's model or effort; null when it doesn't say. */
  tier: Tier | null;
  /** Claude tool names, when the file lists them. */
  tools: string[] | null;
  maxTurns: number | null;
  /** The model as written, for the review's notes. */
  model: string | null;
  /** The instructions. */
  body: string;
  file: string;
  harness: Harness;
}

export interface SourceSkill {
  name: string;
  description: string | null;
  /** The skill's folder; empty for a source that is the skill. */
  folder: string;
  file: string;
}

export interface SourceCommand {
  name: string;
  description: string | null;
  file: string;
  argumentHint: string | null;
}

export interface SourceMcp {
  server: SuiteMcpServer;
  file: string;
  /** `${NAME}` references in its env and headers. */
  refs: string[];
  /** The transport as the source spelled it. */
  transport: string;
}

/** A hook in Claude's format, with `${CLAUDE_PLUGIN_ROOT}` for the plugin's folder. */
export interface SourceHook {
  event: string;
  matcher: string | null;
  command: string;
  timeout: number | null;
  file: string;
}

export interface SourceScript {
  path: string;
  kind: ReviewScript['kind'];
  runs: string;
  when: string | null;
  /** In words: "plugin hook", "skill script"… */
  detail: string;
}

export interface SourceKey {
  name: string;
  title: string;
  description: string | null;
  required: boolean;
  /** Files that reference it. */
  foundIn: string[];
}

export interface SourceDomain {
  host: string;
  why: string | null;
  foundIn: string[];
}

/** A file or folder the suite keeps: `from` in the source, `to` in the suite folder. */
export interface KeptPath {
  from: string;
  to: string;
}

/** A source file the suite doesn't keep, and why ("agent config: regenerated"). */
export interface LeftOut {
  path: string;
  reason: string;
}

/** A file or skill folder outside the imported folder that its texts use (`findOutside`). */
export interface OutsideCandidate {
  /** Relative to the imported folder, for example `../helpers/x.mjs`. */
  from: string;
  /** Where it is on disk. */
  abs: string;
  /** Where it lands in the suite folder: its path under the ancestor folder it was found in. */
  to: string;
  /** `skill`: a whole skill folder (`to` is `skills/<name>`); `package`: a script's `package.json` or lockfile. */
  kind: 'file' | 'skill' | 'package';
  bytes: number;
  /** Source files that reference it; for an import of a script, that script's `to`. Empty for a package file. */
  referencedIn: string[];
  /** Set when it builds paths from its own location: worth checking. */
  note: string | null;
}

/** Outside candidates copied (through `copySource`) into `dir`, each at `dir/<to>`. */
export interface OutsideFiles {
  dir: string;
  files: OutsideCandidate[];
}

/** An MCP server the instructions use: `mcp__<name>__<tool>` names and frontmatter tool lists. */
export interface McpUse {
  name: string;
  tools: string[];
  foundIn: string[];
  required: boolean;
}

export interface SourceSummary {
  kind: SourceKind;
  detectedBy: string;
  name: string;
  /** A display name, when the source has one. */
  title: string | null;
  description: string | null;
  version: string | null;
  author: string | null;
  license: string | null;
  agents: SourceAgent[];
  skills: SourceSkill[];
  commands: SourceCommand[];
  /** AGENTS.md or CLAUDE.md text (not a bare `@AGENTS.md`). */
  rules: { file: string; text: string } | null;
  mcpServers: SourceMcp[];
  hooks: SourceHook[];
  /** Everything that runs code, found by the scan whatever the kind. */
  scripts: SourceScript[];
  keys: SourceKey[];
  domains: SourceDomain[];
  setup: InputField[];
  inputs: InputField[];
  requirements: { tools: string[]; notes: string | null };
  keep: KeptPath[];
  /** Source files not kept, with the reason (the copy's own skips are in the copy report). */
  leftOut: LeftOut[];
  /** Outside files passed to `readSource`, and every file found under their copy (suite paths). */
  outside: (OutsideFiles & { copied: string[] }) | null;
  /** MCP servers the kept texts, outside texts and agent tool lists use. */
  mcpUses: McpUse[];
  /** The catalog's command-line tools the instructions run (`gh`, `gcloud`): each becomes a service with `cli: official`. */
  clis?: string[];
  /** Paths outside the folder that hooks, MCP servers and inline commands run (`findOutside` looks for them). */
  outsideRefs: Array<{ token: string; foundIn: string }>;
  /** A draft the code can derive on its own; the import agent improves it. */
  baseline: Draft;
  /** Unsupported parts and anything else the review should say. */
  notes: string[];
  /** Every file in the source, for checks and the import prompt. */
  files: string[];
  /** M6d: the bundles, outputs and actions code proposes from the texts (the baseline carries them). */
  proposed?: Proposals;
  /** M6d: where the source was, for rewriting instructions that point outside it. Absent in older imports. */
  sourceFolder?: SourceFolder;
}
