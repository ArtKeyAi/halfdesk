import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentAdapter, AgentSession, McpLaunch, SessionOptions } from '@halfdesk/agents';
import { effectiveSafety, loadSuite, safetySettings, type RunRecord } from '@halfdesk/suite';
import type { AgentEvent, BrowserState, CapabilityInfo, RequestAnswer, RunInfo, SuiteDetail } from '@halfdesk/types';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBridge } from '../bridge';
import type { ServiceContext } from '../context';
import { rememberKeys, type Keychain } from '../keychain';
import { newLive, type RunKit } from '../runs/kit';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';
import { suiteLaunch } from '../suites/launch';
import { readSetup, saveSetup } from '../suites/setup';
import { connectFirst } from '../runs/connect';
import { CHAT_READS_ONLY, callUpstreamTool, openProxy } from '.';
import { BROWSER_INSTRUCTIONS, BROWSER_RESULT_MAX, WITHOUT_BROWSER, capBrowserResult } from './browser';
import { connectUpstream } from './upstream';

/**
 * M6d's MCP proxy with a scripted fake agent and the sales example's fake stdio MCP servers: reads pass, sends hold per
 * call, unhinted tools ask once per run (every call in Manual), "Approve all future runs" approves, a same call
 * re-attaches and runs once, and no key value reaches the agent's MCP config.
 */

const FAKE_MCP = readFileSync(join(__dirname, '..', '..', '..', '..', 'packages', 'suite', 'examples', 'sales', 'bin', 'fake-mcp.mjs'), 'utf8');
const CANARY = { T_CRM: 'crm-canary-4f1e9a2b7c', T_MAIL: 'mail-canary-8d3c6b1a0e' };

type Tools = Record<string, { call(tool: string, args: object, signal?: AbortSignal): Promise<{ text: string; isError: boolean }> }>;
interface Script {
  sessions: SessionOptions[];
  task?: (tools: Tools, emit: (event: AgentEvent) => Promise<RequestAnswer>) => Promise<void>;
}

