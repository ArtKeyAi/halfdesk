import type { AgentEvent, PermissionMode, RequestAnswer, ToolKind } from '@halfdesk/types';
import { usageLimitError } from '../limits';
import { usageFromRateLimits } from './account';
import { editsInside } from './modes';
import { fileCommandRefusal } from './powershell';
import {
  CommandApproval,
  DeltaNotification,
  ErrorNotification,
  FileChangeApproval,
  ItemNotification,
  McpToolApproval,
  RateLimitsNotification,
  RequestResolved,
  TokenUsageNotification,
  TurnCompleted,
  TurnStarted,
  type Item,
  type RateLimitSnapshot,
  type TurnError,
} from './protocol';
import type { RpcId } from './rpc';

/**
 * Turns `codex app-server` notifications and server requests into our events. Pure: the session driver feeds it
 * messages and carries out the replies it returns. Events from a subagent's thread carry that thread's id.
 */

export type Reply = { result: unknown } | { error: { code: number; message: string } };

export interface Step {
  events: AgentEvent[];
  /** An answer to send for the server request just handled (auto-accepted edits, refused requests). */
  reply?: Reply;
  /** The thread's turn has ended. */
  turnEnded?: boolean;
}

interface Pending {
  id: RpcId;
  kind: 'command' | 'fileChange' | 'mcpTool';
}

interface McpCall {
  thread: string;
  server: string;
  tool: string;
  args: string;
}

export interface TranslatorOptions {
  cwd: string;
  platform: NodeJS.Platform;
  mode(): PermissionMode;
  /** True when the session runs on an API key, so a rejected key gets a plain explanation. */
  apiKey: boolean;
  /** An MCP server's own name, when the session gave it another one in Codex (`mcpConfig`). */
  serverName?(name: string): string;
}

const TOOL_STATUS: Record<string, 'running' | 'done' | 'failed' | 'declined'> = {
  inProgress: 'running',
  completed: 'done',
  failed: 'failed',
  declined: 'declined',
};
const TURN_STATUS: Record<string, 'completed' | 'interrupted' | 'failed'> = {
  completed: 'completed',
  interrupted: 'interrupted',
  failed: 'failed',
};

function commandText(command: string | null | undefined, actions: { command?: string | null }[] | null | undefined): string {
  const parsed = (actions ?? []).map((action) => action.command).filter((value): value is string => !!value);
  return parsed.length ? parsed.join(' && ') : (command ?? '');
}

function describeTool(item: Item): { name: string; kind: ToolKind; title: string } | null {
  switch (item.type) {
    case 'commandExecution':
      return { name: 'shell', kind: 'execute', title: commandText(item.command, item.commandActions) };
    case 'fileChange':
      return { name: 'apply_patch', kind: 'edit', title: (item.changes ?? []).map((change) => change.path).join(', ') || 'Edit files' };
    case 'mcpToolCall':
      return { name: `${item.server ?? 'mcp'}.${item.tool ?? 'tool'}`, kind: 'other', title: `${item.server ?? 'mcp'}: ${item.tool ?? ''}` };
    case 'webSearch':
      return { name: 'web_search', kind: 'search', title: item.query ?? 'Web search' };
    case 'dynamicToolCall':
    case 'collabAgentToolCall':
      return { name: item.tool ?? item.type, kind: 'other', title: item.tool ?? item.type };
    default:
      return null;
  }
}

/**
 * Accept edits: a plain command request (no stdin, network host or stated reason, such as asking for more access)
 * whose PowerShell provably only reads or writes files inside the folder.
 */
function inFolderFileCommand(request: CommandApproval, options: TranslatorOptions): boolean {
  const { kind, approvalId, networkApprovalContext, reason, command, cwd } = request;
  if ((kind ?? 'command') !== 'command' || approvalId || networkApprovalContext != null || reason || !command || !cwd) return false;
  return fileCommandRefusal(command, { folder: options.cwd, cwd, platform: options.platform }) === null;
}

