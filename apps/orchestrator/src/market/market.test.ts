import { createHash, createHmac } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSigningKey, packDsuite, readDsuite, signPackage, type SigningKey } from '@halfdesk/importer';
import { loadSuite } from '@halfdesk/suite';
import {
  SubmissionInput,
  type ImportInfo,
  type MarketRelease,
  type MarketSubmission,
  type MarketSuiteDetail,
  type MarketUpdate,
  type SubmissionReceipt,
  type SubmitPreview,
  type SuiteDetail,
} from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Keychain } from '../keychain';
import { createService } from '../service';
import { defaultSettings, type Settings, type SettingsStore } from '../settings';
import { compareVersions, newerVersions } from './packages';

const SAMPLE = fileURLToPath(new URL('../../../../packages/suite/examples/sample', import.meta.url));

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

/** A tiny marketplace on 127.0.0.1: suite pages, packages, the index, ratings, media and submissions. */
function fakeServer() {
  const seen: Seen[] = [];
  const state = {
    pages: new Map<string, unknown>(),
    packages: new Map<string, Buffer>(),
    index: { suites: {} as Record<string, { version: string; sha256: string }>, generatedAt: 1 } as unknown,
    home: null as unknown,
    media: new Map<string, Buffer>(),
    submissions: new Map<string, { form: FormData; auth: string | undefined; receipt: SubmissionReceipt | null }>(),
    /** Packages (`slug@version`) sent only half way, the response left open: a download in progress. */
    held: new Set<string>(),
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        const body = Buffer.concat(chunks);
        seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        const url = new URL(req.url!, 'http://x');
        const json = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(value));
        };
        let match: RegExpExecArray | null;
        if (req.method === 'GET' && url.pathname === '/v1/index') return json(200, state.index);
        if (req.method === 'GET' && url.pathname === '/v1/home') return json(200, state.home);
        if (req.method === 'GET' && (match = /^\/v1\/suites\/([^/]+)\/([^/]+)\/package$/.exec(url.pathname))) {
          const data = state.packages.get(`${match[1]}@${match[2]}`);
          if (!data) return json(404, { error: 'No such package.' });
          res.writeHead(200, { 'content-type': 'application/octet-stream' });
          if (state.held.has(`${match[1]}@${match[2]}`)) return void res.write(data.subarray(0, data.length >> 1));
          return res.end(data);
        }
        if (req.method === 'GET' && (match = /^\/v1\/suites\/([^/]+)$/.exec(url.pathname))) {
          const page = state.pages.get(match[1]!);
          return page ? json(200, page) : json(404, { error: 'There is no such suite.' });
        }
        if (req.method === 'POST' && (match = /^\/v1\/suites\/([^/]+)\/ratings$/.exec(url.pathname))) return json(200, { average: 4.5, count: 2 });
        if (req.method === 'GET' && (match = /^\/v1\/media\/([^/]+)$/.exec(url.pathname))) {
          const data = state.media.get(match[1]!);
          if (!data) return json(404, { error: 'No such image.' });
          res.writeHead(200);
          return res.end(data);
        }
        if (req.method === 'POST' && url.pathname === '/v1/submissions') {
          const form = await new Request('http://x/', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body }).formData();
          const input = SubmissionInput.parse(JSON.parse(String(form.get('submission'))));
          const pkg = Buffer.from(await (form.get('package') as File).arrayBuffer());
          const version = (await loadSuiteVersion(pkg)) ?? '0.0.0';
          const id = (state.submissions.size + 1).toString(16).padStart(24, '0');
          const receipt: SubmissionReceipt = { id, status: 'pending', slug: input.listing.slug, version, reason: null, published: null, createdAt: 5, decidedAt: null };
          state.submissions.set(id, { form, auth: req.headers.authorization, receipt });
          return json(201, receipt);
        }
        if (req.method === 'GET' && (match = /^\/v1\/submissions\/([0-9a-f]{24})$/.exec(url.pathname))) {
          const receipt = state.submissions.get(match[1]!)?.receipt;
          return receipt ? json(200, receipt) : json(404, { error: 'There is no such submission.' });
        }
        json(404, { error: 'Not found.' });
      })();
    });
  });
  return {
    seen,
    state,
    start: () => new Promise<string>((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

let unpacked = 0;
/** A package's files, checked and unpacked by the importer's own reader. */
async function unpack(pkg: Buffer): Promise<{ dir: string; files: string[] }> {
  const dir = join(base, 'unpacked', String(++unpacked));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'p.dsuite'), pkg);
  const manifest = await readDsuite(join(dir, 'p.dsuite'), join(dir, 'files'));
  return { dir: join(dir, 'files'), files: Object.keys(manifest.files) };
}

/** The `version:` in a package's `suite.yaml`. */
async function loadSuiteVersion(pkg: Buffer): Promise<string | null> {
  const yaml = readFileSync(join((await unpack(pkg)).dir, 'suite.yaml'), 'utf8');
  return /^version: (.+)$/m.exec(yaml)?.[1]?.trim() ?? null;
}

function memoryKeychain(values: Record<string, string> = {}): Keychain & { values: Record<string, string> } {
  return {
    values,
    get: async (name) => values[name] ?? null,
    set: async (name, value) => void (values[name] = value),
    delete: async (name) => void delete values[name],
  };
}

function memorySettings(): SettingsStore {
  let current: Settings = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

let base: string;
let server: ReturnType<typeof fakeServer>;
let url: string;
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'dash-market-'));
  server = fakeServer();
  url = await server.start();
});
afterEach(async () => {
  await server.stop();
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function open(env: NodeJS.ProcessEnv, keychain: Keychain = memoryKeychain(), name = 'app') {
  const events: Array<{ name: string; payload: unknown }> = [];
  const service = createService({
    onShutdown: () => {},
    emit: (event) => events.push(event as { name: string; payload: unknown }),
    dataDir: join(base, name, 'data'),
    suitesDir: join(base, name, 'suites'),
    settings: memorySettings(),
    keychain,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [],
    marketOptions: { env, firstCheckMs: null },
  });
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  /** An import's end, or its review; an install (M11) has no review, so it ends added or failed. */
  async function settled(importId: string): Promise<ImportInfo> {
    for (let i = 0; i < 1500; i++) {
      const info = await call<ImportInfo>('imports.get', { importId });
      if (!['fetching', 'reading', 'importing', 'building'].includes(info.status) && !(info.install && info.status === 'ready')) return info;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('The import never settled.');
  }
  /** The phases an install's tile went through, in order, each once. */
  const phases = (importId: string) =>
    events
      .flatMap((event) => (event.name === 'imports.changed' && (event.payload as ImportInfo).id === importId ? [(event.payload as ImportInfo).install?.phase] : []))
      .filter((phase, index, all) => phase !== all[index - 1]);
  return { service, call, settled, phases, events };
}

/** The sample suite at a version, with `change` applied, packed the way Export packs it. */
async function makePackage(version: string, change: (folder: string) => void = () => {}): Promise<Buffer> {
  const folder = join(base, 'packs', version);
  rmSync(folder, { recursive: true, force: true });
  cpSync(SAMPLE, folder, { recursive: true });
  writeFileSync(join(folder, 'suite.yaml'), `version: ${version}\n${readFileSync(join(folder, 'suite.yaml'), 'utf8')}`);
  change(folder);
  const loaded = await loadSuite(folder);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  return Buffer.from((await packDsuite(folder, loaded.suite, { includeData: false, appVersion: 'test', exportedAt: Date.UTC(2026, 0, 1) })).zip);
}

function release(slug: string, version: string, pkg: Buffer, key: SigningKey, override: Partial<MarketRelease> = {}): MarketRelease {
  const digest = sha256(pkg);
  return { version, publishedAt: 1, changelog: '', bytes: pkg.length, sha256: digest, signature: signPackage({ slug, version, sha256: digest }, key.privateKey), ...override };
}

function page(slug: string, releases: MarketRelease[]): MarketSuiteDetail {
  return {
    slug,
    name: 'Sample suite',
    tagline: 'Short notes about a topic.',
    category: 'content',
    publisher: { handle: 'halfdesk', name: 'Halfdesk', badge: 'official' },
    icon: null,
    version: releases[0]!.version,
    installs: 0,
    rating: { average: 0, count: 0 },
    updatedAt: 1,
    description: 'Writes notes.',
    screenshots: [],
    permissions: { keys: [], domains: [], mcpServers: [], gates: [], actions: [], requirements: [], minTier: null },
    releases,
    credits: null,
    license: null,
    sourceUrl: null,
    featured: false,
  };
}

/** Lists a package on the fake server. */
function list(slug: string, version: string, pkg: Buffer, key: SigningKey, override: Partial<MarketRelease> = {}, served: Buffer = pkg): MarketRelease {
  const made = release(slug, version, pkg, key, override);
  server.state.pages.set(slug, page(slug, [made]));
  server.state.packages.set(`${slug}@${version}`, served);
  return made;
}

const testEnv = (key: SigningKey, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  HALFDESK_SERVER_URL: url,
  HALFDESK_TEST_INSTANCE: '1',
  HALFDESK_MARKET_TEST_KEYS: JSON.stringify({ [key.keyId]: key.publicKey }),
  ...extra,
});

describe('market', () => {
  it('compares versions as numbers and finds only newer ones', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    const installed = [
      { suiteId: 'a1b2c3', slug: 'older', version: '1.2.0' },
      { suiteId: 'd4e5f6', slug: 'same', version: '2.0.0' },
      { suiteId: 'g7h8i9', slug: 'ahead', version: '3.1.0' },
      { suiteId: 'j1k2l3', slug: 'unlisted', version: '1.0.0' },
    ];
    const index = {
      generatedAt: 1,
      suites: { older: { version: '1.10.0', sha256: 'a'.repeat(64) }, same: { version: '2.0.0', sha256: 'b'.repeat(64) }, ahead: { version: '3.0.9', sha256: 'c'.repeat(64) } },
    };
    expect(newerVersions(installed, index)).toEqual([{ suiteId: 'a1b2c3', slug: 'older', version: '1.2.0', latest: '1.10.0' }]);
  });

  it("says it isn't set up without a server URL", async () => {
    const { call, service } = open({});
    expect(await call('market.setup', {})).toEqual({ serverUrl: null });
    await expect(call('market.home', {})).rejects.toThrow("The marketplace isn't set up in this build.");
    await expect(call('market.install', { slug: 'sample' })).rejects.toThrow("The marketplace isn't set up in this build.");
    // The services refuse a dashboard's install or submission too, whatever the chat's tools do.
    await expect(service.call('market.install', { slug: 'sample' }, { by: 'dashboard' })).rejects.toThrow('Only you install');
    await expect(service.call('market.rate', { slug: 'sample', stars: 5, text: '' }, { by: 'chat', fromDashboard: true })).rejects.toThrow('Only you install');
    await service.closeAll();
  });

  it('fails an install on a wrong hash, a bad or unknown signature or a test key outside a test instance, tries again in a new job, refuses an answer off the schema at once; installs only when all pass', { timeout: 60_000 }, async () => {
    const key = createSigningKey();
    const stranger = createSigningKey();
    const pkg = await makePackage('1.0.0');
    const { call, settled, phases, service } = open(testEnv(key));
    const imports = () => call<ImportInfo[]>('imports.list', {});
    const install = async (slug: string) => settled((await call<ImportInfo>('market.install', { slug })).id);

    // A package changed on the server after it was signed: the job fails while checking.
    const changed = Buffer.from(pkg);
    changed[changed.length - 30] = changed[changed.length - 30]! ^ 0xff;
    list('sample', '1.0.0', pkg, key, {}, changed);
    const first = await install('sample');
    expect(first).toMatchObject({ status: 'failed', error: "This package doesn't match its listing (its hash differs), so nothing was installed.", install: { phase: 'checking' } });
    // Try again is a new job, and the failed one goes. Signed for another version, or by a key the app doesn't know.
    list('sample', '1.0.0', pkg, key, { signature: signPackage({ slug: 'sample', version: '1.0.1', sha256: sha256(pkg) }, key.privateKey) });
    const second = await install('sample');
    expect(second).toMatchObject({ status: 'failed', error: "This package's signature doesn't check, so nothing was installed." });
    expect(second.id).not.toBe(first.id);
    list('sample', '1.0.0', pkg, stranger);
    const third = await install('sample');
    expect(third).toMatchObject({ status: 'failed', error: "This package is signed by a key this app doesn't trust, so nothing was installed.", install: { phase: 'downloading' } });
    expect((await imports()).map((info) => info.id)).toEqual([third.id]);
    // An answer that isn't the contract's is refused before any job.
    server.state.pages.set('sample', { slug: 'sample', name: 'Sample suite' });
    await expect(call('market.install', { slug: 'sample' })).rejects.toThrow("The marketplace sent an answer this version of Halfdesk can't read.");
    server.state.home = { featured: 'nope' };
    await expect(call('market.home', {})).rejects.toThrow("can't read");
    expect(server.seen.filter((request) => request.url.includes('/package')).length).toBe(2);
    // No package is left on disk.
    const importsDir = join(base, 'app', 'data', 'imports');
    expect(readdirSync(importsDir).filter((id) => existsSync(join(importsDir, id, 'pkg.dsuite')))).toEqual([]);

    // The same test key outside a test instance is trusted by nothing.
    list('sample', '1.0.0', pkg, key);
    const plain = open(testEnv(key, { HALFDESK_TEST_INSTANCE: undefined }), memoryKeychain(), 'plain');
    const refused = await plain.settled((await plain.call<ImportInfo>('market.install', { slug: 'sample' })).id);
    expect(refused).toMatchObject({ status: 'failed', error: expect.stringContaining("signed by a key this app doesn't trust") });
    await plain.service.closeAll();

    // Everything checks: the job goes through its phases and adds the suite itself, with no review and no agent. No mode
    // was picked, so it's Auto; the app asks for risky things only (the default), so the suite follows it.
    const started = await call<ImportInfo>('market.install', { slug: 'sample' });
    expect(started).toMatchObject({
      status: 'fetching',
      market: { slug: 'sample', version: '1.0.0' },
      install: { name: 'Sample suite', icon: null, phase: 'downloading', percent: 0 },
    });
    // Asked again while it works, it answers with the same job.
    expect((await call<ImportInfo>('market.install', { slug: 'sample' })).id).toBe(started.id);
    const added = await settled(started.id);
    expect(added.error).toBeNull();
    expect(added).toMatchObject({ status: 'accepted', kind: 'suite', agentId: null, label: 'Marketplace · Sample suite', install: { phase: 'ready' } });
    expect(phases(started.id)).toEqual(['downloading', 'checking', 'settingUp', 'ready']);
    const suite = await call<SuiteDetail>('suites.get', { suiteId: added.suiteId });
    expect(suite.settings.mode).toBe('auto');
    expect(suite.settings.ask).toBeUndefined();
    expect(suite.source?.market).toEqual({ slug: 'sample', version: '1.0.0' });
    expect(server.seen.some((request) => request.url === '/v1/suites/sample/1.0.0/package?reason=install')).toBe(true);
    expect(existsSync(join(importsDir, started.id, 'pkg.dsuite'))).toBe(false);
    await expect(call('market.install', { slug: 'sample' })).rejects.toThrow('already installed');
    // There's nothing to accept: the mode was picked with Install.
    await expect(service.call('imports.accept', { importId: started.id, mode: 'auto' }, { by: 'chat' })).rejects.toThrow('adds itself');
    await service.closeAll();
  });

  it('adds a suite in the mode picked (Auto by default) on "risky" when the app asks for nothing, from the chat too, and stops a download on Cancel', { timeout: 60_000 }, async () => {
    const key = createSigningKey();
    const pkg = await makePackage('1.0.0');
    list('sample', '1.0.0', pkg, key);
    const { call, settled, service, events } = open(testEnv(key));
    await call('ask.set', { level: 'nothing' });
    const started = (await service.call('market.install', { slug: 'sample' }, { by: 'chat' })) as ImportInfo;
    const added = await settled(started.id);
    expect(added.status).toBe('accepted');
    const suite = await call<SuiteDetail>('suites.get', { suiteId: added.suiteId });
    expect(suite.settings).toMatchObject({ ask: 'risky', mode: 'auto' });
    // A mode picked with Install is the suite's, and `risky` keeps its runs in it (only "Never" would run them in Auto).
    list('careful', '1.0.0', pkg, key);
    const careful = await settled((await call<ImportInfo>('market.install', { slug: 'careful', mode: 'manual' })).id);
    expect(careful.install?.mode).toBe('manual');
    expect((await call<SuiteDetail>('suites.get', { suiteId: careful.suiteId })).settings).toMatchObject({ ask: 'risky', mode: 'manual' });

    // Cancel while it downloads: the download stops, and the job and its files go.
    list('other', '1.0.0', pkg, key);
    server.state.held.add('other@1.0.0');
    const downloading = await call<ImportInfo>('market.install', { slug: 'other' });
    const received = () => events.some((event) => event.name === 'imports.changed' && (event.payload as ImportInfo).id === downloading.id && ((event.payload as ImportInfo).install?.percent ?? 0) > 0);
    for (let i = 0; i < 500 && !received(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(received()).toBe(true);
    await call('imports.discard', { importId: downloading.id });
    const statuses = events.flatMap((event) => (event.name === 'imports.changed' && (event.payload as ImportInfo).id === downloading.id ? [(event.payload as ImportInfo).status] : []));
    expect(statuses.at(-1)).toBe('discarded');
    expect(statuses).not.toContain('failed');
    await expect(call('imports.get', { importId: downloading.id })).rejects.toThrow('no longer in the app');
    expect(existsSync(join(base, 'app', 'data', 'imports', downloading.id))).toBe(false);
    expect((await call<{ id: string }[]>('suites.list', {})).length).toBe(2);

    // The chat's folder add follows the same rule once a mode was picked on its card; with none, Manual as before.
    const folder = join(base, 'never-add', 'sample');
    cpSync(SAMPLE, folder, { recursive: true });
    expect((await call<SuiteDetail>('suites.add', { path: folder, mode: 'auto' })).settings).toMatchObject({ mode: 'auto', ask: 'risky' });
    const plain = join(base, 'never-add', 'plain');
    cpSync(SAMPLE, plain, { recursive: true });
    writeFileSync(join(plain, 'suite.yaml'), readFileSync(join(plain, 'suite.yaml'), 'utf8').replace(/^name: .*$/m, 'name: Plain'));
    const manual = (await call<SuiteDetail>('suites.add', { path: plain })).settings;
    expect(manual.mode).toBe('manual');
    expect(manual.ask).toBeUndefined();
    await service.closeAll();
  });

  it('offers a newer version, merges it with a local edit, rates with a per-suite key sent only with ratings, and carries no ids', { timeout: 90_000 }, async () => {
    const key = createSigningKey();
    list('sample', '1.0.0', await makePackage('1.0.0'), key);
    const { call, settled, service, events } = open(testEnv(key));
    // With nothing installed from the marketplace, the update check never asks the server.
    expect(await call<MarketUpdate[]>('market.updates', { refresh: true })).toEqual([]);
    expect(server.seen.some((request) => request.url.startsWith('/v1/index'))).toBe(false);
    const first = await settled((await call<ImportInfo>('market.install', { slug: 'sample' })).id);
    const suite = await call<SuiteDetail>('suites.get', { suiteId: first.suiteId });
    await expect(call('market.rate', { slug: 'other', stars: 5, text: '' })).rejects.toThrow('Only a suite installed here from the marketplace can be rated.');

    // The user's own edit, then 1.0.1 changes another file.
    const agents = join(suite.folder, 'AGENTS.md');
    writeFileSync(agents, `${readFileSync(agents, 'utf8')}\nMy own house rule.\n`);
    const newer = await makePackage('1.0.1', (folder) => writeFileSync(join(folder, 'agents', 'ideas.md'), `${readFileSync(join(folder, 'agents', 'ideas.md'), 'utf8')}\nNew in 1.0.1.\n`));
    const made = list('sample', '1.0.1', newer, key);
    server.state.index = { generatedAt: 2, suites: { sample: { version: '1.0.1', sha256: made.sha256 }, unrelated: { version: '9.0.0', sha256: 'd'.repeat(64) } } };
    const updates = await call<MarketUpdate[]>('market.updates', { refresh: true });
    expect(updates).toEqual([{ suiteId: suite.id, slug: 'sample', version: '1.0.0', latest: '1.0.1' }]);
    expect(events.some((event) => event.name === 'market.updates')).toBe(true);

    // "Update from source" on a marketplace suite goes to the marketplace.
    const review = await settled((await call<ImportInfo>('imports.update', { suiteId: suite.id })).id);
    expect(review.error).toBeNull();
    expect(review).toMatchObject({ status: 'ready', updateOf: suite.id, market: { slug: 'sample', version: '1.0.1' } });
    expect(review.review?.merge?.updated).toContain('agents/ideas.md');
    const updated = await call<SuiteDetail>('imports.accept', { importId: review.id, mode: 'manual' });
    expect(updated.source?.market).toEqual({ slug: 'sample', version: '1.0.1' });
    expect(readFileSync(agents, 'utf8')).toContain('My own house rule.');
    expect(readFileSync(join(suite.folder, 'agents', 'ideas.md'), 'utf8')).toContain('New in 1.0.1.');
    expect(await call('market.updates', {})).toEqual([]);
    await expect(call('market.update', { suiteId: suite.id })).rejects.toThrow('is up to date (1.0.1)');

    // An undo puts the files and the version back, so the update is offered again.
    await call('suites.undoUpdate', { suiteId: suite.id });
    expect((await call<SuiteDetail>('suites.get', { suiteId: suite.id })).source?.market).toEqual({ slug: 'sample', version: '1.0.0' });
    expect(await call<MarketUpdate[]>('market.updates', {})).toEqual([expect.objectContaining({ latest: '1.0.1' })]);

    // Ratings: one random key, made once and kept here, never sent; each suite's ratings send an HMAC of its slug.
    expect(await call('market.rate', { slug: 'sample', stars: 4, text: 'Useful.' })).toEqual({ average: 4.5, count: 2 });
    await call('market.rate', { slug: 'sample', stars: 5, text: '' });
    const machineKey = readFileSync(join(base, 'app', 'data', 'market', 'rating-key'), 'utf8');
    expect(machineKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const ratingKey = createHmac('sha256', Buffer.from(machineKey, 'base64url')).update('sample').digest('base64url');
    expect(ratingKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rated = server.seen.filter((request) => request.url === '/v1/suites/sample/ratings');
    expect(rated.map((request) => JSON.parse(request.body.toString('utf8')))).toEqual([
      { key: ratingKey, stars: 4, text: 'Useful.', version: '1.0.0' },
      { key: ratingKey, stars: 5, text: '', version: '1.0.0' },
    ]);
    expect((await call<{ myRating: unknown; installed: unknown }>('market.suite', { slug: 'sample' })).myRating).toEqual({ stars: 5, text: '' });

    for (const request of server.seen) {
      expect(request.headers['user-agent']).toMatch(/^Halfdesk\/\d+\.\d+\.\d+ \(\w+\)$/);
      expect(request.headers.cookie).toBeUndefined();
      expect(request.headers.authorization).toBeUndefined();
      const sent = `${request.url}${JSON.stringify(request.headers)}${request.body.toString('latin1')}`;
      expect(sent).not.toContain(machineKey);
      if (!request.url.endsWith('/ratings')) expect(sent).not.toContain(ratingKey);
    }
    await service.closeAll();
  });

  it('caches media as a data URL, and refuses what is not an image', async () => {
    const key = createSigningKey();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)]);
    server.state.media.set(`${'a'.repeat(32)}.png`, png);
    server.state.media.set(`${'b'.repeat(32)}.png`, Buffer.from('<html>not an image</html>'));
    const { call, service } = open(testEnv(key));
    const shown = await call<{ dataUrl: string }>('market.media', { id: `${'a'.repeat(32)}.png` });
    expect(shown.dataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    await call('market.media', { id: `${'a'.repeat(32)}.png` });
    expect(server.seen.filter((request) => request.url.startsWith('/v1/media/')).length).toBe(1);
    await expect(call('market.media', { id: `${'b'.repeat(32)}.png` })).rejects.toThrow("isn't a PNG, JPEG or WebP");
    await service.closeAll();
  });

  it("sends a suite for review without data, context, rules.md or preferences.md, refuses secrets, and keeps the receipt", { timeout: 60_000 }, async () => {
    const key = createSigningKey();
    const keychain = memoryKeychain();
    const { call, service, events } = open(testEnv(key), keychain);
    const folder = join(base, 'mine', 'sample');
    cpSync(SAMPLE, folder, { recursive: true });
    writeFileSync(join(folder, 'suite.yaml'), `version: 1.0.0\n${readFileSync(join(folder, 'suite.yaml'), 'utf8')}`);
    writeFileSync(join(folder, 'notes', 'green-tea.md'), 'Data the suite made.\n');
    mkdirSync(join(folder, 'shots'));
    writeFileSync(join(folder, 'shots', 'one.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]));
    const secret = `sk-ant-api03-${'Q'.repeat(30)}`;
    writeFileSync(join(folder, 'agents', 'helper.md'), `Use this: ${secret}\n`);
    const suite = await call<SuiteDetail>('suites.add', { path: folder });
    // What's the user's alone: the suite's context, the rules it learned and their taste settings. Export keeps them.
    mkdirSync(join(suite.folder, '.halfdesk', 'context'), { recursive: true });
    writeFileSync(join(suite.folder, '.halfdesk', 'context', 'notes.md'), 'My private notes.\n');
    writeFileSync(join(suite.folder, 'rules.md'), '# Rules\n\n- Never mention my clients.\n');
    writeFileSync(join(suite.folder, 'preferences.md'), '---\ntone: Dry\n---\nI run a tea shop.\n');
    const exported = await call<{ path: string }>('suites.export', { suiteId: suite.id, includeData: false, path: join(base, 'exported') });
    expect((await unpack(readFileSync(exported.path))).files).toEqual(expect.arrayContaining(['.halfdesk/context/notes.md', 'rules.md', 'preferences.md']));
    const params = {
      suiteId: suite.id,
      slug: 'sample',
      category: 'content' as const,
      tagline: 'Short notes about a topic.',
      description: 'Writes notes.',
      changelog: 'First release.',
      screenshots: [{ path: 'shots/one.png', caption: 'The notes' }],
      author: { name: 'Ada', email: null },
      note: 'My first suite.',
    };

    let preview = await call<SubmitPreview>('market.submitPreview', { suiteId: suite.id });
    expect(preview).toMatchObject({ version: '1.0.0', last: null, author: '', slugSuggestion: 'sample-suite', images: ['shots/one.png'] });
    expect(preview.problems).toEqual([expect.stringMatching(/^Secrets found, so it can't be sent for review: agents\/helper\.md \(.+, sk-ant-\)\./)]);
    await expect(call('market.submit', params)).rejects.toThrow(/^Secrets found, so it can't be sent for review: agents\/helper\.md/);
    await expect(call('market.submit', { ...params, screenshots: [{ path: '../outside.png', caption: '' }] })).rejects.toThrow();
    expect(server.state.submissions.size).toBe(0);
    // The suite's own folder (adding copied it) still holds the secret: nothing was changed.
    expect(readFileSync(join(suite.folder, 'agents', 'helper.md'), 'utf8')).toContain(secret);
    await expect(service.call('market.submit', params, { by: 'chat', fromDashboard: true })).rejects.toThrow('Only you install');

    rmSync(join(suite.folder, 'agents', 'helper.md'));
    const sent = await call<MarketSubmission>('market.submit', params);
    expect(sent).toMatchObject({ suiteId: suite.id, name: suite.name, receipt: { status: 'pending', slug: 'sample', version: '1.0.0' } });
    const [stored] = [...server.state.submissions.values()];
    // No token and no signature: the server signs what the owner approves.
    expect(stored!.auth).toBeUndefined();
    expect(stored!.form.get('signature')).toBeNull();
    const { files } = await unpack(Buffer.from(await (stored!.form.get('package') as File).arrayBuffer()));
    expect(files).toEqual(expect.arrayContaining(['suite.yaml', 'AGENTS.md', 'shots/one.png']));
    expect(files.filter((path) => /^(notes\/|\.halfdesk\/|rules\.md$|preferences\.md$)/.test(path))).toEqual([]);
    expect(JSON.parse(String(stored!.form.get('submission')))).toEqual({
      listing: { slug: 'sample', category: 'content', tagline: 'Short notes about a topic.', description: 'Writes notes.', changelog: 'First release.', captions: ['The notes'], credits: null, sourceUrl: null },
      author: { name: 'Ada', email: null, url: null },
      note: 'My first suite.',
    });
    expect(stored!.form.get('screenshot0')).toBeInstanceOf(File);
    expect(events.filter((event) => event.name === 'market.submissions').at(-1)?.payload).toEqual([sent]);

    // The next one starts from this listing and author (its What's new too, as the version is the same), and counts
    // exactly what was sent.
    preview = await call<SubmitPreview>('market.submitPreview', { suiteId: suite.id });
    expect(preview).toMatchObject({ slugSuggestion: 'sample', author: 'Ada', last: { tagline: 'Short notes about a topic.', changelog: 'First release.' }, problems: [] });
    expect(preview.files).toBe(files.length);

    // A receipt read again only while in review; one the server can't answer keeps its status.
    const receipts = () => server.seen.filter((request) => request.url.startsWith('/v1/submissions/')).length;
    server.state.submissions.set(sent.receipt.id, { ...stored!, receipt: null });
    expect((await call<MarketSubmission[]>('market.submissions', { refresh: true }))[0]!.receipt.status).toBe('pending');
    server.state.submissions.set(sent.receipt.id, { ...stored!, receipt: { ...sent.receipt, status: 'rejected', reason: 'Add a screenshot of the dashboard.', decidedAt: 9 } });
    expect((await call<MarketSubmission[]>('market.submissions', { refresh: true }))[0]!.receipt).toMatchObject({ status: 'rejected', reason: 'Add a screenshot of the dashboard.' });
    const asked = receipts();
    await call('market.submissions', { refresh: true });
    expect(receipts()).toBe(asked);
    // A new version starts with an empty What's new.
    writeFileSync(join(suite.folder, 'suite.yaml'), readFileSync(join(suite.folder, 'suite.yaml'), 'utf8').replace('version: 1.0.0', 'version: 1.0.1'));
    expect((await call<SubmitPreview>('market.submitPreview', { suiteId: suite.id })).last).toMatchObject({ tagline: 'Short notes about a topic.', changelog: '' });
    expect(keychain.values).toEqual({});
    await service.closeAll();
  });
});
