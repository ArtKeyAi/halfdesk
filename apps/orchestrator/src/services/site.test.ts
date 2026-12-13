import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentSession, McpLaunch, SessionOptions } from '@halfdesk/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentEvent, RequestAnswer, SiteRead, ToolKind } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActivity } from '../activity';
import { createRegistry } from '../agents/registry';
import { agentToolName, createBridge, type Bridge } from '../bridge';
import type { ServiceContext } from '../context';
import type { Lookup } from '../env/find/fetch';
import { createRouting } from '../routing';
import { defaultSettings, type SettingsStore } from '../settings';
import { keyPages, LOGO_BYTES, logoDataUrl, siteUrl } from './site';
import { createSiteReader, firstOpened } from './site-read';
import { checkProfile, onSite, sitePolicy, type SiteSeen } from './site-session';

/** "Drop your website link": the agent's proposal and its checks, its tools, and the fallback to the head read. */

const PUBLIC = '93.184.216.34';
const lookup: Lookup = async (host) => {
  if (host.endsWith('nowhere.example')) throw new Error('ENOTFOUND');
  return ({ 'intranet.acme.example': ['10.0.0.5'] })[host] ?? [PUBLIC];
};

const EMPTY = { name: '', description: '', country: '', audience: '', voice: { tone: '', words: [] }, logo: '' };
const GOOD = {
  name: 'Acme',
  description: 'Acme makes light shoes for trail runners, sold online and in two shops.',
  country: 'Germany',
  audience: 'Trail runners who want lighter shoes.',
  voice: { tone: 'plain, warm, a little playful', words: ['trail', 'Run lighter', 'weekend warriors'] },
  logo: 'https://acme.example/img/logo.svg',
};
const seen = (extra: Partial<SiteSeen> = {}): SiteSeen => ({
  pages: ['https://acme.example/'],
  text: 'Acme. Run lighter on every trail. Shoes for weekend warriors.',
  logos: ['https://acme.example/img/logo.svg'],
  ...extra,
});

describe('the profile proposal', () => {
  it('takes "" for what the site doesn\'t say, and leaves it empty', () => {
    const checked = checkProfile(EMPTY, seen());
    expect(checked).toEqual({ ok: true, dropped: [], found: EMPTY });
  });

  it('refuses a field the profile has no place for, instead of keeping it', () => {
    const top = checkProfile({ ...GOOD, phone: '+49 30 1234' }, seen());
    const inVoice = checkProfile({ ...GOOD, voice: { ...GOOD.voice, slogan: 'Run lighter' } }, seen());
    expect(top.ok).toBe(false);
    expect(inVoice.ok).toBe(false);
    if (!top.ok) expect(top.problems.join('\n')).toMatch(/phone/);
  });

  it('refuses what goes past the limits', () => {
    expect(checkProfile({ ...GOOD, description: 'x'.repeat(1501) }, seen()).ok).toBe(false);
    expect(checkProfile({ ...GOOD, country: 'x'.repeat(101) }, seen()).ok).toBe(false);
    expect(checkProfile({ ...GOOD, voice: { tone: '', words: Array.from({ length: 13 }, (_, i) => `w${i}`) } }, seen()).ok).toBe(false);
  });

  it("refuses a sentence as one of the voice's words, so the agent sends short ones", () => {
    const checked = checkProfile({ ...GOOD, voice: { tone: 'plain', words: ['Run lighter', 'Turn your AI workflows into real apps'] } }, seen());
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.problems.join('\n')).toMatch(/One to four words each/);
    expect(checkProfile({ ...GOOD, voice: { tone: 'plain', words: ['Run lighter on every'] } }, seen()).ok).toBe(true);
  });

  it('refuses a profile before any page was read', () => {
    const checked = checkProfile(GOOD, seen({ pages: [], text: '' }));
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.problems[0]).toMatch(/Read it with web_fetch first/);
  });

  it('keeps only the words a page has and a logo a page showed', () => {
    const checked = checkProfile({ ...GOOD, voice: { tone: 'plain', words: ['Run lighter', 'run  LIGHTER', 'world-class'] }, logo: 'https://cdn.example/made-up.png' }, seen());
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.found.voice.words).toEqual(['Run lighter']);
    expect(checked.found.logo).toBe('');
    expect(checked.dropped).toHaveLength(2);
  });
});

