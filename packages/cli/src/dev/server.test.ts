import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevLogEntry } from '@halfdesk/types';
import { removeFolder } from './scratch';
import { runningServer, startDevServer, type DevServer } from './server';
import { fixtureSuite, until } from './test-fixture';

/** One request with exactly these headers (fetch can't set Host). */
function call(port: number, method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const sent = body === undefined ? undefined : JSON.stringify(body);
    const outgoing = request({ host: '127.0.0.1', port, method, path, headers: { ...(sent ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (response) => {
      let text = '';
      response.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text }));
    });
    outgoing.on('error', reject);
    outgoing.end(sent);
  });
}

/** The token in the page the server answers. */
const tokenOf = (html: string) => (JSON.parse(/<script type="application\/json" id="dev-config">(.*?)<\/script>/s.exec(html)![1]!) as { token: string }).token;

describe('the dev server', () => {
  let folder: string;
  let server: DevServer;
  let token: string;
  let own: string;
  const project = () => ({ root: folder, suite: folder, dev: join(folder, '.halfdesk-dev') });

  beforeAll(async () => {
    folder = fixtureSuite();
    server = await startDevServer({ project: project(), data: 'demo', watch: false, announce: true, pace: 1 });
    own = `127.0.0.1:${server.port}`;
    const page = await call(server.port, 'GET', '/', { Host: own });
    token = tokenOf(page.text);
  });

  afterAll(async () => {
    await server.close();
    removeFolder(folder);
  });

  const list = { method: 'records.list', params: { collection: 'items' } };

  it('answers the page that holds its token', async () => {
    const answer = await call(server.port, 'POST', '/call', { Host: own, Origin: `http://${own}`, 'X-Halfdesk-Token': token }, list);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toMatchObject({ ok: true, result: { total: 1 } });
  });

  it('refuses a call without the token, from another site, or to another host name', async () => {
    expect((await call(server.port, 'POST', '/call', { Host: own }, list)).status).toBe(403);
    expect((await call(server.port, 'POST', '/call', { Host: own, Origin: 'https://evil.example', 'X-Halfdesk-Token': token }, list)).status).toBe(403);
    expect((await call(server.port, 'POST', '/gate', { Host: own, Origin: 'null', 'X-Halfdesk-Token': token }, { runId: 'x', stepId: 'y', decision: 'approve' })).status).toBe(403);
    // DNS rebinding: a foreign name that resolves to 127.0.0.1 gets nothing, not even the page with its token.
    expect((await call(server.port, 'POST', '/call', { Host: `evil.example:${server.port}`, 'X-Halfdesk-Token': token }, list)).status).toBe(403);
    const page = await call(server.port, 'GET', '/', { Host: `evil.example:${server.port}` });
    expect(page.status).toBe(403);
    expect(page.text).not.toContain(token);
    expect((await call(server.port, 'GET', '/events', { Host: own })).status).toBe(403);
    // A token of the right length in characters but not in bytes is refused, not a crash.
    expect((await call(server.port, 'POST', '/call', { Host: own, 'X-Halfdesk-Token': 'é'.repeat(token.length) }, list)).status).toBe(403);
  });

  const post = async (path: string, body: unknown) =>
    JSON.parse((await call(server.port, 'POST', path, { Host: own, Origin: `http://${own}`, 'X-Halfdesk-Token': token }, body)).text) as { ok: boolean; result?: any; error?: { message: string } };

  it('runs a gated action once a person approves it with POST /gate', async () => {
    const started = await post('/call', { method: 'actions.run', params: { name: 'ship', inputs: {} } });
    const runId = started.result.run.id as string;
    const status = async () => (await post('/call', { method: 'runs.get', params: { runId } })).result.status as string;
    await until(async () => (await status()) === 'waiting');
    expect((await post('/gate', { runId, stepId: 'action:ship#1', decision: 'approve' })).ok).toBe(true);
    await until(async () => (await status()) === 'completed');
  });

  it('serves the frame its files, with Range, and only inside the suite', async () => {
    const whole = await call(server.port, 'GET', '/frame/none/files/notes/hello/note.md', { Host: own });
    expect(whole.status).toBe(404);
    const html = (await call(server.port, 'GET', '/', { Host: own })).text;
    const frame = /"frameUrl":"([^"]+)index\.html"/.exec(html)![1]!;
    const file = await call(server.port, 'GET', `${frame}files/notes/hello/note.md`, { Host: own });
    expect(file.text).toContain('The first note.');
    expect((await call(server.port, 'GET', `${frame}files/notes/hello/note.md`, { Host: own, Range: 'bytes=0-2' })).text).toBe('---');
    expect((await call(server.port, 'GET', `${frame}files/..%2fsecret.txt`, { Host: own })).status).toBe(400);
  });

  it('logs what the page relays, in entries that all parse', async () => {
    await post('/log', { type: 'error', message: 'boom', stack: 'Error: boom', componentStack: null });
    await post('/log', { type: 'console', level: 'warn', message: 'careful' });
    await post('/log', { type: 'reload' });
    const lines = readFileSync(join(folder, '.halfdesk-dev', 'dev-log.jsonl'), 'utf8').trim().split('\n');
    const types = new Set(lines.map((line) => DevLogEntry.parse(JSON.parse(line)).type));
    for (const type of ['build', 'reload', 'call', 'error', 'console', 'gate', 'action', 'run']) expect(types).toContain(type);
  });

  it('switches the data choice for the page', async () => {
    expect((await post('/data', { data: 'empty' })).ok).toBe(true);
    expect((await post('/call', list)).result.total).toBe(0);
  });

  it('says where it runs without its token, and stops cleanly', async () => {
    const file = join(folder, '.halfdesk-dev', 'server.json');
    expect(readFileSync(file, 'utf8')).not.toContain(token);
    expect(await runningServer(project())).toMatchObject({ port: server.port, pid: process.pid, data: 'empty' });
    await server.close();
    expect(existsSync(file)).toBe(false);
  });
});

