import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpLaunch } from '@halfdesk/agents';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { version } from '../../package.json';
import { callTool, listTools, type BridgeTool } from './tools';

/**
 * The bridge: one MCP server on 127.0.0.1 that gives each agent session the app's tools.
 * Each session gets its own bearer token, which picks its tool set. Stateless streamable HTTP:
 * every POST gets a fresh MCP server over that session's tools, closed when the request ends.
 * M6d: the MCP proxy opens one more access per upstream server, named after it (`/mcp/<name>`), so each reaches the
 * agent under its own name.
 */

/** The MCP server name every agent sees. Agents build tool names from it (see `agents.ts`). */
export const BRIDGE_NAME = 'halfdesk';

export interface BridgeContext {
  /** Names the session in the bridge's log, for example `chat:app`. Never the token. */
  label: string;
  /** The MCP server name the agent sees: the app's own (`halfdesk`) by default, or a proxied upstream's own name. */
  name?: string;
  tools: BridgeTool[];
  /** M6d: when given, the tools come from it each time they're listed or called (a proxied upstream lists its own). */
  load?: () => Promise<BridgeTool[]>;
  /** M6d: the server's instructions to the agent (`initialize`), such as why a chat's proxied server lists only reads. */
  instructions?: string;
}

export interface BridgeAccess {
  /** The http MCP server to pass to the adapter. Its header holds the token: keep it out of logs. */
  launch: McpLaunch;
  /** Revokes the token and cancels the session's calls in flight. Safe to call twice. */
  close(): void;
}

export interface Bridge {
  readonly url: string;
  open(context: BridgeContext): BridgeAccess;
  stop(): Promise<void>;
}

export interface BridgeOptions {
  /** One line per MCP message: the session's label, the method and the tool. */
  log?: (line: string) => void;
}

interface Entry {
  context: BridgeContext;
  /** Closes each request in flight, which aborts its handlers' signals. */
  inFlight: Set<() => void>;
}

function bearer(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match?.[1] ?? null;
}

function plain(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers }).end(message);
}

function mcpServer(entry: Entry): Server {
  const { name = BRIDGE_NAME, tools, load, instructions } = entry.context;
  const current = async () => (load ? load() : tools);
  const server = new Server({ name, version }, { capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools(await current()) as Tool[] }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
    callTool(await current(), request.params.name, request.params.arguments, extra.signal),
  );
  return server;
}

function logLine(message: unknown): string {
  const { method, params } = (message ?? {}) as { method?: unknown; params?: { name?: unknown } };
  if (typeof method !== 'string') return 'response';
  return method === 'tools/call' && typeof params?.name === 'string' ? `${method} ${params.name}` : method;
}

export async function createBridge({ log = () => {} }: BridgeOptions = {}): Promise<Bridge> {
  const sessions = new Map<string, Entry>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Browsers send Origin; agents' MCP clients don't. This shuts out web pages (and DNS rebinding).
    if (req.headers.origin || !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host ?? '')) return plain(res, 403, 'Forbidden');
    const token = bearer(req.headers.authorization);
    const entry = token ? sessions.get(token) : undefined;
    // 403, not 401: MCP clients that support OAuth may answer a 401 by starting a sign-in for this server.
    if (!entry) return plain(res, 403, 'This session has no access to the app.');
    if (req.method !== 'POST') return plain(res, 405, 'Method not allowed', { allow: 'POST' });

    const server = mcpServer(entry);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    transport.onmessage = (message) => log(`${entry.context.label} ${logLine(message)}`);
    const end = () => {
      entry.inFlight.delete(end);
      void server.close();
    };
    entry.inFlight.add(end);
    res.once('close', end);
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }

  const http = createServer({ requestTimeout: 0 }, (req, res) => {
    handle(req, res).catch((error: unknown) => {
      log(`bridge request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) plain(res, 500, 'The app could not handle this request.');
      else res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', () => resolve());
  });
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;

  return {
    url,
    open(context) {
      const token = randomBytes(32).toString('base64url');
      const entry: Entry = { context, inFlight: new Set() };
      sessions.set(token, entry);
      const name = context.name ?? BRIDGE_NAME;
      return {
        launch: { name, type: 'http', url: name === BRIDGE_NAME ? url : `${url}/${encodeURIComponent(name)}`, headers: { Authorization: `Bearer ${token}` } },
        close() {
          sessions.delete(token);
          for (const end of [...entry.inFlight]) end();
        },
      };
    },
    async stop() {
      for (const entry of sessions.values()) for (const end of [...entry.inFlight]) end();
      sessions.clear();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