describe('the address and the key pages', () => {
  it('takes an address however it is typed', () => {
    expect(siteUrl('Halfdesk.io.')).toBe('https://halfdesk.io/');
    expect(siteUrl('\u201cacme.de:8080/shop\u201d')).toBe('https://acme.de:8080/shop');
    expect(siteUrl('http://acme.example')).toBe('http://acme.example/');
    expect(siteUrl('münchen-bäckerei.de')).toBe('https://xn--mnchen-bckerei-dib09a.de/');
    expect(siteUrl('mailto:hi@acme.example')).toBeNull();
  });

  it('ranks the pages that say the most about the business first, and leaves out the rest', () => {
    const urls = ['/blog/2024/new-shoes', '/de/ueber-uns', '/pricing', '/login', '/privacy', '/impressum', '/logo.png', '/docs', '/kunden', '/', 'https://other.example/about'].map(
      (path) => new URL(path, 'https://acme.example').href,
    );
    const pages = keyPages(urls, (url) => onSite(url, ['acme.example']));
    expect(pages.slice(0, 2)).toEqual(['https://acme.example/de/ueber-uns', 'https://acme.example/pricing']);
    expect(pages).toContain('https://acme.example/impressum');
    expect(pages).toContain('https://acme.example/kunden');
    expect(pages.join(' ')).not.toMatch(/blog|login|privacy|logo|other\.example/);
  });
});

describe('the logo', () => {
  it('becomes a data: URL only for an image type, up to 256 KB', () => {
    expect(logoDataUrl('image/svg+xml; charset=utf-8', new TextEncoder().encode('<svg/>'))).toBe('data:image/svg+xml;base64,PHN2Zy8+');
    expect(logoDataUrl('text/html', new Uint8Array(10))).toBeNull();
    expect(logoDataUrl('image/png', new Uint8Array(LOGO_BYTES + 1))).toBeNull();
  });
});

