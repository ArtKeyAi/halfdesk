import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentSession, McpLaunch } from '@halfdesk/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ActionInfo, ActionResult, AgentEvent, RunInfo, SuiteDetail } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSuite } from '@halfdesk/suite';
import type { ServiceContext } from '../context';
import { rememberKeys, type Keychain } from '../keychain';
import { openCheckpoints } from '../suites/checkpoints';
import { saveSetup } from '../suites/setup';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';
import { ACTION_CHANGED, provideActionRunner, QUICK_TOOL_GATED } from './index';
import { actionToolName, actionTools } from './tools';

/** Actions through `actions.run`, on a small suite and the blog example, with no live agent. */

const BLOG = fileURLToPath(new URL('../../../../packages/suite/examples/blog', import.meta.url));

/** What the fake orchestrator's `action_note` calls answered. */
const replies: string[] = [];

/** Calls one bridge tool as an agent would. */
async function callTool(bridge: McpLaunch | undefined, name: string, args: Record<string, unknown>): Promise<string> {
  if (!bridge || bridge.type !== 'http') return 'no bridge';
  const client = new Client({ name: 'fake-orchestrator', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url), { requestInit: { headers: bridge.headers } }));
  try {
    const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> };
    return result.content[0]?.text ?? '';
  } finally {
    await client.close().catch(() => {});
  }
}

/** Actions need no agent. As an orchestrator, it calls `action_note` once, as a step of its run. */
const idleAdapter: AgentAdapter = {
  id: 'claude',
  name: 'Fake Claude',
  detect: async () => ({ installed: true, path: 'fake', version: '1', source: 'user' as const }),
  inspect: async () => ({ auth: { state: 'signedIn', method: null, plan: null }, providers: [], usage: null, models: [] }),
  defaultTiers: () => ({ strong: 'big', standard: 'mid', fast: 'small' }),
  installScript: () => null,
  signInScript: () => null,
  async start(_detection, options): Promise<AgentSession> {
    const listeners = new Set<(event: AgentEvent) => void>();
    return {
      agentId: 'claude',
      sessionId: null,
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async prompt(text) {
        if (text.startsWith('You are the orchestrator')) {
          replies.push(await callTool(options.mcpServers?.find((server) => server.name === 'halfdesk'), 'action_note', { slug: 'tea' }));
        }
        listeners.forEach((listener) => listener({ type: 'text', delta: 'RESULT: ok - done' }));
        listeners.forEach((listener) => listener({ type: 'turnEnd', status: 'completed', error: null }));
      },
      answer: async () => {},
      setMode: async () => {},
      interrupt: async () => {},
      close: async () => {},
    };
  },
};

const SUITE_YAML = `name: Actions
keys:
  OPEN_KEY: { title: Open, required: false }
  SECRET_TOKEN: { title: Token, required: false }
collections:
  notes:
    key: slug
    fields:
      slug: { type: text, required: true }
      stars: { type: number }
mcp:
  crm:
    required: false
    tools:
      find: { gate: { kind: send } }
actions:
  check:
    run: helpers/check.mjs
    args: ['{{inputs.slug}}']
    inputs:
      slug: { type: text, required: true }
    quick: true
  note:
    title: Write note
    run: helpers/note.mjs
    args: ['{{inputs.slug}}']
    inputs:
      slug: { type: text, required: true }
  long:
    run: helpers/long.mjs
    args: ['{{inputs.text}}']
    inputs:
      text: { type: longText, required: true }
  publish:
    run: helpers/publish.mjs
    gate: { kind: publish, label: Publish it }
    keys: [SECRET_TOKEN]
  lookup:
    mcp: { server: crm, tool: find, args: { q: '{{inputs.q}}' } }
    inputs:
      q: { type: text, required: true }
    quick: true
`;

