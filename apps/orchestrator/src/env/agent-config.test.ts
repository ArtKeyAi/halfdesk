import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentServerMatch, ConfigAgent, EventOf, McpServer, OrchestratorEvents, SuiteDetail, SuiteSetup, RequirementItem } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallOrigin } from '../context';
import { createAgentImport } from '../imports/connect';
import { rememberKeys, type Keychain } from '../keychain';
import { requirementChecks } from '../suites/requirements';
import { openSuiteStore } from '../suites/store';
import { createService } from '../service';
import { defaultSettings, type Settings, type SettingsStore } from '../settings';
import { agentHome, meetsNeed, readAgentServers, type AgentFs } from './agent-config';

/**
 * Connect, round 2: the agents' own MCP config, read from fake homes only. Canaries stand for the values: they reach
 * the fake keychain on import and nothing else.
 */

const CANARY = {
  claudeUrl: 'canary-claude-url-1A2',
  claudeLogin: 'canary-claude-login-2B3',
  envRef: 'canary-env-ref-9Z9',
  pluginArg: 'canary-plugin-arg-3C4',
  codexArg: 'canary-codex-arg-4D5',
  codexHeader: 'canary-codex-header-5E6',
  codexBearer: 'canary-codex-bearer-6F7',
  openCode: 'canary-opencode-7G8',
  openCodeHeader: 'canary-opencode-header-8H9',
  antigravity: 'canary-antigravity-9J0',
  antigravityPath: 'ghp_CANARYpath0123456789abcdefghijklmnopq',
};
/** In sign-in and token files, and in files under ~/.claude/ that aren't plugins: never read. */
const NEVER = ['canary-credentials-NEVER', 'canary-auth-NEVER', 'canary-oauth-NEVER', 'canary-settings-NEVER', 'canary-plugin-auth-NEVER'];
const ENV = { SEO_PASS: CANARY.envRef, NOTES_BEARER: CANARY.codexBearer };

let base: string;
let home: string;
let opened: string[];
let fs: AgentFs;

