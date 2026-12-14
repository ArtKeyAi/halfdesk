import type {
  AgentAuth,
  AgentEvent,
  AgentId,
  AgentSource,
  DownloadProgress,
  EndpointModel,
  ModelInfo,
  PermissionMode,
  RequestAnswer,
  Tiers,
  UsageLimits,
} from '@halfdesk/types';

/** The one interface every agent sits behind. Nothing outside an adapter knows an agent's protocol. */

/** Where an agent is on this machine. */
export interface Detection {
  installed: boolean;
  /** The real executable (never a `.cmd` shim). */
  path: string | null;
  version: string | null;
  source: AgentSource | null;
}

/** What one check of a detected agent finds: sign-in, providers, plan usage and models. */
export interface Inspection {
  auth: AgentAuth;
  /** Connected model providers, for agents that have them. Names only. */
  providers: string[];
  usage: UsageLimits | null;
  models: ModelInfo[];
}

/** An MCP server with every value already resolved (keys read from the keychain by the caller). */
export type McpLaunch =
  | { name: string; type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { name: string; type: 'http'; url: string; headers: Record<string, string> };

export interface SessionOptions {
  /** The folder the agent works in. */
  cwd: string;
  mode: PermissionMode;
  /** A concrete model id from `Inspection.models`, or null for the agent's default. */
  model: string | null;
  /**
   * M6f: a thinking level from the model's `efforts`, or null/absent for the model's default. Claude Code: `--effort`;
   * Codex: `model_reasoning_effort` and each turn's `effort`; Antigravity: `thought_level`; OpenCode: the model variant.
   */
  effort?: string | null;
  /** The agent's own session id from an earlier `started` event. */
  resumeId?: string;
  /** Extra environment variables, such as the keys a suite declares. */
  env?: Record<string, string>;
  mcpServers?: McpLaunch[];
  /**
   * A suite's hooks in Claude's `hooks/hooks.json` format (event → matcher groups → command hooks), with
   * `${CLAUDE_PLUGIN_ROOT}` already replaced. Claude Code and Codex run them; the other agents ignore them.
   * Never set for import sessions.
   */
  hooks?: Record<string, unknown>;
  /**
   * False for throwaway sessions, such as the app's agent tests: the agent keeps no transcript
   * or thread in the user's own history, so the session can't be resumed. Defaults to true.
   */
  persist?: boolean;
  /**
   * False keeps the session to reading and editing files: no tool of the agent's own that runs commands or reaches
   * the web (M5: edit jobs and imports, whose deny policy would never see a command the agent approves itself).
   * Claude Code approves read-only shell commands without asking, so its adapter removes those tools. The other
   * agents ask before every command, and the caller's policy denies them. Defaults to true.
   */
  shell?: boolean;
  /**
   * M5b: true turns off the agent's own subagent tools, so every subagent turn goes through the app and is tracked
   * (orchestrator and subagent sessions). Per the messaging spike (`docs/milestones/m5b/messaging.md`): Claude gets
   * `--disallowedTools Agent,Workflow`; Codex has them off in every session already; OpenCode gets a `subagent * deny`
   * rule after the mode rules. Antigravity has no switch: the runner interrupts a turn that starts one.
   */
  noSubagents?: boolean;
  /**
   * True keeps the agent's own tools to files, commands and finding the app's tools: no web, subagent, scheduling or
   * other built-in tools, whose descriptions go with every call (the app chat: it works through the app's tools, yet
   * makes small edits and runs single commands itself). Claude Code only; the other agents bring no such set. With
   * `shell: false`, the file tools alone stay.
   */
  lean?: boolean;
}

/** M9: an image file sent with a prompt (PNG, JPEG, GIF or WebP). */
export interface PromptImage {
  path: string;
  mime: string;
}

export interface AgentSession {
  readonly agentId: AgentId;
  /** The agent's own session id, once the agent has reported it. */
  readonly sessionId: string | null;
  /**
   * Events arrive in order; `exit` is always last. Nothing is emitted before `start` resolves
   * (a failed launch rejects `start` instead). Returns an unsubscribe function.
   */
  onEvent(listener: (event: AgentEvent) => void): () => void;
  /**
   * Sends a user message. Resolves when the turn has ended (after its `turnEnd` event). M9: `images` go with it as
   * images where the agent takes them (`AgentAdapter.takesImages`); elsewhere the caller names their paths in the text.
   */
  prompt(text: string, images?: readonly PromptImage[]): Promise<void>;
  /** Answers a pending `permission` or `question` event. */
  answer(requestId: string, answer: RequestAnswer): Promise<void>;
  setMode(mode: PermissionMode): Promise<void>;
  /** Stops the current turn. The session stays open for the next prompt. */
  interrupt(): Promise<void>;
  /** Ends the agent process and everything it started. Safe to call twice. */
  close(): Promise<void>;
}

export interface AgentAdapter {
  readonly id: AgentId;
  readonly name: string;
  detect(): Promise<Detection>;
  inspect(detection: Detection): Promise<Inspection>;
  /**
   * M6: the plan windows only, never a model turn, as cheaply as the agent allows. Null when the agent has no plan
   * windows (OpenCode; Codex on an API key) or the read fails. Optional: an adapter without it has no reading.
   */
  readUsage?(detection: Detection): Promise<UsageLimits | null>;
  /** Strong, standard and fast picks from the agent's own model list, or null if it can't tell. */
  defaultTiers(models: ModelInfo[]): Tiers | null;
  /**
   * The official install command for this platform: run inside the app with no window and no input, or in a visible
   * terminal when that fails (Run it in Terminal). Null when the app installs it itself.
   */
  installScript(platform: NodeJS.Platform): string | null;
  /** The agent's own sign-in command, run in a visible terminal. Null when sign-in happens elsewhere. */
  signInScript(detection: Detection, platform: NodeJS.Platform): string | null;
  /** For agents the app installs itself (the private OpenCode): download, verify and unpack. */
  install?(onProgress: (progress: DownloadProgress) => void): Promise<void>;
  start(detection: Detection, options: SessionOptions): Promise<AgentSession>;
  /** M9: whether `prompt` sends images as images. Absent or false: the caller names their paths in the text instead. */
  readonly takesImages?: boolean;
}

/** What every adapter factory receives from the orchestrator. */
export interface AdapterContext {
  /** The app's own data folder, for anything an adapter must keep (for example the private OpenCode). */
  dataDir: string;
  /**
   * Keys the user linked to this agent's model providers, read from the keychain when called:
   * provider name to key value (for example `{ openrouter: '…' }`). The adapter maps each provider
   * to the environment variable its agent reads, and never writes a key to a file or a log.
   */
  providerKeys(): Promise<Record<string, string>>;
  /**
   * M6f: the local and custom OpenAI-compatible providers the user saved, for the model engine (agent `opencode`)
   * only. Their keys, when they have one, come from `providerKeys` under the same id.
   */
  endpoints?(): Promise<ProviderEndpoint[]>;
}

/** M6f: a local server or a custom OpenAI-compatible provider, with the models the user listed. */
export interface ProviderEndpoint {
  id: string;
  name: string;
  kind: 'local' | 'custom';
  baseUrl: string;
  models: EndpointModel[];
}