const FILES: Record<string, string> = {
  'AGENTS.md': '# SOP\n\nNothing to do.\n',
  'agents/helper.md': '---\nname: helper\ndescription: Helps.\n---\nHelp.\n',
  'suite.yaml': SUITE_YAML,
  // Reports which keys it got, writes its output file and one record change.
  'helpers/check.mjs': [
    "import { appendFileSync, writeFileSync } from 'node:fs';",
    "const keys = { open: !!process.env.OPEN_KEY, token: !!process.env.SECRET_TOKEN };",
    "writeFileSync(process.env.HALFDESK_OUTPUT, JSON.stringify({ slug: process.argv[2], keys }));",
    "appendFileSync(process.env.HALFDESK_RECORDS_OUT, JSON.stringify({ collection: 'notes', op: 'upsert', id: process.argv[2], fields: { slug: process.argv[2], stars: 3 } }) + '\\n');",
    "console.log('RESULT: ok - checked ' + process.argv[2]);",
  ].join('\n'),
  'helpers/note.mjs': [
    "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';",
    "mkdirSync('notes', { recursive: true });",
    "writeFileSync('notes/' + process.argv[2] + '.md', 'a note\\n');",
    "appendFileSync(process.env.HALFDESK_RECORDS_OUT, JSON.stringify({ collection: 'notes', op: 'upsert', id: process.argv[2], fields: { slug: process.argv[2], stars: 5 } }) + '\\n');",
    "console.log('RESULT: ok - noted');",
  ].join('\n'),
  'helpers/long.mjs': "import { createHash } from 'node:crypto';\nconsole.log('RESULT: ok - ' + createHash('sha256').update(process.argv[2]).digest('hex'));\n",
  'helpers/publish.mjs': "console.log('RESULT: ok - token ' + (process.env.SECRET_TOKEN ? 'yes' : 'no'));\n",
};

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-actions-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