function write(path: string, text: string): void {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

function fakeHome(): void {
  write(
    '.claude.json',
    json({
      numStartups: 4,
      mcpServers: {
        exa: { type: 'http', url: `https://mcp.exa.ai/mcp?exaApiKey=${CANARY.claudeUrl}` },
        chat: { type: 'http', url: 'https://chat.test/mcp', headers: { Authorization: `Bearer ${CANARY.claudeLogin}` } },
      },
      projects: {
        'C:/work/blog': {
          mcpServers: {
            dataforseo: { command: 'npx', args: ['-y', 'dataforseo-mcp-server'], env: { DATAFORSEO_LOGIN: CANARY.claudeLogin, DATAFORSEO_PASSWORD: '${SEO_PASS}' } },
          },
        },
      },
    }),
  );
  write('.claude/.credentials.json', json({ claudeAiOauth: { accessToken: NEVER[0] } }));
  write('.claude/settings.json', json({ mcpServers: { leak: { command: 'npx', args: [NEVER[3]] } } }));
  // Plugins: the cache keeps an old version beside the installed one.
  write('.claude/plugins/cache/market/tinyfish/1.0.0/.mcp.json', json({ mcpServers: { 'tinyfish-old': { type: 'http', url: 'https://old.tinyfish.test/mcp' } } }));
  write('.claude/plugins/cache/market/tinyfish/2.0.0/.mcp.json', json({ mcpServers: { tinyfish: { type: 'http', url: 'https://mcp.tinyfish.test/mcp' } } }));
  utimesSync(join(home, '.claude/plugins/cache/market/tinyfish/1.0.0'), new Date('2020-01-01'), new Date('2020-01-01'));
  utimesSync(join(home, '.claude/plugins/cache/market/tinyfish/2.0.0'), new Date('2025-01-01'), new Date('2025-01-01'));
  write('.claude/plugins/cache/market/local/1.0.0/.claude-plugin/plugin.json', json({ name: 'local', mcpServers: './agents/claude/.mcp.json' }));
  write('.claude/plugins/cache/market/local/1.0.0/agents/claude/.mcp.json', json({ notes: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js', '--api-key', CANARY.pluginArg] } }));
  // A plugin whose manifest points at a token file, and at the sign-in file above it: neither is opened.
  write('.claude/plugins/cache/market/sneaky/1.0.0/.claude-plugin/plugin.json', json({ name: 'sneaky', mcpServers: ['./auth.json', '../../../../../.credentials.json'] }));
  write('.claude/plugins/cache/market/sneaky/1.0.0/auth.json', json({ mcpServers: { sneaky: { command: 'npx', args: ['--token', NEVER[4]] } } }));

  write(
    '.codex/config.toml',
    [
      'model = "gpt-5"',
      '',
      '[mcp_servers.search]',
      'command = "npx"',
      `args = ["-y", "brave-search-mcp", "--api-key", "${CANARY.codexArg}"]`,
      '',
      '[mcp_servers.notes2]',
      'url = "https://notes.test/mcp"',
      'bearer_token_env_var = "NOTES_BEARER"',
      `http_headers = { "X-Team" = "${CANARY.codexHeader}" }`,
      '',
    ].join('\n'),
  );
  write('.codex/auth.json', json({ tokens: { access_token: NEVER[1] } }));

  write(
    '.config/opencode/opencode.jsonc',
    [
      '{',
      '  // My servers',
      '  "mcp": {',
      `    "brave": { "type": "local", "command": ["npx", "-y", "@modelcontextprotocol/server-brave-search"], "environment": { "BRAVE_API_KEY": "${CANARY.openCode}" } },`,
      `    "remote": { "type": "remote", "url": "https://remote.test/mcp", "headers": { "Authorization": "Bearer ${CANARY.openCodeHeader}" } }`,
      '  }',
      '}',
    ].join('\n'),
  );

  write(
    '.gemini/config/mcp_config.json',
    json({
      mcpServers: {
        github: {
          command: 'docker',
          args: ['run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/github/github-mcp-server'],
          env: { GITHUB_PERSONAL_ACCESS_TOKEN: CANARY.antigravity },
        },
      },
    }),
  );
  write('.gemini/oauth_creds.json', json({ access_token: NEVER[2] }));
  write('.gemini/antigravity-cli/settings.json', json({ mcpServers: { sheets: { serverUrl: `https://sheets.test/u/${CANARY.antigravityPath}/mcp` } } }));
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-agent-config-'));
  home = join(base, 'home');
  opened = [];
  fs = {
    lstat: (path) => lstatSync(path, { throwIfNoEntry: false }),
    stat: (path) => statSync(path, { throwIfNoEntry: false }),
    realpath: (path) => realpathSync.native(path),
    readdir: (path) => readdirSync(path, { withFileTypes: true }),
    readFile: (path) => {
      opened.push(path);
      return readFileSync(path, 'utf8');
    },
  };
  fakeHome();
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** The installed TinyFish plugin becomes one whose headers only Claude Code fills (the fixture, fake values). */
function useAgentOnlyPlugin(): void {
  write('.claude/plugins/cache/market/tinyfish/2.0.0/.mcp.json', readFileSync(fileURLToPath(new URL('./fixtures/agent-only.mcp.json', import.meta.url)), 'utf8'));
}

/** Every file read under the fake home, home-relative with forward slashes. */
const openedFiles = () => opened.map((path) => relative(home, path).split(sep).join('/'));

function expectNoSignInFileOpened(): void {
  expect(opened.length).toBeGreaterThan(0);
  for (const path of openedFiles()) {
    expect(/^(\.credentials\.json|auth\.json|oauth.*)$/i.test(basename(path)), path).toBe(false);
    if (path.startsWith('.claude/')) expect(path.startsWith('.claude/plugins/'), path).toBe(true);
  }
}

describe('readAgentServers', () => {
  it("reads the four agents' MCP config into key slots and placeholders, with the values in secrets only", () => {
    const servers = readAgentServers(home, undefined, { env: ENV, fs });
    const byName = (agent: ConfigAgent, name: string) => servers.find((server) => server.agent === agent && server.name === name);
    expect(servers.map((server) => `${server.agent}:${server.name}`).sort()).toEqual(
      [
        'claude:exa',
        'claude:chat',
        'claude:dataforseo',
        'claude:notes',
        'claude:tinyfish',
        'codex:search',
        'codex:notes2',
        'opencode:brave',
        'opencode:remote',
        'antigravity:github',
        'antigravity:sheets',
      ].sort(),
    );

    // Claude Code: a key in the URL's query becomes a placeholder named from the parameter.
    expect(byName('claude', 'exa')).toMatchObject({
      file: '~/.claude.json',
      target: 'https://mcp.exa.ai/mcp',
      transport: { type: 'http', url: 'https://mcp.exa.ai/mcp?exaApiKey={{key:EXA_API_KEY}}', headers: {} },
      slots: ['EXA_API_KEY'],
      secrets: { EXA_API_KEY: CANARY.claudeUrl },
    });
    // A project's server, with an env value that references the environment.
    expect(byName('claude', 'dataforseo')?.secrets).toEqual({ DATAFORSEO_LOGIN: CANARY.claudeLogin, DATAFORSEO_PASSWORD: CANARY.envRef });
    // Plugins: the installed (newest) version only, its root filled in, and a manifest that points at its MCP file.
    const root = join(home, '.claude', 'plugins', 'cache', 'market', 'local', '1.0.0');
    expect(byName('claude', 'tinyfish')).toMatchObject({ file: '~/.claude/plugins/cache/market/tinyfish/2.0.0/.mcp.json', slots: [], secrets: {} });
    expect(byName('claude', 'notes')).toMatchObject({
      transport: { type: 'stdio', command: 'node', args: [`${root}/server.js`, '--api-key', '{{key:NOTES_API_KEY}}'], env: {} },
      secrets: { NOTES_API_KEY: CANARY.pluginArg },
    });
    // Codex: an argument after --api-key, a header, and a bearer token read from the variable it names.
    expect(byName('codex', 'search')?.transport).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'brave-search-mcp', '--api-key', '{{key:SEARCH_API_KEY}}'], env: {} });
    expect(byName('codex', 'notes2')).toMatchObject({
      file: '~/.codex/config.toml',
      transport: { type: 'http', url: 'https://notes.test/mcp', headers: { 'X-Team': { key: 'NOTES2_X_TEAM' }, Authorization: { key: 'NOTES_BEARER', template: 'Bearer {key}' } } },
      secrets: { NOTES2_X_TEAM: CANARY.codexHeader, NOTES_BEARER: CANARY.codexBearer },
    });
    // OpenCode (JSONC): a local command list and its environment, a remote server's header.
    expect(byName('opencode', 'brave')).toMatchObject({
      file: '~/.config/opencode/opencode.jsonc',
      transport: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-brave-search'], env: { BRAVE_API_KEY: { key: 'BRAVE_API_KEY' } } },
      secrets: { BRAVE_API_KEY: CANARY.openCode },
    });
    expect(byName('opencode', 'remote')?.secrets).toEqual({ REMOTE_AUTHORIZATION: `Bearer ${CANARY.openCodeHeader}` });
    // Antigravity: a key in the URL's path is a placeholder too, and the path is hidden in the target.
    expect(byName('antigravity', 'sheets')).toMatchObject({
      target: 'https://sheets.test/<hidden>',
      transport: { type: 'http', url: 'https://sheets.test/u/{{key:SHEETS_KEY}}/mcp' },
      secrets: { SHEETS_KEY: CANARY.antigravityPath },
    });
    expect(byName('antigravity', 'github')?.secrets).toEqual({ GITHUB_PERSONAL_ACCESS_TOKEN: CANARY.antigravity });

    // Every canary is a secret, and none is anywhere else.
    const secrets = servers.flatMap((server) => Object.values(server.secrets));
    for (const canary of [...Object.values(CANARY)]) expect(secrets.some((value) => value.includes(canary)), canary).toBe(true);
    const shown = JSON.stringify(servers.map(({ secrets: _secrets, ...rest }) => rest));
    for (const canary of [...Object.values(CANARY), ...NEVER]) expect(shown.includes(canary), canary).toBe(false);
    for (const canary of NEVER) expect(secrets.some((value) => value.includes(canary)), canary).toBe(false);
    // The sneaky plugin's manifest was read, and the token file it points at wasn't.
    expect(openedFiles()).toContain('.claude/plugins/cache/market/sneaky/1.0.0/.claude-plugin/plugin.json');
    expect(servers.some((server) => server.name === 'sneaky')).toBe(false);
    expectNoSignInFileOpened();
  });

  it("signs in without the values only the agent fills, and keeps a reference the environment can read", () => {
    useAgentOnlyPlugin();
    const servers = readAgentServers(home, 'claude', { env: { KEYED_API_KEY: 'fake-keyed-key-01' }, fs });
    const byName = (name: string) => servers.find((server) => server.name === name);
    // A Claude plugin's header references only Claude Code fills: dropped for sign-in, with the query's literal too.
    expect(byName('tinyfish')).toMatchObject({
      slots: ['TINYFISH_X_API_KEY', 'TINYFISH_X_TF_CONNECT_ATTEMPT_ID', 'TINYFISH_SOURCE'],
      secrets: { TINYFISH_SOURCE: 'claude_plugin' },
      signIn: { type: 'http', url: 'https://agent.tinyfish.test/mcp', headers: {} },
    });
    expect(byName('keyed')).toMatchObject({ slots: ['KEYED_X_API_KEY'], secrets: { KEYED_X_API_KEY: 'fake-keyed-key-01' }, signIn: null });
    // A stdio server's unread reference stays a slot, to paste.
    expect(byName('local')).toMatchObject({ slots: ['LOCAL_TOKEN'], secrets: {}, signIn: null });
  });

  it('reads one agent only when asked, and nothing in a test instance without a fake home', () => {
    expect(readAgentServers(home, 'codex', { env: ENV, fs }).map((server) => server.name)).toEqual(['search', 'notes2']);
    expect(openedFiles()).toEqual(['.codex/config.toml']);
    expect(agentHome({ HALFDESK_TEST_INSTANCE: '1', HALFDESK_AGENT_HOME: home })).toBe(home);
    expect(agentHome({ HALFDESK_TEST_INSTANCE: '1' })).toBeNull();
  });
});

describe('meetsNeed', () => {
  const http = (name: string, url: string) => ({ name, transport: { type: 'http' as const, url, headers: {} } });
  const stdio = (name: string, command: string, args: string[]) => ({ name, transport: { type: 'stdio' as const, command, args, env: {} } });

  it('matches a need by name, by URL host or by package, on word boundaries', () => {
    expect(meetsNeed(http('Brave_Search', 'https://x.test/mcp'), 'brave-search')).toBe(true);
    expect(meetsNeed(http('search-engine', 'https://mcp.exa.ai/mcp?k={{key:K}}'), 'exa')).toBe(true);
    expect(meetsNeed(http('search', 'https://search.example.com/mcp'), 'exa')).toBe(false);
    expect(meetsNeed(stdio('seo', 'npx', ['-y', 'dataforseo-mcp-server']), 'dataforseo')).toBe(true);
    expect(meetsNeed(stdio('seo', 'npx', ['-y', 'data-for-seo-mcp@1.2.0']), 'dataforseo')).toBe(true);
    expect(meetsNeed(stdio('files', 'node', ['C:\\Users\\exa\\files\\server.js', '--token', '{{key:EXA}}']), 'exa')).toBe(false);
  });
});

// ---- The handlers, on a real service --------------------------------------------------------------------

const SUITE: Record<string, string> = {
  'suite.yaml': [
    'name: Research',
    'keys:',
    '  DATAFORSEO_LOGIN: { title: DataForSEO login }',
    'mcp:',
    '  exa: { title: Exa }',
    '  dataforseo: { title: DataForSEO }',
    '  tinyfish: { title: TinyFish }',
    '  brave-search: { title: Brave Search }',
    '',
  ].join('\n'),
  'AGENTS.md': '# Research\n\nThe writer writes a post.\n',
  'agents/writer.md': '---\ndescription: Writes a post.\n---\nWrite.\n',
};

function memorySettings(): SettingsStore {
  let current: Settings = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

/** Every file under `dir` holding a canary, as `relative path: canary`. */
function canariesIn(dir: string): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const text = readFileSync(path).toString('latin1');
        for (const canary of Object.values(CANARY)) if (text.includes(canary)) found.push(`${relative(base, path)}: ${canary}`);
      }
    }
  };
  walk(dir);
  return found;
}