describe('opening a site', () => {
  const page = (url: string) => ({ url, text: '', truncated: false });
  const after = <T,>(ms: number, value: T, fail = false) => new Promise<T>((resolve, reject) => setTimeout(() => (fail ? reject(new Error(String(value))) : resolve(value)), ms));

  it('prefers https, but takes http when https hangs', async () => {
    const both = await firstOpened([after(50, page('https://a.example/')), after(10, page('http://a.example/'))]);
    expect(both).toEqual({ page: page('https://a.example/') });
    const started = Date.now();
    const hanging = await firstOpened([new Promise<never>(() => {}), after(10, page('http://a.example/'))]);
    expect(hanging).toEqual({ page: page('http://a.example/') });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('gives every failure, in order, when nothing opens', async () => {
    const fail = (ms: number, why: string) => after<never>(ms, why as never, true);
    expect(await firstOpened([fail(20, 'one'), fail(5, 'two')])).toEqual({ failures: ['one', 'two'] });
  });
});

describe("the reading session's tools", () => {
  const tools = [{ name: 'web_fetch' }, { name: 'propose_profile' }];
  const site = { hosts: ['acme.example'], lookup };
  const ask = (toolName: string, kind: ToolKind, title = toolName): AgentEvent => ({ type: 'permission', requestId: 'r', toolName, kind, title, detail: null, paths: [] });
  const decision = async (event: AgentEvent) => ((await sitePolicy('claude', event, tools, site)) as { decision: string } | null)?.decision;

  it('allows web_fetch, propose_profile and the agent\'s own web search', async () => {
    expect(await decision(ask(agentToolName('claude', 'web_fetch'), 'other'))).toBe('allow');
    expect(await decision(ask(agentToolName('claude', 'propose_profile'), 'other'))).toBe('allow');
    expect(await decision(ask('WebSearch', 'search', 'acme running shoes'))).toBe('allow');
  });

  it("allows the agent's own fetch only for a page of this site on a public host", async () => {
    expect(await decision(ask('WebFetch', 'fetch', 'https://www.acme.example/about'))).toBe('allow');
    expect(await decision(ask('WebFetch', 'fetch', 'https://other.example/acme'))).toBe('deny');
    expect(await decision(ask('WebFetch', 'fetch', 'http://acme.example/'))).toBe('allow');
    expect(await decision(ask('WebFetch', 'fetch', 'ftp://acme.example/'))).toBe('deny');
    expect(await decision(ask('WebFetch', 'fetch', 'https://intranet.acme.example/'))).toBe('deny');
  });

  it.each([
    ['Write', 'edit'],
    ['Edit', 'edit'],
    ['Bash', 'execute'],
    ['Read', 'read'],
    ['Grep', 'search'],
    ['mcp__other__web_fetch', 'other'],
  ] as const)('denies %s', async (toolName, kind) => {
    expect(await decision(ask(toolName, kind))).toBe('deny');
  });
});

// ---- The reader, end to end, on a fake agent and a fake web ------------------------------------------------------

const HOME = `<html lang="en"><head><title>Acme | Shoes</title><meta name="description" content="Light shoes."><link rel="icon" href="/favicon.png"></head>
  <body><img src="/img/logo.svg" alt="Acme logo"><h1>Run lighter on every trail.</h1><a href="/about">About</a></body></html>`;
const ABOUT = '<html><head><title>About</title></head><body><p>We are a small team in Berlin making shoes for weekend warriors.</p></body></html>';
const SPA = '<html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>';
const SITEMAP = ['/pricing', '/contact', '/blog/2024/new-shoes', '/login', '/about'].map((path) => `<url><loc>https://acme.example${path}</loc></url>`).join('');
const PAGES: Record<string, string> = {
  'https://acme.example/': HOME,
  'https://acme.example/about': ABOUT,
  'https://spa.example/': SPA,
  // Only over plain http; only with www.
  'http://plain.example/': '<html><head><title>Plain Bakery</title></head><body>Bread since 1950.</body></html>',
  'https://www.bare.example/': '<html><head><title>Bare Studio</title></head><body>Design.</body></html>',
};
/** Hosts whose https doesn't answer (no https, or a certificate for www. only). */
const NO_HTTPS = new Set(['plain.example', 'www.plain.example', 'bare.example']);

const fakeFetch = (async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol === 'https:' && NO_HTTPS.has(url.hostname)) throw new TypeError('fetch failed');
  if (url.hostname === 'blocked.example') return new Response('Forbidden', { status: 403 });
  if (url.href === 'https://acme.example/sitemap.xml') return new Response(`<urlset>${SITEMAP}</urlset>`, { headers: { 'content-type': 'application/xml' } });
  const page = PAGES[url.href];
  return page ? new Response(page, { headers: { 'content-type': 'text/html' } }) : new Response('not found', { status: 404 });
}) as typeof fetch;

/** What the fake agent does in its turn: read pages, then propose; or fail, or never end. */
interface Script {
  reads: string[];
  proposal: Record<string, unknown> | null;
  fail?: boolean;
  hang?: boolean;
  replies: string[];
  options: SessionOptions[];
  prompts?: string[];
}

async function bridgeClient(launch: McpLaunch) {
  if (launch.type !== 'http') throw new Error('Expected the http bridge.');
  const client = new Client({ name: 'fake-reader', version: '0' });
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
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt(text: string) {
          script.prompts?.push(text);
          if (script.fail) throw new Error('The model is overloaded.');
          if (script.hang) return new Promise<void>(() => {});
          const client = await bridgeClient(options.mcpServers![0]!);
          for (const url of script.reads) script.replies.push(await client.call('web_fetch', { url }));
          if (script.proposal) script.replies.push(await client.call('propose_profile', script.proposal));
          script.proposal = null;
          await client.close();
          emit({ type: 'text', delta: 'DONE' });
          emit({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async (_requestId: string, _answer: RequestAnswer) => {},
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => emit({ type: 'exit', code: 0 }),
      };
    },
  };
}