async function open(source?: string) {
  /** The collections `records.changed` named, in order. */
  const recordEvents: string[] = [];
  const stored: Record<string, string> = { STORED_OPEN: 'open-value-123', STORED_TOKEN: 'token-value-456' };
  const keychain: Keychain = { get: async (name) => stored[name] ?? null, set: async (name, value) => void (stored[name] = value), delete: async () => {} };
  const settings = memorySettings();
  const service = createService({
    onShutdown: () => {},
    emit: (event) => {
      if (event.name === 'records.changed') recordEvents.push(event.payload.collection);
    },
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings,
    keychain,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [idleAdapter],
  });
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  let folder = source;
  if (!folder) {
    folder = join(base, 'suite');
    for (const [path, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
  }
  const suite = await call<SuiteDetail>('suites.add', { path: folder });
  saveSetup(join(base, 'data'), suite.id, { version: 1, values: {}, keys: { OPEN_KEY: 'STORED_OPEN', SECRET_TOKEN: 'STORED_TOKEN' } });
  await call('suites.update', { suiteId: suite.id, mode: 'manual' });
  const run = (name: string, inputs: Record<string, unknown> = {}, origin?: string) => call<ActionResult>('actions.run', { suiteId: suite.id, name, inputs, ...(origin ? { origin } : {}) });
  const get = (runId: string) => call<RunInfo>('runs.get', { runId });
  // What an agent session's bridge tools get, over the same service.
  const ctx = { dataDir: join(base, 'data'), keychain: rememberKeys(keychain), settings, call: service.call, on: () => () => {} } as unknown as ServiceContext;
  provideActionRunner(ctx, {
    start: () => Promise.reject(new Error('Not in this test.')),
    async applyEdits(suiteId, changes, caller) {
      for (const { collection, id, fields } of changes) await service.call('records.upsert', { suiteId, collection, id, fields: fields ?? {} }, caller);
      return { applied: changes.length, skipped: [] };
    },
  });
  return { service, call, suite, run, get, ctx, recordEvents };
}

/** Reads until `done` holds, for about 10 s. */
async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let value = await read();
  for (let i = 0; i < 500 && !done(value); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    value = await read();
  }
  return value;
}

describe('actions', () => {
  it('gives a script an input far past the command line whole, several at once, and refuses one past the limit before it starts', async () => {
    const { service, call, suite, run, get } = await open();
    const texts = ['a', 'ب', '🎉'].map((mark) => `"${mark}" line\n`.repeat(20_000) + 'end');
    const ids = await Promise.all(texts.map(async (text) => ((await run('long', { text })) as Extract<ActionResult, { kind: 'run' }>).run.id));
    for (const [i, text] of texts.entries()) {
      const done = await waitFor(() => get(ids[i]!), (value) => value.endedAt !== null);
      expect(done).toMatchObject({ status: 'completed', error: null });
      expect(done.steps.at(-1)?.summary).toBe(createHash('sha256').update(text).digest('hex'));
      // Sent at every change, so it's cut there; the run keeps it whole.
      expect((done.inputs['text'] as string).length).toBe(32_001);
      expect(JSON.parse(readFileSync(join(base, 'data', 'runs', suite.id, ids[i]!, 'run.json'), 'utf8')).inputs.text).toBe(text);
    }
    await expect(run('long', { text: 'x'.repeat(5_000_001) })).rejects.toThrow('The inputs are too long: an action takes at most 5 MB of text.');
    expect(await call<RunInfo[]>('runs.list', { suiteId: suite.id })).toHaveLength(3);
    await service.closeAll();
  });

  it('runs a quick action inline: no run, no checkpoint, its record change in the edits log, and no reserved key', async () => {
    const { service, call, suite, run } = await open();
    const checkpoints = openCheckpoints({ dataDir: join(base, 'data'), suiteId: suite.id, folder: suite.folder });
    const before = await checkpoints.head();
    const result = await run('check', { slug: 'tea' });
    expect(result).toEqual({ kind: 'quick', ok: true, summary: 'checked tea', output: { slug: 'tea', keys: { open: true, token: false } }, records: 1, error: null });
    expect(await call<RunInfo[]>('runs.list', { suiteId: suite.id })).toEqual([]);
    expect(await checkpoints.head()).toBe(before);
    expect(await call('records.get', { suiteId: suite.id, collection: 'notes', id: 'tea' })).toMatchObject({ fields: { slug: 'tea', stars: 3 } });
    await expect(run('check', {})).rejects.toThrow('slug is required.');
    expect((await call<ActionInfo[]>('actions.list', { suiteId: suite.id })).map((action) => [action.name, action.quick, action.gate?.kind ?? null])).toEqual([
      ['check', true, null],
      ['note', false, null],
      ['long', false, null],
      ['publish', false, 'publish'],
      ['lookup', true, null],
    ]);
    await service.closeAll();
  }, 60_000);

  it("saves a script's many rows in one go, keeps each row's history and the run's undo, and names a field the suite doesn't declare", async () => {
    const source = join(base, 'bulk');
    const files: Record<string, string> = {
      'AGENTS.md': '# SOP\n\nNothing to do.\n',
      'suite.yaml': [
        'name: Bulk',
        'collections:',
        '  notes:',
        '    key: slug',
        '    fields: { slug: { type: text, required: true }, stars: { type: number } }',
        'actions:',
        '  fill: { run: helpers/fill.mjs }',
        '  fill-now: { run: helpers/fill.mjs, quick: true }',
        '',
      ].join('\n'),
      'helpers/fill.mjs': [
        "import { writeFileSync } from 'node:fs';",
        "const line = (slug, fields) => JSON.stringify({ collection: 'notes', op: 'upsert', fields: { slug, ...fields } });",
        "const lines = Array.from({ length: 300 }, (_, i) => line('n' + i, { stars: i, colour: 'red' }));",
        "writeFileSync(process.env.HALFDESK_RECORDS_OUT, [...lines, line('n0', { stars: 5 }), line('bad', { stars: 'many' })].join('\\n'));",
        "console.log('RESULT: ok - filled');",
      ].join('\n'),
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(source, path)), { recursive: true });
      writeFileSync(join(source, path), text);
    }
    const { service, call, suite, run, get, recordEvents } = await open(source);
    const notes = { suiteId: suite.id, collection: 'notes' };
    const said = `filled (Left out, because suite.yaml doesn't declare it: the field "colour" of notes (300 rows). 1 record change skipped: line 302: stars must be a number.)`;

    const started = await run('fill');
    if (started.kind !== 'run') throw new Error('Expected a tracked run.');
    const done = await waitFor(() => get(started.run.id), (info) => info.canUndo);
    expect(done.steps[0]?.summary).toBe(said);
    expect(await call('records.list', notes)).toMatchObject({ total: 300 });
    expect(recordEvents).toEqual(['notes']);
    // The row changed twice in the batch has both changes.
    const history = await call<Array<{ op: string; by: { runId: string } }>>('records.history', { ...notes, id: 'n0' });
    expect(history.map(({ op, by }) => [op, by.runId])).toEqual([['create', started.run.id], ['update', started.run.id]]);
    await call('runs.undo', { suiteId: suite.id });
    expect(await call('records.list', notes)).toMatchObject({ total: 0 });

    recordEvents.length = 0;
    expect(await run('fill-now')).toMatchObject({ kind: 'quick', ok: true, records: 301, summary: said });
    expect(await call('records.list', notes)).toMatchObject({ total: 300 });
    expect(recordEvents).toEqual(['notes']);
    // A single write still says no, so whoever makes it can fix it.
    await expect(call('records.upsert', { ...notes, fields: { slug: 'x', colour: 'red' } })).rejects.toThrow('Unknown field "colour".');
    await service.closeAll();
  }, 60_000);

  it('refuses a quick MCP action whose tool is gated', async () => {
    const { service, run } = await open();
    await expect(run('lookup', { q: 'acme' })).rejects.toThrow(QUICK_TOOL_GATED);
    await service.closeAll();
  }, 60_000);

  it('never asks for your own click in Manual, and the run it makes undoes its files and records', async () => {
    const { service, call, suite, run, get } = await open();
    const result = await run('note', { slug: 'tea' });
    if (result.kind !== 'run') throw new Error('Expected a tracked run.');
    expect(result.run).toMatchObject({ kind: 'action', startedBy: 'host' });
    const seen: RunInfo[] = [];
    const done = await waitFor(
      () => get(result.run.id).then((info) => (seen.push(info), info)),
      (info) => info.status !== 'running',
    );
    expect(done).toMatchObject({ status: 'completed' });
    expect(done.steps[0]?.summary).toBe('noted');
    expect(seen.every((info) => info.requests.length === 0)).toBe(true);
    expect(existsSync(join(suite.folder, 'notes', 'tea.md'))).toBe(true);
    expect(await call('records.get', { suiteId: suite.id, collection: 'notes', id: 'tea' })).toMatchObject({ fields: { stars: 5 } });

    await call('runs.undo', { suiteId: suite.id });
    expect(existsSync(join(suite.folder, 'notes', 'tea.md'))).toBe(false);
    await expect(call('records.get', { suiteId: suite.id, collection: 'notes', id: 'tea' })).rejects.toThrow('There is no row');
    await service.closeAll();
  }, 60_000);

  it("asks in Manual when an agent starts a tracked action", async () => {
    const { service, call, run, get } = await open();
    const result = await run('note', { slug: 'tea' }, 'agent');
    if (result.kind !== 'run') throw new Error('Expected a tracked run.');
    const asking = await waitFor(() => get(result.run.id), (info) => info.requests.length > 0 || info.status !== 'running');
    expect(asking.requests).toMatchObject([{ type: 'permission', toolName: 'action', title: 'Run Write note' }]);
    expect(asking.steps).toMatchObject([{ id: 'action', status: 'waiting', waitingFor: 'your answer' }]);
    await call('runs.answer', { runId: result.run.id, requestId: asking.requests[0]!.requestId, answer: { type: 'permission', decision: 'allow' } });
    expect(await waitFor(() => get(result.run.id), (info) => info.status !== 'running')).toMatchObject({ status: 'completed' });
    await service.closeAll();
  }, 60_000);

  it('waits at a gated action, and gives its reserved key only to it, after the approval', async () => {
    const { service, call, run, get } = await open();
    const result = await run('publish');
    if (result.kind !== 'run') throw new Error('Expected a tracked run.');
    const waiting = await waitFor(() => get(result.run.id), (info) => info.status === 'waiting');
    expect(waiting.gates).toMatchObject([{ stepId: 'action:publish#1', state: 'pending', spec: { kind: 'publish' } }]);
    // Its step waits at the gate too, as a step at its gate does, instead of reading as working. (Read again: a read
    // that saw the run start waiting may hold its steps from just before.)
    expect((await get(result.run.id)).steps).toMatchObject([{ id: 'action', status: 'waiting', waitingFor: 'approval: Publish it' }]);
    await call('runs.decide', { runId: result.run.id, stepId: 'action:publish#1', decision: 'approve' });
    const approved = await get(result.run.id);
    expect(approved.status).not.toBe('waiting');
    expect(approved.steps).toMatchObject([{ id: 'action', status: expect.stringMatching(/^(running|done)$/), waitingFor: null }]);
    const done = await waitFor(() => get(result.run.id), (info) => info.status !== 'running' && info.status !== 'waiting');
    expect(done).toMatchObject({ status: 'completed' });
    expect(done.steps[0]?.summary).toBe('token yes');
    await service.closeAll();
  }, 60_000);

  it('gives a dashboard-started gated action its reserved key under "Approve all future runs" (Windows QA H1)', async () => {
    const { service, call, suite, get } = await open();
    await call('suites.update', { suiteId: suite.id, autoApprove: true });
    const result = await call<ActionResult>('dashboards.call', { suiteId: suite.id, method: 'actions.run', params: { name: 'publish', inputs: {} } });
    if (result.kind !== 'run') throw new Error('Expected a tracked run.');
    const done = await waitFor(() => get(result.run.id), (info) => info.status !== 'running' && info.status !== 'waiting');
    expect(done).toMatchObject({ status: 'completed', startedBy: 'dashboard', gates: [{ stepId: 'action:publish#1', state: 'approved', decidedBy: 'auto' }] });
    expect(done.steps[0]?.summary).toBe('token yes');
    await service.closeAll();
  }, 60_000);

  it('runs an action changed since review only under Approve all, as a run that logs its fingerprints (Windows QA M2)', async () => {
    const { service, call, suite, run, get } = await open();
    const ended = (info: RunInfo) => info.status !== 'running' && info.status !== 'waiting';
    await call('suites.safety', { suiteId: suite.id });
    appendFileSync(join(suite.folder, 'helpers', 'publish.mjs'), '// changed\n');
    appendFileSync(join(suite.folder, 'helpers', 'check.mjs'), '\n// changed\n');
    await expect(run('publish')).rejects.toThrow(ACTION_CHANGED);
    await expect(run('check', { slug: 'tea' })).rejects.toThrow(ACTION_CHANGED);

    await call('suites.update', { suiteId: suite.id, autoApprove: true });
    const published = await run('publish');
    if (published.kind !== 'run') throw new Error('Expected a tracked run.');
    const done = await waitFor(() => get(published.run.id), ended);
    expect(done).toMatchObject({ status: 'completed', gates: [{ state: 'approved', decidedBy: 'auto' }] });
    expect(done.steps[0]?.summary).toBe('token yes');
    expect(done.actions).toContainEqual(expect.objectContaining({ target: 'changed:action:publish', label: expect.stringMatching(/the action publish · \w+ → \w+, approved by Approve all$/) }));
    // A changed quick action runs as a run too, so its fingerprints are logged there.
    const checked = await run('check', { slug: 'tea' });
    if (checked.kind !== 'run') throw new Error('Expected a tracked run.');
    const quick = await waitFor(() => get(checked.run.id), ended);
    expect(quick.status).toBe('completed');
    expect(quick.actions).toContainEqual(expect.objectContaining({ target: 'changed:action:check' }));
    await service.closeAll();
  }, 60_000);

  it('gives an agent each action as a tool with its schema, which answers with the result', async () => {
    const { service, suite, ctx } = await open();
    const loaded = await loadSuite(suite.folder);
    if (!loaded.ok) throw new Error('The suite should load.');
    const tools = actionTools(loaded.suite, ctx);
    expect(tools.map((tool) => tool.name)).toEqual(['action_check', 'action_note', 'action_long', 'action_publish', 'action_lookup']);
    expect(actionToolName('check-post')).toBe('action_check_post');
    expect(tools[0]!.inputSchema).toMatchObject({ type: 'object', required: ['slug'] });
    expect(tools[0]!.description).toContain('Quick');
    expect(await tools[0]!.run({ slug: 'tea' }, new AbortController().signal)).toMatchObject({ ok: true, summary: 'checked tea', output: { slug: 'tea' } });
    await service.closeAll();
  }, 60_000);
});

