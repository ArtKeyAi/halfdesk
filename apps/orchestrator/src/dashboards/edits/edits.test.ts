import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentAdapter, AgentSession, McpLaunch, SessionOptions } from '@halfdesk/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { findTypeChecker } from '@halfdesk/host';
import type { AgentEvent, DashboardInfo, EditJob, PendingReview, SuiteChange, SuiteDetail } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createService } from '../../service';
import { defaultSettings, type SettingsStore } from '../../settings';
import { authoring, templateFiles } from '@halfdesk/dashboard/assets';
import { GENERATED_END, GENERATED_START } from '@halfdesk/suite';
import { safetyFile } from '../../suites/safety';
import { APP_CLOSED, jobFile, POINTER_LINE } from './index';
import { editPrompt, type EditFacts } from './prompt';
import { LIST_LIMIT, READ_CHUNK, READ_FILE_LIMIT, readingTools } from './reading';
import { editPolicy, progressLine } from './session';
import { homelessSkills } from './tailoring';
import { unusedFiles } from './unused';

const SAMPLE = fileURLToPath(new URL('../../../../../packages/suite/examples/sample', import.meta.url));
const SEO = fileURLToPath(new URL('../../../../../packages/suite/examples/seo', import.meta.url));

/** What the fake agent does with one prompt: edit files in its folder and call the bridge's tools. */
type Behaviour = (agent: { cwd: string; text: string; tool: (name: string, args: object) => Promise<string>; closed: Promise<void> }) => Promise<void>;

interface Seen {
  options: SessionOptions[];
  prompts: string[];
  answers: string[];
}

