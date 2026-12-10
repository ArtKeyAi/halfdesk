import { z } from 'zod';
import type { PromptImage } from '../adapter';

/**
 * The parts of `codex app-server`'s v2 protocol the adapter reads, checked on Codex CLI 0.160.0.
 * Schemas are lenient: only the fields we use are declared, unknown fields are ignored, and most are optional,
 * because the server sends fields its own generated types lack.
 */

const str = z.string();
const num = z.number();

export const ThreadInfo = z.object({ id: str, path: str.nullish(), modelProvider: str.nullish() });

/** The reply to `thread/start` and `thread/resume`. */
export const ThreadReply = z.object({
  thread: ThreadInfo,
  model: str.nullish(),
  approvalPolicy: z.unknown().optional(),
  sandbox: z.object({ type: str, excludeTmpdirEnvVar: z.boolean().optional() }).nullish(),
});
export type ThreadReply = z.infer<typeof ThreadReply>;

export const TurnReply = z.object({ turn: z.object({ id: str }) });

/** A string field we read if it's there; any other shape counts as missing instead of failing the whole message. */
const text = str.nullish().catch(null);

const FileUpdate = z.object({ path: str });
const CommandAction = z.object({ command: text });

export const Item = z.object({
  type: str,
  id: str,
  status: text,
  command: text,
  commandActions: z.array(CommandAction).nullish().catch(null),
  changes: z.array(FileUpdate).nullish().catch(null),
  server: text,
  tool: text,
  arguments: z.unknown().optional(),
  query: text,
  kind: text,
  agentThreadId: text,
  agentPath: text,
});
export type Item = z.infer<typeof Item>;

export const ItemNotification = z.object({ threadId: str, item: Item });
export const DeltaNotification = z.object({ threadId: str, itemId: str.optional(), delta: str });

const TokenBreakdown = z.object({ inputTokens: num.optional(), outputTokens: num.optional() });
export const TokenUsageNotification = z.object({
  threadId: str,
  tokenUsage: z.object({ last: TokenBreakdown.optional(), total: TokenBreakdown.optional() }),
});

const RateLimitWindow = z.object({ usedPercent: num, windowDurationMins: num.nullish(), resetsAt: num.nullish() });
export const RateLimitSnapshot = z.object({ primary: RateLimitWindow.nullish(), secondary: RateLimitWindow.nullish() });
export type RateLimitSnapshot = z.infer<typeof RateLimitSnapshot>;
export const RateLimitsNotification = z.object({ rateLimits: RateLimitSnapshot });
export const RateLimitsReply = z.object({ rateLimits: RateLimitSnapshot });

/**
 * `codexErrorInfo` (M6) is a `CodexErrorInfo`: a string such as `usageLimitExceeded` (the plan) or `rateLimitExceeded`
 * (short-term), or an object keyed by one for the variants that carry data.
 */
const TurnError = z.object({ message: str, additionalDetails: str.nullish(), codexErrorInfo: z.unknown().optional() });
export type TurnError = z.infer<typeof TurnError>;
export const ErrorNotification = z.object({ error: TurnError, willRetry: z.boolean().optional(), threadId: str.optional() });
export const TurnStarted = z.object({ threadId: str, turn: z.object({ id: str }) });
export const TurnCompleted = z.object({
  threadId: str,
  turn: z.object({ id: str, status: str, error: TurnError.nullish() }),
});
export const RequestResolved = z.object({ requestId: z.union([num, str]) });

export const CommandApproval = z.object({
  threadId: str,
  itemId: str,
  /** `command`, or `writeStdin` for input to a running terminal. Missing on older servers, meaning `command`. */
  kind: str.nullish(),
  /** Set for a zsh-bridge subcommand or stdin callback, null for a plain command. */
  approvalId: str.nullish(),
  /** Set when Codex asks to let a command reach a host. */
  networkApprovalContext: z.unknown().optional(),
  /** The argv Codex will run, POSIX-quoted into one string. */
  command: str.nullish(),
  commandActions: z.array(CommandAction).nullish(),
  /** The directory the command runs in. */
  cwd: str.nullish(),
  reason: str.nullish(),
});
export type CommandApproval = z.infer<typeof CommandApproval>;
/**
 * Codex asks before an MCP tool call (one without `readOnlyHint`) as an MCP elicitation marked in `_meta`
 * (0.160.0). It names the server and the arguments, not the tool: that comes from the call's `item/started`.
 */
export const McpToolApproval = z.object({
  threadId: str,
  serverName: str,
  message: str.nullish(),
  _meta: z.looseObject({ codex_approval_kind: z.literal('mcp_tool_call'), tool_params: z.unknown().optional() }),
});
export const FileChangeApproval = z.object({
  threadId: str,
  itemId: str,
  reason: str.nullish(),
  grantRoot: str.nullish(),
});

export const AccountReply = z.object({
  account: z
    .object({ type: str, planType: str.nullish() })
    .nullable(),
  requiresOpenaiAuth: z.boolean().optional(),
});
export type AccountReply = z.infer<typeof AccountReply>;

export const CodexModel = z.object({
  id: str,
  displayName: str.nullish(),
  description: str.nullish(),
  hidden: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  defaultReasoningEffort: str.nullish(),
  supportedReasoningEfforts: z.array(z.object({ reasoningEffort: str })).nullish(),
});
export type CodexModel = z.infer<typeof CodexModel>;
export const ModelListReply = z.object({ data: z.array(CodexModel), nextCursor: str.nullish() });

const McpTable = z.object({ mcp_servers: z.record(str, z.unknown()).nullish() });

export const ConfigReadReply = z.object({
  config: McpTable,
  origins: z.record(str, z.object({ name: z.object({ type: str }) })).nullish(),
  /** With `includeLayers`: every layer, including a project layer that's off because the folder isn't trusted on disk. */
  layers: z
    .array(z.object({ name: z.object({ type: str }), config: McpTable.catch({}), disabledReason: str.nullish() }))
    .nullish(),
});
export type ConfigReadReply = z.infer<typeof ConfigReadReply>;

export const ReadinessReply = z.object({ status: str });

/** The reply to `hooks/list`: each hook's key, where it comes from, and the hash Codex trusts it at. */
export const ListedHook = z.object({
  key: str,
  source: str,
  currentHash: str.nullish(),
  trustStatus: str.nullish(),
  enabled: z.boolean().nullish(),
  isManaged: z.boolean().nullish(),
});
export type ListedHook = z.infer<typeof ListedHook>;
export const HooksListReply = z.object({
  data: z.array(z.object({ hooks: z.array(ListedHook), errors: z.array(z.object({ message: str })).catch([]) })),
});

// ---- What we send ----

/** A `turn/start` input: the text, then each image as a `localImage` that Codex reads from disk. */
export function turnInput(text: string, images: readonly PromptImage[] = []) {
  return [
    { type: 'text', text, text_elements: [] },
    ...images.map((image) => ({ type: 'localImage', path: image.path })),
  ];
}