describe('an agent in a run', () => {
  it('runs a tracked action as a step of its run: the card shows there, its changes go with that run, and no other run starts', async () => {
    replies.length = 0;
    const { service, call, suite, get } = await open();
    const parent = await call<RunInfo>('runs.task', { suiteId: suite.id, title: 'Note it', prompt: 'Write the note.', agents: ['helper'] });
    const ended = (info: RunInfo) => info.status !== 'running' && info.status !== 'waiting';
    const asking = await waitFor(() => get(parent.id), (info) => info.requests.length > 0 || ended(info));
    expect(asking.requests).toMatchObject([{ type: 'permission', toolName: 'action', title: 'Run Write note' }]);
    await call('runs.answer', { runId: parent.id, requestId: asking.requests[0]!.requestId, answer: { type: 'permission', decision: 'allow' } });
    expect(await waitFor(() => get(parent.id), ended)).toMatchObject({ status: 'completed' });
    expect(JSON.parse(replies[0]!)).toMatchObject({ ok: true, summary: 'noted' });
    expect((await call<RunInfo[]>('runs.list', { suiteId: suite.id })).map((run) => run.id)).toEqual([parent.id]);
    expect(existsSync(join(suite.folder, 'notes', 'tea.md'))).toBe(true);
    await call('runs.undo', { suiteId: suite.id });
    expect(existsSync(join(suite.folder, 'notes', 'tea.md'))).toBe(false);
    await service.closeAll();
  }, 60_000);
});

