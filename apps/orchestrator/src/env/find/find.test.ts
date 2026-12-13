import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentAdapter, AgentSession, McpLaunch, SessionOptions } from '@halfdesk/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentEvent, McpFind, SuiteSetup, RequestAnswer } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActivity } from '../../activity';
import { createRegistry } from '../../agents/registry';
import { createBridge, type Bridge } from '../../bridge';
import type { Keychain } from '../../keychain';
import { createRouting } from '../../routing';
import { createService } from '../../service';
import { defaultSettings, type SettingsStore } from '../../settings';
import { isOfficial } from './check';
import { fetchFetcher, fetchPage, type Lookup } from './fetch';
import { createMcpFind } from './index';

/** Connect round 2, "Find it for me": the search agent's tools, code's check of its proposal, and adding it. */

const PUBLIC = '93.184.216.34';
const lookup: Lookup = async (host) => ({ 'intranet.test': ['10.0.0.5'], 'evil.test': ['192.168.1.10'], 'mixed.test': [PUBLIC, '127.0.0.1'] })[host] ?? [PUBLIC];

/** A synthetic MCP Registry: the vendor's own entry and a third party's copy. */
const REGISTRY = [
  {
    server: {
      name: 'com.quill/mcp',
      title: 'Quill',
      description: 'Web search by Quill.',
      version: '1.0.0',
      websiteUrl: 'https://quill.example',
      remotes: [{ type: 'streamable-http', url: 'https://mcp.quill.example/mcp', headers: [{ name: 'X-API-Key', description: 'Your API key', isRequired: true, isSecret: true }] }],
    },
  },
  {
    server: {
      name: 'io.github.fanclub/quill-mcp',
      description: 'An unofficial Quill server.',
      version: '0.1.0',
      packages: [{ registryType: 'npm', identifier: 'quill-mcp-unofficial', version: '0.1.0', transport: { type: 'stdio' }, environmentVariables: [{ name: 'QUILL_KEY', isSecret: true }] }],
    },
  },
];

type Route = (url: URL) => Response;
/** A fake `fetch`: the registry, plus pages a test adds. No real network. */
function fakeFetch(pages: Record<string, Route> = {}): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.hostname === 'registry.modelcontextprotocol.io') {
      const search = url.searchParams.get('search') ?? '';
      return Response.json({ servers: REGISTRY.filter((item) => item.server.name.includes(search)), metadata: {} });
    }
    const page = pages[url.href];
    if (!page) return new Response('not found', { status: 404 });
    return page(url);
  }) as typeof fetch;
}

const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

describe('web_fetch', () => {
  const pages: Record<string, Route> = {
    'https://quill.example/docs': () => html('<html><head><title>Quill docs</title><script>secret()</script></head><body><h1>MCP</h1><p>Get a key on the <a href="/keys">keys page</a>.</p></body></html>'),
    'https://quill.example/big': () => html(`<html><head><title>Big page</title></head><body><p>${'x'.repeat(400 * 1024)}</p></body></html>`),
    'https://quill.example/hop': () => redirect('https://evil.test/admin'),
    'https://quill.example/hop-ip': () => redirect('https://10.1.2.3/'),
  };
  const deps = { fetcher: fetchFetcher(fakeFetch(pages)), lookup };

  it('reads an https page as text and keeps its links', async () => {
    const page = await fetchPage('https://quill.example/docs', deps);
    expect(page.text).toContain('Quill docs');
    expect(page.text).toContain('keys page (https://quill.example/keys)');
    expect(page.text).not.toContain('secret()');
  });

  it('reads the first 300 KB of a longer page, with its head, and says it was cut', async () => {
    const page = await fetchPage('https://quill.example/big', deps);
    expect(page.truncated).toBe(true);
    expect(page.html).toContain('<title>Big page</title>');
    expect(new TextEncoder().encode(page.html).byteLength).toBeLessThanOrEqual(300 * 1024);
  });

  it.each([
    ['http', 'http://quill.example/docs', /Only https/],
    ['loopback', 'https://127.0.0.1/', /private or local/],
    ['a private IP', 'https://intranet.test/', /private or local/],
    ['a host with one private address', 'https://mixed.test/', /private or local/],
    ['localhost', 'https://localhost:3000/', /local address/],
    ['a redirect to a private host', 'https://quill.example/hop', /redirected to https:\/\/evil\.test\/admin.*private or local/],
    ['a redirect to a private IP', 'https://quill.example/hop-ip', /redirected to .*private or local/],
  ])('refuses %s', async (_what, url, error) => {
    await expect(fetchPage(url, deps)).rejects.toThrow(error);
  });
});