async function bridgeClient(launch: McpLaunch) {
  if (launch.type !== 'http') throw new Error('Expected the http bridge.');
  const client = new Client({ name: 'fake-editor', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
  return {
    tool: async (name: string, args: object) => {
      const result = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: Array<{ text: string }> };
      return result.content[0]?.text ?? '';
    },
    close: () => client.close(),
  };
}

function fakeAdapter(behaviour: Behaviour, seen: Seen, later: Behaviour[] = []): AgentAdapter {
  return {
    id: 'claude',
    name: 'Fake Claude',
    detect: async () => ({ installed: true, path: 'fake', version: '1', source: 'user' as const }),
    inspect: async () => ({ auth: { state: 'signedIn', method: null, plan: null }, providers: [], usage: null, models: [] }),
    defaultTiers: () => ({ strong: 'big', standard: 'mid', fast: 'small' }),
    installScript: () => null,
    signInScript: () => null,
    async start(_detection, options): Promise<AgentSession> {
      seen.options.push(options);
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      let close!: () => void;
      const closed = new Promise<void>((resolve) => (close = resolve));
      let done = false;
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt(text) {
          seen.prompts.push(text);
          // The first prompt plays `behaviour`; later ones play `later` in turn, or end at once.
          const act = seen.prompts.length === 1 ? behaviour : later[seen.prompts.length - 2];
          if (!act) return emit({ type: 'turnEnd', status: 'completed', error: null });
          const client = await bridgeClient(options.mcpServers![0]!);
          try {
            await act({ cwd: options.cwd, text, tool: client.tool, closed });
          } finally {
            await client.close().catch(() => {});
          }
          emit({ type: 'usage', inputTokens: 1000, outputTokens: 100, costUsd: 0.02 });
          emit({ type: 'text', delta: 'DONE' });
          emit({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async (requestId, answer) => void seen.answers.push(`${requestId}:${answer.type === 'permission' ? answer.decision : answer.type}`),
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => {
          if (done) return;
          done = true;
          close();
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
  base = mkdtempSync(join(tmpdir(), 'dash-edits-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function open(behaviour: Behaviour, later: Behaviour[] = []) {
  const seen: Seen = { options: [], prompts: [], answers: [] };
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings: memorySettings(),
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [fakeAdapter(behaviour, seen, later)],
  });
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  async function settled(suiteId: string, jobId: string): Promise<EditJob> {
    for (let i = 0; i < 600; i++) {
      const info = await call<DashboardInfo>('dashboards.get', { suiteId });
      if (info.job?.id === jobId && info.job.status !== 'working') return info.job;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The edit never finished.');
  }
  return { service, call, settled, seen };
}

async function addSuite(call: <T>(method: string, params: unknown) => Promise<T>, files: Record<string, string> = {}): Promise<SuiteDetail> {
  const source = join(base, 'source');
  cpSync(SAMPLE, source, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  return call<SuiteDetail>('suites.add', { path: source });
}

function hashes(dir: string, root = dir, into: Record<string, string> = {}): Record<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) hashes(path, root, into);
    else into[relative(root, path).replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return into;
}

const write = (dir: string, path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

const PARAMETERS = { tone: { type: 'choice', title: 'Tone', description: 'How the notes sound.', options: ['Calm', 'Bold'], default: 'Calm' } };

/** The template's App.tsx with one more page, from `pages/<name>.tsx`. */
function appWith(name: string): string {
  const template = templateFiles['App.tsx']!;
  const [importAt, pagesAt] = ["import { Home } from './pages/Home';", 'const pages: PageEntry[] = [\n'];
  expect(template).toContain(importAt);
  expect(template).toContain(pagesAt);
  return template
    .replace(importAt, `${importAt}\nimport { ${name} } from './pages/${name}';`)
    .replace(pagesAt, `${pagesAt}    { id: '${name.toLowerCase()}', title: '${name}', content: <${name} /> },\n`);
}
const TOPICS_PAGE = "import { Page } from '@halfdesk/dashboard';\nexport function Topics() {\n  return <Page title=\"Topics\">Topics come here.</Page>;\n}\n";
const checker = findTypeChecker();

describe('Create', () => {
  it('stages a copy, tailors the template, applies one change, and undoes it', async () => {
    let staged: string[] = [];
    const { service, call, settled, seen } = open(async ({ cwd, text, tool }) => {
      staged = Object.keys(hashes(cwd));
      expect(text).toContain('read AUTHORING.md');
      expect(text).toContain('Setup fields');
      // M6d: it reads through the bridge (Codex on Windows has no other way), Windows paths too.
      expect(await tool('read_file', { path: '.\\suite\\dashboard\\App.tsx' })).toBe(readFileSync(join(cwd, 'suite', 'dashboard', 'App.tsx'), 'utf8'));
      expect(await tool('list_files', { glob: 'suite/dashboard' })).toContain('suite/dashboard/App.tsx (');
      expect(text).toContain('Collections: none');
      write(cwd, 'suite/dashboard/pages/Topics.tsx', TOPICS_PAGE);
      write(cwd, 'suite/dashboard/pages/Draft.tsx', TOPICS_PAGE.replaceAll('Topics', 'Draft'));
      write(cwd, 'suite/dashboard/rows.ts', 'export type Row = { id: string };\n');
      write(cwd, 'suite/dashboard/pages/Topics.tsx', `import type { Row } from '../rows';\nexport const first: Row | null = null;\n${TOPICS_PAGE}`);
      write(cwd, 'suite/dashboard/App.tsx', appWith('Topics'));
      write(cwd, 'suite/preferences.md', `${readFileSync(join(cwd, 'suite/preferences.md'), 'utf8')}Keep notes calm and short.\n`);
      expect(await tool('dashboard_check', {})).toMatch(/^No problems\./);
      expect(await tool('edit_submit', { summary: 'Tailored the dashboard with a Topics page', parameters: PARAMETERS })).toContain('Accepted');
    });
    const suite = await addSuite(call, { 'CLAUDE.md': '# generated\n' });
    const before = hashes(suite.folder);

    const job = await call<EditJob>('suites.create', { suiteId: suite.id });
    expect(job).toMatchObject({ kind: 'create', status: 'working', tier: 'standard' });
    await expect(call('suites.create', { suiteId: suite.id })).rejects.toThrow('already being made');
    const done = await settled(suite.id, job.id);
    expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: false, tailored: true, usage: { costUsd: 0.02 } });
    expect(done.changeId).not.toBeNull();

    // The agent saw AUTHORING.md and the suite under suite/, never the generated files or an AGENTS.md at the root.
    expect(staged).toContain('AUTHORING.md');
    expect(staged).toContain('suite/dashboard/App.tsx');
    expect(staged).toContain('suite/AGENTS.md');
    expect(staged).not.toContain('AGENTS.md');
    expect(staged).not.toContain('suite/CLAUDE.md');
    expect(seen.options[0]).toMatchObject({ mode: 'acceptEdits', persist: false, shell: false, model: 'mid' });
    expect(seen.options[0]?.mcpServers).toHaveLength(1);
    expect(seen.options[0]?.env).toBeUndefined();
    expect(seen.options[0]?.hooks).toBeUndefined();
    // The copy goes once the job has ended.
    for (let i = 0; i < 100 && existsSync(join(base, 'data', 'edits', job.id)); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(existsSync(join(base, 'data', 'edits', job.id))).toBe(false);

    const folder = suite.folder;
    expect(readFileSync(join(folder, 'dashboard', 'App.tsx'), 'utf8')).toBe(appWith('Topics'));
    expect(existsSync(join(folder, 'dashboard', 'pages', 'Topics.tsx'))).toBe(true);
    // M6d: the page nothing imports went after the build; the file imported only for a type stayed.
    expect(existsSync(join(folder, 'dashboard', 'pages', 'Draft.tsx'))).toBe(false);
    expect(existsSync(join(folder, 'dashboard', 'rows.ts'))).toBe(true);
    expect(done.progress).toContain("Removed a file the dashboard doesn't use: pages/Draft.tsx.");
    expect(done.progress).toContain('Reading dashboard/App.tsx');
    const agents = readFileSync(join(folder, 'AGENTS.md'), 'utf8');
    expect(agents).toContain(GENERATED_START);
    expect(agents.indexOf(GENERATED_END)).toBeLessThan(agents.indexOf(POINTER_LINE));
    expect(existsSync(join(folder, 'dashboard', 'tsconfig.json'))).toBe(false);
    expect(readFileSync(join(folder, 'rules.md'), 'utf8')).toContain('# Rules');
    expect(readFileSync(join(folder, 'preferences.md'), 'utf8')).toBe('---\ntone: Calm\n---\n# Your preferences\n\nKeep notes calm and short.\n');
    expect(readFileSync(join(folder, 'AGENTS.md'), 'utf8').trimEnd().endsWith(POINTER_LINE)).toBe(true);
    expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).toBe('# generated\n');
    expect(await call('suites.parameters', { suiteId: suite.id })).toMatchObject({ fields: [{ id: 'tone' }], values: { tone: 'Calm' } });
    expect(await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).toMatchObject({ status: 'ready', problems: [] });
    const [change] = await call<SuiteChange[]>('suites.changes', { suiteId: suite.id });
    expect(change).toMatchObject({ kind: 'create', by: 'you', summary: 'Tailored the dashboard with a Topics page', canUndo: true, agentId: 'claude', tier: 'standard' });
    expect(change?.files.map((file) => file.path)).toEqual(
      expect.arrayContaining(['AGENTS.md', 'dashboard/App.tsx', 'dashboard/pages/Topics.tsx', 'suite.yaml', 'preferences.md', 'rules.md']),
    );

    await call('suites.undoChange', { suiteId: suite.id });
    expect(hashes(folder)).toEqual(before);
    expect(existsSync(join(folder, 'dashboard'))).toBe(false);
    expect(await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).toMatchObject({ status: 'none' });
    await service.closeAll();
  }, 60_000);

  it('falls back to the template when the agent’s dashboard keeps failing to build', async () => {
    const { service, call, settled } = open(async ({ cwd, tool }) => {
      write(cwd, 'suite/dashboard/App.tsx', "import _ from 'lodash';\nexport default () => _;\n");
      for (let i = 0; i < 3; i++) await tool('edit_submit', { summary: 'A dashboard with lodash', parameters: PARAMETERS });
    });
    const suite = await addSuite(call);
    const job = await call<EditJob>('suites.create', { suiteId: suite.id });
    const done = await settled(suite.id, job.id);
    expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: true, tailored: false });
    expect(readFileSync(join(suite.folder, 'dashboard', 'App.tsx'), 'utf8')).toBe(templateFiles['App.tsx']);
    expect(existsSync(join(suite.folder, 'rules.md'))).toBe(true);
    expect(await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).toMatchObject({ status: 'ready' });
    await service.closeAll();
  }, 60_000);

  it('nudges a template-only first submit once, without using a try, then accepts the second as it is', async () => {
    const answers: string[] = [];
    const { service, call, settled } = open(async ({ tool }) => {
      answers.push(await tool('edit_submit', { summary: 'Kept the template' }));
      answers.push(await tool('edit_submit', { summary: 'Kept the template' }));
    });
    const suite = await addSuite(call);
    const job = await call<EditJob>('suites.create', { suiteId: suite.id });
    const done = await settled(suite.id, job.id);
    expect(answers[0]).toBe(
      'Before this is accepted: add at least one page for this suite\'s own work: its collections, documents, workflows or skills (AUTHORING.md, "Tailoring"); propose this suite\'s parameters (AUTHORING.md). Then submit again.',
    );
    expect(answers[1]).toContain('Accepted');
    expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: false, tailored: false });
    expect(done.progress).toContain('Asked the agent to tailor the dashboard to this suite.');
    expect(readFileSync(join(suite.folder, 'dashboard', 'App.tsx'), 'utf8')).toBe(templateFiles['App.tsx']);
    await service.closeAll();
  }, 60_000);

  it('checks the nudged submit itself when the agent never submits again', async () => {
    const answers: string[] = [];
    const { service, call, settled, seen } = open(async ({ cwd, tool }) => {
      write(cwd, 'suite/dashboard/pages/Topics.tsx', TOPICS_PAGE);
      write(cwd, 'suite/dashboard/App.tsx', appWith('Topics'));
      answers.push(await tool('edit_submit', { summary: 'Added a Topics page' }));
    });
    const suite = await addSuite(call);
    const job = await call<EditJob>('suites.create', { suiteId: suite.id });
    const done = await settled(suite.id, job.id);
    expect(answers).toEqual(["Before this is accepted: propose this suite's parameters (AUTHORING.md). Then submit again."]);
    // M6d: the agent ended its turn after the nudge, so it got one turn to act on it before its submit is checked as it was.
    expect(seen.prompts[1]).toMatch(/^Before this is accepted: propose this suite's parameters/);
    expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: false, tailored: true });
    expect(existsSync(join(suite.folder, 'dashboard', 'pages', 'Topics.tsx'))).toBe(true);
    await service.closeAll();
  }, 60_000);

  it('sends an agent that stops early back to the job, and gives the nudge a turn of its own (M6d, the live Codex run)', async () => {
    const answers: string[] = [];
    const nothing: Behaviour = async () => {};
    const { service, call, settled, seen } = open(nothing, [
      nothing,
      // Told to hand in, it hands in the template and stops at the nudge.
      async ({ tool }) => void answers.push(await tool('edit_submit', { summary: 'Kept the template' })),
      async ({ cwd, tool }) => {
        write(cwd, 'suite/dashboard/pages/Topics.tsx', TOPICS_PAGE);
        write(cwd, 'suite/dashboard/App.tsx', appWith('Topics'));
        answers.push(await tool('edit_submit', { summary: 'Added a Topics page', parameters: PARAMETERS }));
      },
    ]);
    const suite = await addSuite(call);
    const job = await call<EditJob>('suites.create', { suiteId: suite.id });
    const done = await settled(suite.id, job.id);
    expect(seen.prompts[1]).toMatch(/^The dashboard isn't built yet/);
    expect(seen.prompts[2]).toMatch(/^You haven't handed in an edit/);
    expect(answers[0]).toMatch(/^Before this is accepted: add at least one page/);
    expect(seen.prompts[3]).toMatch(/^Before this is accepted: add at least one page/);
    expect(answers[1]).toContain('Accepted');
    expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: false, tailored: true });
    await service.closeAll();
  }, 60_000);

  it.skipIf(!checker)("type-checks the dashboard: M5's useFile bug blocks the submit with its file and line", async () => {
    const answers: unknown[] = [];
    const notes = (body: string) =>
      `import { Button, Page, useFile } from '@halfdesk/dashboard';\nexport function Notes() {\n  const file = useFile('notes.md');\n${body}\n}\n`;
    const { service, call, settled } = open(async ({ cwd, tool }) => {
      write(cwd, 'suite/dashboard/App.tsx', appWith('Notes'));
      write(
        cwd,
        'suite/dashboard/pages/Notes.tsx',
        notes('  const words = file.data.text.split(" ").length;\n  return <Page title="Notes"><Button onClick={() => window.alert(file.error.message)}>{words}</Button></Page>;'),
      );
      answers.push(JSON.parse(await tool('dashboard_check', {})));
      answers.push(await tool('edit_submit', { summary: 'Added a Notes page', parameters: PARAMETERS }));
      write(cwd, 'suite/dashboard/pages/Notes.tsx', notes('  return <Page title="Notes">{file.data?.length ?? 0} characters {file.error ?? ""}</Page>;'));
      answers.push(await tool('edit_submit', { summary: 'Added a Notes page', parameters: PARAMETERS }));
    });
    const suite = await addSuite(call);
    const job = await call<EditJob>('suites.create', { suiteId: suite.id });
    const done = await settled(suite.id, job.id);
    expect(answers[0]).toMatchObject({
      problems: expect.arrayContaining([
        expect.stringMatching(/^suite\/dashboard\/pages\/Notes\.tsx:4: Property 'text' does not exist on type 'string'/),
        expect.stringMatching(/^suite\/dashboard\/pages\/Notes\.tsx:5: 'file\.error' is possibly 'null'/),
      ]),
    });
    expect(answers[1]).toContain('The edit has problems');
    expect(answers[1]).toContain('suite/dashboard/pages/Notes.tsx:5');
    expect(answers[2]).toContain('Accepted');
    expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: false, tailored: true });
    // The check's tsconfig never reaches the suite.
    expect(readdirSync(suite.folder).filter((name) => name.startsWith('tsconfig'))).toEqual([]);
    expect(existsSync(join(suite.folder, 'dashboard', 'tsconfig.json'))).toBe(false);
    await service.closeAll();
  }, 60_000);
});

