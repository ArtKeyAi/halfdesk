import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentSession } from '@halfdesk/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ActionResult, AgentAccess, AgentEvent, RecordRow, RunInfo, SuiteDetail } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Keychain } from '../keychain';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';
import { CONNECTION_FILE, checkHello, pipePath } from './channel';
import { WAITING } from './approvals';

/**
 * Other agents through the doorway, end to end: the doorway script that ships with the app runs as a child process
 * (as an agent's MCP config starts it), reaches the service over the real pipe, and calls the agent tools.
 */

const DOORWAY = fileURLToPath(new URL('./doorway/halfdesk-mcp.mjs', import.meta.url));

const SUITE_YAML = `name: Leads
collections:
  leads:
    key: slug
    fields:
      slug: { type: text, required: true }
      stage: { type: text }
actions:
  announce:
    run: helpers/ok.mjs
    gate: { kind: publish, label: Publish the post }
  pay:
    run: helpers/ok.mjs
    gate: { kind: money, label: Buy the voice-over }
`;
const FILES: Record<string, string> = {
  'AGENTS.md': '# SOP\n\nNothing to do.\n',
  'agents/helper.md': '---\nname: helper\ndescription: Helps.\n---\nHelp.\n',
  'suite.yaml': SUITE_YAML,
  'helpers/ok.mjs': "console.log('RESULT: ok - done');\n",
};

/** Tracked actions need no agent; the orchestrator's own turn just ends. */
const idleAdapter: AgentAdapter = {
  id: 'claude',
  name: 'Fake Claude',
  detect: async () => ({ installed: true, path: 'fake', version: '1', source: 'user' as const }),
  inspect: async () => ({ auth: { state: 'signedIn', method: null, plan: null }, providers: [], usage: null, models: [] }),
  defaultTiers: () => ({ strong: 'big', standard: 'mid', fast: 'small' }),
  installScript: () => null,
  signInScript: () => null,
  async start(): Promise<AgentSession> {
    const listeners = new Set<(event: AgentEvent) => void>();
    return {
      agentId: 'claude',
      sessionId: null,
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async prompt() {
        listeners.forEach((listener) => listener({ type: 'turnEnd', status: 'completed', error: null }));
      },
      answer: async () => {},
      setMode: async () => {},
      interrupt: async () => {},
      close: async () => {},
    };
  },
};

let base: string;
const clients: Client[] = [];
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'hd-agents-'));
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close().catch(() => {})));
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

async function open() {
  const keychain: Keychain = { get: async () => null, set: async () => {}, delete: async () => {} };
  const dataDir = join(base, 'data');
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir,
    suitesDir: join(base, 'suites'),
    settings: memorySettings(),
    keychain,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [idleAdapter],
    app: { version: '9.9.9', exe: null, launch: null },
  });
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  const folder = join(base, 'suite');
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const suite = await call<SuiteDetail>('suites.add', { path: folder });
  return { service, call, suite, dataDir };
}

/** An MCP client that starts the doorway the way an agent's config does. */
async function agent(dataDir: string, options: { elicit?: 'accept' | 'decline' } = {}) {
  const client = new Client({ name: 'claude-code', version: '2.1.0' }, { capabilities: options.elicit ? { elicitation: {} } : {} });
  if (options.elicit) {
    client.setRequestHandler(ElicitRequestSchema, async () =>
      options.elicit === 'accept' ? { action: 'accept', content: { approve: true } } : { action: 'decline' },
    );
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [DOORWAY],
    env: { ...(process.env as Record<string, string>), HALFDESK_USER_DATA: dataDir },
    stderr: 'pipe',
  });
  clients.push(client);
  await client.connect(transport);
  const tool = async <T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
    const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    const text = result.content[0]?.text ?? '';
    if (result.isError) throw new Error(text);
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  };
  return { client, tool };
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let value = await read();
  for (let i = 0; i < 300 && !done(value); i++) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    value = await read();
  }
  return value;
}