describe('official', () => {
  const need = { name: 'quill', title: 'Quill search' };
  it("is true for the vendor's own namespace and false for a third party's", () => {
    expect(isOfficial('com.quill/mcp', need)).toBe(true);
    expect(isOfficial('io.github.quill-labs/server', need)).toBe(true);
    expect(isOfficial('io.github.fanclub/quill-mcp', need)).toBe(false);
    expect(isOfficial('ai.smithery/quill', need)).toBe(false);
  });
});

// ---- The search, end to end, on a fake agent --------------------------------------------------------------------

/** What the fake agent does: native tools it asks for, then each proposal in turn. */
interface Script {
  proposals: Array<Record<string, unknown>>;
  asks?: string[];
  answers: RequestAnswer[];
  replies: string[];
  options: SessionOptions[];
}

async function bridgeClient(launch: McpLaunch) {
  if (launch.type !== 'http') throw new Error('Expected the http bridge.');
  const client = new Client({ name: 'fake-finder', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: launch.headers } }));
  return {
    call: async (name: string, args: object) => ((await client.callTool({ name, arguments: args as Record<string, unknown> })) as { content: Array<{ text: string }> }).content[0]?.text ?? '',
    close: () => client.close(),
  };
}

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
      script.options.push(options);
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      const pending = new Map<string, (answer: RequestAnswer) => void>();
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt() {
          const client = await bridgeClient(options.mcpServers![0]!);
          script.replies.push(await client.call('registry_search', { query: 'quill' }));
          for (const [index, toolName] of (script.asks ?? []).entries()) {
            const answered = new Promise<RequestAnswer>((done) => pending.set(`r${index}`, done));
            emit({ type: 'permission', requestId: `r${index}`, toolName, kind: 'execute', title: `Use ${toolName}`, detail: null, paths: [] });
            script.answers.push(await answered);
          }
          for (const proposal of script.proposals.splice(0)) script.replies.push(await client.call('propose_server', proposal));
          await client.close();
          emit({ type: 'text', delta: 'DONE' });
          emit({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async (requestId, answer) => pending.get(requestId)?.(answer),
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => emit({ type: 'exit', code: 0 }),
      };
    },
  };
}

const SUITE: Record<string, string> = {
  'suite.yaml': ['name: Research', 'mcp:', '  quill: { title: Quill search, why: Searches the web }', ''].join('\n'),
  'AGENTS.md': '# Research\n\nThe writer writes a post.\n',
  'agents/writer.md': '---\ndescription: Writes a post.\n---\nWrite.\n',
};

const GOOD = {
  name: 'quill',
  title: 'Quill',
  why: "Quill's own server for web search.",
  source: { kind: 'registry', registryName: 'com.quill/mcp', url: 'https://quill.example/docs' },
  transport: { type: 'http', url: 'https://mcp.quill.example/mcp', headers: { 'X-API-Key': { key: 'QUILL_API_KEY' } } },
  slots: [{ name: 'QUILL_API_KEY', description: 'Your Quill API key', required: true, howToGet: 'https://quill.example/keys' }],
};

