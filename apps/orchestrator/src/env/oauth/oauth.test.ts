import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@halfdesk/types';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { secretService } from '../../fixtures/secret-service';
import type { Keychain } from '../../keychain';
import { openSettings } from '../../settings';
import { startOAuthServer, type FakeOAuthOptions, type FakeOAuthServer } from '../fixtures/oauth-server';
import { createMcpAuth, NO_SIGN_IN, type McpAuthDeps } from './index';
import { deleteSignIn, PART_SIZE, readSignIn, writeSignIn } from './store';

/** In memory, and capped like Windows Credential Manager: 1,280 characters per entry. */
function fakeKeychain() {
  const values = new Map<string, string>();
  const keychain: Keychain = {
    get: async (name) => values.get(name) ?? null,
    set: async (name, value) => {
      if (value.length > 1280) throw new Error(`The value for ${name} is too long for the keychain.`);
      values.set(name, value);
    },
    delete: async (name) => void values.delete(name),
  };
  return { keychain, values };
}

let clock = 1_800_000_000_000;
const now = () => clock;
const cleanups: (() => Promise<unknown> | void)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(options: FakeOAuthOptions = {}, deps: Partial<McpAuthDeps> = {}) {
  const fake: FakeOAuthServer = await startOAuthServer({ now, ...options });
  cleanups.push(() => fake.close());
  const dataDir = await mkdtemp(join(tmpdir(), 'halfdesk-oauth-'));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  const settings = await openSettings(dataDir);
  const server: McpServer = {
    id: 'srv',
    name: 'fake',
    title: 'Fake Server',
    registryName: null,
    addedAt: 0,
    auth: 'oauth',
    transport: { type: 'http', url: fake.mcpUrl, headers: {} },
  };
  await settings.update((current) => ({ ...current, mcpServers: [server] }));
  const { keychain, values } = fakeKeychain();
  const changed = vi.fn();
  const opened: string[] = [];
  const mcpAuth = createMcpAuth({ keychain, settings, changed, openUrl: (url) => opened.push(url), now, ...deps });
  cleanups.push(() => void mcpAuth.handlers['mcp.signInCancel']({ id: 'srv' }));
  return { fake, dataDir, keychain, values, changed, opened, mcpAuth };
}

/** The "browser": follows the authorization page's redirect to the loopback callback and reads the page it shows. */
const browse = async (url: string) => (await fetch(url)).text();

const callbackPort = (url: string) => Number(new URL(new URL(url).searchParams.get('redirect_uri') ?? '').port);

const accepts = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