describe('the blog example', () => {
  it('checks a post as a quick action, and holds publish at its gate', async () => {
    const source = join(base, 'blog');
    cpSync(BLOG, source, { recursive: true });
    mkdirSync(join(source, 'posts', 'green-tea'), { recursive: true });
    writeFileSync(join(source, 'posts', 'green-tea', 'post.md'), 'Green tea is good.\n');
    const { service, call, suite, run, get } = await open(source);
    const checked = await run('check-post', { slug: 'green-tea' });
    expect(checked).toMatchObject({ kind: 'quick', output: { checks: expect.any(Array) } });
    expect(await call<RunInfo[]>('runs.list', { suiteId: suite.id })).toEqual([]);

    const published = await run('publish', { slug: 'green-tea' });
    if (published.kind !== 'run') throw new Error('Expected a tracked run.');
    const waiting = await waitFor(() => get(published.run.id), (info) => info.status === 'waiting');
    expect(waiting.gates).toMatchObject([{ stepId: 'action:publish#1', state: 'pending', spec: { kind: 'publish' } }]);
    await call('runs.stop', { runId: published.run.id });
    await service.closeAll();
  }, 60_000);
});

describe('schedule proposals', () => {
  it("lets a dashboard propose an action's schedule as well as a workflow's (QA: action proposals were refused)", async () => {
    const { service, call, suite } = await open();
    const propose = (params: unknown) => call<{ on: boolean; proposal: string | null }>('dashboards.call', { suiteId: suite.id, method: 'schedules.propose', params });
    expect(await propose({ title: 'Publish every day', cron: '0 7 * * *', target: { kind: 'action', name: 'publish', inputs: {}, record: null } })).toMatchObject({ on: false, proposal: 'pending' });
    expect(await propose({ cron: '0 6 * * 1', target: { kind: 'action', name: 'note', inputs: { slug: 'x' }, record: null } })).toMatchObject({ proposal: 'pending' });
    await expect(propose({ cron: '0 6 * * 1', target: { kind: 'action', name: 'nope', inputs: {}, record: null } })).rejects.toThrow('no action');
    await service.closeAll();
  }, 60_000);
});

