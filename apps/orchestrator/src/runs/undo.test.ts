import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentAdapter, AgentSession, McpLaunch } from '@halfdesk/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ActionResult, AgentEvent, RecordFields, RunInfo, SuiteChange, SuiteDetail } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';

/** Undoing a run takes back what the run did, and leaves the rows and files the user changed while it ran. */

type Call = (name: string, args: object) => Promise<unknown>;
/** The agent's one turn: it works in the folder and calls its tools. A throw fails the turn. */
type Turn = (call: Call, folder: string) => Promise<void>;

function adapter(turn: () => Turn): AgentAdapter {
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
      let end: ((status: 'completed' | 'interrupted' | 'failed', error?: string) => void) | null = null;
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        prompt: () =>
          new Promise<void>((resolve) => {
            end = (status, error) => {
              end = null;
              emit({ type: 'turnEnd', status, error: error ?? null });
              resolve();
            };
            void (async () => {
              const launch = options.mcpServers?.find((server) => server.name === 'halfdesk') as Extract<McpLaunch, { type: 'http' }>;
              const client = new Client({ name: 'fake', version: '0' });
              await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
              try {
                await turn()((name, args) => client.callTool({ name, arguments: args as Record<string, unknown> }), options.cwd);
                emit({ type: 'text', delta: 'RESULT: ok - done' });
                end?.('completed');
              } catch (error) {
                end?.('failed', (error as Error).message);
              } finally {
                await client.close().catch(() => {});
              }
            })();
          }),
        answer: async () => {},
        setMode: async () => {},
        interrupt: async () => end?.('interrupted'),
        close: async () => end?.('interrupted'),
      };
    },
  };
}