async function listTools(url: string, authorization: string): Promise<string[]> {
  const client = new Client({ name: 'test', version: '0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: authorization } } }));
    return (await client.listTools()).tools.map((tool) => tool.name);
  } finally {
    await client.close();
  }
}

async function signIn(mcpAuth: ReturnType<typeof createMcpAuth>): Promise<string> {
  const { url } = await mcpAuth.handlers['mcp.signIn']({ id: 'srv' });
  return browse(url);
}

describe('MCP sign-in', () => {
  it('signs in through the browser and the loopback, and the bearer opens the server', async () => {
    const { fake, values, changed, opened, mcpAuth } = await setup();
    expect(await mcpAuth.signedIn('srv')).toBe(false);

    const { url } = await mcpAuth.handlers['mcp.signIn']({ id: 'srv' });
    expect(opened).toEqual([url]);
    expect(url.startsWith(`${fake.origin}/authorize?`)).toBe(true);
    expect(new URL(url).searchParams.get('code_challenge_method')).toBe('S256');

    expect(await browse(url)).toContain('Signed in to Fake Server. You can close this tab.');
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(await mcpAuth.signedIn('srv')).toBe(true);
    expect([...values.keys()]).toEqual(['mcp-oauth:srv']);

    const header = await mcpAuth.authHeader('srv');
    expect(header).toMatch(/^Bearer \S+$/);
    expect(await listTools(fake.mcpUrl, header ?? '')).toEqual(['echo']);
    await vi.waitFor(async () => expect(await accepts(callbackPort(url))).toBe(false));
  });

  it('refreshes a token that expires within 2 minutes, once for concurrent callers', async () => {
    const { fake, mcpAuth } = await setup({ accessTtl: 600 });
    await signIn(mcpAuth);
    const first = await mcpAuth.authHeader('srv');
    expect(await mcpAuth.authHeader('srv')).toBe(first);

    clock += 11 * 60_000;
    const [a, b] = await Promise.all([mcpAuth.authHeader('srv'), mcpAuth.authHeader('srv')]);
    expect(a).not.toBe(first);
    expect(b).toBe(a);
    expect(await listTools(fake.mcpUrl, a ?? '')).toEqual(['echo']);
    await expect(listTools(fake.mcpUrl, first ?? '')).rejects.toThrow();
  });

  it('signs the server out when the authorization server rejects the refresh', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fake, values, changed, mcpAuth } = await setup({ accessTtl: 600 });
    await signIn(mcpAuth);
    changed.mockClear();
    fake.revokeRefreshTokens();

    clock += 60 * 60_000;
    expect(await mcpAuth.authHeader('srv')).toBeNull();
    expect(await mcpAuth.signedIn('srv')).toBe(false);
    expect(values.size).toBe(0);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it("keeps the sign-in when the authorization server can't be reached, and refreshes once it can", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let offline = false;
    const flaky = async (url: string | URL, init?: RequestInit) => {
      if (offline && String(url).endsWith('/token')) throw new TypeError('fetch failed');
      return fetch(url, init);
    };
    const { mcpAuth } = await setup({ accessTtl: 600 }, { fetch: flaky });
    await signIn(mcpAuth);
    const first = await mcpAuth.authHeader('srv');
    offline = true;

    clock += 9 * 60_000;
    expect(await mcpAuth.authHeader('srv')).toBe(first);
    clock += 3 * 60_000;
    expect(await mcpAuth.authHeader('srv')).toBeNull();
    expect(await mcpAuth.signedIn('srv')).toBe(true);

    offline = false;
    const fresh = await mcpAuth.authHeader('srv');
    expect(fresh).toMatch(/^Bearer \S+$/);
    expect(fresh).not.toBe(first);
  });

  it('with no keyring to keep the tokens in, says so before the browser opens', async () => {
    const { mcpAuth, opened } = await setup({}, { keychain: secretService('none').keychain });
    await expect(mcpAuth.handlers['mcp.signIn']({ id: 'srv' })).rejects.toThrow(/^This computer has no password store \(keyring\) running/);
    expect(opened).toEqual([]);
  });

  it('signs out: the tokens leave the keychain', async () => {
    const { values, changed, mcpAuth } = await setup();
    await signIn(mcpAuth);
    changed.mockClear();

    await mcpAuth.handlers['mcp.signOut']({ id: 'srv' });
    expect(values.size).toBe(0);
    expect(await mcpAuth.signedIn('srv')).toBe(false);
    expect(await mcpAuth.authHeader('srv')).toBeNull();
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it('ends a denied consent with nothing stored and no listener', async () => {
    const { values, changed, mcpAuth } = await setup();
    const { url } = await mcpAuth.handlers['mcp.signIn']({ id: 'srv' });

    expect(await browse(`${url}&deny=1`)).toContain('Sign-in to Fake Server was cancelled.');
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(values.size).toBe(0);
    expect(await mcpAuth.signedIn('srv')).toBe(false);
    await vi.waitFor(async () => expect(await accepts(callbackPort(url))).toBe(false));
  });

  it('cancel closes the waiting listener', async () => {
    const { changed, mcpAuth } = await setup();
    const { url } = await mcpAuth.handlers['mcp.signIn']({ id: 'srv' });
    expect(await accepts(callbackPort(url))).toBe(true);

    await mcpAuth.handlers['mcp.signInCancel']({ id: 'srv' });
    expect(await accepts(callbackPort(url))).toBe(false);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await expect(browse(url)).rejects.toThrow();
    expect(await mcpAuth.signedIn('srv')).toBe(false);
  });

  it('cancel works while the sign-in is still starting, and no browser opens', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let registered: (port: number) => void = () => {};
    const port = new Promise<number>((resolve) => (registered = resolve));
    const stalling = async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith('/register')) {
        const { redirect_uris } = JSON.parse(String(init?.body)) as { redirect_uris: string[] };
        registered(Number(new URL(redirect_uris[0] ?? '').port));
        await gate;
      }
      return fetch(url, init);
    };
    const { changed, opened, mcpAuth } = await setup({}, { fetch: stalling });
    const starting = mcpAuth.handlers['mcp.signIn']({ id: 'srv' });
    const listening = await port;
    expect(await accepts(listening)).toBe(true);

    await mcpAuth.handlers['mcp.signInCancel']({ id: 'srv' });
    release();
    await expect(starting).rejects.toThrow('The sign-in to Fake Server was stopped.');
    expect(await accepts(listening)).toBe(false);
    expect(opened).toEqual([]);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it('a sign-in nobody finishes times out and closes its listener', async () => {
    const { changed, mcpAuth } = await setup({}, { timeoutMs: 50 });
    const { url } = await mcpAuth.handlers['mcp.signIn']({ id: 'srv' });

    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(await accepts(callbackPort(url))).toBe(false);
    expect(await mcpAuth.signedIn('srv')).toBe(false);
  });

  it('refuses a server without dynamic registration with the paste-a-token message', async () => {
    const { opened, mcpAuth } = await setup({ registration: false });
    await expect(mcpAuth.handlers['mcp.signIn']({ id: 'srv' })).rejects.toThrow(NO_SIGN_IN);
    expect(opened).toEqual([]);
  });

  it('detects a server that asks for a sign-in', async () => {
    const { fake, mcpAuth } = await setup();
    expect(await mcpAuth.detectSignIn(fake.mcpUrl)).toBe(true);
    expect(await mcpAuth.detectSignIn(`${fake.origin}/elsewhere`)).toBe(false);
    const gone = await startOAuthServer();
    await gone.close();
    expect(await mcpAuth.detectSignIn(gone.mcpUrl)).toBe(false);
  });

  it('keeps every token out of settings.json, the browser page and the log', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: string[] = [];
    let leak: 'exchange' | 'refresh' | null = 'exchange';
    // A careless authorization server that echoes the request, secrets and all, in its error replies.
    const leaky = async (url: string | URL, init?: RequestInit) => {
      const form = init?.body instanceof URLSearchParams ? init.body : null;
      if (String(url).endsWith('/token') && form) {
        seen.push(...['code', 'code_verifier', 'refresh_token'].map((name) => form.get(name) ?? '').filter(Boolean));
        if (leak === 'exchange' && form.get('grant_type') === 'authorization_code') return new Response(`echo: ${form.toString()}`, { status: 500 });
        if (leak === 'refresh' && form.get('grant_type') === 'refresh_token') {
          return Response.json({ error: 'invalid_request', error_description: `bad refresh_token ${form.get('refresh_token')}` }, { status: 400 });
        }
      }
      return fetch(url, init);
    };
    const { dataDir, keychain, mcpAuth } = await setup({ accessTtl: 600 }, { fetch: leaky });

    const failed = await signIn(mcpAuth);
    expect(failed).toContain('Sign-in to Fake Server didn&#39;t finish');
    expect(failed).toContain('code=***');
    leak = null;
    expect(await signIn(mcpAuth)).toContain('Signed in to Fake Server.');
    const stored = await readSignIn(keychain, 'srv');
    const secrets = [...seen, stored?.tokens.access_token ?? '', stored?.tokens.refresh_token ?? ''].filter(Boolean);

    leak = 'refresh';
    clock += 60 * 60_000;
    expect(await mcpAuth.authHeader('srv')).toBeNull();

    expect(secrets.length).toBeGreaterThanOrEqual(5);
    const files = await readdir(dataDir, { recursive: true, withFileTypes: true });
    const written = await Promise.all(files.filter((file) => file.isFile()).map((file) => readFile(join(file.parentPath, file.name), 'utf8')));
    const logged = errors.mock.calls.flat().map(String);
    expect(logged.length).toBe(2);
    for (const text of [failed, ...written, ...logged]) {
      for (const secret of secrets) {
        expect(text).not.toContain(secret);
        expect(text).not.toContain(new URLSearchParams({ v: secret }).toString().slice(2));
      }
    }
  });
});

describe('the sign-in store', () => {
  it('splits a record too long for one keychain entry, reads it back whole and deletes every part', async () => {
    const { keychain, values } = fakeKeychain();
    const long = { client: { client_id: 'c', issuer: 'https://auth.example' }, tokens: { access_token: 'a'.repeat(3000), token_type: 'Bearer', refresh_token: 'r'.repeat(900) }, expiresAt: 1 };

    await writeSignIn(keychain, 'srv', long);
    expect(values.size).toBe(Math.ceil(JSON.stringify(long).length / PART_SIZE) + 1);
    expect(await readSignIn(keychain, 'srv')).toEqual(long);

    const short = { ...long, tokens: { access_token: 'short', token_type: 'Bearer' } };
    await writeSignIn(keychain, 'srv', short);
    expect([...values.keys()]).toEqual(['mcp-oauth:srv']);
    expect(await readSignIn(keychain, 'srv')).toEqual(short);

    await writeSignIn(keychain, 'srv', long);
    await deleteSignIn(keychain, 'srv');
    expect(values.size).toBe(0);
  });
});
