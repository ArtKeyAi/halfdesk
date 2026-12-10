import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ContextInfo, ContextScope, EventOf, OrchestratorApi, OrchestratorEvents, Params, Result } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listChanges, readChanges, undoChange } from '../changes';
import { contextTools } from '../chat/context-tools';
import type { ChatToolHooks } from '../chat/tools';
import type { CallOrigin, ServiceContext } from '../context';
import { planUpdate, applyUpdate } from '../imports/update';
import { openCheckpoints } from '../suites/checkpoints';
import { htmlToText } from './html';
import { createContextService, ONLY_YOU_CONTEXT, type ContextMethods } from './index';
import { fetchPage } from './page';

const SUITE = 'pipe0001';
const SAMPLE = join(import.meta.dirname, '..', '..', '..', '..', 'packages', 'suite', 'examples', 'sample');
const HOST: CallOrigin = { by: 'host' };
const CHAT: CallOrigin = { by: 'chat' };

let base: string;
let folder: string;
let dataDir: string;
let events: EventOf<OrchestratorEvents>[];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-ctx-'));
  folder = join(base, 'suite');
  dataDir = join(base, 'data');
  cpSync(SAMPLE, folder, { recursive: true });
  events = [];
});
afterEach(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function write(root: string, files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

/** A file on this computer to add, in a folder of its own. */
function source(name: string, content: string | Buffer): string {
  const dir = mkdtempSync(join(base, 'src-'));
  writeFileSync(join(dir, name), content);
  return join(dir, name);
}

function service() {
  const context = {
    dataDir,
    emit: (event: EventOf<OrchestratorEvents>) => events.push(event),
    async call(method: string, params: { suiteId?: string }) {
      if (method !== 'suites.get' || params.suiteId !== SUITE) throw new Error(`Unexpected ${method}`);
      return { id: SUITE, name: 'Blog', folder, agents: ['ideas', 'draft', 'publish'].map((name) => ({ name, description: null })) };
    },
  } as unknown as ServiceContext;
  const handlers = createContextService(context);
  /** Calls a handler the way `context.call` does, with the caller's origin. */
  return <M extends ContextMethods>(method: M, params: Params<OrchestratorApi, M>, origin: CallOrigin = HOST) =>
    (handlers[method] as unknown as (params: unknown, origin: CallOrigin) => Promise<Result<OrchestratorApi, M>>)(params, origin);
}

const app: ContextScope = { kind: 'app' };
const suite: ContextScope = { kind: 'suite', suiteId: SUITE };
const contextDir = join('.halfdesk', 'context');

describe('HTML to text', () => {
  it('keeps the title, headings, paragraphs and lists, and drops scripts, styles and the page chrome', () => {
    const { title, text } = htmlToText(`<!doctype html><html><head><title>Green &amp; tea</title><style>p { color: red }</style>
      <script>var s = "</div><p>not text</p>";</script></head>
      <body><nav><ul><li>Home</li><li>Blog</li></ul><nav>nested</nav></nav><header>Site header</header>
      <main><article><header><h1>Brewing   guide</h1></header>
        <p>Use water at 80&nbsp;&deg;C &#8212; never boiling.<br>Steep 2&#x2013;3 minutes.</p>
        <!-- a comment <p>hidden</p> -->
        <h2>Steps</h2><ol><li>Heat</li><li>Steep<ul><li>Short</li></ul></li></ol>
        <pre>  keep
    spacing</pre>
        <aside>Related posts</aside><noscript>Enable JS</noscript>
      </article></main><footer>Footer links</footer></body></html>`);
    expect(title).toBe('Green & tea');
    expect(text).toBe(
      ['# Brewing guide', '', 'Use water at 80 °C — never boiling.', 'Steep 2–3 minutes.', '', '## Steps', '', '1. Heat', '2. Steep', '  - Short', '', '  keep', '    spacing'].join('\n'),
    );
    for (const gone of ['not text', 'Home', 'nested', 'Site header', 'hidden', 'Related', 'Enable JS', 'Footer', 'color']) expect(text).not.toContain(gone);
    // Hostile markup (unclosed quotes, no `>`) stays linear: about 0.1 s here, minutes when it wasn't. The test's timeout guards it.
    expect(htmlToText(`<p>${'<a title="x '.repeat(200_000)}`).text.length).toBeGreaterThan(0);
  });
});

describe('the context store', () => {
  it('copies files in under their own names, numbers clashes, removes them, and refuses what cannot be context', async () => {
    const context = service();
    await context('context.addFile', { scope: app, path: source('notes.md', '# One') }, HOST);
    await context('context.addFile', { scope: app, path: source('notes.md', '# Two') }, HOST);
    const third = await context('context.addFile', { scope: app, path: source('NOTES.md', '# Three') }, HOST);
    expect(third.items.map((item) => item.name)).toEqual(['notes.md', 'notes (2).md', 'NOTES (3).md']);
    expect(readFileSync(join(dataDir, 'context', 'files', 'notes (2).md'), 'utf8')).toBe('# Two');
    expect(third.sent).toEqual({ bytes: 17, budget: 64 * 1024, over: [] });
    expect(events.at(-1)).toEqual({ name: 'context.changed', payload: { scope: app } });

    const removed = await context('context.remove', { scope: app, itemId: third.items[1]!.id }, HOST);
    expect(removed.items.map((item) => item.name)).toEqual(['notes.md', 'NOTES (3).md']);
    expect(existsSync(join(dataDir, 'context', 'files', 'notes (2).md'))).toBe(false);

    const refused = (scope: ContextScope, path: string) => context('context.addFile', { scope, path }, HOST);
    await expect(refused(app, source('scan.pdf', '%PDF-1.7\0'))).rejects.toThrow('takes text files only');
    await expect(refused(app, source('.env', 'KEY=1'))).rejects.toThrow('env file');
    await expect(refused(suite, source('tool.exe', Buffer.from([77, 90, 0, 1])))).rejects.toThrow("isn't text, a PDF or an image");
    await expect(refused(app, source('big.txt', Buffer.alloc(5 * 1024 * 1024 + 1, 97)))).rejects.toThrow('over 5 MB');
    await expect(refused(app, 'notes.md')).rejects.toThrow('full path');
    // A suite takes a PDF, which steps read by path.
    const pdf = await refused(suite, source('scan.pdf', '%PDF-1.7\0'));
    expect(pdf.items).toMatchObject([{ name: 'scan.pdf', text: false }]);
  }, 60_000);

  it("refuses a dashboard, a chat turn a dashboard started, and a step that isn't one of the suite's subagents", async () => {
    const context = service();
    for (const origin of [{ by: 'dashboard' }, { by: 'chat', fromDashboard: true }, { by: 'schedule' }] as CallOrigin[]) {
      await expect(context('context.setNotes', { scope: app, notes: 'x' }, origin)).rejects.toThrow(ONLY_YOU_CONTEXT);
      await expect(context('context.addPage', { scope: app, url: 'https://example.com' }, origin)).rejects.toThrow(ONLY_YOU_CONTEXT);
    }
    expect(existsSync(join(dataDir, 'context'))).toBe(false);
    await expect(context('context.setNotes', { scope: { kind: 'step', suiteId: SUITE, agent: 'nobody' }, notes: 'x' }, HOST)).rejects.toThrow("isn't a subagent");

    // The chat's tools refuse in a dashboard's turn before any card, and otherwise only ask on a card.
    const cards: Array<{ method: string; params: unknown }> = [];
    const calls: string[] = [];
    let dashboardTurn = true;
    const hooks = {
      call: async (method: string) => (calls.push(method), { name: 'Blog' }),
      fromDashboard: () => dashboardTurn,
      suiteId: SUITE,
      confirm: async (method: string, params: unknown) => void cards.push({ method, params }),
      policy: async () => ({ level: 'everything', allowed: [] }),
    } as unknown as ChatToolHooks;
    const tool = contextTools(hooks).find((item) => item.name === 'context_set_notes')!;
    await expect(tool.run({ notes: 'Posts are for founders.' }, new AbortController().signal)).rejects.toThrow(ONLY_YOU_CONTEXT);
    expect(cards).toEqual([]);
    dashboardTurn = false;
    await tool.run({ notes: 'Posts are for founders.' }, new AbortController().signal);
    expect(cards).toEqual([{ method: 'context.setNotes', params: { scope: suite, notes: 'Posts are for founders.' } }]);
    expect(calls).not.toContain('context.setNotes');
  }, 60_000);
});

describe("a suite's context", () => {
  it('records each write as a change, undoes an older one alone, and is versioned whatever the .gitignore says', async () => {
    write(folder, { '.gitignore': '.halfdesk/\n*.md\n' });
    const context = service();
    const a = await context('context.addFile', { scope: suite, path: source('a.md', 'Alpha') }, HOST);
    const b = await context('context.addFile', { scope: suite, path: source('b.md', 'Beta') }, CHAT);
    await context('context.setNotes', { scope: suite, notes: 'For founders.' }, HOST);
    const changes = readChanges(dataDir, SUITE);
    expect(changes.map((change) => [change.kind, change.by, change.summary])).toEqual([
      ['context', 'you', "Added a.md to the suite's context"],
      ['context', 'chat', "Added b.md to the suite's context"],
      ['context', 'you', "Changed the notes in the suite's context"],
    ]);
    expect(changes[0]!.files.map((file) => file.path).sort()).toEqual(['.halfdesk/context/files/a.md', '.halfdesk/context/items.json']);

    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    events.length = 0;
    await undoChange({ dataDir, emit: (event) => events.push(event) }, SUITE, checkpoints, changes[0]!.id, folder);
    const after = await context('context.get', { scope: suite });
    expect(after.items.map((item) => item.id)).toEqual([b.items[1]!.id]);
    expect(a.items[0]!.id).not.toBe(b.items[1]!.id);
    expect(existsSync(join(folder, contextDir, 'files', 'a.md'))).toBe(false);
    expect(readFileSync(join(folder, contextDir, 'files', 'b.md'), 'utf8')).toBe('Beta');
    expect(after.notes).toBe('For founders.');
    expect(events).toContainEqual({ name: 'context.changed', payload: { scope: suite } });
    // The undo is committed: nothing is left pending.
    expect(await checkpoints.pendingChanges((await checkpoints.head())!)).toEqual([]);

    await undoChange({ dataDir }, SUITE, checkpoints, changes[2]!.id, folder);
    expect(existsSync(join(folder, contextDir, 'notes.md'))).toBe(false);
    expect(listChanges(dataDir, SUITE).filter((change) => change.canUndo)).toHaveLength(1);

    // Undoing a removal brings the item back, with its bytes.
    const bId = b.items[1]!.id;
    await context('context.remove', { scope: suite, itemId: bId });
    expect(existsSync(join(folder, contextDir, 'files', 'b.md'))).toBe(false);
    await undoChange({ dataDir }, SUITE, checkpoints, readChanges(dataDir, SUITE).at(-1)!.id, folder);
    expect((await context('context.get', { scope: suite })).items.map((item) => item.id)).toEqual([bId]);
    expect(readFileSync(join(folder, contextDir, 'files', 'b.md'), 'utf8')).toBe('Beta');
  }, 60_000);

  it('writes notes saved while typing at once, and records them in History once, with the save that ends them', async () => {
    const context = service();
    await context('context.setNotes', { scope: suite, notes: 'For founders.' }, HOST);
    // Edited by hand outside the app, then typed over: the hand edit stays its own checkpoint, outside History.
    write(folder, { [join(contextDir, 'notes.md')]: 'For founders, by hand.' });
    for (const notes of ['For', 'For founders and', 'For founders and investors.']) {
      const saved = await context('context.setNotes', { scope: suite, notes, draft: true }, HOST);
      expect(saved.notes).toBe(notes);
    }
    expect(readFileSync(join(folder, contextDir, 'notes.md'), 'utf8')).toContain('For founders and investors.');
    expect(readChanges(dataDir, SUITE)).toHaveLength(1);

    await context('context.setNotes', { scope: suite, notes: 'For founders and investors.' }, HOST);
    const changes = readChanges(dataDir, SUITE);
    expect(changes.map((change) => change.summary)).toEqual(["Changed the notes in the suite's context", "Changed the notes in the suite's context"]);
    // Undoing it goes back to the hand edit, not to a draft.
    await undoChange({ dataDir }, SUITE, openCheckpoints({ dataDir, suiteId: SUITE, folder }), changes[1]!.id, folder);
    expect((await context('context.get', { scope: suite })).notes).toBe('For founders, by hand.');
  }, 60_000);

  it("keeps a step's context to its subagent, and reports what a step gets against the budget", async () => {
    const context = service();
    await context('context.addFile', { scope: app, path: source('brand.md', 'x'.repeat(10)) }, HOST);
    await context('context.addFile', { scope: suite, path: source('brief.md', 'y'.repeat(20)) }, HOST);
    const draft: ContextScope = { kind: 'step', suiteId: SUITE, agent: 'draft' };
    const step: ContextInfo = await context('context.addFile', { scope: draft, path: source('outline.md', 'z'.repeat(30)) }, HOST);
    expect(step.sent.bytes).toBe(60);
    expect((await context('context.get', { scope: suite })).sent.bytes).toBe(30);
    expect((await context('context.get', { scope: app })).sent.bytes).toBe(10);
    expect(existsSync(join(folder, contextDir, 'steps', 'draft', 'files', 'outline.md'))).toBe(true);
    expect(await context('context.steps', { suiteId: SUITE })).toEqual([{ agent: 'draft', notes: false, items: 1 }]);
  }, 60_000);

  it('survives an update from source', async () => {
    const checkpoints = openCheckpoints({ dataDir, suiteId: SUITE, folder });
    await checkpoints.ensureRepo();
    const upstream = await checkpoints.snapshot(SAMPLE, null, 'Import snapshot');
    const context = service();
    await context('context.setNotes', { scope: suite, notes: 'Keep me.' }, HOST);
    await context('context.addFile', { scope: { kind: 'step', suiteId: SUITE, agent: 'draft' }, path: source('outline.md', 'Outline') }, HOST);

    // The source changed AGENTS.md; the new build has no .halfdesk folder, as no build does.
    const stage = join(base, 'stage');
    cpSync(SAMPLE, stage, { recursive: true });
    writeFileSync(join(stage, 'AGENTS.md'), '# Changed upstream\n');
    const options = { dataDir, checkpoints, folder, stage, upstream, isGenerated: () => false, scratch: join(base, 'scratch') };
    const plan = await planUpdate(options);
    expect(plan.steps.filter((step) => step.path.startsWith('.halfdesk/')).map((step) => step.action)).toEqual(['keepOurs', 'keepOurs', 'keepOurs']);
    await applyUpdate({ ...options, plan, previousGenerated: [] });
    expect(readFileSync(join(folder, 'AGENTS.md'), 'utf8')).toBe('# Changed upstream\n');
    expect(readFileSync(join(folder, contextDir, 'notes.md'), 'utf8')).toBe('Keep me.');
    expect(readdirSync(join(folder, contextDir, 'steps', 'draft', 'files'))).toEqual(['outline.md']);
  }, 60_000);
});

describe('fetching a page', () => {
  let server: Server;
  let url: string;
  let article = '<html><head><title>Green tea guide</title></head><body><nav>Menu</nav><h1>Brew</h1><p>Use 80 °C water.</p></body></html>';
  beforeEach(async () => {
    server = createServer((req, res) => {
      if (req.url === '/old') return void res.writeHead(302, { location: '/article' }).end();
      if (req.url === '/article') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(article);
      if (req.url === '/doc.pdf') return void res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF');
      if (req.url === '/big') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(4096));
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('follows redirects, keeps the readable text, refreshes, and refuses what is not a page', async () => {
    const context = service();
    const added = await context('context.addPage', { scope: app, url: `${url}/old` }, HOST);
    expect(added.items).toMatchObject([{ kind: 'page', name: 'Green tea guide', source: `${url}/old`, text: true }]);
    const file = join(dataDir, 'context', 'files', 'green-tea-guide.md');
    expect(readFileSync(file, 'utf8')).toBe('# Green tea guide\n\n# Brew\n\nUse 80 °C water.\n');

    article = article.replace('80 °C', '85 °C');
    await context('context.refreshPage', { scope: app, itemId: added.items[0]!.id }, HOST);
    expect(readFileSync(file, 'utf8')).toContain('85 °C');

    await expect(fetchPage(`${url}/doc.pdf`)).rejects.toThrow('application/pdf, not a web page');
    await expect(fetchPage(`${url}/big`, { limit: 1024 })).rejects.toThrow('over');
    await expect(fetchPage(`${url}/missing`)).rejects.toThrow('answered 404');
    await expect(fetchPage('file:///etc/passwd')).rejects.toThrow('Only http and https');
  }, 60_000);
});
