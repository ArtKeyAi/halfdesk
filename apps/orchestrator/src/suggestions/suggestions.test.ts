import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentSession, McpLaunch } from '@halfdesk/agents';
import { findTypeChecker } from '@halfdesk/host';
import { shapeOf } from '@halfdesk/suite';
import type { ActionResult, ActivityItem, AgentEvent, ChatInfo, DashboardInfo, EditJob, EditResult, EventOf, FileDiff, OrchestratorEvents, RunInfo, SuiteChange, SuiteDetail, Suggestion } from '@halfdesk/types';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CallOrigin } from '../context';
import { suggestionTools } from '../chat/suggestion-tools';
import { CONFIRM_REPLY } from '../chat/tools';
import { editPolicy } from '../dashboards/edits/session';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';
import { ONLY_YOU_SUGGESTION, suggestionTiming } from '.';
import { checkDraft } from './draft';
import { readState, saveShape, suggestionDir } from './store';

/**
 * Suggested dashboard updates through the whole orchestrator (M6b task 5), with a fake agent on the real bridge. The
 * type check is turned off (its shipped declarations may predate the kit's `Suggested`), so the build alone decides.
 */

const SAMPLE = fileURLToPath(new URL('../../../../packages/suite/examples/sample', import.meta.url));

const APP = `import { Home } from './Home';
import { Notes } from './Notes';

export default function App() {
  return (
    <main>
      <header>
        <Home />
      </header>
      <section>
        <Notes />
      </section>
      <footer>Made with Halfdesk</footer>
    </main>
  );
}
`;
const DASHBOARD = {
  'dashboard/App.tsx': APP,
  'dashboard/Home.tsx': 'export function Home() {\n  return <h1>Notes</h1>;\n}\n',
  'dashboard/Notes.tsx': 'export function Notes() {\n  return <p>The latest notes.</p>;\n}\n',
};

type Agent = { cwd: string; text: string; tool: (name: string, args: object) => Promise<string>; closed: Promise<void> };
type Behaviour = (agent: Agent) => Promise<void>;

const fake: { suggest: Behaviour; revise: Behaviour; edit: Behaviour; sessions: Array<{ text: string; closed: boolean }> } = {
  suggest: async () => {},
  revise: async () => {},
  edit: async () => {},
  sessions: [],
};

async function bridgeClient(launch: McpLaunch) {
  if (launch.type !== 'http') throw new Error('Expected the http bridge.');
  const client = new Client({ name: 'fake-suggester', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
  return {
    tool: async (name: string, args: object) => {
      const result = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: Array<{ text: string }> };
      return result.content[0]?.text ?? '';
    },
    close: () => client.close(),
  };
}

/** Claude-like: each session's first prompt runs the behaviour its prompt calls for; later prompts end at once. */
const adapter: AgentAdapter = {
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
    let close!: () => void;
    const closed = new Promise<void>((resolve) => (close = resolve));
    const record = { text: '', closed: false };
    let prompts = 0;
    return {
      agentId: 'claude',
      sessionId: null,
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async prompt(text) {
        if (++prompts > 1) return emit({ type: 'turnEnd', status: 'completed', error: null });
        record.text = text;
        fake.sessions.push(record);
        const behaviour = text.includes('You may suggest') ? fake.suggest : text.includes('You are revising') ? fake.revise : fake.edit;
        const client = await bridgeClient(options.mcpServers![0]!);
        try {
          await behaviour({ cwd: options.cwd, text, tool: client.tool, closed });
        } finally {
          await client.close().catch(() => {});
        }
        emit({ type: 'text', delta: 'DONE' });
        emit({ type: 'turnEnd', status: 'completed', error: null });
      },
      answer: async () => {},
      setMode: async () => {},
      interrupt: async () => {},
      close: async () => {
        if (record.closed) return;
        record.closed = true;
        close();
        emit({ type: 'exit', code: 0 });
      },
    };
  },
};