it.skipIf(!checker)("blocks only on the type problems an edit adds, however many the dashboard already had", async () => {
  const old = Array.from({ length: 31 }, (_, i) => `export const old${i}: number = 'x';`).join('\n');
  const answers: unknown[] = [];
  const { service, call, settled } = open(async ({ cwd, tool }) => {
    write(cwd, 'suite/dashboard/pages/Zed.tsx', "export const zed: number = 'y';\n");
    answers.push(JSON.parse(await tool('dashboard_check', {})));
    answers.push(await tool('edit_submit', { summary: 'Added Zed' }));
    write(cwd, 'suite/dashboard/pages/Zed.tsx', 'export const zed: number = 1;\n');
    answers.push(await tool('edit_submit', { summary: 'Added Zed' }));
  });
  const files = Object.fromEntries(Object.entries(templateFiles).map(([path, text]) => [`dashboard/${path}`, text]));
  const suite = await addSuite(call, { ...files, 'dashboard/pages/Old.tsx': `${old}\n` });
  const job = await call<EditJob>('dashboards.change', { suiteId: suite.id, request: 'Add Zed' });
  const done = await settled(suite.id, job.id);
  expect(answers[0]).toMatchObject({
    problems: [expect.stringMatching(/^suite\/dashboard\/pages\/Zed\.tsx:1: Type 'string' is not assignable to type 'number'/)],
    warnings: expect.arrayContaining([expect.stringContaining('(there before this edit)'), 'suite/dashboard/: …and 21 more type problems.']),
  });
  expect(answers[1]).toContain('suite/dashboard/pages/Zed.tsx:1');
  expect(answers[1]).not.toContain('Old.tsx');
  expect(answers[2]).toContain('Accepted');
  expect(done, done.error ?? '').toMatchObject({ status: 'done' });
  await service.closeAll();
}, 60_000);

