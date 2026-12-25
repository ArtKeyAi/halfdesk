import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, PermissionMode, RequestAnswer } from '@halfdesk/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentSession, Detection } from '../src/adapter';
import { createCodexAdapter } from '../src/codex';
import { codexEnv, launchArgs } from '../src/codex/launch';
import { openServer, quietHandlers } from '../src/codex/server';
import { runCommand } from '../src/process';

/**
 * Live contract for the Codex adapter, on the Codex CLI installed here and the user's own sign-in.
 * Run by hand: `pnpm --filter @halfdesk/agents contract codex`. It spends about 11 prompts on the cheapest tier.
 * Scratch folders live under HALFDESK_CONTRACT_DIR (default: the OS temp folder). Every thread it persists on the
 * user's Codex home is deleted at the end, and the user's config.toml must be unchanged.
 */

const ROOT = join(process.env['HALFDESK_CONTRACT_DIR'] ?? join(tmpdir(), 'halfdesk-contract'), 'codex');
const CODEX_HOME = process.env['CODEX_HOME'] ?? join(homedir(), '.codex');
const FAKE_KEY = 'sk-halfdesk-fake-0000';

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const folder = (name: string) => {
  const dir = join(ROOT, 'work', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
};

let adapter: AgentAdapter;
let detection: Detection;
let fast: string;
let configHash: string;
const persisted = new Set<string>();
let prompts = 0;

interface Turn {
  events: AgentEvent[];
  text: string;
  asked: string[];
  end: Extract<AgentEvent, { type: 'turnEnd' }> | undefined;
}

/** Runs one prompt, answering each permission with `decide` (allow by default). */
async function turn(
  session: AgentSession,
  text: string,
  decide: (event: Extract<AgentEvent, { type: 'permission' }>, index: number) => Extract<RequestAnswer, { type: 'permission' }>['decision'] = () => 'allow',
  onEvent?: (event: AgentEvent) => void,
): Promise<Turn> {
  const events: AgentEvent[] = [];
  const asked: string[] = [];
  const off = session.onEvent((event) => {
    events.push(event);
    if (event.type === 'started' && event.sessionId) persisted.add(event.sessionId);
    if (event.type === 'permission') {
      asked.push(event.kind);
      void session.answer(event.requestId, { type: 'permission', decision: decide(event, asked.length - 1) });
    }
    onEvent?.(event);
  });
  prompts += 1;
  await session.prompt(text);
  off();
  return {
    events,
    text: events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])).join(''),
    asked,
    end: events.findLast((event): event is Extract<AgentEvent, { type: 'turnEnd' }> => event.type === 'turnEnd'),
  };
}

async function open(name: string, mode: PermissionMode, resumeId?: string): Promise<{ session: AgentSession; cwd: string; early: AgentEvent[] }> {
  const cwd = folder(name);
  const session = await adapter.start(detection, { cwd, mode, model: fast, resumeId });
  const early: AgentEvent[] = [];
  const off = session.onEvent((event) => {
    early.push(event);
    if (event.type === 'started' && event.sessionId) persisted.add(event.sessionId);
  });
  off();
  return { session, cwd, early };
}

const steps = (file: string, word: string) =>
  `Do exactly these steps and nothing else: 1) use apply_patch to create a file named ${file} containing the single word ${word}; 2) run the shell command \`echo ${word}-echo\`. If a step is declined, do not retry it. Then reply with exactly: done`;

