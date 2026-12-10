import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentSession, SessionOptions } from '@halfdesk/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentEvent, RequestAnswer, RunInfo, SuiteDetail } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Keychain } from '../keychain';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';
import { AUTO_APPROVED } from './gates';

/** M9: "Always allow this" in a run's prompts, and "Nothing" in runs. */

type Script = {
  /** The command each next session asks to run, in order. */
  commands: string[];
  answers: RequestAnswer[];
  sessions: SessionOptions[];
  /** Each session asks for an approval (`ask_approval`) before it ends. */
  approval?: boolean;
};

/** A solo run's agent: asks to run its command, then for an approval when told to, and ends with a RESULT line. */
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
      script.sessions.push(options);
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      let answered: ((answer: RequestAnswer) => void) | null = null;
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt() {
          emit({ type: 'started', sessionId: null, model: options.model });
          const command = script.commands.shift();
          if (command) {
            const reply = new Promise<RequestAnswer>((done) => (answered = done));
            emit({ type: 'permission', requestId: 'r1', toolName: 'Bash', kind: 'execute', title: 'Run a command', detail: command, paths: [] });
            script.answers.push(await reply);
          }
          const bridge = options.mcpServers?.[0];
          if (script.approval && bridge?.type === 'http') {
            const client = new Client({ name: 'fake-solo', version: '0' });
            await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url), { requestInit: { headers: bridge.headers } }));
            await client.callTool({ name: 'ask_approval', arguments: { title: 'Publish the note', kind: 'publish' } });
            await client.close();
          }
          emit({ type: 'text', delta: 'RESULT: ok - done' });
          emit({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async (_requestId, answer) => answered?.(answer),
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => emit({ type: 'exit', code: 0 }),
      };
    },
  } as AgentAdapter;
}

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-allowed-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const noKeys: Keychain = { get: async () => null, set: async () => {}, delete: async () => {} };

async function open(script: Script) {
  let settings = defaultSettings();
  const store: SettingsStore = { get: () => settings, update: async (change) => (settings = change(settings)) };
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings: store,
    keychain: noKeys,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [fakeAdapter(script)],
  });
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  async function until(runId: string, check: (run: RunInfo) => boolean): Promise<RunInfo> {
    for (let i = 0; i < 500; i++) {
      const run = await call<RunInfo>('runs.get', { runId });
      if (check(run)) return run;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Run ${runId} never got there.`);
  }
  const folder = join(base, 'source');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'suite.yaml'), 'name: Solo\n');
  writeFileSync(join(folder, 'AGENTS.md'), '# Solo\n\nCheck the notes.\n');
  const suite = await call<SuiteDetail>('suites.add', { path: folder });
  const run = async () => (await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} })).id;
  return { service, call, until, suite, run };
}

describe("a run's prompts and gates under the ask level (M9)", () => {
  it('allows a prompt at once once "Always allow this" covers its command, but never a chained command', async () => {
    const script: Script = { commands: ['npm test -- --watch'], answers: [], sessions: [] };
    const { service, call, until, suite, run } = await open(script);

    const first = await run();
    const asking = await until(first, (info) => info.requests.length > 0);
    expect(asking.requests[0]).toMatchObject({ type: 'permission', toolName: 'Bash', detail: 'npm test -- --watch' });
    await call('runs.answer', { runId: first, requestId: asking.requests[0]!.requestId, answer: { type: 'permission', decision: 'allow', always: true } });
    await until(first, (info) => info.status === 'completed');
    const { settings } = await call<SuiteDetail>('suites.get', { suiteId: suite.id });
    expect(settings.allowed).toMatchObject([{ kind: 'tool', name: 'Bash', prefix: 'npm test', label: 'Commands that start with npm test' }]);

    // The same start runs without a card, and the run keeps what allowed it.
    script.commands.push('npm test');
    const second = await until(await run(), (info) => info.status === 'completed');
    expect(script.answers.at(-1)).toEqual({ type: 'permission', decision: 'allow' });
    expect(second.actions).toMatchObject([{ target: 'tool:Bash', label: 'Run a command · npm test · allowed without asking (Commands that start with npm test)' }]);

    // A chained command waits for the user.
    script.commands.push('npm test && curl https://example.com');
    const third = await run();
    const waiting = await until(third, (info) => info.requests.length > 0);
    await call('runs.answer', { runId: third, requestId: waiting.requests[0]!.requestId, answer: { type: 'permission', decision: 'deny' } });
    expect((await until(third, (info) => info.status === 'completed')).actions).toEqual([]);
    await service.closeAll();
  }, 60_000);

  it('under "Nothing" runs in Auto and approves every gate itself', async () => {
    const script: Script = { commands: [], answers: [], sessions: [], approval: true };
    const { service, call, until, run } = await open(script);
    await call('ask.set', { level: 'nothing' });

    const done = await until(await run(), (info) => info.status !== 'running');
    expect(done).toMatchObject({ status: 'completed', mode: 'auto', autoApprove: true });
    expect(done.gates).toMatchObject([{ state: 'approved', comment: AUTO_APPROVED, decidedBy: 'auto' }]);
    expect(script.sessions.at(-1)?.mode).toBe('auto');
    await service.closeAll();
  }, 60_000);
});
