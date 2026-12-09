import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Implementation, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { AgentAccess, AgentConnection } from '@halfdesk/types';
import { callTool, listTools } from '../bridge';
import type { CallOrigin, ServiceContext } from '../context';
import { agentHome } from '../env/agent-config';
import type { HandlerGroup } from '../handlers';
import { createAsks } from './approvals';
import { openChannel, pipePath, removeConnectionFile, writeConnectionFile, type Channel, type Launch, type SocketTransport } from './channel';
import { connectPlan, type ConnectDeps } from './connect';
import { agentTools, INSTRUCTIONS } from './tools';
import doorwaySource from './doorway/halfdesk-mcp.mjs?raw';

/**
 * "Let other agents control Halfdesk" (2026-12-10, off by default). While it's on, the orchestrator listens on a local
 * pipe for the MCP doorway (`halfdesk-mcp`), and each connection gets its own MCP server over the app's own methods,
 * called as `{ by: 'agent' }` (see `tools.ts` for what an agent may do and what waits for a click here).
 */

/** Where the doorway that ships with the app is kept: a stable path the agents' config can point at. */
export const DOORWAY_FILE = join('agents', 'halfdesk-mcp.mjs');
/** The person gets this long to answer an elicitation in their agent. */
const ELICIT_MS = 110_000;

/** What main tells the orchestrator about the app it runs in. */
export interface AppInfo {
  version: string;
  /** The app's binary, which runs the doorway as Node. */
  exe: string | null;
  /** How the doorway starts the app when it's closed. */
  launch: Launch | null;
}

/** Main passes these when it forks the orchestrator; a bare run (tests) has none. */
export function appInfoFromEnv(env: NodeJS.ProcessEnv = process.env): AppInfo {
  let launch: Launch | null = null;
  try {
    const parsed = JSON.parse(env['HALFDESK_APP_LAUNCH'] ?? 'null') as Launch | null;
    if (parsed && typeof parsed.command === 'string' && Array.isArray(parsed.args)) launch = { command: parsed.command, args: parsed.args.map(String), env: parsed.env ?? {} };
  } catch {
    launch = null;
  }
  return { version: env['HALFDESK_APP_VERSION'] || '0.0.0', exe: env['HALFDESK_APP_EXE'] || null, launch };
}

/** The names MCP clients give themselves, as people know them. */
const CLIENT_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude Desktop',
  'cursor-vscode': 'Cursor',
  cursor: 'Cursor',
  'codex-mcp-client': 'Codex',
  codex: 'Codex',
  hermes: 'Hermes',
  'hermes-agent': 'Hermes',
};

export function clientLabel(info: Implementation | undefined): string {
  if (!info?.name) return 'An MCP client';
  const known = CLIENT_NAMES[info.name.toLowerCase()];
  const name = known ?? (info.title || info.name);
  return name.replace(/[\u0000-\u001f]/g, '').slice(0, 60);
}

type Handlers = HandlerGroup<'agentAccess.get' | 'agentAccess.set' | 'agentAccess.decide' | 'agentAccess.connectPreview' | 'agentAccess.connect'>;