it("tells a Create on the SEO example its workflows, collections and policies", async () => {
  let prompt = '';
  const { service, call, settled } = open(async ({ cwd, text, tool }) => {
    prompt = text;
    write(cwd, 'suite/dashboard/pages/Topics.tsx', TOPICS_PAGE);
    write(cwd, 'suite/dashboard/App.tsx', appWith('Topics'));
    await tool('edit_submit', { summary: 'Added a Topics page', parameters: PARAMETERS });
  });
  const source = join(base, 'seo');
  cpSync(SEO, source, { recursive: true, filter: (path) => !/[\\/]dashboard([\\/]|$)/.test(path.slice(SEO.length)) });
  const suite = await call<SuiteDetail>('suites.add', { path: source });
  const job = await call<EditJob>('suites.create', { suiteId: suite.id });
  const done = await settled(suite.id, job.id);
  expect(done, done.error ?? '').toMatchObject({ status: 'done', tailored: true });
  expect(prompt).toContain('  - default "Run the SOP": Inputs: request (longText). Subagents: editor, outreach, prospector, publisher, topic-finder, writer.');
  expect(prompt).toContain(
    '  - write-post "Write a post": The writer drafts a post for a topic, the editor tightens it, then the publish action posts it. Inputs: slug (text, required), title (text). Subagents: writer, editor.',
  );
  expect(prompt).toContain('  - grow "Grow traffic": Finds a topic, writes and publishes a post, then pitches it to two backlinks. No inputs. Subagents: topic-finder, writer, editor, publisher, prospector, outreach.');
  expect(prompt).toContain('  - backlinks (key url): url (text, required), site (text), status (choice: found | pitched | replied | live | lost), rating (number)');
  expect(prompt).toContain('the subagent publisher: publish, reserves BLOG_TOKEN, MCP blog');
  expect(prompt).toContain('  - send "Send a pitch": tracked (a run), gate send, reserves SEND_TOKEN. Inputs: url (text, required).');
  expect(prompt).toContain('  - check-views "Check views": quick (answers inline, leaves no trace). Reads each published post');
  expect(prompt).toContain('- Outputs (documents outside bundles; DocumentView reads one, useFiles(glob, { fields: true }) lists them): posts/**, pitches/**, notes/**');
  expect(prompt).not.toContain('agents/<name>.md');
  await service.closeAll();
}, 60_000);

it("accepts a Create that declares its field's collections, with AUTHORING.md's contract-review example as written", async () => {
  // The guide's example, so its YAML loads and its pages build and type-check as every Create reads them.
  const section = authoring.slice(authoring.indexOf('## Worked example: a contract-review tool'));
  const yaml = /```yaml\n([\s\S]*?)```/.exec(section)![1]!.replaceAll('agents: [legal]', 'agents: [draft]');
  const tsx = /```tsx\n([\s\S]*?)```/.exec(section)![1]!;
  const pages = tsx
    .split(/^\/\/ pages\//m)
    .filter(Boolean)
    .map((chunk) => [chunk.slice(0, chunk.indexOf('.tsx')), chunk.slice(chunk.indexOf('\n') + 1)] as const);
  expect(pages.map(([name]) => name)).toEqual(['Home', 'Contracts', 'Playbook', 'Redlines']);
  const app = [
    "import { Pages, RunPanel } from '@halfdesk/dashboard';",
    ...pages.map(([name]) => `import { ${name} } from './pages/${name}';`),
    'export default function App() {',
    `  return <><Pages layout="sidebar" pages={[${pages.map(([name]) => `{ id: '${name.toLowerCase()}', title: '${name}', content: <${name} /> }`).join(', ')}]} /><RunPanel /></>;`,
    '}',
    '',
  ].join('\n');
  const answers: string[] = [];
  const { service, call, settled } = open(async ({ cwd, tool }) => {
    write(cwd, 'suite/suite.yaml', `${readFileSync(join(cwd, 'suite/suite.yaml'), 'utf8')}${yaml}`);
    for (const [name, text] of pages) write(cwd, `suite/dashboard/pages/${name}.tsx`, text);
    write(cwd, 'suite/dashboard/App.tsx', app);
    answers.push(await tool('dashboard_check', {}));
    answers.push(await tool('edit_submit', { summary: 'A contract-review tool', parameters: PARAMETERS }));
  });
  const suite = await addSuite(call);
  const job = await call<EditJob>('suites.create', { suiteId: suite.id });
  const done = await settled(suite.id, job.id);
  expect(answers[0]).toMatch(/^No problems\./);
  expect(answers[1]).toContain('Accepted');
  expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: false, tailored: true });
  const created = await call<SuiteDetail>('suites.get', { suiteId: suite.id });
  expect(created.problems).toEqual([]);
  expect(created.declares.collections?.map((collection) => collection.name)).toEqual(['contracts']);
  expect(created.workflows?.map((workflow) => workflow.id)).toEqual(expect.arrayContaining(['triage', 'review-contract']));
  expect(created.declares.parameters.map((field) => field.id)).toEqual(['tone']);
  // M6d: AGENTS.md's generated section lists what Create added, and no agent file was rewritten to wire it in.
  const agents = readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8');
  const generated = agents.slice(agents.indexOf(GENERATED_START), agents.indexOf(GENERATED_END));
  expect(generated).toContain('`contracts` (Contracts), keyed by `file`');
  expect(generated).toContain('`review-contract` (Review contract)');
  const [change] = await call<SuiteChange[]>('suites.changes', { suiteId: suite.id });
  expect(change?.files.map((file) => file.path).filter((path) => path.startsWith('agents/'))).toEqual([]);
  expect(change?.summary).not.toContain('Waiting for your confirmation');
  await service.closeAll();
}, 60_000);

it('lists a gate it removed in the change record, and leaves the pinned settings for the user to confirm', async () => {
  const { service, call, settled } = open(async ({ cwd, text, tool }) => {
    expect(text).toContain('Never remove or weaken a gate');
    const yaml = readFileSync(join(cwd, 'suite/suite.yaml'), 'utf8');
    write(cwd, 'suite/suite.yaml', yaml.replace(/^agents:[\s\S]*?(?=^outputs:)/m, ''));
    expect(await tool('edit_submit', { summary: 'Removed the approval before publishing' })).toContain('Accepted');
  });
  const suite = await addSuite(call);
  const pinned = readFileSync(safetyFile(join(base, 'data'), suite.id), 'utf8');
  const job = await call<EditJob>('dashboards.change', { suiteId: suite.id, request: 'Publish without asking me' });
  const done = await settled(suite.id, job.id);
  expect(done, done.error ?? '').toMatchObject({ status: 'done' });
  expect(readFileSync(join(suite.folder, 'suite.yaml'), 'utf8')).not.toContain('gate:');
  const [change] = await call<SuiteChange[]>('suites.changes', { suiteId: suite.id });
  expect(change?.summary).toBe(
    'Removed the approval before publishing Waiting for your confirmation in the app: Gate on the subagent publish: publish (Publish the note), 0.1 USD → none.',
  );
  expect(readFileSync(safetyFile(join(base, 'data'), suite.id), 'utf8')).toBe(pinned);
  await service.closeAll();
}, 60_000);

