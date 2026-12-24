import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentSession, McpLaunch, SessionOptions } from '@halfdesk/agents';
import { SOP_INSTRUCTION } from '@halfdesk/suite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentEvent, SuiteDetail, RequestAnswer, RunInfo } from '@halfdesk/types';
import { exec } from 'dugite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Keychain } from '../keychain';
import { checkpointsGitDir, gitEnvironment } from '../suites/checkpoints';
import { saveSetup } from '../suites/setup';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';

const SAMPLE = fileURLToPath(new URL('../../../../packages/suite/examples/sample', import.meta.url));

type Script = {
  prompts: string[];
  hang: Set<string>;
  ask?: Set<string>;
  coordinator?: (call: (name: string, args: object) => Promise<string>) => Promise<void>;
  /** Each session's options and prompt, when the test wants them. */
  sessions?: Array<{ options: SessionOptions; text: string }>;
  /** The bridge tools each solo session had, when the test wants them. */
  tools?: string[][];
};

/** The bridge tools a session has, by name, sorted. */
async function toolNames(launch: McpLaunch): Promise<string[]> {
  if (launch.type !== 'http') throw new Error('Expected the http bridge.');
  const client = new Client({ name: 'fake-solo', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((tool) => tool.name).sort();
}

/** Calls the orchestrator's bridge tools over MCP, as an agent would. */
async function bridgeClient(launch: McpLaunch) {
  if (launch.type !== 'http') throw new Error('Expected the http bridge.');
  const client = new Client({ name: 'fake-coordinator', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
  return {
    call: async (name: string, args: object) => {
      const result = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: Array<{ text: string }> };
      return result.content[0]?.text ?? '';
    },
    close: () => client.close(),
  };
}

/**
 * A scripted agent. As the orchestrator (with `coordinator` set) it calls the bridge tools; as a subagent (by its name)
 * or a solo run (`task`) it writes the files its instructions name ("to `path`") and ends with a RESULT line. One named
 * in `hang` waits until it's stopped.
 */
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
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      let endTurn: (() => void) | null = null;
      let answered: ((answer: RequestAnswer) => void) | null = null;
      let closed = false;
      const finish = (status: 'completed' | 'interrupted') => {
        emit({ type: 'turnEnd', status, error: null });
        endTurn?.();
        endTurn = null;
      };
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        prompt(text) {
          script.sessions?.push({ options, text });
          emit({ type: 'started', sessionId: null, model: options.model });
          const bridge = options.mcpServers?.[0];
          if (bridge && script.coordinator && text.includes('You are the orchestrator')) {
            const coordinator = script.coordinator;
            return (async () => {
              const client = await bridgeClient(bridge);
              await coordinator(client.call);
              await client.close();
              emit({ type: 'text', delta: 'RESULT: ok - all three steps ran' });
              finish('completed');
            })();
          }
          const stepId = /You are the subagent "([^"]+)"/.exec(text)?.[1] ?? (text.includes('You are doing a one-off task') ? 'task' : '?');
          script.prompts.push(stepId);
          return new Promise<void>((resolve) => {
            endTurn = resolve;
            if (script.hang.delete(stepId)) return;
            void (async () => {
              if (script.ask?.delete(stepId)) {
                const reply = new Promise<RequestAnswer>((done) => (answered = done));
                emit({ type: 'permission', requestId: 'r1', toolName: 'Write', kind: 'edit', title: 'Write the ideas', detail: null, paths: [] });
                if ((await reply).type !== 'permission') return;
              }
              // A subagent's own instructions; a solo run's are the suite's SOP.
              if (stepId === 'task' && bridge && script.tools) script.tools.push(await toolNames(bridge));
              const instructions = /## Your instructions\n\n([\s\S]*?)(?:\n## |$)/.exec(text)?.[1] ?? (stepId === 'task' ? (/## Suite rules[^\n]*\n\n([\s\S]*?)(?:\n## |$)/.exec(text)?.[1] ?? '') : '');
              const files = [...instructions.matchAll(/\bto `([^`]+)`/g)].map((match) => match[1]!);
              for (const file of files) {
                mkdirSync(dirname(join(options.cwd, file)), { recursive: true });
                writeFileSync(join(options.cwd, file), `${stepId}\n`);
              }
              emit({ type: 'text', delta: `Done.\nRESULT: ok - wrote ${files.join(', ')}` });
              emit({ type: 'usage', inputTokens: 100, outputTokens: 10, costUsd: 0.01 });
              finish('completed');
            })();
          });
        },
        answer: async (_requestId, answer) => answered?.(answer),
        setMode: async () => {},
        interrupt: async () => {
          if (endTurn) finish('interrupted');
        },
        close: async () => {
          if (closed) return;
          closed = true;
          if (endTurn) finish('interrupted');
          emit({ type: 'exit', code: 0 });
        },
      };
    },
  };
}

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-runs-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const noKeys: Keychain = { get: async () => null, set: async () => {}, delete: async () => {} };

function open(script: Script, keychain = noKeys) {
  /** Each run as last sent to the app. */
  const sent = new Map<string, RunInfo>();
  const service = createService({
    onShutdown: () => {},
    emit: (event) => {
      if (event.name === 'runs.event' && event.payload.event.type === 'run') sent.set(event.payload.runId, event.payload.event.run);
    },
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings: memorySettings(),
    keychain,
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
  return { service, call, until, sent };
}

function hashes(dir: string, root = dir, into: Record<string, string> = {}): Record<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) hashes(path, root, into);
    else into[relative(root, path).replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return into;
}

/** A suite folder from files, under the test's base folder. */
function source(files: Record<string, string>): string {
  const dir = join(base, 'source');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** A suite with no subagents: the orchestrator runs its SOP alone (M6d). */
const SOLO = { 'suite.yaml': 'name: Solo\nprofile: [business]\ninputs: { topic: { type: text, title: Topic } }\n', 'AGENTS.md': '# Solo\n\nWrite a short note about the topic to `notes/solo.md`.\n' };

describe('the run dispatch (M6d)', () => {
  it('runs the SOP with the orchestrator over the subagents: the gated one waits once, then it completes, lists its outputs and undoes', async () => {
    const seen: string[] = [];
    const script: Script = { prompts: [], hang: new Set(), sessions: [] };
    script.coordinator = async (tool) => {
      for (const agent of ['ideas', 'draft', 'publish']) seen.push(await tool('message_agent', { agent, message: 'Do your stage of the SOP.' }));
    };
    const { service, call, until } = open(script);
    const suite = await call<SuiteDetail>('suites.add', { path: SAMPLE });
    const before = hashes(suite.folder);

    const started = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: { topic: 'Tea' } });
    expect(started).toMatchObject({ kind: 'suite', workflow: 'default', turns: { used: 0, limit: 20 }, steps: [] });
    const waiting = await until(started.id, (run) => run.status === 'waiting');
    expect(waiting.gates).toMatchObject([{ stepId: 'agent:publish', state: 'pending', spec: { kind: 'publish', cost: { amount: 0.1, currency: 'USD' } } }]);
    expect(script.prompts).toEqual(['ideas', 'draft']);

    await call('runs.decide', { runId: started.id, stepId: 'agent:publish', decision: 'approve' });
    const done = await until(started.id, (run) => run.canUndo);
    expect(done.status, done.error ?? '').toBe('completed');
    expect(done.steps.map((step) => [step.id, step.status])).toEqual([['ideas', 'done'], ['draft', 'done'], ['publish', 'done']]);
    expect(done.turns).toEqual({ used: 3, limit: 20 });
    expect(script.prompts).toEqual(['ideas', 'draft', 'publish']);
    expect(seen.map((reply) => JSON.parse(reply).status)).toEqual(['ok', 'ok', 'ok']);
    // The orchestrator was told to run the SOP, with AGENTS.md as the suite's rules and the subagents it may message.
    const lead = script.sessions!.find((session) => session.text.includes('You are the orchestrator'))!;
    expect(lead.text).toContain(`## Your task: Run the SOP\n\n${SOP_INSTRUCTION}`);
    expect(lead.text).toContain('## Suite rules (AGENTS.md)\n\n# Sample suite');
    expect(lead.text).toContain('- publish: Pretends to publish the note. (the user approves it before it runs: publish, Publish the note)');
    expect(done.outputs.map(({ path, change }) => [path, change])).toEqual([
      ['notes/draft.md', 'added'],
      ['notes/ideas.md', 'added'],
      ['notes/published.md', 'added'],
    ]);

    const undone = await call<RunInfo>('runs.undo', { suiteId: suite.id });
    expect(undone.status).toBe('undone');
    expect(hashes(suite.folder)).toEqual(before);
    await service.closeAll();
  }, 60_000);

  it("runs a suite with no subagents solo: one step, the SOP as its task, the orchestrator's tools but no message_agent", async () => {
    const script: Script = { prompts: [], hang: new Set(), sessions: [], tools: [] };
    const { service, call, until } = open(script);
    const suite = await call<SuiteDetail>('suites.add', { path: source(SOLO) });
    await call('company.set', { name: 'Acme Tea', website: '', description: '', country: '', currency: '', language: '' });
    const started = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: { topic: 'Tea' } });
    expect(started).toMatchObject({ kind: 'suite', turns: null, steps: [{ id: 'task', title: 'Run the SOP' }] });
    const done = await until(started.id, (run) => run.canUndo);
    expect(done).toMatchObject({ status: 'completed', steps: [{ id: 'task', status: 'done' }] });
    expect(script.prompts).toEqual(['task']);
    const { options, text } = script.sessions![0]!;
    expect(text).toContain(`## Your task: Run the SOP\n\n${SOP_INSTRUCTION}`);
    expect(text).toContain('## Suite rules (AGENTS.md)\n\n# Solo');
    expect(text).toContain('- Topic: Tea');
    // What the user wrote in About you, for a suite that names it.
    expect(text).toMatch(/## About you\n\n.*\n\n- Name: Acme Tea\n/);
    expect(text).not.toContain('message_agent');
    expect(options.mcpServers?.map((server) => server.name)).toEqual(['halfdesk']);
    expect(script.tools).toEqual([['ask_approval', 'schedule_propose']]);
    await service.closeAll();
  }, 60_000);

  it('stops a solo run mid-turn, then resume runs it again, with one commit for the run', async () => {
    const script: Script = { prompts: [], hang: new Set(['task']) };
    const { service, call, until } = open(script);
    const suite = await call<SuiteDetail>('suites.add', { path: source(SOLO) });

    const started = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} });
    await until(started.id, (run) => run.steps[0]?.status === 'running');
    const stopped = await call<RunInfo>('runs.stop', { runId: started.id });
    expect(stopped).toMatchObject({ status: 'stopped', canResume: true, steps: [{ id: 'task', status: 'stopped' }] });
    expect(existsSync(join(base, 'data', 'runs', suite.id, started.id, 'steps'))).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 150));
    await call('runs.resume', { runId: started.id });
    const done = await until(started.id, (run) => run.canUndo);
    expect(done.status).toBe('completed');
    expect(script.prompts).toEqual(['task', 'task']);
    // The time it stood stopped isn't part of its time (M6e QA).
    expect(done.pausedMs).toBeGreaterThanOrEqual(100);

    const log = await exec([`--git-dir=${checkpointsGitDir(join(base, 'data'), suite.id)}`, 'log', '--format=%s'], suite.folder, { env: gitEnvironment(join(base, 'data')) });
    expect(log.stdout.trim().split('\n')).toEqual(['Run 1', 'Start']);
    await service.closeAll();
  }, 60_000);

  it("keeps an earlier run's undo when a later run changed nothing, and refuses the one with nothing to undo", async () => {
    const script: Script = { prompts: [], hang: new Set() };
    const { service, call, until, sent } = open(script);
    const suite = await call<SuiteDetail>('suites.add', { path: source(SOLO) });
    const first = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} });
    await until(first.id, (run) => run.canUndo);

    // Run 2 is stopped before it writes anything. While it goes, nothing can be undone.
    script.hang.add('task');
    const second = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} });
    await until(second.id, (run) => run.steps[0]?.status === 'running');
    expect((await call<RunInfo>('runs.get', { runId: first.id })).canUndo).toBe(false);
    await expect(call('runs.undo', { suiteId: suite.id })).rejects.toThrow('Nothing can be undone while run 2 is going.');
    expect(sent.get(first.id)?.canUndo).toBe(false);
    await call('runs.stop', { runId: second.id });
    // Run 1 is sent again once run 2 has wound down, so the app shows its Undo without a reload.
    for (let i = 0; i < 100 && !sent.get(first.id)?.canUndo; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.get(first.id)?.canUndo).toBe(true);

    const runs = await call<RunInfo[]>('runs.list', { suiteId: suite.id });
    expect(runs.map((run) => [run.number, run.canUndo, run.madeChanges])).toEqual([
      [2, false, false],
      [1, true, true],
    ]);
    await expect(call('runs.undo', { suiteId: suite.id, runId: second.id })).rejects.toThrow("Run 2 changed no files or records, so there's nothing to undo.");
    const undone = await call<RunInfo>('runs.undo', { suiteId: suite.id, runId: first.id });
    expect(undone).toMatchObject({ number: 1, status: 'undone' });
    expect(existsSync(join(suite.folder, 'notes', 'solo.md'))).toBe(false);
    // Windows QA M1: run 1's undo isn't run 2's change, so run 2 still offers no Undo.
    expect(await call<RunInfo>('runs.get', { runId: second.id })).toMatchObject({ canUndo: false, madeChanges: false, outputs: [] });
    await expect(call('runs.undo', { suiteId: suite.id, runId: second.id })).rejects.toThrow("Run 2 changed no files or records, so there's nothing to undo.");
    await service.closeAll();
  }, 60_000);

  it("shows a turn's permission request on the run and passes the answer back", async () => {
    const script: Script = { prompts: [], hang: new Set(), ask: new Set(['task']) };
    const { service, call, until } = open(script);
    const suite = await call<SuiteDetail>('suites.add', { path: source(SOLO) });
    const started = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} });

    const asking = await until(started.id, (run) => run.requests.length > 0);
    expect(asking.status).toBe('waiting');
    expect(asking.steps[0]).toMatchObject({ id: 'task', status: 'waiting' });
    // Our id, not the agent's: agents reuse theirs across sessions (Codex numbers each session's from 0).
    expect(asking.requests).toMatchObject([{ type: 'permission', stepId: 'task', title: 'Write the ideas' }]);
    const requestId = asking.requests[0]!.requestId;
    expect(requestId).toMatch(/^task:/);

    await call('runs.answer', { runId: started.id, requestId, answer: { type: 'permission', decision: 'allow' } });
    const done = await until(started.id, (run) => run.canUndo);
    expect(done.status).toBe('completed');
    expect(done.requests).toEqual([]);
    await service.closeAll();
  }, 60_000);

  it('refuses to start until the setup is done, then gives the session its keys, MCP servers, hooks, bin/, skills and setup', async () => {
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(base, 'source', path)), { recursive: true });
      writeFileSync(join(base, 'source', path), text);
    };
    write('suite.yaml', ['name: Pass-through', 'keys:', '  CANARY_KEY: { title: Canary }', 'setup:', '  brand: { type: text, title: Brand name, required: true }', ''].join('\n'));
    write('AGENTS.md', '# Pass-through\n\nCheck what you got.\n');
    write('skills/tone/SKILL.md', '---\ndescription: How to sound.\n---\nBe calm.\n');
    write('.mcp.json', JSON.stringify({ mcpServers: { echo: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/echo.mjs'], env: { TOKEN: '${CANARY_KEY}' } } } }));
    write('bin/hello', '#!/bin/sh\necho hello\n');
    write('hooks/hooks.json', JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/mark.js"', timeout: 30 }] }] } }));

    const values = new Map<string, string>();
    const keychain: Keychain = { get: async (name) => values.get(name) ?? null, set: async (name, value) => void values.set(name, value), delete: async (name) => void values.delete(name) };
    const script: Script = { prompts: [], hang: new Set(), sessions: [] };
    const { service, call, until } = open(script, keychain);
    const suite = await call<SuiteDetail>('suites.add', { path: join(base, 'source') });

    await expect(call('runs.start', { suiteId: suite.id, inputs: {} })).rejects.toThrow(
      'Connect what this suite needs first: Brand name (setup field, not filled in).',
    );

    await call('keys.set', { name: 'TEST_CANARY', value: 'canary-value-1234', label: null });
    saveSetup(join(base, 'data'), suite.id, { version: 1, values: { brand: 'Acme' }, keys: { CANARY_KEY: 'TEST_CANARY' } });
    const started = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} });
    const done = await until(started.id, (run) => run.status === 'completed');
    expect(done.status).toBe('completed');

    const { options, text } = script.sessions![0]!;
    // The echo server reads CANARY_KEY, so the proxy holds it: never the agent's env (M6d task 3).
    expect(options.env?.['CANARY_KEY']).toBeUndefined();
    expect(options.env?.['PATH']?.startsWith(join(suite.folder, 'bin'))).toBe(true);
    // The app's bridge comes first (M6d: the solo run is the orchestrator alone, with its tools).
    // Its MCP servers come through the proxy (task 3): an endpoint on 127.0.0.1 under each server's own name, no key.
    expect(options.mcpServers?.slice(1)).toMatchObject([{ name: 'echo', type: 'http', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/echo$/) }]);
    expect(JSON.stringify(options.mcpServers)).not.toContain('canary-value-1234');
    const root = suite.folder.replaceAll('\\', '/');
    expect(options.hooks).toEqual({ PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: `node "${root}/hooks/mark.js"`, timeout: 30 }] }] });
    expect(options.env?.['CLAUDE_PLUGIN_ROOT']).toBe(root);
    expect(text).toContain('- tone: How to sound. (skills/tone/SKILL.md)');
    expect(text).toContain('## Setup\n\n- Brand name: Acme');
    // The value lives only in the orchestrator, for the proxy: no file in app data holds it.
    for (const file of Object.keys(hashes(join(base, 'data')))) {
      expect(readFileSync(join(base, 'data', file), 'utf8').includes('canary-value-1234'), file).toBe(false);
    }
    await service.closeAll();
  }, 60_000);

  it('runs a task on the suite agent with the whole context and the tier asked for', async () => {
    const script: Script = { prompts: [], hang: new Set(), sessions: [] };
    const { service, call, until } = open(script);
    const sample: Record<string, string> = {};
    for (const path of Object.keys(hashes(SAMPLE))) sample[path] = readFileSync(join(SAMPLE, path), 'utf8');
    const suite = await call<SuiteDetail>('suites.add', {
      path: source({ ...sample, 'rules.md': '- Keep notes under 100 words.\n', 'preferences.md': '---\n---\nFriendly tone.\n' }),
    });
    const started = await call<RunInfo>('runs.task', { suiteId: suite.id, title: 'Find topics', prompt: 'List three topics.', tier: 'fast' });
    const done = await until(started.id, (run) => run.status === 'completed');
    expect(done).toMatchObject({ kind: 'task', status: 'completed', gates: [], steps: [{ id: 'task', title: 'Find topics', status: 'done' }] });
    const { options, text } = script.sessions![0]!;
    expect(options.model).toBe('small');
    expect(options.persist).toBe(false);
    expect(text).toContain('## Suite rules');
    expect(text).toContain('- Keep notes under 100 words.');
    expect(text).toContain('Friendly tone.');
    expect(text).toContain('## Your task: Find topics\n\nList three topics.');
    // Only the task's own session ran: no subagent did.
    expect(script.prompts).toEqual(['task']);
    await service.closeAll();
  }, 60_000);
});