describe('the hello', () => {
  it('takes only the current token', () => {
    expect(checkHello(JSON.stringify({ halfdesk: 1, token: 'abc', doorway: 'halfdesk-mcp 0.1.0' }), 'abc')).toEqual({ doorway: 'halfdesk-mcp 0.1.0' });
    expect(checkHello(JSON.stringify({ halfdesk: 1, token: 'abd' }), 'abc')).toHaveProperty('refused');
    expect(checkHello('GET / HTTP/1.1', 'abc')).toHaveProperty('refused');
  });

  it('names a pipe per data folder, never a network port', () => {
    expect(pipePath('C:\\Users\\a\\AppData\\Roaming\\Halfdesk', 'win32')).toMatch(/^\\\\\.\\pipe\\halfdesk-agents-[0-9a-f]{16}$/);
    expect(pipePath('C:\\a', 'win32')).not.toBe(pipePath('C:\\b', 'win32'));
    expect(pipePath(`/home/a/${'x'.repeat(120)}`, 'linux')).toMatch(/halfdesk-agents-[0-9a-f]{16}\.sock$/);
  });
});

describe('other agents through the doorway', () => {
  it('refuses while the setting is off, with what to turn on', async () => {
    const { dataDir } = await open();
    await expect(agent(dataDir)).rejects.toThrow(/Let other agents control Halfdesk/);
    expect(existsSync(join(dataDir, CONNECTION_FILE))).toBe(false);
  });

  it('lists annotated tools, reads and writes records as an agent, and turning it off cuts the agent off', async () => {
    const { call, suite, dataDir } = await open();
    const on = await call<AgentAccess>('agentAccess.set', { on: true });
    expect(on.on).toBe(true);
    if (process.platform !== 'win32') expect(statSync(join(dataDir, CONNECTION_FILE)).mode & 0o077).toBe(0);
    expect(JSON.parse(readFileSync(join(dataDir, CONNECTION_FILE), 'utf8')).token).toMatch(/^[\w-]{40,}$/);

    const { client, tool } = await agent(dataDir);
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((item) => [item.name, item]));
    expect(byName.get('suites_list')?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('records_delete')?.annotations?.destructiveHint).toBe(true);
    expect(byName.get('runs_decide')?.annotations?.readOnlyHint).toBe(false);
    // Only you skip approvals.
    expect(JSON.stringify(byName.get('runs_start')?.inputSchema)).not.toContain('skipApproval');
    expect((await call<AgentAccess>('agentAccess.get', {})).connections.map((item) => item.client)).toEqual(['Claude Code']);

    const suites = await tool<Array<{ id: string }>>('suites_list');
    expect(suites.map((item) => item.id)).toEqual([suite.id]);
    await tool('records_upsert', { suiteId: suite.id, collection: 'leads', fields: { slug: 'acme', stage: 'new' } });
    const row = await tool<RecordRow>('records_get', { suiteId: suite.id, collection: 'leads', id: 'acme' });
    expect(row.fields['stage']).toBe('new');
    const history = await call<Array<{ by: { kind: string } }>>('records.history', { suiteId: suite.id, collection: 'leads' });
    expect(history.at(-1)?.by.kind).toBe('agent');

    await call('agentAccess.set', { on: false });
    expect(existsSync(join(dataDir, CONNECTION_FILE))).toBe(false);
    await expect(tool('suites_list')).rejects.toThrow(/Halfdesk|turned off|closed/i);
  });

  it('a delete waits for your click in Halfdesk, then runs as yours', async () => {
    const { call, suite, dataDir } = await open();
    await call('agentAccess.set', { on: true });
    const { tool } = await agent(dataDir);
    await call('records.upsert', { suiteId: suite.id, collection: 'leads', fields: { slug: 'acme' } });
    await expect(call('records.delete', { suiteId: suite.id, collection: 'leads', id: 'acme' }).then(() => 'deleted')).resolves.toBe('deleted');
    await call('records.upsert', { suiteId: suite.id, collection: 'leads', fields: { slug: 'acme' } });

    const asked = await tool<{ status: string; approvalId: string; message: string }>('records_delete', { suiteId: suite.id, collection: 'leads', id: 'acme' });
    expect(asked.status).toBe(WAITING);
    expect(asked.approvalId).toMatch(/^ask:[a-z0-9]{8}$/);
    expect(asked.message).toMatch(/^Waiting for approval in Halfdesk/);
    // Nothing is deleted yet.
    await call('records.get', { suiteId: suite.id, collection: 'leads', id: 'acme' });
    expect((await tool<{ status: string }>('approvals_check', { approvalId: asked.approvalId })).status).toBe(WAITING);

    const { asks } = await call<AgentAccess>('agentAccess.get', {});
    expect(asks).toHaveLength(1);
    expect(asks[0]!.client).toBe('Claude Code');
    await call('agentAccess.decide', { askId: asks[0]!.id, approve: true });
    expect((await tool<{ status: string }>('approvals_check', { approvalId: asked.approvalId })).status).toBe('approved');
    await expect(call('records.get', { suiteId: suite.id, collection: 'leads', id: 'acme' })).rejects.toThrow();
  });

  it('approves an everyday gate, but money waits for a click in Halfdesk', async () => {
    const { call, suite, dataDir } = await open();
    await call('agentAccess.set', { on: true });
    const { tool } = await agent(dataDir);

    const started = await tool<ActionResult>('actions_run', { suiteId: suite.id, name: 'announce', inputs: {} });
    if (started.kind !== 'run') throw new Error('expected a run');
    const publishing = await waitFor(() => call<RunInfo>('runs.get', { runId: started.run.id }), (run) => run.gates.some((gate) => gate.state === 'pending'));
    expect(publishing.startedBy).toBe('agent');
    const gate = publishing.gates.find((item) => item.state === 'pending')!;
    // No elicitation in this client: the host's own tool prompt is the check, so the agent's approval stands.
    await tool('runs_decide', { runId: started.run.id, stepId: gate.stepId, decision: 'approve' });
    const approved = await call<RunInfo>('runs.get', { runId: started.run.id });
    expect(approved.gates.find((item) => item.stepId === gate.stepId)).toMatchObject({ state: 'approved', decidedBy: 'agent' });

    const paying = await tool<ActionResult>('actions_run', { suiteId: suite.id, name: 'pay', inputs: {} });
    if (paying.kind !== 'run') throw new Error('expected a run');
    const waitingRun = await waitFor(() => call<RunInfo>('runs.get', { runId: paying.run.id }), (run) => run.gates.some((item) => item.state === 'pending'));
    const money = waitingRun.gates.find((item) => item.state === 'pending')!;
    const result = await tool<{ status: string; approvalId: string }>('runs_decide', { runId: paying.run.id, stepId: money.stepId, decision: 'approve' });
    expect(result).toMatchObject({ status: WAITING, approvalId: `gate:${paying.run.id}:${money.stepId}` });
    expect((await call<RunInfo>('runs.get', { runId: paying.run.id })).gates.find((item) => item.stepId === money.stepId)?.state).toBe('pending');
    // Your click in the app decides it.
    await call('runs.decide', { runId: paying.run.id, stepId: money.stepId, decision: 'approve' });
    expect((await tool<{ status: string }>('approvals_check', { approvalId: result.approvalId })).status).toBe('approved');
  });

  it('asks the person through the client when it can, and a no approves nothing', async () => {
    const { call, suite, dataDir } = await open();
    await call('agentAccess.set', { on: true });
    const { tool } = await agent(dataDir, { elicit: 'decline' });
    const started = await tool<ActionResult>('actions_run', { suiteId: suite.id, name: 'announce', inputs: {} });
    if (started.kind !== 'run') throw new Error('expected a run');
    const run = await waitFor(() => call<RunInfo>('runs.get', { runId: started.run.id }), (item) => item.gates.some((gate) => gate.state === 'pending'));
    const gate = run.gates.find((item) => item.state === 'pending')!;
    const answer = await tool<{ status: string }>('runs_decide', { runId: run.id, stepId: gate.stepId, decision: 'approve' });
    expect(answer.status).toBe('not_approved');
    expect((await call<RunInfo>('runs.get', { runId: run.id })).gates.find((item) => item.stepId === gate.stepId)?.state).toBe('pending');

    const yes = await agent(dataDir, { elicit: 'accept' });
    await yes.tool('runs_decide', { runId: run.id, stepId: gate.stepId, decision: 'approve' });
    expect((await call<RunInfo>('runs.get', { runId: run.id })).gates.find((item) => item.stepId === gate.stepId)?.state).toBe('approved');
  });
});