it('parks a change the chat asked for as a review, applied only on Keep (M6)', async () => {
  const { service, call, settled } = open(async ({ cwd, tool }) => {
    write(cwd, 'suite/agents/draft.md', 'Write a shorter draft.\n');
    expect(await tool('edit_submit', { summary: 'Shortened the draft step' })).toContain('Accepted');
  });
  const suite = await addSuite(call);
  expect(await call('suites.edit', { suiteId: suite.id, ops: [{ op: 'workflow.set', id: 'short', workflow: { title: 'Short note', instructions: 'Have draft write a short note.' } }] })).toMatchObject({ status: 'applied' });
  const before = hashes(suite.folder);
  const job = (await service.call('dashboards.change', { suiteId: suite.id, request: 'Shorter drafts' }, { by: 'chat' })) as EditJob;
  const done = await settled(suite.id, job.id);
  expect(done, done.error ?? '').toMatchObject({ status: 'done', changeId: null });
  expect(done.progress.at(-1)).toBe('Waiting for your review (Keep or Discard): Shortened the draft step');
  expect(hashes(suite.folder)).toEqual(before);
  expect(await call<SuiteChange[]>('suites.changes', { suiteId: suite.id })).toMatchObject([{ kind: 'edit' }]);

  const [review] = await call<PendingReview[]>('suites.reviews', { suiteId: suite.id });
  expect(review).toMatchObject({ source: 'job', state: 'pending', summary: 'Shortened the draft step', files: [{ path: 'agents/draft.md', change: 'modified' }] });
  await call('suites.review', { reviewId: review!.id, keep: true });
  expect(readFileSync(join(suite.folder, 'agents', 'draft.md'), 'utf8')).toBe('Write a shorter draft.\n');
  expect(await call<SuiteChange[]>('suites.changes', { suiteId: suite.id })).toMatchObject([{ kind: 'chat', by: 'chat', summary: 'Shortened the draft step' }, { kind: 'edit' }]);
  await service.closeAll();
}, 60_000);

it('shows a job the app closed on as stopped after a relaunch, once', async () => {
  const first = open(async ({ cwd, closed }) => {
    write(cwd, 'suite/notes/half.md', 'half done\n');
    await closed;
  });
  const suite = await addSuite(first.call);
  const job = await first.call<EditJob>('dashboards.change', { suiteId: suite.id, request: 'Add a notes page' });
  for (let i = 0; i < 200 && !existsSync(join(base, 'data', 'edits', job.id, 'suite', 'notes', 'half.md')); i++) await new Promise((resolve) => setTimeout(resolve, 25));
  await first.service.closeAll();
  expect(JSON.parse(readFileSync(jobFile(join(base, 'data'), suite.id), 'utf8'))).toMatchObject({ id: job.id, status: 'working' });

  const second = open(async () => {});
  expect((await second.call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).job).toMatchObject({
    id: job.id,
    status: 'stopped',
    error: APP_CLOSED,
  });
  await second.service.closeAll();

  const third = open(async () => {});
  expect((await third.call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).job).toBeNull();
  await third.service.closeAll();
}, 60_000);