/**
 * A turn error as the app shows it. M6: the plan's usage limit (`codexErrorInfo: usageLimitExceeded`, not the
 * short-term `rateLimitExceeded`) is marked as such, with the reset of `snapshot`'s used-up window when there is one.
 */
export function errorText(error: TurnError, apiKey: boolean, snapshot: RateLimitSnapshot | null = null): string {
  const text = `${error.message} ${error.additionalDetails ?? ''}`;
  if (apiKey && /invalid_api_key|Incorrect API key/i.test(text)) return 'OpenAI rejected the API key (invalid_api_key). Check the key and try again.';
  const info = error.codexErrorInfo;
  if (info === 'usageLimitExceeded' || (typeof info === 'object' && info !== null && 'usageLimitExceeded' in info)) {
    return usageLimitError(error.message, usedUpReset(snapshot));
  }
  return error.message;
}

/** The latest reset of a window at 100 %, in epoch ms, or null. */
function usedUpReset(snapshot: RateLimitSnapshot | null): number | null {
  const resets = [snapshot?.primary, snapshot?.secondary].flatMap((window) => (window && window.usedPercent >= 100 && window.resetsAt ? [window.resetsAt * 1000] : []));
  return resets.length > 0 ? Math.max(...resets) : null;
}

export function createTranslator(options: TranslatorOptions) {
  const serverName = options.serverName ?? ((name: string) => name);
  let threadId: string | null = null;
  const pending = new Map<string, Pending>();
  const editPaths = new Map<string, string[]>();
  /** MCP calls in progress, so an approval (which names only the server and arguments) can name its tool. */
  const mcpCalls = new Map<string, McpCall>();
  let turnTokens: { input: number; output: number } | null = null;
  let turnFailure: string | null = null;
  /** The latest plan windows Codex sent, for a usage-limit error's reset time. */
  let snapshot: RateLimitSnapshot | null = null;

  const from =(thread: string) => (thread === threadId ? undefined : thread);
  const subagent = (thread: string) => {
    const id = from(thread);
    return id === undefined ? {} : { subagent: id };
  };

  /** Requests nobody answered are withdrawn when the turn ends or Codex resolves them itself. */
  function cancelPending(): AgentEvent[] {
    const events: AgentEvent[] = [...pending.keys()].map((requestId) => ({ type: 'requestCancelled', requestId }));
    pending.clear();
    return events;
  }

  function item(params: unknown, done: boolean): AgentEvent[] {
    const parsed = ItemNotification.safeParse(params);
    if (!parsed.success) return [];
    const { item: entry, threadId: thread } = parsed.data;
    if (entry.server) entry.server = serverName(entry.server);
    if (entry.type === 'fileChange' && entry.changes) editPaths.set(entry.id, entry.changes.map((change) => change.path));
    if (entry.type === 'mcpToolCall') {
      if (done) mcpCalls.delete(entry.id);
      else mcpCalls.set(entry.id, { thread, server: entry.server ?? '', tool: entry.tool ?? '', args: JSON.stringify(entry.arguments ?? null) });
    }
    if (entry.type === 'subAgentActivity' && entry.agentThreadId) {
      return [
        {
          type: 'tool',
          id: `subagent:${entry.agentThreadId}`,
          name: 'subagent',
          kind: 'other',
          title: entry.agentPath ?? entry.agentThreadId,
          status: entry.kind === 'completed' ? 'done' : 'running',
          ...subagent(thread),
        },
      ];
    }
    const tool = describeTool(entry);
    if (!tool) return [];
    const status = done ? (TOOL_STATUS[entry.status ?? 'completed'] ?? 'done') : 'running';
    return [{ type: 'tool', id: entry.id, ...tool, status, ...subagent(thread) }];
  }

  return {
    get threadId() {
      return threadId;
    },
    setThread(id: string) {
      threadId = id;
    },
    pending(requestId: string): Pending | undefined {
      return pending.get(requestId);
    },
    settle(requestId: string) {
      pending.delete(requestId);
    },
    startTurn() {
      turnTokens = null;
      turnFailure = null;
    },

    notification(method: string, params: unknown): Step {
      switch (method) {
        case 'item/agentMessage/delta':
        case 'item/reasoning/summaryTextDelta':
        case 'item/reasoning/textDelta': {
          const parsed = DeltaNotification.safeParse(params);
          // A subagent's own words stay in its thread; its tools and requests are what the user sees.
          if (!parsed.success || parsed.data.threadId !== threadId) return { events: [] };
          return { events: [{ type: method === 'item/agentMessage/delta' ? 'text' : 'thinking', delta: parsed.data.delta }] };
        }
        case 'item/started':
          return { events: item(params, false) };
        case 'item/completed':
          return { events: item(params, true) };
        case 'thread/tokenUsage/updated': {
          const parsed = TokenUsageNotification.safeParse(params);
          const last = parsed.success ? parsed.data.tokenUsage.last : undefined;
          if (last) {
            turnTokens ??= { input: 0, output: 0 };
            turnTokens.input += last.inputTokens ?? 0;
            turnTokens.output += last.outputTokens ?? 0;
          }
          return { events: [] };
        }
        case 'account/rateLimits/updated': {
          const parsed = RateLimitsNotification.safeParse(params);
          if (parsed.success) snapshot = parsed.data.rateLimits;
          const usage = parsed.success ? usageFromRateLimits(parsed.data.rateLimits, Date.now()) : null;
          return { events: usage ? [{ type: 'limits', usage }] : [] };
        }
        case 'error': {
          const parsed = ErrorNotification.safeParse(params);
          // Codex retries on its own and says so; only a final error is news.
          if (!parsed.success || parsed.data.willRetry) return { events: [] };
          if (parsed.data.threadId && parsed.data.threadId !== threadId) return { events: [] };
          turnFailure = errorText(parsed.data.error, options.apiKey, snapshot);
          return { events: [{ type: 'error', message: turnFailure }] };
        }
        case 'serverRequest/resolved': {
          const parsed = RequestResolved.safeParse(params);
          if (!parsed.success) return { events: [] };
          const requestId = String(parsed.data.requestId);
          if (!pending.delete(requestId)) return { events: [] };
          return { events: [{ type: 'requestCancelled', requestId }] };
        }
        case 'turn/completed': {
          const parsed = TurnCompleted.safeParse(params);
          if (!parsed.success || parsed.data.threadId !== threadId) return { events: [] };
          const { turn } = parsed.data;
          const events: AgentEvent[] = cancelPending();
          if (turnTokens) events.push({ type: 'usage', inputTokens: turnTokens.input, outputTokens: turnTokens.output, costUsd: null });
          const status = TURN_STATUS[turn.status] ?? 'failed';
          const error = turn.error ? errorText(turn.error, options.apiKey, snapshot) : status === 'failed' ? (turnFailure ?? 'The turn failed.') : null;
          events.push({ type: 'turnEnd', status, error });
          turnTokens = null;
          return { events, turnEnded: true };
        }
        default:
          return { events: [] };
      }
    },

    request(id: RpcId, method: string, params: unknown): Step {
      const requestId = String(id);
      if (method === 'item/commandExecution/requestApproval') {
        const parsed = CommandApproval.safeParse(params);
        if (!parsed.success) return { events: [], reply: { result: { decision: 'decline' } } };
        if (options.mode() === 'acceptEdits' && inFolderFileCommand(parsed.data, options)) {
          return { events: [], reply: { result: { decision: 'accept' } } };
        }
        const command = commandText(parsed.data.command, parsed.data.commandActions);
        pending.set(requestId, { id, kind: 'command' });
        return {
          events: [
            {
              type: 'permission',
              requestId,
              toolName: 'shell',
              kind: 'execute',
              title: 'Run a command',
              detail: command || null,
              paths: [],
              ...subagent(parsed.data.threadId),
            },
          ],
        };
      }
      if (method === 'item/fileChange/requestApproval') {
        const parsed = FileChangeApproval.safeParse(params);
        if (!parsed.success) return { events: [], reply: { result: { decision: 'decline' } } };
        const paths = editPaths.get(parsed.data.itemId) ?? [];
        // Asking for a wider writable root is never an in-folder edit.
        if (options.mode() === 'acceptEdits' && !parsed.data.grantRoot && editsInside(paths, options.cwd, options.platform)) {
          return { events: [], reply: { result: { decision: 'accept' } } };
        }
        pending.set(requestId, { id, kind: 'fileChange' });
        return {
          events: [
            {
              type: 'permission',
              requestId,
              toolName: 'apply_patch',
              kind: 'edit',
              title: 'Edit files',
              detail: parsed.data.grantRoot ? `Allow writing in ${parsed.data.grantRoot}` : null,
              paths: parsed.data.grantRoot ? [...paths, parsed.data.grantRoot] : paths,
              ...subagent(parsed.data.threadId),
            },
          ],
        };
      }
      if (method === 'mcpServer/elicitation/request') {
        const parsed = McpToolApproval.safeParse(params);
        // Other elicitations (an MCP server asking the user to fill in a form) aren't supported yet.
        if (!parsed.success) return { events: [], reply: { result: { action: 'decline', content: null } } };
        const { threadId: thread, _meta: meta } = parsed.data;
        const server = serverName(parsed.data.serverName);
        const args = JSON.stringify(meta.tool_params ?? null);
        const calls = [...mcpCalls.values()].filter((call) => call.thread === thread && call.server === server);
        const tool = (calls.find((call) => call.args === args) ?? calls[0])?.tool || 'tool';
        pending.set(requestId, { id, kind: 'mcpTool' });
        return {
          events: [
            {
              type: 'permission',
              requestId,
              toolName: `${server}.${tool}`,
              kind: 'other',
              title: `${server}: ${tool}`,
              detail: meta.tool_params === undefined ? null : args.slice(0, 2_000),
              paths: [],
              ...subagent(thread),
            },
          ],
        };
      }
      return { events: [], reply: { error: { code: -32601, message: `Halfdesk doesn't handle ${method}.` } } };
    },

    /**
     * Codex's answer for a pending request. A deny's message has nowhere to go: Codex's approvals take a decision only.
     * An MCP tool approval covers this call only: the reply sends no `persist`, which Codex offers as `session` or `always`.
     */
    answer(requestId: string, answer: RequestAnswer): { id: RpcId; result: unknown } {
      const entry = pending.get(requestId);
      if (!entry) throw new Error('That request is no longer open.');
      if (answer.type !== 'permission') throw new Error('Codex asked for a permission, not an answer to a question.');
      pending.delete(requestId);
      const allow = answer.decision === 'allow';
      if (entry.kind === 'mcpTool') return { id: entry.id, result: allow ? { action: 'accept', content: {} } : { action: 'decline', content: null } };
      return { id: entry.id, result: { decision: allow ? 'accept' : 'decline' } };
    },

    /** The process ended: withdraw open requests, and fail a turn that was still running. */
    exited(turnRunning: boolean, reason: string): AgentEvent[] {
      const events = cancelPending();
      if (turnRunning) events.push({ type: 'turnEnd', status: 'failed', error: reason });
      return events;
    },

    turnStarted(params: unknown): string | null {
      const parsed = TurnStarted.safeParse(params);
      return parsed.success && parsed.data.threadId === threadId ? parsed.data.turn.id : null;
    },
  };
}

export type Translator = ReturnType<typeof createTranslator>;