describe('the dev server, watching', () => {
  it("tells the page when an action writes a file, and copies every file of a big change", { timeout: 60_000 }, async () => {
    const folder = fixtureSuite();
    writeFileSync(join(folder, 'scripts', 'tally.mjs'), "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('notes/made', { recursive: true });\nwriteFileSync('notes/made/note.md', 'By the action');\n");
    const many = Array.from({ length: 1000 }, (_, i) => `notes/hello/part-${i}.md`);
    for (const path of many) writeFileSync(join(folder, path), 'old');
    const dev = join(folder, '.halfdesk-dev');
    const server = await startDevServer({ project: { root: folder, suite: folder, dev }, data: 'demo', pace: 1 });
    try {
      const own = `127.0.0.1:${server.port}`;
      const token = tokenOf((await call(server.port, 'GET', '/', { Host: own })).text);
      let events = '';
      const stream = request({ host: '127.0.0.1', port: server.port, path: `/events?token=${token}`, headers: { Host: own } }, (response) => response.on('data', (chunk: Buffer) => (events += chunk.toString('utf8'))));
      stream.on('error', () => {});
      stream.end();
      await until(() => events.includes('"kind":"state"'));

      await call(server.port, 'POST', '/call', { Host: own, 'X-Halfdesk-Token': token }, { method: 'actions.run', params: { name: 'tally', inputs: { name: 'x' } } });
      await until(() => /"type":"files","paths":\[[^\]]*"notes\/made\/note\.md"/.test(events));

      // Another program changes them all at once, as switching a branch does.
      execFileSync(process.execPath, ['-e', `for (const path of ${JSON.stringify(many)}) require('node:fs').writeFileSync(path, 'new text')`], { cwd: folder });
      const copied = () => many.filter((path) => readFileSync(join(dev, 'work', 'demo', path), 'utf8') === 'new text').length;
      await until(() => events.includes('"kind":"reload","reason":"save"')).catch(() => {});
      await until(() => copied() === many.length).catch(() => {});
      expect(copied()).toBe(many.length);
      // What the action wrote in the scratch copy stays.
      expect(readFileSync(join(dev, 'work', 'demo', 'notes', 'made', 'note.md'), 'utf8')).toBe('By the action');
      stream.destroy();
    } finally {
      await server.close();
      removeFolder(folder);
    }
  });
});