describe('a key an action needs', () => {
  const NEEDS: Record<string, string> = {
    'AGENTS.md': '# SOP\n\nNothing to do.\n',
    'agents/helper.md': '---\nname: helper\ndescription: Helps.\n---\nHelp.\n',
    'suite.yaml': [
      'name: Ratings',
      'keys:',
      "  RATING_KEY: { title: Ratings API key, description: 'Free. Unlocks ratings. Get one at https://ratings.dev/keys.', required: false }",
      'actions:',
      '  rate:',
      '    title: Check rating',
      '    run: helpers/rate.mjs',
      '    needs: [RATING_KEY]',
      '  rate-alone:',
      '    title: Check rating alone',
      '    run: helpers/rate-alone.mjs',
      '',
    ].join('\n'),
    // Leaves a mark when it runs at all.
    'helpers/rate.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran.txt', 'yes');\nconsole.log('RESULT: ok - rated');\n",
    // Checks the key by itself, as older suites do.
    'helpers/rate-alone.mjs': "if (!process.env.RATING_KEY) { console.error('Connect your free Ratings API key first (Connect, \"Ratings API key\").'); process.exit(1); }\n",
  };

  it('waits for a key it declares under needs (M11), runs once it is connected, and names a key a script asks for itself', async () => {
    const folder = join(base, 'ratings');
    for (const [path, text] of Object.entries(NEEDS)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
    const { service, call, suite, run, get } = await open(folder);
    expect((await call<ActionInfo[]>('actions.list', { suiteId: suite.id })).find((action) => action.name === 'rate')?.needs).toEqual(['RATING_KEY']);

    // A script that checks by itself: its own words, without "Exited with code", and the key they name.
    const alone = await run('rate-alone');
    if (alone.kind !== 'run') throw new Error('Expected a tracked run.');
    const done = await waitFor(() => get(alone.run.id), (info) => info.status !== 'running');
    expect(done.error).toBe('Connect your free Ratings API key first (Connect, "Ratings API key").');
    expect(done.needsKey).toMatchObject({ name: 'RATING_KEY', actions: [{ name: 'rate', title: 'Check rating' }, { name: 'rate-alone', title: 'Check rating alone' }] });

    // Declared under needs: the run waits for it instead of failing, and the script doesn't run yet.
    const result = await run('rate');
    if (result.kind !== 'run') throw new Error('Expected a tracked run.');
    const waiting = await waitFor(() => get(result.run.id), (info) => info.status === 'waiting');
    expect(waiting.connect).toMatchObject({
      needs: [{ id: 'key:RATING_KEY', kind: 'key', name: 'RATING_KEY', title: 'Ratings API key', why: 'Free. Unlocks ratings. Get one at https://ratings.dev/keys.' }],
      before: 'Check rating',
    });
    expect(existsSync(join(suite.folder, 'ran.txt'))).toBe(false);

    // Saved and linked anywhere: it goes on by itself, with no Try again.
    await call('keys.set', { name: 'RATING_KEY', value: 'rating-value-789', label: null });
    await call('suites.setSetup', { suiteId: suite.id, keys: { RATING_KEY: 'RATING_KEY' } });
    const finished = await waitFor(() => get(result.run.id), (info) => info.status !== 'running' && info.status !== 'waiting');
    expect(finished.status).toBe('completed');
    expect(finished.connect ?? null).toBeNull();
    expect(existsSync(join(suite.folder, 'ran.txt'))).toBe(true);
    await service.closeAll();
  }, 60_000);
});