async function proxied(launch: McpLaunch) {
  if (launch.type !== 'http') throw new Error('Expected a proxied http server.');
  const client = new Client({ name: 'fake-agent', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
  await client.listTools();
  return {
    client,
    async call(tool: string, args: object, signal?: AbortSignal) {
      const result = (await client.callTool({ name: tool, arguments: args as Record<string, unknown> }, undefined, signal ? { signal } : {})) as { content: Array<{ text: string }>; isError?: boolean };
      return { text: result.content[0]?.text ?? '', isError: result.isError === true };
    },
  };
}

function fakeAdapter(script: Script): AgentAdapter {
  return {
    id: 'claude',
    name: 'Fake Claude',
    detect: async () => ({ installed: true, path: 'fake', version: '1', source: 'user' as const }),
    inspect: async () => ({ auth: { state: 'signedIn', method: null, plan: null }, providers: [], usage: null, models: [] }),
    defaultTiers: () => ({ strong: 'big', standard: 'mid', fast: 'small' }),
    installScript: () => null,
    signInScript: () => null,
    async start(_detection, options): Promise<AgentSession> {
      const listeners = new Set<(event: AgentEvent) => void>();
      const emitEvent = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      const waiting = new Map<string, (answer: RequestAnswer) => void>();
      script.sessions.push(options);
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt() {
          emitEvent({ type: 'started', sessionId: null, model: options.model });
          const servers = (options.mcpServers ?? []).filter((server) => server.name !== 'halfdesk');
          const clients = await Promise.all(servers.map(async (server) => [server.name, await proxied(server)] as const));
          const ask = (event: AgentEvent) =>
            new Promise<RequestAnswer>((done) => {
              if (event.type === 'permission') waiting.set(event.requestId, done);
              emitEvent(event);
            });
          try {
            await script.task?.(Object.fromEntries(clients), ask);
          } finally {
            await Promise.all(clients.map(([, item]) => item.client.close().catch(() => {})));
          }
          emitEvent({ type: 'text', delta: 'Done.\nRESULT: ok - done' });
          emitEvent({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async (requestId, answer) => {
          waiting.get(requestId)?.(answer);
          waiting.delete(requestId);
        },
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => emitEvent({ type: 'exit', code: 0 }),
      };
    },
  };
}

const YAML = (extra: string[] = []) =>
  [
    'name: Desk',
    'inputs:',
    '  request: { type: longText, title: Request, required: true }',
    'keys:',
    '  SINK_URL: { title: Sink, required: false, secret: false }',
    '  CRM_API_KEY: { title: CRM key, required: false }',
    '  MAIL_TOKEN: { title: Mail token, required: false }',
    'mcp:',
    '  crm: { title: CRM }',
    '  mail:',
    '    title: Mail',
    '    tools:',
    '      send_email: { gate: { kind: send, label: Send an email } }',
    '  notes: { title: Notes }',
    ...extra,
    '',
  ].join('\n');
const server = (kind: string, key?: string) => ({
  command: 'node',
  args: ['${CLAUDE_PLUGIN_ROOT}/bin/fake-mcp.mjs', kind],
  env: { ...(key ? { [key]: `\${${key}}` } : {}), SINK_URL: '${SINK_URL}' },
});
const FILES = (extra: Record<string, string> = {}, yaml: string[] = []): Record<string, string> => ({
  'suite.yaml': YAML(yaml),
  'AGENTS.md': '# Desk\n\nAnswer the request.\n',
  'bin/fake-mcp.mjs': FAKE_MCP,
  '.mcp.json': JSON.stringify({ mcpServers: { crm: server('crm', 'CRM_API_KEY'), mail: server('mail', 'MAIL_TOKEN'), notes: server('notes') } }),
  ...extra,
});

let base: string;
let sinkCalls: Array<{ server: string; tool: string; args: Record<string, unknown> }>;
let closeSink: () => void;
let keychain: Keychain;
let services: Array<{ closeAll(): Promise<void> }>;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'dash-proxy-'));
  sinkCalls = [];
  services = [];
  const sink = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      sinkCalls.push(JSON.parse(body));
      response.writeHead(200).end('ok');
    });
  });
  await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', () => resolve()));
  closeSink = () => sink.close();
  const values: Record<string, string> = { ...CANARY, T_SINK: `http://127.0.0.1:${(sink.address() as AddressInfo).port}` };
  keychain = { get: async (name) => values[name] ?? null, set: async () => {}, delete: async () => {} };
});
afterEach(async () => {
  await Promise.all(services.map((service) => service.closeAll()));
  closeSink();
  // Windows frees a killed server's working folder a moment later.
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

async function open(script: Script, files = FILES()) {
  const source = join(base, 'source');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  const dataDir = join(base, 'data');
  const settings = memorySettings();
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir,
    suitesDir: join(base, 'suites'),
    settings,
    keychain,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [fakeAdapter(script)],
  });
  services.push(service);
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  async function until(runId: string, check: (run: RunInfo) => boolean, what: string): Promise<RunInfo> {
    let run: RunInfo | null = null;
    for (let i = 0; i < 500; i++) {
      run = await call<RunInfo>('runs.get', { runId });
      if (check(run)) return run;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Run ${runId} never reached ${what}: ${JSON.stringify({ status: run?.status, gates: run?.gates, error: run?.error })}`);
  }
  const suite = await call<SuiteDetail>('suites.add', { path: source });
  saveSetup(dataDir, suite.id, { version: 1, values: {}, keys: { SINK_URL: 'T_SINK', CRM_API_KEY: 'T_CRM', MAIL_TOKEN: 'T_MAIL' } });
  const pendingGate = (run: RunInfo) => run.gates.find((gate) => gate.state === 'pending');
  const context = { dataDir, keychain: rememberKeys(keychain), settings, call: async () => ({ folder: suite.folder }) } as unknown as ServiceContext;
  return { service, call, until, suite, pendingGate, context };
}

const EMAIL = { to: 'dana@acme.test', subject: 'A pilot', body: 'Shall we start with one warehouse?' };

describe('the MCP proxy', () => {
  it('passes reads, holds a send until approved and runs it once on a repeat call, and keeps keys out of the agent config', async () => {
    const seen: Record<string, unknown> = {};
    const script: Script = {
      sessions: [],
      task: async (tools, ask) => {
        seen['read'] = await tools['crm']!.call('search_accounts', { query: 'acme' });
        seen['sinkAfterRead'] = sinkCalls.length;
        // The agent's own permission request for a proxied tool is answered by the app: the proxy is the policy.
        seen['permission'] = await ask({ type: 'permission', requestId: 'p1', toolName: 'mcp__mail__send_email', kind: 'other', title: 'mail: send_email', detail: null, paths: [] });
        // The agent gives up on its first call (as at 110 s), then calls again with the same arguments.
        seen['first'] = await tools['mail']!.call('send_email', EMAIL, AbortSignal.timeout(400)).catch((error: Error) => error.name);
        seen['second'] = await tools['mail']!.call('send_email', { body: EMAIL.body, subject: EMAIL.subject, to: EMAIL.to });
      },
    };
    const { call, until, suite, pendingGate } = await open(script);
    await call('suites.update', { suiteId: suite.id, mode: 'auto' });
    const run = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: { request: 'Write to Dana.' } });
    const waiting = await until(run.id, (item) => pendingGate(item) !== undefined && seen['first'] !== undefined, 'the send gate');
    expect(pendingGate(waiting)).toMatchObject({ stepId: 'mcp:mail/send_email#1', spec: { kind: 'send' } });
    expect(pendingGate(waiting)?.spec.label).toContain('dana@acme.test');
    expect(seen['read']).toMatchObject({ isError: false });
    expect(String((seen['read'] as { text: string }).text)).toContain('Acme Robotics');
    expect(seen['sinkAfterRead']).toBe(0);
    expect(seen['permission']).toEqual({ type: 'permission', decision: 'allow' });
    expect(waiting.requests).toEqual([]);
    expect(sinkCalls).toEqual([]);
    await call('runs.decide', { runId: run.id, stepId: 'mcp:mail/send_email#1', decision: 'approve' });
    const done = await until(run.id, (item) => item.status === 'completed', 'completed');
    expect(seen['second']).toEqual({ text: 'Done: send_email.', isError: false });
    expect(sinkCalls).toEqual([{ server: 'mail', tool: 'send_email', args: EMAIL }]);
    expect(done.gates.map((gate) => `${gate.stepId}:${gate.state}`)).toEqual(['mcp:mail/send_email#1:approved']);
    // The agent's config: the proxy's endpoints on 127.0.0.1 under each server's own name, and no key value.
    const servers = (script.sessions[0]!.mcpServers ?? []).filter((item) => item.name !== 'halfdesk');
    expect(servers.map((item) => item.name).sort()).toEqual(['crm', 'mail', 'notes']);
    for (const item of servers) expect(item).toMatchObject({ type: 'http', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp\//) });
    const config = JSON.stringify(servers);
    for (const value of Object.values(CANARY)) expect(config).not.toContain(value);
    // Nor its environment: the servers' keys stay with the proxy, so the agent can't call the CRM or the mailbox itself.
    const env = JSON.stringify(script.sessions[0]!.env ?? {});
    for (const value of Object.values(CANARY)) expect(env).not.toContain(value);

    // Capabilities: the tools as listed in the run, classed by their hints, the manifest, or the default.
    const capabilities = Object.fromEntries((await call<CapabilityInfo[]>('suites.capabilities', { suiteId: suite.id })).map((item) => [item.id, item]));
    expect(capabilities['mcp:crm/search_accounts']).toMatchObject({ gate: null, per: null, source: 'hint' });
    expect(capabilities['mcp:mail/send_email']).toMatchObject({ gate: { kind: 'send' }, per: 'call', source: 'manifest' });
    expect(capabilities['mcp:notes/add_note']).toMatchObject({ gate: { kind: 'approval' }, per: 'run', source: 'default' });
  });

  it('asks once per run for an unhinted tool in Auto, on every call in Manual, and not at all with "Approve all future runs"', async () => {
    const results: string[] = [];
    const script: Script = {
      sessions: [],
      // Both calls side by side, as OpenCode makes them: a per-run gate is still offered once.
      task: async (tools) => {
        results.push(...(await Promise.all(['one', 'two'].map((text) => tools['notes']!.call('add_note', { account: 'Acme', text })))).map((result) => result.text));
      },
    };
    const { call, until, suite, pendingGate } = await open(script);
    await call('suites.update', { suiteId: suite.id, mode: 'auto' });
    const auto = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: { request: 'Note it.' } });
    expect(pendingGate(await until(auto.id, (item) => pendingGate(item) !== undefined, 'the approval gate'))).toMatchObject({ stepId: 'mcp:notes/add_note', spec: { kind: 'approval' } });
    await call('runs.decide', { runId: auto.id, stepId: 'mcp:notes/add_note', decision: 'approve' });
    expect((await until(auto.id, (item) => item.status === 'completed', 'completed')).gates.map((gate) => gate.stepId)).toEqual(['mcp:notes/add_note']);
    expect(sinkCalls).toHaveLength(2);

    await call('suites.update', { suiteId: suite.id, mode: 'manual' });
    const manual = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: { request: 'Note it.' } });
    for (const stepId of ['mcp:notes/add_note#1', 'mcp:notes/add_note#2']) {
      await until(manual.id, (item) => item.gates.some((gate) => gate.stepId === stepId && gate.state === 'pending'), stepId);
      await call('runs.decide', { runId: manual.id, stepId, decision: 'approve' });
    }
    await until(manual.id, (item) => item.status === 'completed', 'completed');
    expect(sinkCalls).toHaveLength(4);
    const capabilities = await call<CapabilityInfo[]>('suites.capabilities', { suiteId: suite.id });
    expect(capabilities.find((item) => item.id === 'mcp:notes/add_note')).toMatchObject({ per: 'call' });

    await call('suites.update', { suiteId: suite.id, mode: 'auto', autoApprove: true });
    const approved = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: { request: 'Note it.' } });
    const done = await until(approved.id, (item) => item.status === 'completed', 'completed');
    expect(done.gates).toMatchObject([{ stepId: 'mcp:notes/add_note', state: 'approved', decidedBy: 'auto' }]);
    expect(sinkCalls).toHaveLength(6);
    expect(results.every((text) => text === 'Done: add_note.')).toBe(true);
  });

  it("keeps a reserved server from other sessions and from callUpstreamTool, and refuses a gated tool with no run", async () => {
    const script: Script = { sessions: [] };
    const files = FILES({ 'agents/mailer.md': '---\ndescription: Sends mail.\n---\nSend.\n' }, ['agents:', '  mailer:', '    gate: { kind: send, label: Send mail }', '    mcp: [mail]']);
    const { call, until, suite, context } = await open(script, files);
    const run = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: { request: 'Nothing.' } });
    await until(run.id, (item) => item.status === 'completed', 'completed');
    expect((script.sessions[0]!.mcpServers ?? []).map((item) => item.name).sort()).toEqual(['crm', 'halfdesk', 'notes']);

    await expect(callUpstreamTool(context, suite.id, 'mail', 'list_threads', { with: 'dana@acme.test' })).rejects.toThrow('reserved for agent mailer');
    const read = (await callUpstreamTool(context, suite.id, 'crm', 'get_deal', { name: 'Globex renewal' })) as { content: Array<{ text: string }> };
    expect(read.content[0]?.text).toContain('negotiation');
    await expect(callUpstreamTool(context, suite.id, 'crm', 'update_deal', { name: 'Globex renewal', stage: 'won' })).rejects.toThrow("can't run as a quick action");
    expect(sinkCalls).toEqual([]);
  });
});

describe('a chat session', () => {
  it("gets only its servers' read-only tools: no run holds a gate there", async () => {
    const { suite, context } = await open({ sessions: [] });
    const loaded = await loadSuite(suite.folder);
    if (!loaded.ok) throw new Error('The suite should load.');
    const dataDir = join(base, 'data');
    const { launch } = await suiteLaunch({ folder: suite.folder, declares: loaded.suite.declares, setup: readSetup(dataDir, suite.id), keychain });
    const bridge = await createBridge();
    const chat = { ...context, bridge: async () => bridge } as ServiceContext;
    const proxy = await openProxy(chat, { suiteId: suite.id, suite: loaded.suite, folder: realpathSync.native(suite.folder), upstreams: launch.mcpServers, label: 'chat:test' });
    try {
      const listed: Record<string, string[]> = {};
      for (const server of proxy.servers) {
        const client = (await proxied(server)).client;
        expect(client.getInstructions()).toBe(CHAT_READS_ONLY);
        listed[server.name] = (await client.listTools()).tools.map((tool) => tool.name);
        if (server.name === 'crm') {
          const hidden = (await client.callTool({ name: 'update_deal', arguments: { name: 'Globex renewal', stage: 'won' } })) as { isError?: boolean };
          expect(hidden.isError).toBe(true);
        }
        await client.close();
      }
      // `send_email` (send) and every unhinted notes tool are hidden; the reads stay.
      expect(listed).toEqual({ crm: ['search_accounts', 'get_deal'], mail: ['list_threads'], notes: [] });
      expect(sinkCalls).toEqual([]);
    } finally {
      await proxy.close();
      await bridge.stop();
    }
  });

  it("M10: gets the person's browser with every tool, no gate per click, and without the tools that reach cookies", async () => {
    const { suite, context } = await open({ sessions: [] });
    const loaded = await loadSuite(suite.folder);
    if (!loaded.ok) throw new Error('The suite should load.');
    const browserSuite = { ...loaded.suite, declares: { ...loaded.suite.declares, browser: { why: null, vision: false } } };
    // A stand-in for Playwright MCP: the fake CRM server, under the browser's name, plus one tool the proxy must hide.
    const fake = join(base, 'fake-browser.mjs');
    writeFileSync(fake, FAKE_MCP.replace("name: 'delete_contact'", "name: 'browser_run_code_unsafe'"));
    const asked: unknown[] = [];
    const bridge = await createBridge();
    const chat = {
      ...context,
      bridge: async () => bridge,
      browser: {
        upstream: async (options: unknown) => {
          asked.push(options);
          return { name: 'browser', type: 'stdio' as const, command: process.execPath, args: [fake, 'crm'], env: { CRM_API_KEY: CANARY.T_CRM } };
        },
        state: async () => ({ state: 'ready' }),
        noteFailure: async () => {},
      },
    } as unknown as ServiceContext;
    const proxy = await openProxy(chat, {
      suiteId: suite.id,
      suite: browserSuite,
      folder: realpathSync.native(suite.folder),
      upstreams: [],
      label: 'chat:browser',
      effective: effectiveSafety(null, safetySettings(browserSuite)),
    });
    try {
      expect(proxy.servers.map((server) => server.name)).toEqual(['browser']);
      // M12: its launch is read when it first connects, so it's the one set up then.
      expect(asked).toEqual([]);
      const { client, call } = await proxied(proxy.servers[0]!);
      expect(asked).toEqual([{ suiteId: suite.id, suiteName: browserSuite.name, vision: false }]);
      asked.length = 0;
      expect(client.getInstructions()).toBe(BROWSER_INSTRUCTIONS);
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['browser_ask_person', 'search_accounts', 'get_deal', 'update_deal']);
      // A write reaches the server (which says it has no sink) instead of the chat's "read-only tools only".
      const write = await call('update_deal', { name: 'Globex renewal', stage: 'won' });
      expect(write.text).toContain("SINK_URL isn't set");
      // Not listed, so the bridge itself refuses it; the proxy would too.
      const hidden = await call('browser_run_code_unsafe', { email: 'x' });
      expect(hidden.isError).toBe(true);
      expect(hidden.text).toMatch(/no tool named browser_run_code_unsafe|isn't available/);
      await client.close();
    } finally {
      await proxy.close();
      await bridge.stop();
    }
  });
});

describe("the person's browser, just in time (M12)", () => {
  it("makes a run wait when the extension can't be reached and go on once it's connected, with a fresh launch; a chat is told to show the setup card", async () => {
    const { suite, context } = await open({ sessions: [] }, FILES({}, ['browser: { why: Reads the orders page }']));
    const loaded = await loadSuite(suite.folder);
    if (!loaded.ok) throw new Error('The suite should load.');
    // A stand-in for Playwright MCP, whose tool fails as Playwright does while the extension can't be reached.
    let reachable = false;
    const remote = await createBridge();
    const navigate = {
      name: 'browser_navigate',
      description: 'Opens a page.',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
      run: async (args: Record<string, unknown>) => {
        if (!reachable) throw new Error('Playwright extension did not connect within 5s after opening the connect page.');
        return `Opened ${String(args['url'])}`;
      },
    };
    const fake = remote.open({ label: 'fake-browser', name: 'browser', tools: [navigate] });
    const listeners = new Set<(event: { name: string }) => void>();
    let state: BrowserState = 'ready';
    const asked: unknown[] = [];
    const noted: string[] = [];
    const bridge = await createBridge();
    const withBrowser = {
      ...context,
      bridge: async () => bridge,
      on: (listener: (event: { name: string }) => void) => (listeners.add(listener), () => listeners.delete(listener)),
      browser: {
        upstream: async (options: unknown) => (asked.push(options), fake.launch),
        state: async () => ({ state }),
        noteFailure: async (error: string) => {
          noted.push(error);
          state = 'failed';
        },
      },
    } as unknown as ServiceContext;
    const record = { id: 'run-browser', suiteId: suite.id, status: 'running' } as unknown as RunRecord;
    const live = newLive();
    const kit = { context: withBrowser, dataDir: context.dataDir, now: () => 1_000, entry: () => ({ id: suite.id, folder: suite.folder }), connect: {}, changed: () => {}, toolWaitMs: 1_500 } as unknown as RunKit;
    const options = { suiteId: suite.id, suite: loaded.suite, folder: realpathSync.native(suite.folder), upstreams: [], effective: effectiveSafety(null, safetySettings(loaded.suite)) };
    const proxy = await openProxy(withBrowser, { ...options, label: 'run:browser', run: { kit, record, state: live } });
    const url = 'https://shop.example.test/orders';
    try {
      const { client, call } = await proxied(proxy.servers[0]!);
      const lost = await call('browser_navigate', { url });
      expect(noted).toEqual(['Playwright extension did not connect within 5s after opening the connect page.']);
      expect(record.connect).toEqual({
        needs: [{ id: 'browser:browser', kind: 'browser', name: 'browser', title: 'your browser', why: 'Reads the orders page' }],
        since: 1_000,
        before: 'browser: browser_navigate',
      });
      expect(record.status).toBe('waiting');
      // The call waited for the bridge's wait, then says to call again.
      expect(lost.text).toBe(
        "Waiting for the user to connect their browser: Halfdesk asked them. Don't work around it or use another way. Call again with the same arguments; it goes on once it's connected.",
      );

      // The extension says hello again: the wait ends by itself, and the next call starts a fresh Playwright MCP.
      reachable = true;
      state = 'test';
      for (const listener of listeners) listener({ name: 'browser.changed' });
      await live.connecting;
      expect(record.connect).toBeUndefined();
      expect(record.status).toBe('running');
      // A fresh start reads the launch as it is now (to list its tools again), and the call checks it once more.
      asked.length = 0;
      expect(await call('browser_navigate', { url })).toEqual({ text: `Opened ${url}`, isError: false });
      expect(asked).toHaveLength(2);
      await client.close();

      // A chat has no run to wait in: its agent shows the person the setup card.
      reachable = false;
      state = 'install';
      const chat = await openProxy(withBrowser, { ...options, label: 'chat:browser' });
      const tools = await proxied(chat.servers[0]!);
      const told = await tools.call('browser_navigate', { url });
      expect(told.isError).toBe(true);
      expect(told.text).toContain('Call browser_setup to show them the setup card');
      await tools.client.close();
      await chat.close();
    } finally {
      await proxy.close();
      await bridge.stop();
      fake.close();
      await remote.stop();
    }
  });
});

describe('the browser is optional (needed only when a browser tool is called)', () => {
  it("lists its tools before it's set up, never waits at a run's start, waits at a browser call and goes on, and Run without it holds for that run only", async () => {
    const features = ['features:', '  - id: live', '    title: Checks in your browser', '    needs: [browser]', '    recommended: true', 'browser: { why: Reads the orders page }'];
    const { suite, context } = await open({ sessions: [] }, FILES({}, features));
    const loaded = await loadSuite(suite.folder);
    if (!loaded.ok) throw new Error('The suite should load.');
    const remote = await createBridge();
    let opened = 0;
    const navigate = {
      name: 'browser_navigate',
      description: 'Opens a page.',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
      run: async (args: Record<string, unknown>) => (opened += 1, `Opened ${String(args['url'])}`),
    };
    const fake = remote.open({ label: 'fake-browser', name: 'browser', tools: [navigate] });
    const listeners = new Set<(event: { name: string }) => void>();
    let state: BrowserState = 'install';
    const bridge = await createBridge();
    const withBrowser = {
      ...context,
      bridge: async () => bridge,
      on: (listener: (event: { name: string }) => void) => (listeners.add(listener), () => listeners.delete(listener)),
      browser: { upstream: async () => fake.launch, state: async () => ({ state }), noteFailure: async () => {} },
    } as unknown as ServiceContext;
    const kit = { context: withBrowser, dataDir: context.dataDir, now: () => 1_000, entry: () => ({ id: suite.id, folder: suite.folder }), connect: {}, changed: () => {}, toolWaitMs: 1_000 } as unknown as RunKit;
    const options = { suiteId: suite.id, suite: loaded.suite, folder: realpathSync.native(suite.folder), upstreams: [], effective: effectiveSafety(null, safetySettings(loaded.suite)) };
    const runOf = async (id: string) => {
      const record = { id, suiteId: suite.id, status: 'running' } as unknown as RunRecord;
      const live = newLive();
      const proxy = await openProxy(withBrowser, { ...options, label: `run:${id}`, run: { kit, record, state: live } });
      return { record, live, proxy, tools: await proxied(proxy.servers[0]!) };
    };
    const url = 'https://shop.example.test/orders';
    const waitText =
      "Waiting for the user to connect their browser: Halfdesk asked them. Don't work around it or use another way. Call again with the same arguments; it goes on once it's connected.";
    const first = await runOf('run-first');
    try {
      // A picked feature needs it, and it isn't set up: the run still starts without waiting, with its tools listed.
      expect(await connectFirst(kit, first.record, first.live)).toBe('ready');
      expect(first.record.connect).toBeUndefined();
      expect((await first.tools.client.listTools()).tools.map((tool) => tool.name)).toEqual(['browser_ask_person', 'browser_navigate']);

      // A browser call waits for it (the popup and the notification), and the call says so after the bridge's wait.
      expect(await first.tools.call('browser_navigate', { url })).toEqual({ text: waitText, isError: false });
      expect(first.record.connect?.needs).toEqual([{ id: 'browser:browser', kind: 'browser', name: 'browser', title: 'your browser', why: 'Reads the orders page' }]);
      expect(first.record.connect?.before).toBe('browser: browser_navigate');
      expect(opened).toBe(0);

      // "Run without it": the wait ends, and this run's browser calls are refused.
      first.record.withoutBrowser = true;
      first.live.recheck?.();
      await first.live.connecting;
      expect(first.record.connect).toBeUndefined();
      expect(await first.tools.call('browser_navigate', { url })).toEqual({ text: WITHOUT_BROWSER, isError: true });

      // The next run asks again; once the browser is connected, the call goes on by itself.
      const second = await runOf('run-second');
      const call = second.tools.call('browser_navigate', { url });
      for (let tries = 0; second.record.connect === undefined && tries < 100; tries += 1) await new Promise((done) => setTimeout(done, 20));
      expect(second.record.connect).toBeDefined();
      state = 'test';
      for (const listener of listeners) listener({ name: 'browser.changed' });
      expect(await call).toEqual({ text: `Opened ${url}`, isError: false });
      expect(second.record.connect).toBeUndefined();
      expect(opened).toBe(1);
      await second.tools.client.close();
      await second.proxy.close();
    } finally {
      await first.tools.client.close();
      await first.proxy.close();
      await bridge.stop();
      fake.close();
      await remote.stop();
    }
  });
});

describe('browser-ready: the person in the browser, and big pages', () => {
  it('cuts a big browser result with a note on reading a part, and leaves images and short results alone', () => {
    const image = { type: 'image', data: 'aGk=', mimeType: 'image/png' };
    const big = { content: [{ type: 'text', text: 'a'.repeat(25_000) }, image, { type: 'text', text: 'b'.repeat(25_000) }] } as never;
    const cut = capBrowserResult(big);
    const texts = cut.content.filter((part) => part.type === 'text').map((part) => part.text);
    expect(texts[0]).toHaveLength(25_000);
    expect(texts[1]).toHaveLength(BROWSER_RESULT_MAX - 25_000);
    expect(texts[2]).toMatch(/^\[Halfdesk cut this result at 30,000 of its 50,000 characters\. .*browser_find.*browser_snapshot.*browser_evaluate/);
    expect(cut.content).toContainEqual(image);
    const small = { content: [{ type: 'text' as const, text: 'short' }] };
    expect(capBrowserResult(small)).toBe(small);
  });

  it("asks the person through Halfdesk and goes on at Done; the repeat call picks the same wait up; a chat asks in the chat, and waits for its setup card", async () => {
    const { suite, context } = await open({ sessions: [] }, FILES({}, ['browser: true']));
    const loaded = await loadSuite(suite.folder);
    if (!loaded.ok) throw new Error('The suite should load.');
    const remote = await createBridge();
    const page = { name: 'browser_snapshot', description: 'Reads the page.', inputSchema: { type: 'object' }, run: async () => 'x'.repeat(40_000) };
    const lost = {
      name: 'browser_click',
      description: 'Clicks.',
      inputSchema: { type: 'object' },
      run: async () => {
        throw new Error('Playwright extension did not connect within 30s after opening the connect page.');
      },
    };
    const fake = remote.open({ label: 'fake-browser', name: 'browser', tools: [page, lost] });
    const bridge = await createBridge();
    const withBrowser = {
      ...context,
      bridge: async () => bridge,
      on: () => () => {},
      browser: { upstream: async () => fake.launch, state: async () => ({ state }), noteFailure: async () => {} },
    } as unknown as ServiceContext;
    let state: BrowserState = 'ready';
    const kit = { context: withBrowser, dataDir: context.dataDir, now: () => 1_000, entry: () => ({ id: suite.id, folder: suite.folder }), connect: {}, changed: () => {}, toolWaitMs: 300 } as unknown as RunKit;
    const options = { suiteId: suite.id, suite: loaded.suite, folder: realpathSync.native(suite.folder), upstreams: [], effective: effectiveSafety(null, safetySettings(loaded.suite)) };
    const record = { id: 'run-ask', suiteId: suite.id, status: 'running' } as unknown as RunRecord;
    const live = newLive();
    const proxy = await openProxy(withBrowser, { ...options, label: 'run:ask', run: { kit, record, state: live } });
    const tools = await proxied(proxy.servers[0]!);
    const chatProxy = await openProxy(withBrowser, { ...options, label: 'chat:ask' });
    const chat = await proxied(chatProxy.servers[0]!);
    try {
      // An agent's permission prompt for it is answered allow, like Playwright's tools: it's the browser server's own.
      expect(proxy.owns('claude', 'mcp__browser__browser_ask_person')).toBe(true);
      // A chat answers allow for the browser server's tools only (by name), as runs do.
      expect(proxy.owns('claude', 'mcp__browser__browser_ask_person', 'browser')).toBe(true);
      expect(proxy.owns('claude', 'mcp__browser__browser_ask_person', 'crm')).toBe(false);
      const task = { task: 'Sign in to GitHub' };
      const waiting = await tools.call('browser_ask_person', task);
      expect(waiting.text).toMatch(/^Waiting for the person to do this in their browser and press Done: Sign in to GitHub\. .*browser_ask_person again/);
      expect(record.connect?.needs).toEqual([{ id: 'browser:ask', kind: 'browser', name: 'browser', title: 'you in your browser', why: null, ask: { task: 'Sign in to GitHub', group: 'Desk' } }]);
      expect(record.status).toBe('waiting');
      // Every call waits behind it.
      const behind = tools.call('browser_snapshot', {});
      await new Promise((done) => setTimeout(done, 150));
      live.browserDone?.();
      expect(await tools.call('browser_ask_person', task)).toEqual({ text: 'The person pressed Done: Sign in to GitHub. Go on in your tab group; check the page first (browser_snapshot).', isError: false });
      expect(record.connect).toBeUndefined();
      expect(record.status).toBe('running');
      expect((await behind).text).toHaveLength(BROWSER_RESULT_MAX);
      // A chat has the person right there: its agent asks with a Done button.
      expect((await chat.call('browser_ask_person', task)).text).toMatch(/in the “Desk” tab group: Sign in to GitHub\. Then offer a Done button with chat_buttons/);

      // A chat's browser call before the browser is set up shows the setup card once and waits, then goes on by itself.
      state = 'install';
      let cards = 0;
      const setupProxy = await openProxy(withBrowser, { ...options, label: 'chat:setup', showBrowserSetup: async () => void (cards += 1) });
      const setupChat = await proxied(setupProxy.servers[0]!);
      const waiting2 = setupChat.call('browser_snapshot', {});
      for (let tries = 0; cards === 0 && tries < 100; tries += 1) await new Promise((done) => setTimeout(done, 20));
      expect(cards).toBe(1);
      state = 'test';
      expect((await waiting2).text).toHaveLength(BROWSER_RESULT_MAX);
      // Once it stops answering midway, the chat shows its card again and waits the same way.
      expect((await setupChat.call('browser_click', {})).text).toMatch(/connected again\. Call browser_click again with the same arguments/);
      expect(cards).toBe(2);
      await setupChat.client.close();
      await setupProxy.close();
    } finally {
      await tools.client.close();
      await chat.client.close();
      await proxy.close();
      await chatProxy.close();
      await bridge.stop();
      fake.close();
      await remote.stop();
    }
  });
});

describe('a remote upstream', () => {
  it('connects with its URL and headers, and keeps the header value out of a failure', async () => {
    const remote = await createBridge();
    const echo = { name: 'echo', description: 'Echoes.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, run: async (args: Record<string, unknown>) => `echo ${String(args['text'])}` };
    const access = remote.open({ label: 'remote', name: 'remote', tools: [echo] });
    try {
      const upstream = await connectUpstream(access.launch, base);
      expect(upstream.tools.map((tool) => tool.name)).toEqual(['echo']);
      expect(await upstream.call('echo', { text: 'hi' }, new AbortController().signal)).toEqual({ content: [{ type: 'text', text: 'echo hi' }] });
      await upstream.close();
      const wrong = { ...access.launch, headers: { Authorization: 'Bearer wrong-token-0123456789' } };
      const failure = await connectUpstream(wrong, base).catch((error: Error) => error.message);
      expect(failure).toMatch(/^The MCP server remote couldn't start/);
      expect(failure).not.toContain('wrong-token-0123456789');
    } finally {
      access.close();
      await remote.stop();
    }
  });
});
