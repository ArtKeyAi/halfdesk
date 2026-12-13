import { z } from 'zod';
import { SuiteId } from './suites';

/** The shared environment: keys, company basics, MCP servers and shared tools. */

/** Key names are environment-variable names, because that's how suites receive them. */
export const KeyName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'Use capitals, digits and underscores, starting with a letter.');

/** A suite whose setup links a stored key, and the declared names it receives the key under. */
export const KeyUse = z.object({
  suiteId: SuiteId,
  name: z.string(),
  keyNames: z.array(z.string()),
});
export type KeyUse = z.infer<typeof KeyUse>;

export const KeyInfo = z.object({
  name: KeyName,
  label: z.string().nullable(),
  updatedAt: z.number(),
  /**
   * The suites whose setup links this key (a link, not a copy: a new value reaches all of them). Only `keys.list`
   * fills it; agents and MCP servers that use the key aren't counted.
   */
  usedBy: z.array(KeyUse).optional(),
});
export type KeyInfo = z.infer<typeof KeyInfo>;

export const CompanyBasics = z.object({
  name: z.string().max(200),
  website: z.string().max(500),
  description: z.string().max(4000),
  country: z.string().max(100),
  currency: z.string().max(10),
  language: z.string().max(100),
  // M11: the rest of the shared "About you" profile (`profile:` parts voice, audience and brand), reused by every suite.
  /** Voice: the tone, and words to use or avoid. */
  voice: z.string().max(2000).optional(),
  /** Who they serve. */
  audience: z.string().max(2000).optional(),
  /** An https image of their logo. */
  logo: z.string().max(1000).optional(),
  /** Brand colours, as hex. */
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(6).optional(),
});
export type CompanyBasics = z.infer<typeof CompanyBasics>;

/**
 * A value given to an MCP server: a stored key (by name) or a plain, non-secret value.
 * A key can sit inside a larger value through `template`, where `{key}` marks the spot
 * (for example `Bearer {key}`).
 */
export const BoundValue = z.union([
  z.object({ key: KeyName, template: z.string().includes('{key}').optional() }),
  z.object({ value: z.string() }),
]);
export type BoundValue = z.infer<typeof BoundValue>;

/**
 * A stdio server's args and an HTTP server's URL may hold `{{key:NAME}}`: the stored key NAME, put in at launch (a token
 * in a URL's query or after `--token`). settings.json keeps the placeholder, never the value.
 */
export const KEY_PLACEHOLDER = /\{\{key:([A-Z][A-Z0-9_]{0,63})\}\}/g;

export const McpTransport = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: z.record(z.string(), BoundValue),
  }),
  z.object({
    type: z.literal('http'),
    url: z.string().min(1),
    headers: z.record(z.string(), BoundValue),
  }),
]);
export type McpTransport = z.infer<typeof McpTransport>;

export const McpServer = z.object({
  id: z.string(),
  /** Short name the agents see, for example "github". */
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  title: z.string().nullable(),
  /** The official MCP Registry name it came from, if any. */
  registryName: z.string().nullable(),
  transport: McpTransport,
  addedAt: z.number(),
  /** `oauth`: an HTTP server you sign in to in the browser (Halfdesk's own sign-in, tokens in the keychain). Absent means none. */
  auth: z.enum(['none', 'oauth']).optional(),
  /** For an `oauth` server: whether a sign-in is stored. Only `mcp.list` fills it. */
  signedIn: z.boolean().optional(),
  /** The suites that link this server, and the needs it meets there. Only `mcp.list` fills it. */
  usedBy: z.array(z.object({ suiteId: SuiteId, name: z.string(), needs: z.array(z.string()) })).optional(),
});
export type McpServer = z.infer<typeof McpServer>;

/** A variable a registry server asks for (an environment variable, header or argument). */
export const McpVariable = z.object({
  name: z.string(),
  description: z.string().nullable(),
  required: z.boolean(),
  secret: z.boolean(),
  default: z.string().nullable(),
});
export type McpVariable = z.infer<typeof McpVariable>;

/** One way to run a registry server: a package (npm, PyPI, Docker…) or a remote endpoint. */
export const McpInstallOption = z.object({
  kind: z.enum(['npm', 'pypi', 'docker', 'remote', 'other']),
  label: z.string(),
  /** The transport with every variable still unbound; `mcp.add` binds them. */
  transport: McpTransport,
  variables: z.array(McpVariable),
});
export type McpInstallOption = z.infer<typeof McpInstallOption>;

export const RegistryEntry = z.object({
  name: z.string(),
  title: z.string().nullable(),
  description: z.string(),
  version: z.string(),
  websiteUrl: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  options: z.array(McpInstallOption),
});
export type RegistryEntry = z.infer<typeof RegistryEntry>;