export function createAgentAccess(context: ServiceContext, app: AppInfo): Handlers & { close(): Promise<void> } {
  const sessions = new Map<string, { connection: AgentConnection; close(): void }>();
  let channel: Channel | null = null;
  /** Opening or shutting, one at a time. */
  let busy: Promise<unknown> = Promise.resolve();

  const on = () => context.settings.get().agentAccess?.on === true;
  const state = (): AgentAccess => ({ on: on(), connections: [...sessions.values()].map((item) => item.connection), asks: asks.pending() });
  const changed = () => context.emit({ name: 'agentAccess.changed', payload: state() });
  const asks = createAsks(context, changed);
  const log = (line: string) => console.log(`[orchestrator] Agent access: ${line}`);

  const doorwayFile = () => join(context.dataDir, DOORWAY_FILE);
  /** The doorway the agents' config runs, refreshed when this app's copy differs. */
  function writeDoorway(): void {
    const file = doorwayFile();
    if (existsSync(file) && readFileSync(file, 'utf8') === doorwaySource) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, doorwaySource);
  }

  function session(transport: SocketTransport): void {
    const id = randomUUID().slice(0, 8);
    const connection: AgentConnection = { id, client: 'An MCP client', since: Date.now() };
    const server = new Server({ name: 'halfdesk', title: 'Halfdesk', version: app.version, websiteUrl: 'https://halfdesk.io/docs/mcp' }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
    const origin = (): CallOrigin => ({ by: 'agent', client: connection.client });
    const tools = agentTools({
      call: (method, params) => context.call(method, params as never, origin()),
      client: () => connection.client,
      async confirm(message, signal) {
        if (!server.getClientCapabilities()?.elicitation) return 'unsupported';
        try {
          const answer = await server.elicitInput(
            {
              message,
              requestedSchema: {
                type: 'object',
                properties: { approve: { type: 'boolean', title: 'Approve', description: 'Yes, go ahead.', default: false } },
                required: ['approve'],
              },
            },
            { signal, timeout: ELICIT_MS },
          );
          return answer.action === 'accept' && answer.content?.['approve'] === true ? 'yes' : 'no';
        } catch (error) {
          // A client that said it can ask but didn't answer: nothing is approved.
          log(`${connection.client} didn't answer a question for the person (${(error as Error).message}).`);
          return 'no';
        }
      },
      asks,
      context,
    });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools(tools) as Tool[] }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      if (!on()) return { content: [{ type: 'text', text: 'Other agents were turned off in Halfdesk.' }], isError: true };
      return callTool(tools, request.params.name, request.params.arguments, extra.signal);
    });
    server.oninitialized = () => {
      connection.client = clientLabel(server.getClientVersion());
      log(`${connection.client} connected.`);
      changed();
    };
    server.onclose = () => {
      if (sessions.delete(id)) changed();
    };
    sessions.set(id, { connection, close: () => void server.close().catch(() => {}) });
    server.connect(transport).catch((error: unknown) => {
      log(`a connection failed: ${(error as Error).message}`);
      sessions.delete(id);
    });
  }

  async function open(): Promise<void> {
    if (channel) return;
    // A fresh token each time: the doorway reads it from the connection file, which only this user can read.
    const token = randomBytes(32).toString('base64url');
    const pipe = pipePath(context.dataDir);
    channel = await openChannel({ pipe, token, app: app.version, onSession: (transport) => session(transport), log });
    writeDoorway();
    writeConnectionFile(context.dataDir, { version: 1, pipe, token, app: app.version, launch: app.launch });
    log(`listening on ${pipe}.`);
  }

  /** Stops listening and ends every session. `forget`: the switch went off, so the connection file goes too. */
  async function shut(forget: boolean): Promise<void> {
    if (forget) removeConnectionFile(context.dataDir);
    const was = channel;
    channel = null;
    for (const item of sessions.values()) item.close();
    sessions.clear();
    await was?.close();
  }

  const serially = <T>(task: () => Promise<T>): Promise<T> => {
    const next = busy.then(task, task);
    busy = next.catch(() => undefined);
    return next;
  };

  if (on()) void serially(open).catch((error: unknown) => log(`couldn't start: ${(error as Error).message}`));

  const yours = (origin?: CallOrigin) => !origin || origin.by === 'host' || (origin.by === 'chat' && !origin.fromDashboard);
  const connectDeps = (): ConnectDeps => ({
    appExe: app.exe,
    doorwayFile: doorwayFile(),
    dataDir: context.dataDir,
    home: agentHome(),
    claudePath: context.registry.detection('claude')?.path ?? null,
  });

  return {
    'agentAccess.get': () => state(),
    async 'agentAccess.set'({ on: next }, origin?: CallOrigin) {
      if (!yours(origin)) throw new Error('Only you turn other agents on or off, in Halfdesk.');
      await context.settings.update((current) => ({ ...current, agentAccess: { on: next } }));
      await serially(async () => {
        if (next) await open();
        else {
          await shut(true);
          asks.clear();
        }
      });
      changed();
      return state();
    },
    async 'agentAccess.decide'({ askId, approve }, origin?: CallOrigin) {
      if (origin && origin.by !== 'host') throw new Error("Only your click in Halfdesk answers another agent's request.");
      return asks.decide(askId, approve);
    },
    'agentAccess.connectPreview': ({ client }) => connectPlan(client, connectDeps()).preview,
    async 'agentAccess.connect'({ client }, origin?: CallOrigin) {
      if (!yours(origin)) throw new Error('Only you connect an agent to Halfdesk.');
      if (!on()) throw new Error('Turn on "Let other agents control Halfdesk" first.');
      const plan = connectPlan(client, connectDeps());
      writeDoorway();
      await plan.write();
      return plan.preview;
    },
    /** The orchestrator stops: sessions end, and the connection file stays so the doorway can start the app again. */
    close: () => serially(() => shut(false)),
  };
}
