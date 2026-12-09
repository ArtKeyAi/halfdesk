import { z } from 'zod';
import { ShortId, SuiteId } from './suites';
import type { Contract } from './rpc';

/**
 * Other agents controlling Halfdesk (2026-12-10). With "Let other agents control Halfdesk" on (off by default), an MCP
 * client on this computer (Claude Code, Claude Desktop, Cursor, Hermes…) reaches the app through `halfdesk-mcp`, a
 * thin doorway that connects to the orchestrator over a local pipe with a token. The app is the server: suites,
 * records, keys, checkpoints and approvals stay here.
 *
 * The calling agent may approve everyday gated steps (asking the person through MCP elicitation where its client
 * supports it). Spending money, deleting, and changes to a suite's gates, keys, domains or MCP servers always wait for
 * a click in Halfdesk.
 */

/** An MCP client connected through the doorway right now. */
export const AgentConnection = z.object({
  id: z.string(),
  /** The client's own name and version, as it introduced itself (for example "claude-code 2.1.341"). */
  client: z.string(),
  since: z.number(),
});
export type AgentConnection = z.infer<typeof AgentConnection>;

/** The agents "Connect an agent" writes to. */
export const AgentClient = z.enum(['claude-code', 'claude-desktop', 'cursor', 'hermes']);
export type AgentClient = z.infer<typeof AgentClient>;

/**
 * An agent's request that waits for your click in Halfdesk (deleting a record, for now; gates, reviews and imports
 * wait in their own places). Nothing happens until you approve it.
 */
export const AgentAsk = z.object({
  id: ShortId,
  /** The client that asked, as it introduced itself. */
  client: z.string(),
  suiteId: SuiteId,
  title: z.string(),
  detail: z.string().nullable(),
  /** The approve button's word, for example "Delete". */
  verb: z.string(),
  state: z.enum(['pending', 'approved', 'declined', 'failed']),
  /** Why it failed after you approved it. */
  error: z.string().nullable(),
  at: z.number(),
});
export type AgentAsk = z.infer<typeof AgentAsk>;

export const AgentAccess = z.object({
  /** "Let other agents control Halfdesk". */
  on: z.boolean(),
  connections: z.array(AgentConnection),
  /** Requests waiting for your click, oldest first. */
  asks: z.array(AgentAsk),
});
export type AgentAccess = z.infer<typeof AgentAccess>;

/** What "Connect an agent" would write, shown before it writes anything. */
export const ConnectPreview = z.object({
  client: AgentClient,
  /** `file`: it merges an entry into `target`. `command`: it runs `target` (Claude Code's own `claude mcp add-json`). */
  kind: z.enum(['file', 'command']),
  target: z.string(),
  /** The entry as it will be written (JSON or YAML), or the command's arguments. */
  text: z.string(),
  /** An entry named halfdesk is there already, and is replaced. */
  replaces: z.boolean(),
  /** The agent was found on this computer (its folder or its command). */
  found: z.boolean(),
  /** What to do after, for example "Restart Claude Desktop to load it." */
  after: z.string(),
});
export type ConnectPreview = z.infer<typeof ConnectPreview>;

export const agentAccessApi = {
  'agentAccess.get': { params: z.object({}), result: AgentAccess },
  /**
   * Your switch. Turning it off closes every connection and removes the doorway's token file. From the app, or the chat
   * behind a confirm card; never a dashboard or another agent.
   */
  'agentAccess.set': { params: z.object({ on: z.boolean() }), result: AgentAccess },
  /** Approves (runs it) or declines an agent's request. The app's own click only. */
  'agentAccess.decide': { params: z.object({ askId: ShortId, approve: z.boolean() }), result: AgentAsk },
  'agentAccess.connectPreview': { params: z.object({ client: AgentClient }), result: ConnectPreview },
  /** Writes what the preview showed. From the app, or the chat behind a confirm card. */
  'agentAccess.connect': { params: z.object({ client: AgentClient }), result: ConnectPreview },
} satisfies Contract;
export type AgentAccessApi = typeof agentAccessApi;