export const McpTestResult = z.object({
  ok: z.boolean(),
  tools: z.array(z.object({ name: z.string(), description: z.string().nullable() })),
  error: z.string().nullable(),
  durationMs: z.number(),
  /** True when an HTTP server answered that it needs a sign-in (401 with OAuth metadata). */
  needsSignIn: z.boolean().optional(),
});
export type McpTestResult = z.infer<typeof McpTestResult>;

export const ToolId = z.enum(['ffmpeg', 'chrome', 'python', 'node']);
export type ToolId = z.infer<typeof ToolId>;

export const ToolCheck = z.object({
  id: ToolId,
  name: z.string(),
  found: z.boolean(),
  version: z.string().nullable(),
  path: z.string().nullable(),
  install: z.object({
    manager: z.enum(['winget', 'brew', 'apt']).nullable(),
    /** The exact command the Install button runs in a visible terminal. */
    command: z.string().nullable(),
    url: z.string(),
  }),
});
export type ToolCheck = z.infer<typeof ToolCheck>;

/** What a visible-terminal action started. */
export const TerminalLaunch = z.object({
  started: z.boolean(),
  command: z.string(),
  error: z.string().nullable(),
  /** Set when Halfdesk watches the window: `agents.terminalClosed` names it once the person closes it. */
  id: z.string().optional(),
});
export type TerminalLaunch = z.infer<typeof TerminalLaunch>;

/** An agent whose own MCP config Connect can read, on the user's click. */
export const ConfigAgent = z.enum(['claude', 'codex', 'opencode', 'antigravity']);
export type ConfigAgent = z.infer<typeof ConfigAgent>;

/**
 * An MCP server found in an agent's own config that meets a suite's need. Names only: the target hides secrets, and
 * `slots` are the key names its values would be stored under.
 */
export const AgentServerMatch = z.object({
  agent: ConfigAgent,
  /** Where it was read, with ~ for the home folder (`~/.claude.json`, a plugin's `.mcp.json`). */
  file: z.string(),
  /** The server's name in that config. */
  name: z.string(),
  /** The suite need it meets. */
  need: z.string(),
  type: z.enum(['stdio', 'http']),
  target: z.string(),
  slots: z.array(z.string()),
  /** True when it's an HTTP server with no stored credential that asks for a sign-in: Halfdesk signs in itself. */
  signIn: z.boolean(),
  /**
   * False when importing it leaves a key empty: its config has no value Halfdesk can read for a slot (one only its
   * agent fills, such as a Claude plugin's `${user_config.api_key}`). Absent reads as true.
   */
  complete: z.boolean().optional(),
});
export type AgentServerMatch = z.infer<typeof AgentServerMatch>;

/** A key a proposed server needs, and where to get one. */
export const McpProposalSlot = z.object({
  name: z.string(),
  description: z.string().nullable(),
  required: z.boolean(),
  /** A page where the user gets the key (the vendor's console), when the agent found one. */
  howToGet: z.string().nullable(),
});
export type McpProposalSlot = z.infer<typeof McpProposalSlot>;

/** What the agent search proposes for a need. Code checks it before it's shown; nothing runs until the user adds it. */
export const McpProposal = z.object({
  name: z.string(),
  title: z.string().nullable(),
  /** In words: what it is and why it fits the need. */
  why: z.string(),
  /** Where it came from: the MCP Registry (with its name) or the vendor's page. */
  source: z.object({ kind: z.enum(['registry', 'web']), registryName: z.string().nullable(), url: z.string().nullable() }),
  /** With slots as `{ key }` bindings or `{{key:NAME}}` placeholders, never values. */
  transport: McpTransport,
  slots: z.array(McpProposalSlot),
  /** Code probed it: an HTTP server that offers Halfdesk's sign-in, so no key is needed. */
  signIn: z.boolean(),
  /** True when it runs a command on this computer (stdio). */
  runsLocally: z.boolean(),
  /** The registry entry's namespace matches the vendor's own domain or GitHub org. */
  official: z.boolean(),
});
export type McpProposal = z.infer<typeof McpProposal>;

/** One agent search for a suite's MCP need ("Find it for me"). */
export const McpFind = z.object({
  id: z.string(),
  suiteId: SuiteId,
  need: z.string(),
  status: z.enum(['searching', 'proposed', 'failed', 'accepted', 'discarded']),
  progress: z.array(z.string()),
  /** The model it ran on (M6b), null until it starts. */
  modelLabel: z.string().nullable(),
  proposal: McpProposal.nullable(),
  error: z.string().nullable(),
  startedAt: z.number(),
});
export type McpFind = z.infer<typeof McpFind>;