describe('the connection helper (M11)', () => {
  const HELPER: Record<string, string> = {
    'AGENTS.md': '# SOP\n\nNothing to do.\n',
    'agents/helper.md': '---\nname: helper\ndescription: Helps.\n---\nHelp.\n',
    'suite.yaml': ['name: Acme', 'services:', '  acme: { key: ACME_API_KEY }', 'actions:', '  fetch:', '    title: Fetch from Acme', '    run: helpers/fetch.mjs', ''].join('\n'),
    // Asks once without waiting (409), then waits for the person; prints whether the key came, never the key itself.
    'helpers/fetch.mjs': [
      'const url = process.env.HALFDESK_SERVICES_URL;',
      'const headers = { authorization: `Bearer ${process.env.HALFDESK_SERVICES_TOKEN}` };',
      'const first = await fetch(`${url}/acme?wait=0`, { headers });',
      'const body = await (await fetch(`${url}/acme`, { headers })).json();',
      "console.log(`RESULT: ok - ${first.status} ${body.via} ${body.keys?.ACME_API_KEY === 'acme-secret-1'}`);",
      '',
    ].join('\n'),
  };
  const CATALOG = {
    version: 1,
    updated: '2099-01-01',
    services: [
      {
        id: 'acme',
        title: 'Acme',
        about: 'A test service',
        domain: 'acme.test',
        free: true,
        mcp: null,
        key: { fields: [{ env: 'ACME_API_KEY', title: 'API key', secret: true }], link: 'https://acme.test/keys', steps: ['Open the page', 'Copy the key'], check: null, docs: 'https://acme.test/docs' },
      },
    ],
  };

  it('hands a script the key once the person connects it; meanwhile the run waits for the service, and wait=0 answers 409', async () => {
    const folder = join(base, 'acme');
    for (const [path, text] of Object.entries(HELPER)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
    mkdirSync(join(base, 'data'), { recursive: true });
    writeFileSync(join(base, 'data', 'catalog.json'), JSON.stringify(CATALOG));
    const { service, call, suite, run, get } = await open(folder);

    // The connect card's view: the catalog's title, key page and steps, not connected yet.
    const listed = await call<Array<Record<string, unknown>>>('services.list', { suiteId: suite.id });
    expect(listed).toMatchObject([{ id: 'acme', title: 'Acme', via: null, signIn: null, key: { link: 'https://acme.test/keys', steps: ['Open the page', 'Copy the key'], checks: false } }]);

    const result = await run('fetch');
    if (result.kind !== 'run') throw new Error('Expected a tracked run.');
    const waiting = await waitFor(() => get(result.run.id), (info) => info.status === 'waiting');
    expect(waiting.connect).toMatchObject({ needs: [{ id: 'service:acme', kind: 'service', title: 'Acme' }], before: 'Fetch from Acme' });

    // Only the app's card sends key values.
    await expect(service.call('services.saveKeys', { suiteId: suite.id, service: 'acme', values: { ACME_API_KEY: 'x' } }, { by: 'chat' })).rejects.toThrow(/secure field/);
    await call('services.saveKeys', { suiteId: suite.id, service: 'acme', values: { ACME_API_KEY: 'acme-secret-1' } });
    const done = await waitFor(() => get(result.run.id), (info) => info.status !== 'running' && info.status !== 'waiting');
    expect(done.status).toBe('completed');
    expect(done.steps[0]?.summary).toBe('409 key true');
    await service.closeAll();
  }, 60_000);
});