const write = (dir: string, path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const edit = (dir: string, path: string, change: (text: string) => string) => writeFileSync(join(dir, path), change(readFileSync(join(dir, path), 'utf8')));

/** The suggestion for a new keywords collection: a page, placed under the header, marked. */
const keywordsPage: Behaviour = async ({ cwd, tool }) => {
  write(cwd, 'suite/dashboard/Keywords.tsx', 'export function Keywords() {\n  return <section>Keywords</section>;\n}\n');
  edit(cwd, 'suite/dashboard/App.tsx', (text) =>
    text
      .replace("import { Notes } from './Notes';\n", "import { Notes } from './Notes';\nimport { Keywords } from './Keywords';\nimport { Suggested } from '@halfdesk/dashboard';\n")
      .replace('        <Home />\n', '        <Home />\n        <Suggested note="Keywords">\n          <Keywords />\n        </Suggested>\n'),
  );
  await tool('dashboard_check', {});
  await tool('suggestion_submit', { title: 'Keywords page', why: 'Shows the new keywords collection where you work.', saves: 'data' });
};
/** The suggestion for a new rankings collection: a footer line. */
const rankingsFooter: Behaviour = async ({ cwd, tool }) => {
  edit(cwd, 'suite/dashboard/App.tsx', (text) => text.replace('<footer>Made with Halfdesk</footer>', '<footer>Rankings are tracked</footer>'));
  await tool('suggestion_submit', { title: 'Rankings note', why: 'Says the rankings are tracked.', saves: 'clicks' });
};
const byCollection: Behaviour = (agent) => (agent.text.includes('(rankings)') ? rankingsFooter(agent) : keywordsPage(agent));
const nothing: Behaviour = async ({ tool }) => void (await tool('suggestion_none', { reason: "The dashboard's data page already lists every collection." }));
const hang: Behaviour = ({ closed }) => closed;

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

const timing = { ...suggestionTiming };
// Found before the type check is turned off for the rest of the file.
const typeChecker = findTypeChecker();
let base: string;
beforeAll(() => {
  Object.assign(suggestionTiming, { gatherMs: 50, startMs: 3_600_000 });
  process.env['HALFDESK_CHECK_TYPES'] = join(tmpdir(), 'halfdesk-no-type-check');
});
afterAll(() => {
  Object.assign(suggestionTiming, timing);
  delete process.env['HALFDESK_CHECK_TYPES'];
});

let service: ReturnType<typeof createService> | null = null;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-suggest-'));
  Object.assign(fake, { suggest: byCollection, revise: async () => {}, edit: async () => {}, sessions: [] });
});
afterEach(async () => {
  await service?.closeAll();
  service = null;
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function open() {
  const events: EventOf<OrchestratorEvents>[] = [];
  const dataDir = join(base, 'data');
  service = createService({
    onShutdown: () => {},
    emit: (event) => void events.push(event),
    dataDir,
    suitesDir: join(base, 'suites'),
    settings: memorySettings(),
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [adapter],
  });
  const running = service;
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await running.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  const as = <T,>(method: string, params: unknown, origin: CallOrigin) => (running.call as (m: string, p: unknown, o: CallOrigin) => Promise<T>)(method, params, origin);

  const source = join(base, 'source');
  cpSync(SAMPLE, source, { recursive: true });
  for (const [path, text] of Object.entries(DASHBOARD)) write(source, path, text);
  const suite = await call<SuiteDetail>('suites.add', { path: source });
  // The dashboard was made for the suite as it is now.
  saveShape(dataDir, suite.id, shapeOf(suite), Date.now());
  const list = () => call<Suggestion[]>('suggestions.list', { suiteId: suite.id });
  const addCollection = async (name: string) => {
    const manifest = readFileSync(join(suite.folder, 'suite.yaml'), 'utf8');
    const text = `${manifest.trimEnd()}\n${manifest.includes('collections:') ? '' : 'collections:\n'}  ${name}:\n    title: ${name[0]!.toUpperCase()}${name.slice(1)}\n    fields:\n      name: { type: text, title: Name }\n`;
    const result = await call<EditResult>('suites.edit', { suiteId: suite.id, ops: [{ op: 'file.write', path: 'suite.yaml', text }] });
    expect(result.status).toBe('applied');
  };
  const editorSave = (path: string, text: string) => call<EditResult>('suites.edit', { suiteId: suite.id, ops: [{ op: 'file.write', path, text }] });
  return { call, as, events, dataDir, suite, list, addCollection, editorSave };
}

async function until<T>(check: () => Promise<T | null | undefined | false> | T | null | undefined | false, what: string, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hashes(dir: string, root = dir, into: Record<string, string> = {}): Record<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) hashes(path, root, into);
    else into[relative(root, path).replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return into;
}

const pendingOne = (list: () => Promise<Suggestion[]>, count = 1) => until(async () => {
  const pending = (await list()).filter((item) => item.state === 'pending');
  return pending.length >= count && pending;
}, `${count} pending suggestion(s)`);

describe('suggested dashboard updates', () => {
  it('turns a signal into one pending suggestion with its draft built in its own folder, out of sight of edit jobs', async () => {
    const { call, dataDir, suite, list, addCollection, editorSave } = await open();
    const before = hashes(suite.folder);
    let seen: { job: DashboardInfo['job']; activity: ActivityItem[] } | null = null;
    fake.suggest = async (agent) => {
      seen = { job: (await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).job, activity: await call<ActivityItem[]>('activity.list', {}) };
      // M6d: it reads through the bridge, since commands are refused.
      expect(agent.text).toContain('with `read_file`');
      expect(agent.text).toContain('`list_files`');
      expect(await agent.tool('read_file', { path: 'suite/dashboard/App.tsx' })).toContain('<footer>Made with Halfdesk</footer>');
      await keywordsPage(agent);
    };
    await addCollection('keywords');
    // M6d: the editor's edit of suite.yaml also rewrites AGENTS.md's generated section; the suggestion touches neither.
    const edited = hashes(suite.folder);
    expect(Object.keys(edited).filter((path) => edited[path] !== before[path]).sort()).toEqual(['AGENTS.md', 'suite.yaml']);
    const [suggestion] = await pendingOne(list);
    expect(suggestion).toMatchObject({ title: 'Keywords page', saves: 'data', revision: 1, revising: false, changeId: null, error: null });
    expect(suggestion!.signals.map((signal) => signal.key)).toEqual(['shape:collection:keywords']);
    expect(suggestion!.files).toEqual([
      { path: 'dashboard/App.tsx', change: 'modified' },
      { path: 'dashboard/Keywords.tsx', change: 'added' },
    ]);
    // The job never showed as an edit job; the top bar's activity showed it as a suggestion.
    expect(seen!.job).toBeNull();
    expect(seen!.activity).toEqual([expect.objectContaining({ kind: 'suggestion', label: 'Sample suite · Suggesting an update', modelLabel: 'mid' })]);
    // The draft is built in the suggestion's own folder and served by id; the suite's dashboard is untouched.
    const bundle = await call<{ buildId: string; script: string }>('dashboards.bundle', { suiteId: suite.id, suggestionId: suggestion!.id });
    expect(bundle.buildId).toBe(suggestion!.buildId);
    expect(bundle.script).toContain('Keywords');
    expect(existsSync(join(suggestionDir(dataDir, suite.id, suggestion!.id), 'build', 'bundle.js'))).toBe(true);
    expect(hashes(suite.folder)).toEqual(edited);
    // The chat has its card.
    await until(async () => (await call<ChatInfo>('chat.open', { chatId: suite.id })).items.some((item) => item.type === 'suggestion' && item.suggestionId === suggestion!.id), 'the chat card');
    // Another change raises no second suggestion for the same thing.
    const sessions = fake.sessions.length;
    await editorSave('notes/extra.md', 'More notes.\n');
    await pause(400);
    expect(fake.sessions).toHaveLength(sessions);
    expect(await list()).toHaveLength(1);
  });

  it('makes no suggestion when the agent judges none worth it, and keeps those signals quiet', async () => {
    const { dataDir, suite, list, addCollection, editorSave } = await open();
    fake.suggest = nothing;
    await addCollection('keywords');
    await until(() => readState(dataDir, suite.id).keys['shape:collection:keywords']?.status === 'none', 'the key judged none');
    expect(await list()).toEqual([]);
    const sessions = fake.sessions.length;
    await editorSave('notes/extra.md', 'More notes.\n');
    await pause(400);
    expect(fake.sessions).toHaveLength(sessions);
  });

  it('accepts only for you: strips the marks, builds, records one change, and undo restores the files', async () => {
    const { call, as, suite, list, addCollection } = await open();
    await addCollection('keywords');
    const [suggestion] = await pendingOne(list);
    const before = hashes(suite.folder);
    // Never from a dashboard, nor from a chat turn a dashboard's message started.
    await expect(as('suggestions.accept', { suggestionId: suggestion!.id }, { by: 'dashboard' })).rejects.toThrow(ONLY_YOU_SUGGESTION);
    await expect(as('suggestions.accept', { suggestionId: suggestion!.id }, { by: 'chat', fromDashboard: true })).rejects.toThrow(ONLY_YOU_SUGGESTION);
    await expect(as('suggestions.discard', { suggestionId: suggestion!.id }, { by: 'dashboard' })).rejects.toThrow(ONLY_YOU_SUGGESTION);
    expect(hashes(suite.folder)).toEqual(before);

    const accepted = await call<Suggestion>('suggestions.accept', { suggestionId: suggestion!.id });
    expect(accepted.state).toBe('accepted');
    const after = hashes(suite.folder);
    const changedPaths = Object.keys({ ...before, ...after }).filter((path) => before[path] !== after[path]);
    expect(changedPaths.sort()).toEqual(['dashboard/App.tsx', 'dashboard/Keywords.tsx']);
    const app = readFileSync(join(suite.folder, 'dashboard', 'App.tsx'), 'utf8');
    expect(app).toContain('<Keywords />');
    expect(app).not.toContain('Suggested');
    const [change] = await call<SuiteChange[]>('suites.changes', { suiteId: suite.id });
    expect(change).toMatchObject({ id: accepted.changeId, kind: 'suggestion', by: 'you', summary: 'Keywords page' });
    const info = await until(async () => {
      const current = await call<DashboardInfo>('dashboards.get', { suiteId: suite.id });
      return current.status !== 'building' && current;
    }, 'the build');
    expect(info).toMatchObject({ status: 'ready', problems: [] });

    await call('suites.undoChange', { suiteId: suite.id, changeId: change!.id });
    expect(hashes(suite.folder)).toEqual(before);
  });

  it('moves a waiting draft onto the dashboard when another is accepted, and outdates it on a clash', async () => {
    const { call, dataDir, suite, list, addCollection, editorSave } = await open();
    await addCollection('keywords');
    const [keywords] = await pendingOne(list);
    await addCollection('rankings');
    const pending = await pendingOne(list, 2);
    const rankings = pending.find((item) => item.title === 'Rankings note')!;
    expect(rankings.signals.map((signal) => signal.key)).toEqual(['shape:collection:rankings']);

    await call('suggestions.accept', { suggestionId: rankings.id });
    // A three-way merge: the draft keeps its own change and takes the accepted one.
    const moved = await until(async () => {
      const current = (await list()).find((item) => item.id === keywords!.id)!;
      return current.buildId !== keywords!.buildId && current;
    }, 'the draft to follow the dashboard');
    expect(moved.state).toBe('pending');
    const [app] = await call<FileDiff[]>('suggestions.diff', { suggestionId: keywords!.id });
    expect(app).toMatchObject({ path: 'dashboard/App.tsx', change: 'modified' });
    expect(app!.before).toContain('Rankings are tracked');
    expect(app!.after).toContain('Rankings are tracked');
    expect(app!.after).toContain('<Keywords />');
    const bundle = await call<{ script: string }>('dashboards.bundle', { suiteId: suite.id, suggestionId: keywords!.id });
    expect(bundle.script).toContain('Rankings are tracked');

    // Your edit to the same lines clashes: the draft turns outdated, and its signals fire once more.
    fake.suggest = nothing;
    const sessions = fake.sessions.length;
    await editorSave('dashboard/App.tsx', readFileSync(join(suite.folder, 'dashboard', 'App.tsx'), 'utf8').replace('<Home />', '<Home title="Notes" />'));
    const outdated = await until(async () => {
      const current = (await list()).find((item) => item.id === keywords!.id)!;
      return current.state === 'outdated' && current;
    }, 'the clash');
    expect(outdated.error).toContain('dashboard/App.tsx');
    await until(() => readState(dataDir, suite.id).keys['shape:collection:keywords']?.status === 'none', 'the retry');
    expect(fake.sessions.length).toBe(sessions + 1);
    await expect(call('dashboards.bundle', { suiteId: suite.id, suggestionId: keywords!.id })).rejects.toThrow(/outdated/);
  });

  it('discards without touching a file, and the signal stays quiet', async () => {
    const { call, dataDir, suite, list, addCollection, editorSave } = await open();
    await addCollection('keywords');
    const [suggestion] = await pendingOne(list);
    const before = hashes(suite.folder);
    const discarded = await call<Suggestion>('suggestions.discard', { suggestionId: suggestion!.id });
    expect(discarded.state).toBe('discarded');
    expect(hashes(suite.folder)).toEqual(before);
    expect(existsSync(join(suggestionDir(dataDir, suite.id, suggestion!.id), 'build'))).toBe(false);
    expect(readState(dataDir, suite.id).keys['shape:collection:keywords']?.status).toBe('discarded');
    const sessions = fake.sessions.length;
    await editorSave('notes/extra.md', 'More notes.\n');
    await pause(400);
    expect(fake.sessions).toHaveLength(sessions);
  });

  it('marks a draft that threw in the frame failed, for the app only, and keeps its signal quiet', async () => {
    const { call, as, dataDir, suite, list, addCollection } = await open();
    await addCollection('keywords');
    const [suggestion] = await pendingOne(list);
    const before = hashes(suite.folder);
    await expect(as('suggestions.fail', { suggestionId: suggestion!.id, error: 'boom' }, { by: 'chat' })).rejects.toThrow(/Only the app/);
    const failed = await call<Suggestion>('suggestions.fail', { suggestionId: suggestion!.id, error: 'TypeError: boom' });
    expect(failed).toMatchObject({ state: 'failed', error: expect.stringContaining('TypeError: boom') });
    expect(hashes(suite.folder)).toEqual(before);
    expect(readState(dataDir, suite.id).keys['shape:collection:keywords']?.status).toBe('failed');
    await expect(call('dashboards.bundle', { suiteId: suite.id, suggestionId: suggestion!.id })).rejects.toThrow(/failed/);
  });

  it('revises a waiting suggestion in place as revision 2', async () => {
    const { call, suite, list, addCollection } = await open();
    await addCollection('keywords');
    const [suggestion] = await pendingOne(list);
    let prompt = '';
    fake.revise = async ({ cwd, text, tool }) => {
      prompt = text;
      edit(cwd, 'suite/dashboard/Keywords.tsx', (source) => source.replace('<section>Keywords</section>', '<section>Keywords chart</section>'));
      await tool('suggestion_submit', { title: 'Keywords chart', why: 'Shows the keywords as a chart.', saves: 'data' });
    };
    const started = await call<Suggestion>('suggestions.revise', { suggestionId: suggestion!.id, request: 'make it a chart instead' });
    expect(started.revising).toBe(true);
    const revised = await until(async () => {
      const current = (await list()).find((item) => item.id === suggestion!.id)!;
      return !current.revising && current;
    }, 'the revision');
    expect(revised).toMatchObject({ state: 'pending', revision: 2, title: 'Keywords chart', error: null });
    expect(prompt).toContain('make it a chart instead');
    expect(prompt).toContain('<Suggested>');
    const diff = await call<FileDiff[]>('suggestions.diff', { suggestionId: suggestion!.id });
    expect(diff.find((file) => file.path === 'dashboard/Keywords.tsx')!.after).toContain('Keywords chart');
    expect(diff.find((file) => file.path === 'dashboard/App.tsx')!.after).toContain('<Keywords />');
    expect(await list()).toHaveLength(1);

    // Adjust in chat: the turn names the suggestion, so the chat's agent revises that one.
    await call('chat.send', { chatId: suite.id, text: 'About the suggestion "Keywords chart": use bars', about: { suggestionId: suggestion!.id } });
    const turn = await until(() => fake.sessions.find((session) => session.text.includes('use bars')), 'the chat turn');
    expect(turn.text).toContain(`suggestionId ${suggestion!.id}, revision 2`);
    expect(turn.text).toContain('call suggestions_revise');
  });

  it('turns an action you ran by hand three times into one suggestion, and a fourth time into none', async () => {
    const { call, suite, list } = await open();
    write(suite.folder, 'scripts/hello.mjs', "console.log('RESULT: ok - hello')\n");
    write(suite.folder, 'suite.yaml', `${readFileSync(join(suite.folder, 'suite.yaml'), 'utf8').trimEnd()}\nactions:\n  hello: { run: scripts/hello.mjs }\n`);
    // Every action is pinned: you confirm the new one in the app first.
    await call('suites.confirmSafety', { suiteId: suite.id });
    const runAction = async () => {
      // A tracked action you start never asks, even in Manual mode.
      const result = await call<ActionResult>('actions.run', { suiteId: suite.id, name: 'hello', inputs: {} });
      if (result.kind !== 'run') throw new Error('Expected a tracked run.');
      await until(async () => (await call<RunInfo>('runs.get', { runId: result.run.id })).status === 'completed', 'the action run');
    };
    for (let i = 0; i < 3; i++) await runAction();
    const [suggestion] = await pendingOne(list);
    expect(suggestion!.signals.map((signal) => signal.key)).toEqual([expect.stringMatching(/^manual:action:[0-9a-f]{12}$/)]);
    expect(suggestion!.signals[0]!.evidence).toHaveLength(3);
    const sessions = fake.sessions.length;
    await runAction();
    await pause(400);
    expect(fake.sessions).toHaveLength(sessions);
    expect(await list()).toHaveLength(1);
  });

  it('takes only dashboard/** from the agent: a change anywhere else goes back as a problem', async () => {
    const { list, addCollection } = await open();
    const answers: string[] = [];
    fake.suggest = async ({ cwd, tool }) => {
      const manifest = readFileSync(join(cwd, 'suite', 'suite.yaml'), 'utf8');
      writeFileSync(join(cwd, 'suite', 'suite.yaml'), `${manifest}# touched\n`);
      edit(cwd, 'suite/dashboard/Notes.tsx', (text) => text.replace('The latest notes.', 'The latest notes and keywords.'));
      const submit = () => tool('suggestion_submit', { title: 'Keywords in notes', why: 'Names the keywords.', saves: 'data' });
      answers.push(await submit());
      writeFileSync(join(cwd, 'suite', 'suite.yaml'), manifest);
      answers.push(await submit());
    };
    await addCollection('keywords');
    const [suggestion] = await pendingOne(list);
    expect(answers[0]).toContain('suite.yaml: a suggestion changes only files under dashboard/');
    expect(answers[1]).toContain('Accepted');
    expect(suggestion!.files).toEqual([{ path: 'dashboard/Notes.tsx', change: 'modified' }]);
    // The policy denies such an edit when the agent asks, too.
    const ask = (path: string) =>
      editPolicy('claude', { type: 'permission', requestId: '1', toolName: 'Edit', kind: 'edit', title: path, detail: null, paths: [path] }, [], base, join(base, 'suite', 'dashboard'));
    expect(ask('suite/suite.yaml')).toMatchObject({ decision: 'deny' });
    expect(ask('suite/dashboard/App.tsx')).toMatchObject({ decision: 'allow' });
  });

  it('keeps the marks on Accept when removing them would break the build', async () => {
    const { call, suite, list, addCollection } = await open();
    fake.suggest = async ({ cwd, tool }) => {
      write(
        cwd,
        'suite/dashboard/Notes.tsx',
        "import { Suggested } from '@halfdesk/dashboard';\n\nexport function Notes() {\n  return (\n    <Suggested note=\"Keywords\">\n      <p>The latest notes.</p>\n      <p>Keywords: none yet.</p>\n    </Suggested>\n  );\n}\n",
      );
      await tool('suggestion_submit', { title: 'Keywords line', why: 'Shows the keywords under the notes.', saves: 'data' });
    };
    await addCollection('keywords');
    const [suggestion] = await pendingOne(list);
    await call('suggestions.accept', { suggestionId: suggestion!.id });
    expect(readFileSync(join(suite.folder, 'dashboard', 'Notes.tsx'), 'utf8')).toContain('<Suggested note="Keywords">');
    const info = await until(async () => {
      const current = await call<DashboardInfo>('dashboards.get', { suiteId: suite.id });
      return current.status !== 'building' && current;
    }, 'the build');
    expect(info.status).toBe('ready');
  });

  it("yields to your editor save, Keep, undo and edit job at once, and they never wait for it", async () => {
    const { call, as, suite, list, addCollection, editorSave } = await open();
    fake.suggest = hang;
    fake.edit = async ({ cwd, tool }) => {
      write(cwd, 'suite/notes/edited.md', 'Edited.\n');
      await tool('edit_submit', { summary: 'Added a note.' });
    };
    const suggestionSessions = () => fake.sessions.filter((session) => session.text.includes('You may suggest'));
    const working = async () => {
      const count = suggestionSessions().length;
      await until(() => suggestionSessions().length > count, 'a suggestion job');
      return suggestionSessions().at(-1)!;
    };
    const stopped = (session: { closed: boolean }) => until(() => session.closed, 'the job to stop');

    await addCollection('keywords');
    let job = await working();
    expect((await editorSave('notes/one.md', 'One.\n')).status).toBe('applied');
    await stopped(job);

    job = await working();
    const parked = await as<EditResult>('suites.edit', { suiteId: suite.id, ops: [{ op: 'file.write', path: 'notes/two.md', text: 'Two.\n' }] }, { by: 'chat' });
    expect(parked.status).toBe('review');
    expect(job.closed).toBe(false);
    await call('suites.review', { reviewId: (parked as Extract<EditResult, { status: 'review' }>).review.id, keep: true });
    await stopped(job);

    job = await working();
    await call('suites.undoChange', { suiteId: suite.id });
    await stopped(job);

    job = await working();
    const edit = await call<EditJob>('dashboards.change', { suiteId: suite.id, request: 'Add a note.' });
    expect(edit.status).toBe('working');
    await stopped(job);
    await until(async () => (await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).job?.status === 'done', 'your edit job');
    expect(await list()).toEqual([]);
  });
});

describe("a draft's check", () => {
  it.skipIf(!typeChecker)("reports the draft's own type problems, not the ones the dashboard already has", async () => {
    const folder = join(base, 'typed');
    write(folder, 'dashboard/App.tsx', "const old: number = 'already wrong';\n\nexport default function App() {\n  return <div>{old}</div>;\n}\n");
    const saved = process.env['HALFDESK_CHECK_TYPES'];
    delete process.env['HALFDESK_CHECK_TYPES'];
    try {
      const checked = await checkDraft(folder, [{ path: 'dashboard/Extra.tsx', change: 'added', base: null, after: Buffer.from('export const extra: string = 1;\n') }], join(base, 'scratch'));
      expect(checked.problems.map((problem) => problem.file)).toEqual(['dashboard/Extra.tsx']);
      expect(checked.script).toContain('already wrong');
    } finally {
      process.env['HALFDESK_CHECK_TYPES'] = saved;
    }
  }, 60_000);
});

describe("the chat's suggestion tools", () => {
  const suggestion: Suggestion = {
    id: 'abcd1234',
    suiteId: 'pipe1234',
    title: 'Keywords page',
    why: 'Shows the keywords.',
    saves: 'data',
    signals: [],
    state: 'pending',
    revision: 1,
    revising: false,
    files: [{ path: 'dashboard/App.tsx', change: 'modified' }],
    buildId: 'b',
    route: null,
    createdAt: 1,
    updatedAt: 1,
    changeId: null,
    error: null,
  };

  function tools(fromDashboard: boolean) {
    const calls: string[] = [];
    const cards: Array<{ method: string; params: unknown; title: string }> = [];
    const list = suggestionTools({
      call: async (method) => {
        calls.push(method);
        return method === 'suggestions.list' ? [suggestion] : method === 'suggestions.diff' ? [] : suggestion;
      },
      fromDashboard: () => fromDashboard,
      confirm: async (method, params, ask) => void cards.push({ method, params, title: ask.title }),
      keyInput: async () => {},
      runStarted: () => {},
      reviewed: () => {},
      jobStarted: () => {},
      policy: async () => ({ level: 'everything', allowed: [] }),
      done: async () => {},
      plan: async () => {},
      buttons: async () => {},
    });
    const tool = (name: string) => list.find((item) => item.name === name)!;
    return { tool, calls, cards };
  }
  const signal = new AbortController().signal;
  const ids = { suiteId: 'pipe1234', suggestionId: 'abcd1234' };

  it('asks before accepting, and refuses every decision in a turn a dashboard started, before any card', async () => {
    const user = tools(false);
    expect(await user.tool('suggestions_accept').run(ids, signal)).toBe(CONFIRM_REPLY);
    expect(user.cards).toEqual([{ method: 'suggestions.accept', params: { suggestionId: 'abcd1234' }, title: 'Accept the suggestion "Keywords page"' }]);
    expect(user.calls).not.toContain('suggestions.accept');

    const dashboard = tools(true);
    for (const name of ['suggestions_accept', 'suggestions_discard', 'suggestions_revise']) {
      await expect(dashboard.tool(name).run({ ...ids, request: 'make it a chart' }, signal)).rejects.toThrow(ONLY_YOU_SUGGESTION);
    }
    expect(dashboard.cards).toEqual([]);
    expect(dashboard.calls).toEqual([]);
  });
});