let base: string;
let bridge: Promise<Bridge> | null;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-site-'));
  bridge = null;
});
afterEach(async () => {
  await bridge?.then((started) => started.stop());
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function open(script: Script | null, timeoutMs = 30_000) {
  let current = defaultSettings();
  const settings: SettingsStore = { get: () => current, update: async (change) => (current = change(current)) };
  const events: SiteRead[] = [];
  const emit = (event: { name: string; payload: unknown }) => void (event.name === 'setup.siteChanged' && events.push(event.payload as SiteRead));
  const registry = createRegistry(script ? [fakeAdapter(script)] : [], settings, emit);
  const dataDir = join(base, 'data');
  const reader = createSiteReader({
    context: {
      dataDir,
      emit,
      call: (async () => {
        throw new Error('No suites here.');
      }) as unknown as ServiceContext['call'],
      registry,
      routing: createRouting({ registry, settings, dataDir, emit }),
      bridge: () => (bridge ??= createBridge()),
      activity: createActivity(emit),
    },
    fetch: fakeFetch,
    lookup,
    timeoutMs,
  });
  async function settled(readId: string): Promise<SiteRead> {
    for (let i = 0; i < 500; i++) {
      const read = await reader['setup.siteRead']({ readId });
      if (read.status !== 'reading') return read;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('The reading never ended.');
  }
  return { reader, settled, events };
}

const script = (extra: Partial<Script> = {}): Script => ({ reads: ['https://acme.example/', 'https://acme.example/about'], proposal: GOOD, replies: [], options: [], ...extra });

describe('reading a website', () => {
  it("answers with the page's head at once, then fills in the profile from the agent's reading", async () => {
    const fake = script({ proposal: { ...GOOD, country: 'Germany', voice: { tone: 'plain', words: ['Run lighter', 'award-winning'] } }, prompts: [] });
    const { reader, settled } = open(fake);
    const first = await reader['setup.readSite']({ url: 'acme.example' });
    expect(first.status).toBe('reading');
    expect(first.profile).toMatchObject({ name: 'Acme', description: 'Light shoes.', logo: 'https://acme.example/favicon.png', audience: '' });
    const done = await settled(first.id);
    expect(done.status).toBe('done');
    expect(done.pages).toEqual(['https://acme.example/', 'https://acme.example/about']);
    expect(done.profile).toMatchObject({
      name: 'Acme',
      website: 'https://acme.example',
      description: GOOD.description,
      country: 'Germany',
      audience: GOOD.audience,
      voice: 'Plain. Words they use: “Run lighter”.',
      logo: 'https://acme.example/img/logo.svg',
    });
    // The agent ran in Manual mode with only the bridge, and its pages came back with the logos they show.
    expect(fake.options[0]).toMatchObject({ mode: 'manual', shell: false, persist: false });
    expect(fake.replies[0]).toContain('https://acme.example/img/logo.svg');
    expect(fake.replies.at(-1)).toMatch(/^Accepted, without "award-winning"/);
    // The site's key pages, from its links and its sitemap, go to the agent; sign-in and blog posts don't.
    const list = fake.prompts![0]!.split('Pages found on the site')[1]!;
    for (const page of ['/about', '/pricing', '/contact']) expect(list).toContain(`https://acme.example${page}`);
    expect(list).not.toMatch(/login|blog/);
  });

  it('reads the page the person gave and the home page', async () => {
    const fake = script({ prompts: [] });
    const { reader, settled } = open(fake);
    await settled((await reader['setup.readSite']({ url: 'acme.example/about' })).id);
    expect(fake.prompts![0]).toContain('https://acme.example/about (the page the person gave) and the home page, https://acme.example/');
  });

  it("keeps the head read, with a line saying why, when there's no agent", async () => {
    const { reader } = open(null);
    const read = await reader['setup.readSite']({ url: 'https://acme.example/' });
    expect(read.status).toBe('headOnly');
    expect(read.profile).toMatchObject({ name: 'Acme', description: 'Light shoes.' });
    expect(read.note).toMatch(/No agent is ready/);
  });

  it('keeps the head read when the agent fails, times out or is stopped', async () => {
    const failed = open(script({ fail: true }));
    const one = await failed.settled((await failed.reader['setup.readSite']({ url: 'acme.example' })).id);
    expect(one).toMatchObject({ status: 'headOnly', profile: { name: 'Acme' } });
    expect(one.note).toMatch(/overloaded/);

    const slow = open(script({ hang: true }), 300);
    const two = await slow.settled((await slow.reader['setup.readSite']({ url: 'acme.example' })).id);
    expect(two).toMatchObject({ status: 'headOnly', profile: { name: 'Acme' } });
    expect(two.note).toMatch(/took longer/);

    const stopped = open(script({ hang: true }));
    const started = await stopped.reader['setup.readSite']({ url: 'acme.example' });
    const three = await stopped.reader['setup.siteStop']({ readId: started.id });
    expect(three).toMatchObject({ status: 'headOnly', profile: { name: 'Acme' }, note: 'You stopped the reading.' });
  });

  it('leaves a page that is only JavaScript to the agent', async () => {
    const { reader, settled } = open(script({ reads: ['https://spa.example/'], proposal: EMPTY }));
    const first = await reader['setup.readSite']({ url: 'spa.example' });
    expect(first.status).toBe('reading');
    expect(first.profile).toMatchObject({ name: '', description: '' });
    expect((await settled(first.id)).status).toBe('done');
  });

  it('takes every address: one that opens only over http or with www. is read, one that never opens keeps its address', async () => {
    const { reader } = open(null);
    const read = (url: string) => reader['setup.readSite']({ url });
    expect((await read('plain.example')).profile).toMatchObject({ name: 'Plain Bakery', website: 'http://plain.example' });
    expect((await read('bare.example')).profile).toMatchObject({ name: 'Bare Studio', website: 'https://www.bare.example' });
    const blocked = await read('blocked.example');
    expect(blocked).toMatchObject({ status: 'headOnly', profile: { website: 'https://blocked.example', name: '' } });
    expect(blocked.note).toMatch(/couldn't open blocked\.example \(The page answered with HTTP 403\)/);
    expect((await read('https://intranet.acme.example/')).note).toMatch(/on your own network/);
    expect((await read('localhost:3000')).note).toMatch(/on your own network/);
    expect((await read('nowhere.example')).note).toMatch(/couldn't find nowhere\.example\. Check the spelling/);
    expect(await read('mailto:hi@acme.example')).toMatchObject({ status: 'headOnly', profile: { website: 'mailto:hi@acme.example' } });
  });

  it("reads a site without https for the agent too, even when it asks for the https address", async () => {
    const fake = script({ reads: ['https://plain.example/'], proposal: { ...EMPTY, description: 'A bakery.' } });
    const { reader, settled } = open(fake);
    const done = await settled((await reader['setup.readSite']({ url: 'plain.example' })).id);
    expect(done).toMatchObject({ status: 'done', pages: ['http://plain.example/'], profile: { name: 'Plain Bakery', description: 'A bakery.' } });
  });

  it("hands a site that didn't open to the agent, and keeps its address when the agent can't read it either", async () => {
    const fake = script({ reads: ['https://blocked.example/'], proposal: null, prompts: [] });
    const { reader, settled } = open(fake);
    const first = await reader['setup.readSite']({ url: 'blocked.example' });
    expect(first.status).toBe('reading');
    expect(fake.prompts).toEqual([]);
    const end = await settled(first.id);
    expect(fake.prompts![0]).toMatch(/I couldn't open it myself/);
    expect(end).toMatchObject({ status: 'headOnly', profile: { website: 'https://blocked.example' } });
    expect(end.note).toMatch(/Add the rest with Edit/);
  });

  it('only reads the site\'s own pages', async () => {
    const other = script({ reads: ['https://other.example/acme'], proposal: null });
    const second = open(other);
    await second.settled((await second.reader['setup.readSite']({ url: 'acme.example' })).id);
    expect(other.replies[0]).toMatch(/Only this site's pages/);
  });
});
