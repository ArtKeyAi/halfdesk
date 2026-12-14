import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentAdapter, AgentSession, SessionOptions } from '@halfdesk/agents';
import type { AgentEvent, AttentionItem, McpServer, SuiteDetail, SuiteSetup, RunInfo, SafetyState, Schedule } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Keychain } from '../keychain';
import { namedInOrder, orchestrate } from '../routing/fake-agents';
import { requirementChecks } from '../suites/requirements';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';

/**
 * Import gaps, the run side: what a suite needs is checked at every way into a run and again before a gate, linked
 * MCP needs reach the subagent under the need's name, and "Run without it" runs and tells the subagents.
 */

interface Seen {
  name: string;
  options: SessionOptions;
  text: string;
}
interface Script {
  sessions: Seen[];
  /** Steps that wait until this resolves (or the session closes). */
  holds: Map<string, Promise<void>>;
}

const stepName = (text: string) => (text.startsWith('You are the orchestrator') ? 'orchestrator' : (/You are the subagent "([^"]+)"/.exec(text)?.[1] ?? 'task'));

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
      let closed: () => void = () => {};
      const closing = new Promise<void>((resolve) => (closed = resolve));
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt(text) {
          const name = stepName(text);
          script.sessions.push({ name, options, text });
          emit({ type: 'started', sessionId: null, model: options.model });
          const hold = script.holds.get(name);
          if (hold) {
            if ((await Promise.race([hold.then(() => 'go'), closing.then(() => 'closed')])) === 'closed') {
              emit({ type: 'turnEnd', status: 'interrupted', error: null });
              return;
            }
          }
          // Messages the subagents the rules or the task name; a refused one ends its turn.
          if (name === 'orchestrator') await orchestrate(options.mcpServers?.find((server) => server.name === 'halfdesk'), namedInOrder(text));
          emit({ type: 'text', delta: `${name} did it.\nRESULT: ok - ${name} done` });
          emit({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async () => {},
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => {
          closed();
          emit({ type: 'exit', code: 0 });
        },
      };
    },
  };
}

const FILES: Record<string, string> = {
  'suite.yaml': [
    'name: Studio',
    'keys:',
    '  NOTES_LOGIN: { title: Notes login }',
    'requirements:',
    '  tools: [halfdesk-test-tool]',
    '  files: [templates/issue.md]',
    'mcp:',
    '  notes: { title: Notes, why: Reads the notes }',
    '  archive: { title: Archive }',
    '  blog: { title: Blog }',
    '  search: { title: Search, required: false }',
    'agents:',
    '  publisher:',
    '    gate: { kind: publish, label: Publish a post }',
    '    mcp: [blog]',
    'workflows:',
    '  release:',
    '    instructions: Have the writer write a post, then the publisher publish it.',
    '    agents: [writer, publisher]',
    '',
  ].join('\n'),
  'AGENTS.md': '# Studio\n\nThe writer writes the post.\n',
  '.mcp.json': JSON.stringify({ mcpServers: { archive: { command: 'node', args: ['archive.mjs'] } } }),
  'agents/writer.md': '---\ndescription: Writes a post.\n---\nWrite.\n',
  'agents/publisher.md': '---\ndescription: Publishes a post.\n---\nPublish.\n',
  'helpers/package.json': JSON.stringify({ name: 'helpers', dependencies: { 'left-pad': '1.3.0' } }),
};