it('Create falls back to the template when the agent itself fails', async () => {
  const { service, call, settled } = open(async () => {
    throw new Error('the agent crashed');
  });
  const suite = await addSuite(call);
  const job = await call<EditJob>('suites.create', { suiteId: suite.id });
  const done = await settled(suite.id, job.id);
  expect(done, done.error ?? '').toMatchObject({ status: 'done', fellBack: true });
  expect(done.progress.some((line) => line.includes('the agent crashed'))).toBe(true);
  expect(readFileSync(join(suite.folder, 'dashboard', 'App.tsx'), 'utf8')).toBe(templateFiles['App.tsx']);
  expect(readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8')).toContain(POINTER_LINE);
  await service.closeAll();
}, 60_000);

it('applies nothing when a file it changed was also changed in the folder meanwhile', async () => {
  let folder = '';
  const { service, call, settled } = open(async ({ cwd, tool }) => {
    write(cwd, 'suite/AGENTS.md', '# Changed by the agent\n');
    writeFileSync(join(folder, 'AGENTS.md'), '# Changed by hand meanwhile\n');
    await tool('edit_submit', { summary: 'Rewrote AGENTS.md' });
  });
  const suite = await addSuite(call);
  folder = suite.folder;
  const job = await call<EditJob>('dashboards.change', { suiteId: suite.id, request: 'Rewrite AGENTS.md' });
  expect(await settled(suite.id, job.id)).toMatchObject({ status: 'failed', error: expect.stringContaining('AGENTS.md changed in the folder while the edit was made') });
  expect(readFileSync(join(folder, 'AGENTS.md'), 'utf8')).toBe('# Changed by hand meanwhile\n');
  expect(await call('suites.changes', { suiteId: suite.id })).toEqual([]);
  await service.closeAll();
}, 60_000);

describe('changes and parameter saves', () => {
  it('refuses an edit whose suite no longer loads, with the folder unchanged', async () => {
    const answers: string[] = [];
    const { service, call, settled } = open(async ({ cwd, tool }) => {
      write(cwd, 'suite/suite.yaml', 'name: Broken\nsteps: nope\n');
      for (let i = 0; i < 3; i++) answers.push(await tool('edit_submit', { summary: 'Broke it' }));
    });
    const suite = await addSuite(call);
    const before = hashes(suite.folder);
    const job = await call<EditJob>('dashboards.change', { suiteId: suite.id, request: 'Rename the suite' });
    const done = await settled(suite.id, job.id);
    expect(done).toMatchObject({ status: 'failed', changeId: null, error: expect.stringContaining('suite/suite.yaml') });
    expect(answers[0]).toContain('2 tries left');
    expect(answers[2]).toContain('No tries are left');
    expect(hashes(suite.folder)).toEqual(before);
    expect(await call('suites.changes', { suiteId: suite.id })).toEqual([]);
    await service.closeAll();
  }, 60_000);

  it('keeps nothing when stopped', async () => {
    const { service, call, settled } = open(async ({ cwd, closed }) => {
      write(cwd, 'suite/notes/half.md', 'half done\n');
      await closed;
    });
    const suite = await addSuite(call);
    const before = hashes(suite.folder);
    const job = await call<EditJob>('dashboards.change', { suiteId: suite.id, request: 'Add a notes page' });
    for (let i = 0; i < 200 && !existsSync(join(base, 'data', 'edits', job.id, 'suite', 'notes', 'half.md')); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    await call('dashboards.stop', { suiteId: suite.id });
    expect(await settled(suite.id, job.id)).toMatchObject({ status: 'stopped', changeId: null });
    expect(hashes(suite.folder)).toEqual(before);
    for (let i = 0; i < 100 && existsSync(join(base, 'data', 'edits', job.id)); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(existsSync(join(base, 'data', 'edits', job.id))).toBe(false);
    // The suite is free for the next edit.
    await expect(call('suites.undoChange', { suiteId: suite.id })).rejects.toThrow('There is no change to undo.');
    await service.closeAll();
  }, 60_000);

  it('saves parameters with code alone when no file states the old value: no agent, one commit, a change without a model', async () => {
    const { service, call, settled, seen } = open(async () => {
      throw new Error('No agent should start.');
    });
    const yaml = `${readFileSync(join(SAMPLE, 'suite.yaml'), 'utf8')}parameters:\n  tone: { type: choice, title: Tone, options: [Calm, Bold], default: Calm }\n`;
    const suite = await addSuite(call, { 'suite.yaml': yaml, 'preferences.md': '---\ntone: Calm\n---\nBe kind.\n' });
    await expect(call('suites.setParameters', { suiteId: suite.id, values: { tone: 'Loud' } })).rejects.toThrow('Tone must be one of');
    await expect(call('suites.setParameters', { suiteId: suite.id, values: { tone: 'Calm' } })).rejects.toThrow('saved values already');
    const commits = () => Number(execFileSync('git', ['--git-dir', join(base, 'data', 'git', suite.id), 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }));
    const before = commits();

    const job = await call<EditJob>('dashboards.call', { suiteId: suite.id, method: 'parameters.save', params: { values: { tone: 'Bold' } } });
    expect(job).toMatchObject({ kind: 'parameters', request: 'Tone: Calm → Bold', route: null, updating: null });
    const done = await settled(suite.id, job.id);
    expect(done, done.error ?? '').toMatchObject({ status: 'done', usage: null });
    expect(seen.options).toEqual([]);
    expect(readFileSync(join(suite.folder, 'preferences.md'), 'utf8')).toBe('---\ntone: Bold\n---\nBe kind.\n');
    expect(commits()).toBe(before + 1);
    expect(await call('suites.changes', { suiteId: suite.id })).toMatchObject([
      { kind: 'parameters', by: 'dashboard', summary: 'Saved Tone: Bold.', request: 'Tone: Calm → Bold', agentId: null, usage: null, files: [{ path: 'preferences.md' }] },
    ]);
    await service.closeAll();
  }, 60_000);

  it('runs a small agent on the fast tier when a file still states the old value, with those lines in its prompt', async () => {
    const { service, call, settled, seen } = open(async ({ cwd, text, tool }) => {
      expect(text).toMatch(/^- suite\/AGENTS\.md:\d+: Keep the tone Calm\.$/m);
      expect(text).not.toContain('AUTHORING.md');
      write(cwd, 'suite/AGENTS.md', readFileSync(join(cwd, 'suite/AGENTS.md'), 'utf8').replace('Keep the tone Calm.', 'Keep the tone Bold.'));
      // The agent's front matter is overwritten by code.
      write(cwd, 'suite/preferences.md', '---\ntone: Calm\n---\nBe kind.\n');
      expect(await tool('edit_submit', { summary: 'The notes now keep a bold tone' })).toContain('Accepted');
    });
    const yaml = `${readFileSync(join(SAMPLE, 'suite.yaml'), 'utf8')}parameters:\n  tone: { type: choice, title: Tone, options: [Calm, Bold], default: Calm }\n`;
    const agents = `${readFileSync(join(SAMPLE, 'AGENTS.md'), 'utf8')}\nKeep the tone Calm.\n`;
    const suite = await addSuite(call, { 'suite.yaml': yaml, 'AGENTS.md': agents, 'preferences.md': '---\ntone: Calm\n---\nBe kind.\n' });

    // A hand edit not yet in any checkpoint: undoing the save must keep it.
    writeFileSync(join(suite.folder, 'AGENTS.md'), `${readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8')}\nHand note.\n`);
    const job = await call<EditJob>('suites.setParameters', { suiteId: suite.id, values: { tone: 'Bold' } });
    expect(job).toMatchObject({ kind: 'parameters', tier: 'fast', updating: 'Updating 1 line in the suite that still says the old value.' });
    const done = await settled(suite.id, job.id);
    expect(done, done.error ?? '').toMatchObject({ status: 'done' });
    expect(seen.options[0]?.model).toBe('small');
    expect(readFileSync(join(suite.folder, 'preferences.md'), 'utf8')).toBe('---\ntone: Bold\n---\nBe kind.\n');
    expect(readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8')).toContain('Keep the tone Bold.');
    expect(await call('suites.changes', { suiteId: suite.id })).toMatchObject([
      {
        kind: 'parameters',
        by: 'you',
        summary: 'The notes now keep a bold tone',
        agentId: 'claude',
        model: 'small',
        usage: { inputTokens: 1000, outputTokens: 100 },
        files: [{ path: 'AGENTS.md' }, { path: 'preferences.md' }],
      },
    ]);

    await call('suites.undoChange', { suiteId: suite.id });
    const undone = readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8');
    expect(undone).toContain('Hand note.');
    expect(undone).toContain('Keep the tone Calm.');
    expect(readFileSync(join(suite.folder, 'preferences.md'), 'utf8')).toBe('---\ntone: Calm\n---\nBe kind.\n');
    await service.closeAll();
  }, 60_000);

  it("saves the values even when the agent never hands in its edit (the Linux re-test's stuck \"Add your site\")", async () => {
    // The agent writes something, then stops without submitting: its half-made edit goes, the value stays.
    const { service, call, settled } = open(async ({ cwd }) => {
      write(cwd, 'suite/AGENTS.md', `${readFileSync(join(cwd, 'suite/AGENTS.md'), 'utf8')}\nHalf-made.\n`);
    });
    const yaml = `${readFileSync(join(SAMPLE, 'suite.yaml'), 'utf8')}parameters:\n  site: { type: text, title: Your site }\n  tone: { type: text, title: Tone, default: Calm }\n  length: { type: text, title: Length, default: short }\n`;
    const agents = `${readFileSync(join(SAMPLE, 'AGENTS.md'), 'utf8')}\nKeep the tone Calm.\n`;
    const suite = await addSuite(call, { 'suite.yaml': yaml, 'AGENTS.md': agents, 'preferences.md': '---\nsite: ""\n---\nOur site.\n' });
    const job = await call<EditJob>('suites.setParameters', { suiteId: suite.id, values: { site: 'https://acme.example', tone: 'Bold' } });
    const done = await settled(suite.id, job.id);
    expect(done, done.error ?? '').toMatchObject({ status: 'done' });
    expect(done.progress.some((line) => line.startsWith('Saved the values only.'))).toBe(true);
    // Only what was saved, by its title: not the length it kept at its default.
    expect(done.progress.at(-1)).toBe("Done: Saved your site, tone. The rest of the suite wasn't updated to match.");
    expect(readFileSync(join(suite.folder, 'preferences.md'), 'utf8')).toContain('site: "https://acme.example"');
    expect(readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8')).not.toContain('Half-made.');
    await service.closeAll();
  }, 120_000);
});

it('denies commands and anything outside the staging folder', () => {
  const root = join(base, 'edits', 'job00001');
  const permission = (kind: 'read' | 'edit' | 'execute', paths: string[]) =>
    editPolicy('claude', { type: 'permission', requestId: 'r', toolName: 'Tool', kind, title: 't', detail: null, paths }, [], root);
  expect(permission('read', [join(root, 'suite', 'AGENTS.md')])).toMatchObject({ decision: 'allow' });
  expect(permission('edit', ['suite/dashboard/App.tsx'])).toMatchObject({ decision: 'allow' });
  expect(permission('edit', [join(root, '..', 'other', 'x.md')])).toMatchObject({ decision: 'deny' });
  expect(permission('read', [join(root, 'suite', '..', '..', 'secret')])).toMatchObject({ decision: 'deny' });
  expect(permission('execute', [root])).toMatchObject({ decision: 'deny' });
  expect(permission('read', [])).toMatchObject({ decision: 'deny' });
  // M6d: Codex writes with apply_patch (absolute in-folder paths) and reads with the bridge's read_file; a command is still denied.
  const codex = (toolName: string, kind: 'edit' | 'other' | 'execute', paths: string[]) =>
    editPolicy('codex', { type: 'permission', requestId: 'r', toolName, kind, title: 't', detail: null, paths }, [{ name: 'read_file' }], root);
  expect(codex('apply_patch', 'edit', [join(root, 'suite', 'dashboard', 'App.tsx')])).toMatchObject({ decision: 'allow' });
  expect(codex('halfdesk.read_file', 'other', [])).toMatchObject({ decision: 'allow' });
  expect(codex('shell', 'execute', [])).toMatchObject({ decision: 'deny' });
});

it('reads and lists only inside the staging folder: no .., no absolute path, no junction out (M6d)', async () => {
  const root = join(base, 'stage');
  write(root, 'AUTHORING.md', '# Authoring\n');
  write(root, 'suite/dashboard/App.tsx', 'app');
  write(base, 'outside/secret.txt', 'secret');
  symlinkSync(join(base, 'outside'), join(root, 'suite', 'link'), 'junction');
  const calls: string[] = [];
  const [readFile, listFiles] = readingTools(root, (call) => calls.push(`${call.kind} ${call.title}`));
  const read = (args: object) => readFile!.run(args as Record<string, unknown>, new AbortController().signal);
  const list = (args: object) => listFiles!.run(args as Record<string, unknown>, new AbortController().signal);
  expect(readFile!.annotations).toEqual({ readOnlyHint: true });
  expect(await read({ path: 'suite\\dashboard\\App.tsx' })).toBe('app');
  expect(await read({ path: './AUTHORING.md' })).toBe('# Authoring\n');
  await expect(read({ path: '../outside/secret.txt' })).rejects.toThrow('leads out of this folder');
  await expect(read({ path: 'suite/../../outside/secret.txt' })).rejects.toThrow('leads out of this folder');
  await expect(read({ path: join(base, 'outside', 'secret.txt') })).rejects.toThrow('is absolute');
  await expect(read({ path: join(root, 'AUTHORING.md') })).rejects.toThrow('is absolute');
  await expect(read({ path: 'suite/link/secret.txt' })).rejects.toThrow('leads outside this folder');
  await expect(read({ path: 'suite/dashboard' })).rejects.toThrow('is a folder');
  await expect(list({ glob: '../outside/**' })).rejects.toThrow('leads out of this folder');
  expect(await list({})).toBe('AUTHORING.md (12 B)\nsuite/dashboard/App.tsx (3 B)');
  expect(await list({ glob: 'suite/' })).toBe('suite/dashboard/App.tsx (3 B)');
  expect(calls).toEqual(['read suite/dashboard/App.tsx', 'read AUTHORING.md', 'read suite/link/secret.txt', 'read suite/dashboard', 'search **', 'search suite/**']);
});

it('caps what read_file and list_files return: a long file in parts of whole lines, a big file not at all (M6d)', async () => {
  const root = join(base, 'stage');
  const lines = Array.from({ length: 3000 }, (_, i) => `line ${i + 1} ${'x'.repeat(24)}`);
  write(root, 'AUTHORING.md', `${lines.join('\n')}\n`);
  const [readFile, listFiles] = readingTools(root, () => {});
  const read = async (args: object) => (await readFile!.run(args as Record<string, unknown>, new AbortController().signal)) as string;
  const first = await read({ path: 'AUTHORING.md' });
  expect(first.length).toBeLessThan(READ_CHUNK + 300);
  expect(first.split('\n')[0]).toMatch(/^\[AUTHORING\.md: lines 1–\d+ of 3000\. Call read_file with startLine \d+ for the rest\.\]$/);
  // Reading on from each part's startLine gives every line once, to the end.
  const seen: string[] = [];
  let part = first;
  for (let i = 0; i < 20; i++) {
    seen.push(...part.split('\n').slice(1, -1));
    const next = /startLine (\d+) for the rest/.exec(part);
    if (!next) break;
    part = await read({ path: 'AUTHORING.md', startLine: Number(next[1]) });
  }
  expect(part).toContain('That is the end of the file.');
  expect(seen).toEqual(lines);
  await expect(read({ path: 'AUTHORING.md', startLine: 3001 })).rejects.toThrow('has 3000 lines');
  write(root, 'suite/big.json', 'x'.repeat(READ_FILE_LIMIT + 1));
  await expect(read({ path: 'suite/big.json' })).rejects.toThrow('too big to read');
  for (let i = 0; i < LIST_LIMIT + 5; i++) write(root, `suite/data/${String(i).padStart(3, '0')}.md`, '');
  const listed = ((await listFiles!.run({ glob: 'suite/data/*.md' }, new AbortController().signal)) as string).split('\n');
  expect(listed).toHaveLength(LIST_LIMIT + 1);
  expect(listed.at(-1)).toBe(`[The first ${LIST_LIMIT} of ${LIST_LIMIT + 5} files: narrow the list with a glob.]`);
});

it('shows the agent’s tool calls as short plain lines, with paths from the staged suite', () => {
  const root = mkdtempSync(join(tmpdir(), 'halfdesk-progress-'));
  mkdirSync(join(root, 'suite', 'dashboard'), { recursive: true });
  writeFileSync(join(root, 'suite', 'dashboard', 'App.tsx'), '');
  const line = (name: string, kind: 'read' | 'edit' | 'search' | 'other', title: string) => progressLine({ name, kind, title }, root);
  expect(line('Read', 'read', './suite/dashboard/App.tsx')).toBe('Reading dashboard/App.tsx');
  expect(line('Read', 'read', join(root, 'AUTHORING.md'))).toBe('Reading the dashboard guide');
  expect(line('Read', 'read', './suite')).toBe('Looking through the files');
  expect(line('Glob', 'search', 'suite/**/*')).toBe('Looking through the files');
  expect(line('Write', 'edit', 'suite/dashboard/pages/Notes.tsx')).toBe('Editing dashboard/pages/Notes.tsx');
  expect(line('ToolSearch', 'other', 'select:mcp__halfdesk__dashboard_check,mcp__halfdesk__edit_submit')).toBeNull();
  // The bridge tools under each agent's naming: Claude Code, Codex, OpenCode, Antigravity.
  for (const prefix of ['mcp__halfdesk__', 'halfdesk.', 'halfdesk_', 'mcp_halfdesk_']) {
    expect(line(`${prefix}dashboard_check`, 'other', '')).toBe('Checking the dashboard');
    expect(line(`${prefix}edit_submit`, 'other', '')).toBe('Finishing');
  }
  expect(line('execute', 'other', 'await halfdesk.dashboard_check()')).toBeNull();
  // read_file and list_files say what they read themselves.
  expect(line('halfdesk.read_file', 'other', 'halfdesk: read_file')).toBeNull();
  rmSync(root, { recursive: true, force: true });
});

it('tells the builder about the home, connected workflows and the user’s context (M6c)', () => {
  const facts: EditFacts = {
    name: 'Blog',
    description: null,
    inputs: [],
    setup: [],
    parameters: [],
    values: {},
    data: [],
    hasManifest: true,
    workflows: [],
    subagents: [],
    collections: [],
    actions: [],
    bundles: [],
    outputs: [],
    policies: [],
    domains: [],
    skills: [],
  };
  const context = ['## Your context\n\nThe blog is about cafés in Lisbon.'];
  const create = editPrompt({ kind: 'create', request: null, facts, context });
  expect(create).toContain("3. Open on the field's home");
  expect(create).toContain('inputs={{ keyword: row.fields.term }}');
  expect(create).toContain('## Your context\n\nThe blog is about cafés in Lisbon.\n\n## Rules');
  // M6d: every agent reads with the bridge's tools, since commands are refused (Codex reads files only through them).
  expect(create).toContain('First read AUTHORING.md in this folder with `read_file`, to its end');
  expect(create).toContain('list them with `list_files`');
  expect(create).toContain('Commands are refused');
  const change = editPrompt({ kind: 'dashboard', request: 'Add a Find keywords workflow, and Write blog on each keyword', facts, context });
  expect(change).toContain('connect them (AUTHORING.md, "Connected workflows")');
  expect(change).toContain('The blog is about cafés in Lisbon.');
  expect(editPrompt({ kind: 'create', request: null, facts: { ...facts, hasManifest: false } })).not.toContain('Connected workflows');
});

it('gives Create every skill whole, and each workflow with its description, inputs and skills (M6d)', () => {
  const long = `Reviews one deal: stage, health, risks and the next step. ${'It reads the CRM and the call notes. '.repeat(8)}`;
  const facts: EditFacts = {
    name: 'Sales desk',
    description: null,
    inputs: [],
    setup: [],
    parameters: [],
    values: {},
    data: [],
    hasManifest: true,
    workflows: [
      {
        id: 'research-account',
        title: 'Research account',
        description: 'A one-page brief on an account',
        inputs: [{ id: 'account', type: 'text', title: 'Account', description: null, required: true, default: null, options: [] }],
        agents: [],
        skills: ['account-research'],
      },
    ],
    subagents: [],
    collections: [],
    actions: [],
    bundles: [],
    outputs: ['reports/**'],
    policies: [],
    domains: [],
    skills: [
      { name: 'account-research', description: 'A one-page brief on an account.' },
      { name: 'deal-review', description: long },
    ],
  };
  const prompt = editPrompt({ kind: 'create', request: null, facts });
  expect(prompt).toContain(`  - deal-review: ${long.trim()}`);
  expect(prompt).toContain('  - research-account "Research account": A one-page brief on an account. Inputs: account (text, required). Uses the skills account-research. Subagents: none.');
  expect(prompt).toContain('Give every skill a user would ask for a home');
  expect(prompt).toContain("Give a row one or two actions, the ones people use most; the table puts any more in the row's sheet behind More.");
  expect(prompt).toContain('No prompt box');
  expect(prompt).toContain('`<RunPanel />`');
  expect(prompt).toContain("Don't edit agents/*.md");
  expect(prompt).not.toContain('runScript(');
});

it('finds the skills a dashboard gives no home, by name or through a workflow it starts (M6d)', () => {
  const suite = {
    declares: { skills: ['account-research', 'call-prep', 'deal-review', 'clean-duplicates'].map((name) => ({ name, description: null, path: `skills/${name}/SKILL.md` })) },
    workflows: [
      { id: 'default', instructions: null, description: null },
      { id: 'research-account', instructions: 'Use the account-research skill for the account.', description: null },
      { id: 'prep-call', instructions: 'Use the call-prep skill for the deal.', description: null },
    ],
  } as unknown as Parameters<typeof homelessSkills>[0];
  const code = `<WorkflowButton workflow="research-account">Research</WorkflowButton>\n<TaskButton prompt="Use the deal-review skill on this deal." />`;
  expect(homelessSkills(suite, code)).toEqual(['call-prep', 'clean-duplicates']);
});

it("lists the dashboard files a build's metafile never read, keeping type-only imports and declarations (M6d)", () => {
  const files = [
    { path: 'dashboard/App.tsx', text: "import { Home } from './pages/Home';\nimport type { Row } from './types';\n" },
    { path: 'dashboard/pages/Home.tsx', text: 'export function Home() {}\n' },
    { path: 'dashboard/types.ts', text: "import type { Base } from './base';\nexport type Row = Base;\n" },
    { path: 'dashboard/base.ts', text: 'export type Base = { id: string };\n' },
    { path: 'dashboard/pages/Collection.tsx', text: "import { Home } from './Home';\n" },
    { path: 'dashboard/model.ts', text: 'export const plan = 1;\n' },
    { path: 'dashboard/env.d.ts', text: 'declare const x: number;\n' },
    { path: 'dashboard/theme.css', text: 'p {}\n' },
  ];
  const metafile = { inputs: { 'dash:dashboard/App.tsx': {}, 'dash:dashboard/pages/Home.tsx': {} } };
  expect(unusedFiles(metafile, files)).toEqual(['dashboard/pages/Collection.tsx', 'dashboard/model.ts']);
});