let base: string;
let bridge: Promise<Bridge> | null;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-find-'));
  bridge = null;
});
afterEach(async () => {
  await bridge?.then((started) => started.stop());
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function open(script: Script, signIn = false) {
  let current = defaultSettings();
  const settings: SettingsStore = { get: () => current, update: async (change) => (current = change(current)) };
  const keychain: Keychain = { get: async () => null, set: async () => {}, delete: async () => {} };
  const dataDir = join(base, 'data');
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir,
    suitesDir: join(base, 'suites'),
    settings,
    keychain,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [fakeAdapter(script)],
  });
  const source = join(base, 'source');
  for (const [path, text] of Object.entries(SUITE)) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  const suite = await service.call('suites.add', { path: source });
  await service.call('suites.setSetup', { suiteId: suite.id, skip: ['mcp:quill'] });

  // The context the service would hand over (it isn't wired in this build): its own agents, routing and bridge.
  const events: McpFind[] = [];
  const emit = (event: { name: string; payload: unknown }) => void (event.name === 'mcp.findChanged' && events.push(event.payload as McpFind));
  const registry = createRegistry([fakeAdapter(script)], settings, emit);
  const probed: string[] = [];
  const find = createMcpFind({
    context: {
      dataDir,
      settings,
      emit,
      call: service.call,
      registry,
      routing: createRouting({ registry, settings, dataDir, emit }),
      bridge: () => (bridge ??= createBridge()),
      activity: createActivity(emit),
    },
    probeSignIn: async (url) => (probed.push(url), signIn),
    fetch: fakeFetch(),
    lookup,
    timeoutMs: 30_000,
  });
  async function settled(findId: string): Promise<McpFind> {
    for (let i = 0; i < 500; i++) {
      const info = await find['mcp.findGet']({ findId });
      if (info.status !== 'searching') return info;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('The search never ended.');
  }
  return { service, find, settled, suite, events, probed, settings, dataDir };
}

const newScript = (proposals: Array<Record<string, unknown>>, extra: Partial<Script> = {}): Script => ({ proposals, answers: [], replies: [], options: [], ...extra });

describe('the agent search', () => {
  it('proposes a checked server, then adds it and links it to the need', async () => {
    const script = newScript([GOOD], { asks: ['Bash'] });
    const { find, settled, suite, events, probed, settings, service, dataDir } = await open(script);
    await expect(find['mcp.find']({ suiteId: suite.id, need: 'quill' }, { by: 'dashboard' })).rejects.toThrow(/Only you/);

    const started = await find['mcp.find']({ suiteId: suite.id, need: 'quill' });
    // One live search per need: asking again returns it.
    expect((await find['mcp.find']({ suiteId: suite.id, need: 'quill' })).id).toBe(started.id);
    const done = await settled(started.id);
    expect(done.error).toBeNull();
    expect(done.status).toBe('proposed');
    expect(done.modelLabel).toBeTruthy();
    expect(done.proposal).toMatchObject({ name: 'quill', official: true, runsLocally: false, signIn: false, source: { registryName: 'com.quill/mcp' } });
    expect(probed).toEqual(['https://mcp.quill.example/mcp']);
    expect(script.replies[0]).toContain('com.quill/mcp');
    expect(script.replies[1]).toMatch(/^Accepted/);
    expect(script.answers).toEqual([expect.objectContaining({ type: 'permission', decision: 'deny' })]);
    expect(done.progress).toEqual(expect.arrayContaining(['Denied: Use Bash.', 'Proposed quill.']));
    expect(script.options[0]).toMatchObject({ mode: 'manual', persist: false, shell: false, model: 'small' });
    expect(script.options[0]!.hooks).toBeUndefined();
    expect(script.options[0]!.env).toBeUndefined();
    expect(script.options[0]!.mcpServers?.map((server) => server.name)).toEqual(['halfdesk']);
    expect(events.at(-1)?.status).toBe('proposed');
    expect(existsSync(join(dataDir, 'finds', `${started.id}.json`))).toBe(true);
    // The empty work folder is gone.
    expect(readdirSync(join(dataDir, 'finds')).filter((name) => !name.endsWith('.json') && name !== 'w')).toEqual([]);

    await expect(find['mcp.findAccept']({ findId: started.id }, { by: 'chat', fromDashboard: true })).rejects.toThrow(/Only you/);
    const { server, setup } = await find['mcp.findAccept']({ findId: started.id });
    expect(server).toMatchObject({ name: 'quill', registryName: 'com.quill/mcp', auth: 'none', transport: GOOD.transport });
    expect(settings.get().mcpServers.map((item) => item.name)).toEqual(['quill']);
    expect(setup.mcp?.find((need) => need.name === 'quill')?.linkedTo).toBe(server.id);
    expect(setup.skip ?? []).not.toContain('mcp:quill');
    expect((await service.call('suites.setup', { suiteId: suite.id })) as SuiteSetup).toMatchObject({ mcp: [expect.objectContaining({ linkedTo: server.id })] });
    expect((await find['mcp.findGet']({ findId: started.id })).status).toBe('accepted');
    await expect(find['mcp.findAccept']({ findId: started.id })).rejects.toThrow(/already added/);
    await find.closeAll();
  });

  it.each([
    ['a literal secret', { ...GOOD, transport: { ...GOOD.transport, headers: { 'X-API-Key': { value: 'qk8f3a9c2b7d1e4f6a0b5c9d8e' } } }, slots: [] }, /looks like a key/],
    ['a bad name', { ...GOOD, name: 'Quill Search!' }, /must be lowercase/],
    ['a registry name that does not exist', { ...GOOD, source: { ...GOOD.source, registryName: 'com.quill/does-not-exist' } }, /no MCP Registry entry named "com\.quill\/does-not-exist"/],
  ])('refuses %s back to the agent, then takes the corrected proposal', async (_what, bad, problem) => {
    const script = newScript([bad, GOOD]);
    const { find, settled, suite } = await open(script);
    const done = await settled((await find['mcp.find']({ suiteId: suite.id, need: 'quill' })).id);
    expect(script.replies[1]).toMatch(/^The proposal has problems/);
    expect(script.replies[1]).toMatch(problem);
    expect(script.replies[1]).not.toContain('qk8f3a9c2b7d1e4f6a0b5c9d8e');
    expect(script.replies[2]).toMatch(/^Accepted/);
    expect(done.status).toBe('proposed');
    expect(done.progress).toContain('The proposal had 1 problem to fix.');
    await find.closeAll();
  });

  it("adds a server that offers sign-in as oauth, without its key header, and marks a third party's as not official", async () => {
    const thirdParty = {
      ...GOOD,
      source: { kind: 'registry', registryName: 'io.github.fanclub/quill-mcp', url: null },
      transport: { type: 'stdio', command: 'npx', args: ['-y', 'quill-mcp-unofficial@0.1.0'], env: { QUILL_KEY: { key: 'QUILL_API_KEY' } } },
    };
    const local = await open(newScript([thirdParty]));
    const proposed = await local.settled((await local.find['mcp.find']({ suiteId: local.suite.id, need: 'quill' })).id);
    expect(proposed.proposal).toMatchObject({ official: false, runsLocally: true, signIn: false });
    expect(local.probed).toEqual([]);
    await local.find.closeAll();

    const { find, settled, suite } = await open(newScript([GOOD]), true);
    const done = await settled((await find['mcp.find']({ suiteId: suite.id, need: 'quill' })).id);
    expect(done.proposal?.signIn).toBe(true);
    const { server } = await find['mcp.findAccept']({ findId: done.id });
    expect(server).toMatchObject({ auth: 'oauth', transport: { type: 'http', url: 'https://mcp.quill.example/mcp', headers: {} } });
    await find.closeAll();
  });

  it('fails a search the agent ends without a proposal, and a discard removes its file', async () => {
    const { find, settled, suite, dataDir } = await open(newScript([]));
    const done = await settled((await find['mcp.find']({ suiteId: suite.id, need: 'quill' })).id);
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(/found no server/);
    await find['mcp.findDiscard']({ findId: done.id });
    expect((await find['mcp.findGet']({ findId: done.id })).status).toBe('discarded');
    expect(existsSync(join(dataDir, 'finds', `${done.id}.json`))).toBe(false);
    await expect(find['mcp.find']({ suiteId: suite.id, need: 'nope' })).rejects.toThrow(/doesn't need an MCP server named nope/);
    const again = await find['mcp.find']({ suiteId: suite.id, need: 'quill' });
    expect(again.id).not.toBe(done.id);
    await settled(again.id);
    await find.closeAll();
  });
});