const onPath = requirementChecks.onPath;
let tools: Set<string>;
let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-needs-'));
  tools = new Set();
  requirementChecks.onPath = (name) => tools.has(name);
});
afterEach(() => {
  requirementChecks.onPath = onPath;
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

async function open() {
  const source = join(base, 'source');
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  const values = new Map<string, string>();
  const keychain: Keychain = { get: async (name) => values.get(name) ?? null, set: async (name, value) => void values.set(name, value), delete: async (name) => void values.delete(name) };
  const script: Script = { sessions: [], holds: new Map() };
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings: memorySettings(),
    keychain,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [fakeAdapter(script)],
  });
  let id = 0;
  /** Calls as the app; a refusal keeps its error code. */
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw Object.assign(new Error(response ? response.error.message : 'no response'), { code: response?.error.code });
    return response.result as T;
  }
  async function until<T>(read: () => Promise<T>, check: (value: T) => boolean, what: string): Promise<T> {
    let value: T | undefined;
    for (let i = 0; i < 400; i++) {
      value = await read();
      if (check(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Never reached ${what}: ${JSON.stringify(value)}`);
  }
  const runOf = (runId: string) => call<RunInfo>('runs.get', { runId });
  const suite = await call<SuiteDetail>('suites.add', { path: source });

  /** Connects everything the fixture needs: keys, shared servers linked to its needs, the tool, the file and the dependencies. */
  async function connect(): Promise<{ notes: McpServer; blog: McpServer }> {
    await call('keys.set', { name: 'TEST_LOGIN', value: 'login-secret-0123', label: null });
    await call('keys.set', { name: 'TEST_NOTES', value: 'notes-secret-4567', label: null });
    await call('keys.set', { name: 'TEST_BLOG', value: 'blog-secret-8901', label: null });
    const notes = await call<McpServer>('mcp.add', {
      name: 'notes',
      title: 'Notes',
      registryName: null,
      transport: { type: 'stdio', command: 'node', args: ['notes.mjs'], env: { NOTES_TOKEN: { key: 'TEST_NOTES' }, MODE: { value: 'read' } } },
    });
    const blog = await call<McpServer>('mcp.add', {
      name: 'blog-server',
      title: 'Blog',
      registryName: null,
      transport: { type: 'http', url: 'https://blog.example.test/mcp', headers: { Authorization: { key: 'TEST_BLOG', template: 'Bearer {key}' } } },
    });
    await call('suites.setSetup', { suiteId: suite.id, keys: { NOTES_LOGIN: 'TEST_LOGIN' }, mcp: { notes: notes.id, blog: blog.id } });
    tools.add('halfdesk-test-tool');
    mkdirSync(join(suite.folder, 'templates'), { recursive: true });
    writeFileSync(join(suite.folder, 'templates', 'issue.md'), '# Issue\n');
    mkdirSync(join(suite.folder, 'helpers', 'node_modules'), { recursive: true });
    return { notes, blog };
  }
  return { service, call, until, runOf, suite, script, values, connect };
}

/** A session's MCP servers besides the app's own bridge. */
const own = (seen: Seen) => seen.options.mcpServers?.filter((server) => server.name !== 'halfdesk');
const refusal = (error: unknown) => ({ code: (error as { code?: string }).code, message: (error as Error).message });

describe('what a run needs', () => {
  it("refuses a start, a dashboard start, a schedule fire and a resume while anything it can't wait for is missing, naming each item", async () => {
    const { service, call, until, runOf, suite, script, connect } = await open();
    const missing = await call('runs.start', { suiteId: suite.id, inputs: {} }).catch(refusal);
    expect(missing).toMatchObject({ code: 'requirements_missing' });
    expect((missing as { message: string }).message).toBe(
      // M11: keys and MCP servers aren't in it: those a run waits for (the next test).
      "Connect what this suite needs first: halfdesk-test-tool (tool, not found on this computer), templates/issue.md (file, not in the suite folder), helpers (dependencies, not installed). Get it in Halfdesk's Environment → Tools: Install, or its download page.",
    );
    // A dashboard's call is refused the same way, with the same code.
    await expect(service.call('runs.start', { suiteId: suite.id, inputs: {} }, { by: 'dashboard' })).rejects.toMatchObject({ code: 'requirements_missing' });

    // A schedule's fire doesn't start: the schedule keeps the reason, and attention shows it couldn't start.
    const schedule = await call<Schedule>('schedules.create', { suiteId: suite.id, target: { workflow: 'default', inputs: {}, record: null }, cron: '* * * * *' });
    const file = join(base, 'data', 'suites', suite.id, 'schedules.json');
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { schedules: Array<{ armedAt: number }> };
    for (const item of stored.schedules) item.armedAt -= 61_000;
    writeFileSync(file, JSON.stringify(stored));
    await call('system.resumed', {});
    const failed = await until(() => call<Schedule[]>('schedules.list', {}).then((list) => list[0]!), (item) => item.problem !== null, 'the failed fire');
    expect(failed.lastRunId).toBeNull();
    expect(failed.problem).toContain('Connect what this suite needs first: halfdesk-test-tool (tool, not found on this computer)');
    expect((await call<AttentionItem[]>('attention.list', {})).map((item) => item.id)).toContain(`fireFailed:${schedule.id}`);
    await call('schedules.remove', { scheduleId: schedule.id });

    // Connected, it runs; stopped mid-step and the file gone, its resume is refused and the run stays stopped.
    await connect();
    let release!: () => void;
    script.holds.set('writer', new Promise<void>((resolve) => (release = resolve)));
    const run = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} });
    await until(() => runOf(run.id), (item) => item.steps[0]?.status === 'running', 'the writer working');
    await call('runs.stop', { runId: run.id });
    rmSync(join(suite.folder, 'templates', 'issue.md'));
    const resumed = await call('runs.resume', { runId: run.id }).catch(refusal);
    expect(resumed).toEqual({
      code: 'requirements_missing',
      message: 'Connect what this suite needs first: templates/issue.md (file, not in the suite folder).',
    });
    expect((await runOf(run.id)).status).toBe('stopped');
    release();
    await service.closeAll();
  }, 60_000);

  it('passes linked needs under their names with their keys, gives a reserved one only to its owner after the gate, and holds the owner after a relink', async () => {
    const { service, call, until, runOf, suite, script, connect } = await open();
    const { blog } = await connect();
    // The first link of a reserved need is a safety change too: the gated owner waits for the user's confirm.
    const changes = await call<SafetyState>('suites.safety', { suiteId: suite.id });
    expect(changes.changes).toMatchObject([{ what: 'The reserved MCP server blog', before: 'as reviewed', after: 'changed' }]);
    await call('suites.confirmSafety', { suiteId: suite.id });

    const run = await call<RunInfo>('runs.start', { suiteId: suite.id, workflow: 'release', inputs: {} });
    await until(() => runOf(run.id), (item) => item.gates.some((gate) => gate.state === 'pending'), 'the publish gate');
    const writer = script.sessions.find((session) => session.name === 'writer')!;
    // The linked need reaches the step under the need's name, through the proxy (task 3: its key resolved in the
    // orchestrator, never in the agent's config); the reserved need doesn't reach it.
    const proxied = (seen: Seen) => own(seen)?.map((server) => `${server.name}:${server.type}`);
    expect(proxied(writer)).toEqual(['archive:http', 'notes:http']);
    expect(JSON.stringify(own(writer))).not.toContain('notes-secret-4567');
    expect(writer.options.env?.['NOTES_LOGIN']).toBe('login-secret-0123');

    await call('runs.decide', { runId: run.id, stepId: 'agent:publisher', decision: 'approve' });
    expect((await until(() => runOf(run.id), (item) => item.status !== 'running' && item.status !== 'waiting', 'the end')).status).toBe('completed');
    const publisher = script.sessions.find((session) => session.name === 'publisher')!;
    expect(proxied(publisher)).toEqual(['archive:http', 'notes:http', 'blog:http']);
    expect(JSON.stringify(own(publisher))).not.toContain('blog-secret-8901');

    // Relinked to another server, the owner is held until the user confirms the change in the app.
    const other = await call<McpServer>('mcp.add', { name: 'blog-two', title: null, registryName: null, transport: { ...blog.transport } });
    await call('suites.setSetup', { suiteId: suite.id, mcp: { blog: other.id } });
    expect((await call<SafetyState>('suites.safety', { suiteId: suite.id })).changes.map((change) => change.what)).toEqual(['The reserved MCP server blog']);
    // A dashboard can't relink or choose to run without something.
    await expect(service.call('suites.setSetup', { suiteId: suite.id, mcp: { blog: blog.id } }, { by: 'dashboard' })).rejects.toThrow('Only you can link MCP servers');
    await expect(service.call('suites.setSetup', { suiteId: suite.id, skip: ['mcp:notes'] }, { by: 'dashboard' })).rejects.toThrow('Only you can choose to run without something');
    await service.closeAll();
  }, 60_000);

  it('runs without a skipped item, and the subagent prompt says it isn\'t connected', async () => {
    const { service, call, until, runOf, suite, script, connect } = await open();
    await connect();
    const setup = await call<SuiteSetup>('suites.setSetup', { suiteId: suite.id, mcp: { notes: null }, skip: ['mcp:notes', 'tool:halfdesk-test-tool'] });
    expect(setup.skip).toEqual(['mcp:notes', 'tool:halfdesk-test-tool']);
    expect(setup.mcp).toMatchObject([
      { name: 'notes', linkedTo: null, bundled: false },
      { name: 'archive', bundled: true },
      { name: 'blog', bundled: false },
      { name: 'search', required: false, linkedTo: null },
    ]);
    await expect(call('suites.setSetup', { suiteId: suite.id, skip: ['mcp:nothing'] })).rejects.toThrow("This suite doesn't need mcp:nothing.");
    tools.clear();

    const run = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {} });
    expect((await until(() => runOf(run.id), (item) => item.status === 'completed' || item.status === 'failed', 'the end')).status).toBe('completed');
    const writer = script.sessions.find((session) => session.name === 'writer')!;
    expect(writer.text).toContain('## Setup\n\nNot connected (the user chose to run without it): notes, halfdesk-test-tool');
    expect(own(writer)?.map((server) => server.name)).toEqual(['archive']);
    await service.closeAll();
  }, 60_000);

  it('waits for a key that went missing before a gate (M11): no gate is offered until it is back, then the run goes on by itself', async () => {
    const { service, call, until, runOf, suite, script, values, connect } = await open();
    await connect();
    await call('suites.confirmSafety', { suiteId: suite.id });
    let release!: () => void;
    script.holds.set('writer', new Promise<void>((resolve) => (release = resolve)));
    // Even a run started with approval skipped gets no approval for the gate while it waits.
    const run = await call<RunInfo>('runs.start', { suiteId: suite.id, workflow: 'release', inputs: {}, skipApproval: true });
    await until(() => runOf(run.id), (item) => item.steps[0]?.status === 'running', 'the writer working');
    values.delete('TEST_LOGIN');
    release();
    const waiting = await until(() => runOf(run.id), (item) => item.status === 'waiting' && !!item.connect, 'the wait');
    expect(waiting.connect).toMatchObject({ needs: [{ id: 'key:NOTES_LOGIN', kind: 'key', name: 'NOTES_LOGIN' }], before: 'Publish a post' });
    expect(waiting.gates).toEqual([]);
    // What waits for you: the popup and the notification come from this item.
    const listed = await until(() => call<AttentionItem[]>('attention.list', {}), (list) => list.some((entry) => entry.id === `connect:${run.id}`), 'the connect item');
    const item = listed.find((entry) => entry.id === `connect:${run.id}`);
    expect(item).toMatchObject({ kind: 'connect', runId: run.id, connect: [{ id: 'key:NOTES_LOGIN' }] });
    expect(item?.title).toMatch(/^Needs .+ to continue · Run 1$/);

    // Saved again: no Try again, the gate approves itself (approval skipped) and the publisher runs.
    await call('keys.set', { name: 'TEST_LOGIN', value: 'login-secret-0123', label: null });
    const ended = await until(() => runOf(run.id), (entry) => entry.status !== 'running' && entry.status !== 'waiting', 'the end');
    expect(ended.status).toBe('completed');
    expect(ended.connect ?? null).toBeNull();
    expect(ended.gates).toMatchObject([{ stepId: 'agent:publisher', state: 'approved', decidedBy: 'preapproved' }]);
    expect(script.sessions.map((session) => session.name)).toEqual(['orchestrator', 'writer', 'publisher']);
    // The run's last event reaches what waits for you just after the record ends.
    await until(() => call<AttentionItem[]>('attention.list', {}), (list) => !list.some((entry) => entry.kind === 'connect'), 'the connect item gone');
    await service.closeAll();
  }, 60_000);
});