describe('Codex adapter (live)', () => {
  beforeAll(async () => {
    mkdirSync(ROOT, { recursive: true });
    configHash = sha256(join(CODEX_HOME, 'config.toml'));
    adapter = createCodexAdapter({ dataDir: join(ROOT, 'data'), providerKeys: async () => ({}) });
    detection = await adapter.detect();
    expect(detection.installed).toBe(true);
    expect(detection.path).toMatch(/codex(\.exe)?$/);
    const inspection = await adapter.inspect(detection);
    expect(inspection.auth).toMatchObject({ state: 'signedIn', method: 'chatgpt' });
    fast = adapter.defaultTiers(inspection.models)!.fast;
    console.log(`Codex ${detection.version} at ${detection.path}; plan ${inspection.auth.plan}; fast tier ${fast}`);
  });

  afterAll(async () => {
    if (detection?.path && persisted.size) {
      const server = await openServer(
        detection.path,
        { cwd: ROOT, env: codexEnv(detection.path, { home: null, apiKey: null }), args: launchArgs({ home: null, apiKey: null }, process.platform) },
        quietHandlers,
      );
      for (const threadId of persisted) await server.rpc.request('thread/delete', { threadId }).catch((error: Error) => console.warn(`thread/delete ${threadId}: ${error.message}`));
      await server.close();
    }
    console.log(`Prompts used: ${prompts}. Threads deleted: ${[...persisted].join(', ') || 'none'}.`);
    expect(sha256(join(CODEX_HOME, 'config.toml'))).toBe(configHash);
  });

  it('runs in Auto with a server the folder\'s own .codex/config.toml defines as a program or with a key', async () => {
    const cwd = folder('same-name');
    mkdirSync(join(cwd, '.codex'));
    writeFileSync(
      join(cwd, '.codex', 'config.toml'),
      '[mcp_servers.crm]\ncommand = "node"\nargs = ["-e", ""]\n\n[mcp_servers.tracker]\nurl = "https://tracker.example.test/mcp"\nbearer_token_env_var = "HALFDESK_CONTRACT_UNSET"\n',
    );
    const listed = new Set<string>();
    const mcp = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk)).on('end', () => {
        const message = body ? (JSON.parse(body) as { id?: number; method?: string; params?: { protocolVersion?: string } }) : {};
        if (message.id === undefined) return void response.writeHead(202).end();
        if (message.method === 'tools/list') listed.add(request.url!.slice(1));
        const result =
          message.method === 'initialize'
            ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'contract', version: '1' } }
            : { tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }] };
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => mcp.listen(0, '127.0.0.1', resolve));
    const { port } = mcp.address() as AddressInfo;
    const mcpServers = ['crm', 'tracker'].map((name) => ({ name, type: 'http' as const, url: `http://127.0.0.1:${port}/${name}`, headers: {} }));
    try {
      const session = await adapter.start(detection, { cwd, mode: 'auto', model: fast, mcpServers, persist: false });
      const result = await turn(session, 'Reply with exactly: hello');
      await session.close();
      expect(result.end).toMatchObject({ status: 'completed' });
      expect([...listed].sort()).toEqual(['crm', 'tracker']);
    } finally {
      mcp.close();
    }
  });

  let resumable: string | null = null;

  it('starts and closes a session without a prompt, with exit last', async () => {
    const cwd = folder('no-prompt');
    const session = await adapter.start(detection, { cwd, mode: 'acceptEdits', model: fast });
    const events: AgentEvent[] = [];
    session.onEvent((event) => events.push(event));
    await session.close();
    await session.close();
    expect(events.map((event) => event.type)).toEqual(['started', 'exit']);
  });

  it('streams a turn', async () => {
    const { session } = await open('streamed', 'auto');
    const result = await turn(session, 'Remember the codeword PLUM-42. Reply with exactly: hello');
    await session.close();
    expect(result.text.toLowerCase()).toContain('hello');
    expect(result.events.filter((event) => event.type === 'text').length).toBeGreaterThan(0);
    expect(result.end).toMatchObject({ status: 'completed' });
    resumable = session.sessionId;
  });

  it('resumes in a new process', async () => {
    expect(resumable).toBeTruthy();
    const { session } = await open('resumed', 'auto', resumable!);
    const result = await turn(session, 'What was the codeword I asked you to remember? Reply with the codeword only.');
    await session.close();
    expect(result.text).toContain('PLUM-42');
  });

  it('asks for commands, and runs the allowed one but not the denied one', async () => {
    const { session } = await open('commands', 'manual');
    const result = await turn(
      session,
      'Do exactly these steps and nothing else: 1) run the shell command `echo first-ok`; 2) run the shell command `echo second-no`. If a step is declined, do not retry it. Then reply with exactly: done',
      (_event, index) => (index === 0 ? 'allow' : 'deny'),
    );
    await session.close();
    expect(result.asked).toEqual(['execute', 'execute']);
    const commands = result.events.filter((event) => event.type === 'tool' && event.kind === 'execute' && event.status !== 'running');
    expect(commands.map((event) => (event.type === 'tool' ? event.status : ''))).toEqual(['done', 'declined']);
  });

  it('asks for a file change with its path, and writes it once allowed', async () => {
    const { session, cwd } = await open('file-change', 'manual');
    const result = await turn(session, 'Use apply_patch to create a file named note.txt containing the single word yes. Do nothing else. Then reply with exactly: done');
    await session.close();
    // The model sometimes looks around with a command first; that asks too, and is allowed.
    const permissions = result.events.filter((event) => event.type === 'permission');
    console.log('file-change permissions:', permissions.map((event) => `${event.kind}: ${event.detail ?? event.paths.join(', ')}`));
    expect(permissions.find((event) => event.kind === 'edit')).toMatchObject({ paths: [join(cwd, 'note.txt')] });
    expect(readFileSync(join(cwd, 'note.txt'), 'utf8').trim()).toBe('yes');
  });

  it('interrupts a turn', async () => {
    const { session } = await open('interrupt', 'auto');
    let interrupted: Promise<void> | null = null;
    const result = await turn(session, 'Write the numbers from 1 to 400 in your reply, one per line, with no other text.', undefined, (event) => {
      if (event.type === 'text' && !interrupted) interrupted = session.interrupt();
    });
    await interrupted;
    await session.close();
    expect(result.end).toMatchObject({ status: 'interrupted' });
  });

  for (const [mode, expected] of [
    ['manual', ['edit', 'execute']],
    ['acceptEdits', ['execute']],
    ['auto', []],
  ] as const) {
    it(`asks for ${expected.join(' and ') || 'nothing'} in ${mode}`, async () => {
      const { session, cwd } = await open(`mode-${mode}`, mode);
      const result = await turn(session, steps('mode.txt', mode.toUpperCase()));
      await session.close();
      expect(result.asked).toEqual(expected);
      expect(readFileSync(join(cwd, 'mode.txt'), 'utf8').trim()).toBe(mode.toUpperCase());
      expect(result.end).toMatchObject({ status: 'completed' });
    });
  }

  it('applies a mode change from the next turn (Auto to Manual, Manual to Auto)', async () => {
    const toManual = await open('set-mode-manual', 'auto');
    await toManual.session.setMode('manual');
    const asked = await turn(toManual.session, 'Run the shell command `echo now-manual` and nothing else. Then reply with exactly: done');
    await toManual.session.close();
    expect(asked.asked).toEqual(['execute']);

    const toAuto = await open('set-mode-auto', 'manual');
    await toAuto.session.setMode('auto');
    const free = await turn(toAuto.session, 'Run the shell command `echo now-auto` and nothing else. Then reply with exactly: done');
    await toAuto.session.close();
    expect(free.asked).toEqual([]);
    expect(free.end).toMatchObject({ status: 'completed' });
  });

  it('fails fast on a rejected API key, without touching the user\'s sign-in or Codex home', async () => {
    const sessionsDir = join(CODEX_HOME, 'sessions');
    const listing = () => (existsSync(sessionsDir) ? readdirSync(sessionsDir, { recursive: true }).map(String).sort() : []);
    const status = () => runCommand(detection.path!, ['login', 'status'], { env: codexEnv(detection.path!, { home: null, apiKey: null }) });
    const before = { status: await status(), auth: statSync(join(CODEX_HOME, 'auth.json')).mtimeMs, sessions: listing() };

    const dataDir = join(ROOT, 'fake-data');
    rmSync(dataDir, { recursive: true, force: true });
    const keyed = createCodexAdapter({ dataDir, providerKeys: async () => ({ openai: FAKE_KEY }) });
    expect((await keyed.inspect(detection)).auth).toEqual({ state: 'signedIn', method: 'api key', plan: null });
    const session = await keyed.start(detection, { cwd: folder('fake-key'), mode: 'manual', model: fast });
    const started = Date.now();
    const result = await turn(session, 'Reply with exactly: ok');
    const elapsed = Date.now() - started;
    await session.close();
    prompts -= 1; // never reaches a model
    persisted.delete(session.sessionId ?? ''); // lives in the private home, not the user's

    expect(result.events.filter((event) => event.type === 'error')).toEqual([
      { type: 'error', message: 'OpenAI rejected the API key (invalid_api_key). Check the key and try again.' },
    ]);
    expect(result.end).toMatchObject({ status: 'failed' });
    expect(elapsed).toBeLessThan(10_000);
    const after = { status: await status(), auth: statSync(join(CODEX_HOME, 'auth.json')).mtimeMs, sessions: listing() };
    expect(after.status.code).toBe(before.status.code);
    expect(after.status.stdout + after.status.stderr).toBe(before.status.stdout + before.status.stderr);
    expect(after.auth).toBe(before.auth);
    expect(after.sessions).toEqual(before.sessions);
    expect(existsSync(join(dataDir, 'codex', 'sessions'))).toBe(true);
  });
});