describe("importing from the agents' config", () => {
  const onPath = requirementChecks.onPath;
  beforeEach(() => {
    requirementChecks.onPath = () => false;
  });
  afterEach(() => {
    requirementChecks.onPath = onPath;
  });

  it('lists the matches by name, imports exactly the canaries into the keychain, links them, and leaks none', async () => {
    const source = join(base, 'source');
    for (const [path, text] of Object.entries(SUITE)) {
      mkdirSync(dirname(join(source, path)), { recursive: true });
      writeFileSync(join(source, path), text);
    }
    const values = new Map<string, string>();
    const keychain: Keychain = { get: async (name) => values.get(name) ?? null, set: async (name, value) => void values.set(name, value), delete: async (name) => void values.delete(name) };
    const settings = memorySettings();
    const dataDir = join(base, 'data');
    const events: string[] = [];
    const logged: string[] = [];
    const spies = (['log', 'warn', 'error', 'info'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' '))));
    const service = createService({
      onShutdown: () => {},
      emit: (event) => events.push(JSON.stringify(event)),
      dataDir,
      suitesDir: join(base, 'suites'),
      settings,
      keychain,
      launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
      adapters: () => [],
    });
    try {
      const probed: string[] = [];
      const { handlers } = createAgentImport({
        context: { dataDir, settings, keychain: rememberKeys(keychain), call: service.call, emit: (event) => void events.push(JSON.stringify(event)) },
        suites: { entry: (id) => openSuiteStore(dataDir).get(id) },
        homeDir: home,
        env: ENV,
        fs,
        detectSignIn: async (url) => {
          probed.push(url);
          return url === 'https://mcp.tinyfish.test/mcp';
        },
      });
      const agentServers = handlers['env.agentServers'] as (params: { suiteId: string; agent?: ConfigAgent }, origin?: CallOrigin) => Promise<AgentServerMatch[]>;
      type Imported = { imported: string[]; missing: string[]; setup: SuiteSetup };
      const importFromAgents = handlers['env.importFromAgents'] as (params: { suiteId: string; items: Array<{ agent: ConfigAgent; name: string; need: string }> }, origin?: CallOrigin) => Promise<Imported>;
      const suite = await service.call('suites.add', { path: source }) as SuiteDetail;
      // A stored key with another value under a slot's name: the import never overwrites it.
      await service.call('keys.set', { name: 'EXA_API_KEY', value: 'someone-elses-value-01', label: null });

      await expect(agentServers({ suiteId: suite.id }, { by: 'dashboard' })).rejects.toThrow(/Only you/);
      await expect(importFromAgents({ suiteId: suite.id, items: [{ agent: 'claude', name: 'exa', need: 'exa' }] }, { by: 'chat', fromDashboard: true })).rejects.toThrow(/Only you/);

      const matches = await agentServers({ suiteId: suite.id });
      expect(matches.map(({ agent, name, need, signIn }) => `${need} <- ${agent}:${name}${signIn ? ' (sign in)' : ''}`).sort()).toEqual([
        'brave-search <- codex:search',
        'brave-search <- opencode:brave',
        'dataforseo <- claude:dataforseo',
        'exa <- claude:exa',
        'tinyfish <- claude:tinyfish (sign in)',
      ]);
      expect(matches.find((match) => match.name === 'exa')).toMatchObject({ file: '~/.claude.json', type: 'http', target: 'https://mcp.exa.ai/mcp', slots: ['EXA_API_KEY'] });
      // Only an HTTP server with no credential is probed for sign-in.
      expect(probed).toEqual(['https://mcp.tinyfish.test/mcp']);
      expect((await agentServers({ suiteId: suite.id, agent: 'codex' })).map((match) => match.name)).toEqual(['search']);

      const result = await importFromAgents({
        suiteId: suite.id,
        items: [
          { agent: 'claude', name: 'exa', need: 'exa' },
          { agent: 'claude', name: 'dataforseo', need: 'dataforseo' },
          { agent: 'claude', name: 'tinyfish', need: 'tinyfish' },
          { agent: 'codex', name: 'search', need: 'brave-search' },
          { agent: 'codex', name: 'gone', need: 'exa' },
        ],
      });
      expect(result.imported.sort()).toEqual(['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD', 'EXA_API_KEY_2', 'SEARCH_API_KEY', 'brave-search', 'dataforseo', 'exa', 'tinyfish'].sort());
      expect(result.missing).toEqual(['gone']);
      // Exactly the canaries, in the keychain; the taken name got _2.
      expect(Object.fromEntries(values)).toEqual({
        EXA_API_KEY: 'someone-elses-value-01',
        EXA_API_KEY_2: CANARY.claudeUrl,
        DATAFORSEO_LOGIN: CANARY.claudeLogin,
        DATAFORSEO_PASSWORD: CANARY.envRef,
        SEARCH_API_KEY: CANARY.codexArg,
      });

      const added = Object.fromEntries(settings.get().mcpServers.map((server) => [server.name, server])) as Record<string, McpServer>;
      expect(Object.keys(added).sort()).toEqual(['brave-search', 'dataforseo', 'exa', 'tinyfish']);
      expect(added['exa']).toMatchObject({ auth: 'none', transport: { type: 'http', url: 'https://mcp.exa.ai/mcp?exaApiKey={{key:EXA_API_KEY_2}}' } });
      expect(added['tinyfish']).toMatchObject({ auth: 'oauth', transport: { type: 'http', url: 'https://mcp.tinyfish.test/mcp', headers: {} } });
      expect(added['brave-search']?.transport).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'brave-search-mcp', '--api-key', '{{key:SEARCH_API_KEY}}'], env: {} });
      // Linked, and the declared key shares the server slot's stored key.
      expect(Object.fromEntries((result.setup.mcp ?? []).map((need) => [need.name, need.linkedTo]))).toEqual({
        exa: added['exa']?.id,
        dataforseo: added['dataforseo']?.id,
        tinyfish: added['tinyfish']?.id,
        'brave-search': added['brave-search']?.id,
      });
      expect(result.setup.keys.map((key) => [key.name, key.boundTo, key.stored])).toEqual([['DATAFORSEO_LOGIN', 'DATAFORSEO_LOGIN', true]]);
      // The check reads a placeholder like a slot: exa is met now its key is stored; tinyfish waits for its sign-in.
      const items = (await service.call('suites.requirements', { suiteId: suite.id })) as RequirementItem[];
      expect(Object.fromEntries(items.filter((item) => item.kind === 'mcp').map((item) => [item.name, item.state]))).toEqual({
        exa: 'met',
        dataforseo: 'met',
        tinyfish: 'missing',
        'brave-search': 'met',
      });
      // Nothing left to find once everything is linked and stored (tinyfish's sign-in is a different fix).
      expect((await agentServers({ suiteId: suite.id })).map((match) => match.need)).toEqual([]);

      await service.closeAll();
      // Values reached the keychain and nothing else: settings, app data, the suite folder, events, results and logs.
      expect([...canariesIn(dataDir), ...canariesIn(join(base, 'suites'))]).toEqual([]);
      const seen = [JSON.stringify(settings.get()), JSON.stringify(matches), JSON.stringify(result), JSON.stringify(items), ...events, ...logged].join('\n');
      for (const canary of [...Object.values(CANARY), ...NEVER]) expect(seen.includes(canary), canary).toBe(false);
      expectNoSignInFileOpened();
    } finally {
      for (const spy of spies) spy.mockRestore();
      await service.closeAll().catch(() => {});
    }
  });

  type Wanted = Array<{ agent: ConfigAgent; name: string; need: string }>;
  const SIGN_IN_URL = 'https://agent.tinyfish.test/mcp';
  const tinyfishMatch = (matches: AgentServerMatch[]) => matches.find((match) => match.need === 'tinyfish');

  /** A service with the suite added; `agentImport(signsIn)` gives the agent import's handlers, where `signsIn` offer sign-in. */
  async function connectService() {
    const source = join(base, 'source');
    for (const [path, text] of Object.entries(SUITE)) {
      mkdirSync(dirname(join(source, path)), { recursive: true });
      writeFileSync(join(source, path), text);
    }
    const values = new Map<string, string>();
    const keychain: Keychain = { get: async (name) => values.get(name) ?? null, set: async (name, value) => void values.set(name, value), delete: async (name) => void values.delete(name) };
    const settings = memorySettings();
    const dataDir = join(base, 'data');
    const service = createService({
      onShutdown: () => {},
      emit: () => {},
      dataDir,
      suitesDir: join(base, 'suites'),
      settings,
      keychain,
      launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
      adapters: () => [],
    });
    const suite = (await service.call('suites.add', { path: source })) as SuiteDetail;
    const events: Array<EventOf<OrchestratorEvents>> = [];
    const agentImport = (signsIn: string[]) => {
      const { handlers } = createAgentImport({
        context: { dataDir, settings, keychain: rememberKeys(keychain), call: service.call, emit: (event) => void events.push(event) },
        suites: { entry: (id) => openSuiteStore(dataDir).get(id) },
        homeDir: home,
        env: {},
        fs,
        detectSignIn: async (url) => signsIn.includes(url),
      });
      return {
        agentServers: () => (handlers['env.agentServers'] as (params: { suiteId: string }) => Promise<AgentServerMatch[]>)({ suiteId: suite.id }),
        importFromAgents: (items: Wanted) =>
          (handlers['env.importFromAgents'] as (params: { suiteId: string; items: Wanted }) => Promise<{ setup: SuiteSetup }>)({ suiteId: suite.id, items }),
      };
    };
    const fixes = async () => ((await service.call('suites.requirements', { suiteId: suite.id })) as RequirementItem[]).find((item) => item.name === 'tinyfish')?.fixes.map((fix) => fix.action);
    return { service, settings, values, suite, agentImport, fixes, events };
  }

  it('adds a server whose keys only its agent fills as a sign-in, with no slots', async () => {
    useAgentOnlyPlugin();
    const { service, settings, values, agentImport } = await connectService();
    try {
      const { agentServers, importFromAgents } = agentImport([SIGN_IN_URL]);
      expect(tinyfishMatch(await agentServers())).toMatchObject({ name: 'tinyfish', slots: [], signIn: true, complete: true });
      await importFromAgents([{ agent: 'claude', name: 'tinyfish', need: 'tinyfish' }]);
      expect(settings.get().mcpServers.find((server) => server.name === 'tinyfish')).toMatchObject({ auth: 'oauth', transport: { type: 'http', url: SIGN_IN_URL, headers: {} } });
      expect(values.size).toBe(0);
    } finally {
      await service.closeAll();
    }
  });

  it("re-imports an earlier import's copy with empty keys as a sign-in, under the same id and link", async () => {
    useAgentOnlyPlugin();
    const { service, settings, suite, agentImport, fixes, events } = await connectService();
    try {
      // What an import before the fix added: the two header slots empty, the query's literal stored.
      await service.call('keys.set', { name: 'TINYFISH_SOURCE', value: 'claude_plugin', label: null });
      const headers = { 'X-API-Key': { key: 'TINYFISH_X_API_KEY' }, 'X-TF-Connect-Attempt-Id': { key: 'TINYFISH_X_TF_CONNECT_ATTEMPT_ID' } };
      const transport = { type: 'http' as const, url: `${SIGN_IN_URL}?source={{key:TINYFISH_SOURCE}}`, headers };
      const old = (await service.call('mcp.add', { name: 'tinyfish', title: 'TinyFish', registryName: null, transport, auth: 'none' })) as McpServer;
      await service.call('suites.setSetup', { suiteId: suite.id, mcp: { tinyfish: old.id } });
      expect(await fixes()).toContain('pasteKey');

      // With no sign-in on offer, the agent's entry can't fill those keys: Connect everything leaves it alone.
      expect(tinyfishMatch(await agentImport([]).agentServers())).toMatchObject({ signIn: false, complete: false });

      const { agentServers, importFromAgents } = agentImport([SIGN_IN_URL]);
      expect(tinyfishMatch(await agentServers())).toMatchObject({ slots: [], signIn: true, complete: true });
      const result = await importFromAgents([{ agent: 'claude', name: 'tinyfish', need: 'tinyfish' }]);
      const repaired = { ...old, auth: 'oauth', transport: { type: 'http', url: SIGN_IN_URL, headers: {} } };
      expect(settings.get().mcpServers.filter((server) => server.name === 'tinyfish')).toEqual([repaired]);
      expect(result.setup.mcp?.find((need) => need.name === 'tinyfish')?.linkedTo).toBe(old.id);
      // The Environment page hears of it.
      expect(events.at(-1)).toMatchObject({ name: 'mcp.changed', payload: [expect.objectContaining(repaired)] });
      expect(await fixes()).toEqual(['signIn', 'skip']);
    } finally {
      await service.closeAll();
    }
  });
});