const FILES: Record<string, string> = {
  'AGENTS.md': '# SOP\n\nWork.\n',
  'suite.yaml': `name: Studio
collections:
  posts:
    title: Posts
    key: slug
    fields:
      slug: { type: text, required: true }
      status: { type: choice, options: [draft, live], default: draft }
      note: { type: text }
actions:
  mark: { run: helpers/mark.mjs, quick: true }
  publish: { run: helpers/publish.mjs, gate: { kind: publish, label: Publish it } }
`,
  'helpers/mark.mjs': `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.HALFDESK_RECORDS_OUT, JSON.stringify({ collection: 'posts', op: 'upsert', fields: { slug: 'marked' } }) + '\\n');
`,
  'helpers/publish.mjs': `import { appendFileSync, writeFileSync } from 'node:fs';
writeFileSync('published.md', 'the run');
appendFileSync(process.env.HALFDESK_RECORDS_OUT, JSON.stringify({ collection: 'posts', op: 'upsert', fields: { slug: 'old', status: 'live' } }) + '\\n');
`,
  'notes.md': 'at first',
};

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-undo-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function open(turn: Turn = async () => {}) {
  const source = join(base, 'source');
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  let settings = defaultSettings();
  const store: SettingsStore = { get: () => settings, update: async (change) => (settings = change(settings)) };
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings: store,
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [adapter(() => turn)],
  });
  let id = 0;
  async function call<T>(method: string, params: object): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  const suite = await call<SuiteDetail>('suites.add', { path: source });
  await call('suites.update', { suiteId: suite.id, mode: 'auto' });
  const inSuite = { suiteId: suite.id };
  return {
    service,
    suite,
    call,
    upsert: (fields: RecordFields) => call('records.upsert', { ...inSuite, collection: 'posts', id: String(fields['slug']), fields }),
    rows: async () => Object.fromEntries((await call<{ rows: Array<{ id: string; fields: RecordFields }> }>('records.list', { ...inSuite, collection: 'posts' })).rows.map((row) => [row.id, row.fields])),
    /** A file saved from the suite's dashboard. */
    save: (path: string, text: string) => call('dashboards.call', { ...inSuite, method: 'files.write', params: { path, text } }),
    file: (path: string) => (existsSync(join(suite.folder, path)) ? readFileSync(join(suite.folder, path), 'utf8') : null),
    task: () => call<RunInfo>('runs.task', { ...inSuite, title: 'Work', prompt: 'Work.' }),
    undo: () => call<RunInfo>('runs.undo', inSuite),
    async until(runId: string, check: (run: RunInfo) => boolean): Promise<RunInfo> {
      for (let i = 0; i < 1000; i++) {
        const run = await call<RunInfo>('runs.get', { runId });
        if (check(run)) return run;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Run ${runId} never got there.`);
    },
  };
}

/** A promise with its resolver, to take turns with the agent. */
function signal() {
  let done!: () => void;
  const wait = new Promise<void>((resolve) => (done = resolve));
  return { wait, done };
}

describe('undoing a run', () => {
  it.each(['completed', 'stopped', 'failed'] as const)('that %s keeps the rows and files you changed while it ran, and says so', { timeout: 60_000 }, async (outcome) => {
    const [ready, go, wrote] = [signal(), signal(), signal()];
    const app = await open(async (tool, folder) => {
      for (const slug of ['made', 'plain']) await tool('records_upsert', { collection: 'posts', fields: { slug } });
      await tool('records_upsert', { collection: 'posts', id: 'old', fields: { status: 'live' } });
      await tool('action_mark', {});
      for (const path of ['report.md', 'shared.md']) writeFileSync(join(folder, path), 'the run');
      ready.done();
      await go.wait;
      // After your change to it: this one is the run's to take back.
      await tool('records_upsert', { collection: 'posts', id: 'mine', fields: { status: 'live' } });
      writeFileSync(join(folder, 'notes.md'), 'the run');
      wrote.done();
      if (outcome === 'failed') throw new Error('It broke.');
      if (outcome === 'stopped') await new Promise(() => {});
    });
    for (const slug of ['old', 'drop']) await app.upsert({ slug });
    const run = await app.task();
    await ready.wait;

    await app.upsert({ slug: 'mine', note: 'yours' });
    await app.upsert({ slug: 'made', note: 'yours' });
    await app.upsert({ slug: 'old', note: 'yours' });
    await app.call('records.delete', { suiteId: app.suite.id, collection: 'posts', id: 'drop' });
    await app.save('shared.md', 'yours');
    await app.save('notes.md', 'yours');
    await app.save('extra.md', 'yours');
    go.done();
    await wrote.wait;
    if (outcome === 'stopped') await app.call('runs.stop', { runId: run.id });
    const ended = await app.until(run.id, (item) => item.endedAt !== null);
    expect(ended).toMatchObject({ status: outcome, canUndo: true });
    expect(Object.keys(await app.rows()).sort()).toEqual(['made', 'marked', 'mine', 'old', 'plain']);
    // After it ended too, before a stopped or failed run's changes are committed.
    await app.upsert({ slug: 'later' });
    await app.save('later.md', 'yours');

    const undone = await app.undo();
    expect(undone).toMatchObject({ status: 'undone', error: 'What you changed yourself stays as you left it: 4 rows in Posts, extra.md, notes.md and shared.md.' });
    expect(await app.rows()).toEqual({
      later: { slug: 'later', status: 'draft' },
      made: { slug: 'made', status: 'draft', note: 'yours' },
      mine: { slug: 'mine', status: 'draft', note: 'yours' },
      old: { slug: 'old', status: 'draft', note: 'yours' },
    });
    expect(['report.md', 'shared.md', 'notes.md', 'extra.md', 'later.md'].map(app.file)).toEqual([null, 'yours', 'yours', 'yours', 'yours']);

    // Your saves are changes of their own, each with its undo.
    const [, during] = await app.call<SuiteChange[]>('suites.changes', { suiteId: app.suite.id });
    expect(during).toMatchObject({ kind: 'dashboardFiles', canUndo: true });
    await app.call('suites.undoChange', { suiteId: app.suite.id, changeId: during!.id });
    expect(['shared.md', 'notes.md', 'extra.md', 'later.md'].map(app.file)).toEqual([null, 'at first', null, 'yours']);
    await app.service.closeAll();
  });

  it('that waited at a gate while you worked keeps your work, and one that changed nothing itself has nothing to undo', { timeout: 60_000 }, async () => {
    const app = await open();
    await app.upsert({ slug: 'old' });
    const { run } = (await app.call<ActionResult>('actions.run', { suiteId: app.suite.id, name: 'publish', inputs: {} })) as Extract<ActionResult, { kind: 'run' }>;
    const waiting = await app.until(run.id, (item) => item.status === 'waiting');
    await app.upsert({ slug: 'mine' });
    await app.save('notes.md', 'yours');
    await app.call('runs.decide', { runId: run.id, stepId: waiting.gates[0]!.stepId, decision: 'approve' });
    await app.until(run.id, (item) => item.status === 'completed');
    expect((await app.rows())['old']).toMatchObject({ status: 'live' });

    expect(await app.undo()).toMatchObject({ status: 'undone', error: 'What you changed yourself stays as you left it: 1 row in Posts and notes.md.' });
    expect(await app.rows()).toEqual({ old: { slug: 'old', status: 'draft' }, mine: { slug: 'mine', status: 'draft' } });
    expect([app.file('published.md'), app.file('notes.md')]).toEqual([null, 'yours']);

    const idle = await app.task();
    await app.upsert({ slug: 'another' });
    expect(await app.until(idle.id, (item) => item.status === 'completed')).toMatchObject({ madeChanges: false, canUndo: false });
    await app.service.closeAll();
  });
});
