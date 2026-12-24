import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { pathProblem } from '@halfdesk/dashboard/check';
import {
  buildDashboard,
  CHECK_CONFIG,
  createDevLog,
  esbuildCompiler,
  existingPath,
  scrub,
  shown,
  stopCompiler,
  summarize,
  typeCheckDashboard,
  watchFolder,
  type TypeChecker,
  type Watched,
} from '@halfdesk/host';
import { loadSuite, MANIFEST_FILE, parseManifest, readOptional } from '@halfdesk/suite';
import { setupProblems } from '../validate/setup';
import type { BuildProblem, DevLogInput } from '@halfdesk/types';
import { assets, findTsc } from '../assets';
import { CliError, EXIT } from '../output';
import { devPaths, type Project } from '../project';
import { createDevHost, devSetup, type DevHost } from './host';
import { keysReader } from './keys';
import { frameHtml, pageHtml } from './page/html';
import { setupHtml } from './page/setup';
import type { PendingGate } from './runs';
import { isDataChoice, isSkipped, makeScratch, mirrorSaves, savedBetween, treeOf, type DataChoice, type SuiteTree } from './scratch';

/**
 * `halfdesk dev`'s server: `node:http` on 127.0.0.1 only. Routes:
 * - `GET /`: the dev page (`?bare=1` hides its bar, for screenshots; `?data=` switches the data once loaded);
 * - `GET /page.js`, `/kit.css`: the page's script and the app's tokens;
 * - `GET /frame/<frame token>/index.html`, `_app/runtime.js|kit.css|app.js`, `files/<path>`: the frame, served as the
 *   app's main process serves it (its CSP, data-only file types, Range), from the scratch copy;
 * - `GET /events?token=`: Server-Sent Events: frame events, reloads, builds, gates, problems;
 * - `POST /call`, `/log`, `/gate`, `/data`: an SDK call, a line from the frame, a person's decision, a data choice;
 *   `POST /import`: files picked or dropped in the page, as base64, copied into the scratch copy's `inbox/`.
 * Every request must name this server as its `Host` (no DNS rebinding); every POST must carry the session token,
 * which only the served page holds, and an `Origin` (when sent) of this server: another site open in the browser
 * can't run the suite's scripts or decide its gates.
 */

export const FIRST_PORT = 5170;
const PORT_TRIES = 50;
const BODY_LIMIT = 6_000_000;
const SAVE_DEBOUNCE_MS = 150;
/** The most saved files a log entry names. */
const SAVES_NAMED = 200;
const HEARTBEAT_MS = 25_000;
const RECENT_PROBLEMS = 50;
const TOKEN_HEADER = 'x-halfdesk-token';

export interface DevServerOptions {
  project: Project;
  data: DataChoice;
  /** An exact port; without it, the first free one from 5170. */
  port?: number;
  /** Writes `.halfdesk-dev/server.json` so `screenshot` and `run` find it (the long-running `dev` does). */
  announce?: boolean;
  /** Watches the suite folder for saves (off for a short-lived server). */
  watch?: boolean;
  /** One simulated beat, in ms (tests). */
  pace?: number;
}

export interface DevServer {
  url: string;
  port: number;
  /** The dev log, absolute. */
  log: string;
  data(): DataChoice;
  /** The suite's name, for the text output. */
  name(): string;
  close(): Promise<void>;
}

/** What `server.json` holds: where the running server is. Never the token. */
export interface ServerInfo {
  url: string;
  pid: number;
  port: number;
  data: DataChoice;
}

interface BuildState {
  ok: boolean;
  problems: BuildProblem[];
  warnings: BuildProblem[];
}

const types: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

/** A file's type for the frame, as the app's `contentTypeFor`: data types only; code and markup go out as plain text. */
export function contentTypeFor(path: string): string {
  const ext = extname(path).toLowerCase();
  if (types[ext]) return types[ext];
  return /^\.(m?js|cjs|ts|tsx|jsx|html?|xhtml|css|xml|yaml|yml|toml|py|ps1|sh|cmd|bat)$/.test(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream';
}

const sameToken = (given: unknown, token: string) => {
  if (typeof given !== 'string') return false;
  const bytes = Buffer.from(given);
  return bytes.length === token.length && timingSafeEqual(bytes, Buffer.from(token));
};

/** The hosts this server answers to: its own address, by IP or by name. */
const ownHosts = (port: number) => [`127.0.0.1:${port}`, `localhost:${port}`];

/** Why a request is refused (a foreign `Host`, `Origin` or a missing token), or null. Exported for the tests. */
export function refusal(request: { method: string; host: string | undefined; origin: string | undefined; token: unknown }, port: number, token: string): string | null {
  const host = request.host?.toLowerCase();
  if (!host || !ownHosts(port).includes(host)) return 'This server answers only on its own address.';
  if (request.method === 'GET' || request.method === 'HEAD') return null;
  if (request.origin !== undefined && !ownHosts(port).some((own) => request.origin?.toLowerCase() === `http://${own}`)) return 'Requests from other sites are refused.';
  return sameToken(request.token, token) ? null : 'This needs the dev page\'s token.';
}

function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new Error('The request is too big.'));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('The request isn\'t JSON.'));
      }
    });
    request.on('error', reject);
  });
}

const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

function send(response: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void {
  response.writeHead(status, { ...BASE_HEADERS, 'Content-Type': type, ...headers });
  response.end(body);
}
const sendJson = (response: ServerResponse, status: number, value: unknown) => send(response, status, 'application/json; charset=utf-8', JSON.stringify(value));

/** The host page's CSP: its own script, the kit's CSS, frames from this server only, and never framed itself. */
const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The frame's CSP, as the app's (`apps/desktop/src/main/dashboard.ts`): scripts only from its `_app/`, data from anywhere. */
function frameCsp(self: string): string {
  return [
    "default-src 'none'",
    `script-src ${self}/_app/`,
    `style-src ${self}/ http: https: 'unsafe-inline'`,
    `img-src ${self}/ http: https: data: blob:`,
    `media-src ${self}/ http: https: data: blob:`,
    `font-src ${self}/ http: https: data:`,
    'connect-src http: https: ws: wss: data: blob:',
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    'sandbox allow-scripts allow-popups allow-forms',
  ].join('; ');
}

/** One `bytes=start-end` range (a suffix too), as the app serves previews; anything else is the whole file. */
function sendFile(response: ServerResponse, path: string, range: string | undefined, headers: Record<string, string>): void {
  const size = statSync(path).size;
  const base = { ...BASE_HEADERS, ...headers, 'Content-Type': contentTypeFor(path), 'Accept-Ranges': 'bytes' };
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (match && (match[1] || match[2])) {
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      response.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` });
      response.end();
      return;
    }
    response.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) });
    createReadStream(path, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...base, 'Content-Length': String(size) });
  if (size === 0) response.end();
  else createReadStream(path).pipe(response);
}

function readClasses(): ReadonlySet<string> | null {
  try {
    const list = JSON.parse(readFileSync(assets.classes, 'utf8')) as unknown;
    return Array.isArray(list) ? new Set(list.filter((name): name is string => typeof name === 'string')) : null;
  } catch {
    return null;
  }
}

/** The CLI's own type checker: its TypeScript compiler and the SDK's declarations under `dist/sdk`. */
function typeChecker(): TypeChecker | null {
  if (!existsSync(join(assets.sdk, CHECK_CONFIG))) return null;
  try {
    return { tsc: findTsc(), types: assets.sdk };
  } catch {
    return null;
  }
}

function listen(server: Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(false);
      else reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

/** The running server's address from `server.json`, when its process is still alive. */
export async function runningServer(project: Project): Promise<ServerInfo | null> {
  let info: ServerInfo;
  try {
    info = JSON.parse(readFileSync(devPaths(project).server, 'utf8')) as ServerInfo;
    if (typeof info.url !== 'string' || typeof info.pid !== 'number') return null;
  } catch {
    return null;
  }
  // A server killed outright leaves its file behind, and its port may be another program's now: it must answer as itself.
  try {
    const response = await fetch(new URL('health', info.url), { signal: AbortSignal.timeout(1500) });
    const health = (await response.json()) as { pid?: unknown; data?: unknown };
    if (health.pid !== info.pid || !isDataChoice(health.data)) return null;
    return { ...info, data: health.data };
  } catch {
    return null;
  }
}

export async function startDevServer(options: DevServerOptions): Promise<DevServer> {
  const { project } = options;
  const paths = devPaths(project);
  const apiToken = randomBytes(24).toString('hex');
  const frameToken = randomBytes(16).toString('hex');
  const readKeys = keysReader(paths.keys);
  const classes = readClasses();
  const checker = typeChecker();

  let data = options.data;
  let host: DevHost | null = null;
  let work = '';
  /** Watches the scratch copy, where actions write. */
  let workWatcher: Watched | null = null;
  /** The suite folder as last copied. */
  let tree: SuiteTree = new Map();
  let name = project.suite;
  let script: string | null = null;
  let build: BuildState | null = null;
  let version = 0;
  let port = 0;
  const clients = new Set<ServerResponse>();
  /** The last problems, for a page that opens later. */
  const recent: Array<{ at: number; text: string }> = [];

  const secrets = () => host?.secrets() ?? readKeys([]).secrets;
  const devLog = createDevLog(paths.devLog, { source: 'dev', secrets });

  /** Sends one message to every open page. Key values never leave: the message is scrubbed first. */
  const push = (message: Record<string, unknown>) => {
    const line = `data: ${JSON.stringify(scrub(message, secrets()))}\n\n`;
    for (const client of clients) client.write(line);
  };

  /** Logs the entry, and shows the page what went wrong in it, if anything. */
  const log = (entry: DevLogInput) => {
    devLog.write(entry);
    const problem =
      entry.type === 'error'
        ? `${entry.where === 'frame' ? 'Dashboard error' : entry.where === 'build' ? 'Build' : 'Host error'}: ${entry.message}`
        : entry.type === 'call' && !entry.ok
          ? `${entry.method} failed: ${entry.error}`
          : entry.type === 'action' && !entry.ok
            ? `Action ${entry.name} failed: ${entry.stderr ?? entry.summary ?? 'no output'}`
            : entry.type === 'net' && entry.refused
              ? `net.fetch ${entry.url}: ${entry.refused}`
              : entry.type === 'console' && entry.level === 'error'
                ? `console.error: ${entry.message}`
                : null;
    if (!problem) return;
    const line = { at: Date.now(), text: summarize(problem) };
    recent.push(line);
    if (recent.length > RECENT_PROBLEMS) recent.shift();
    push({ kind: 'problem', ...line });
  };

  const gatesChanged = (pending: PendingGate[]) => push({ kind: 'gates', gates: pending });

  const reload = (reason: 'start' | 'save' | 'data' | 'manual', files: string[]) => {
    version += 1;
    log({ type: 'reload', reason, files });
    push({ kind: 'reload', reason, version });
  };

  // ---- Builds: one at a time; a save during a build runs one more after it -------------------------------------
  let building: Promise<void> | null = null;
  let queued: { reason: 'start' | 'save' | 'data'; files: Set<string> } | null = null;

  async function buildOnce(reason: 'start' | 'save' | 'data', files: string[]): Promise<void> {
    const started = Date.now();
    const folder = work;
    // No dashboard/ folder: the build says so, and there's nothing to type-check.
    const typing = existsSync(join(folder, 'dashboard')) ? typeCheckDashboard(folder, paths.check, { checker }) : Promise.resolve({ problems: [], unavailable: null });
    const [built, typed] = await Promise.all([buildDashboard(folder, esbuildCompiler, classes), typing]);
    const typeProblems = shown(typed.problems);
    const warnings = [...built.warnings, ...(typed.unavailable ? [{ file: 'dashboard/', line: null, message: `The type check didn't run: ${typed.unavailable}.` }] : [])];
    const problems = [...built.problems, ...typeProblems];
    log({ type: 'build', ok: built.ok && typeProblems.length === 0, ms: Date.now() - started, problems, warnings });
    const first = built.problems[0];
    if (!built.ok && first) log({ type: 'error', where: 'build', message: first.message, stack: null, file: first.file, line: first.line });
    build = { ok: built.ok, problems, warnings };
    push({ kind: 'build', build });
    if (built.ok) {
      script = built.script;
      reload(reason, files);
    }
  }

  function rebuild(reason: 'start' | 'save' | 'data', files: string[]): Promise<void> {
    if (building) {
      queued = queued ? { reason: queued.reason, files: new Set([...queued.files, ...files]) } : { reason, files: new Set(files) };
      return building;
    }
    building = (async () => {
      try {
        await buildOnce(reason, files);
      } catch (error) {
        log({ type: 'error', where: 'build', message: (error as Error).message, stack: (error as Error).stack ?? null, file: null, line: null });
      }
      building = null;
      const next = queued;
      queued = null;
      if (next) await rebuild(next.reason, [...next.files]);
    })();
    return building;
  }

  const writeInfo = () => {
    if (!options.announce) return;
    mkdirSync(project.dev, { recursive: true });
    const info: ServerInfo = { url: `http://127.0.0.1:${port}/`, pid: process.pid, port, data };
    writeFileSync(paths.server, `${JSON.stringify(info, null, 2)}\n`);
  };

  /** A fresh scratch copy for the data choice, a new host on it, and a build. */
  async function useData(next: DataChoice, reason: 'start' | 'data'): Promise<void> {
    host?.dispose();
    // Its folder is about to go: Windows can't remove a watched one.
    workWatcher?.close();
    await mirroring;
    data = next;
    tree = treeOf(project.suite);
    work = await makeScratch(project.suite, paths.work, data);
    host = createDevHost({
      folder: work,
      exports: paths.exports,
      keys: readKeys,
      log,
      emit: (event) => push({ kind: 'event', event }),
      gatesChanged,
      showSheet: (gate) => push({ kind: 'sheet', ...gate }),
      pace: options.pace,
    });
    // As the app does: what an action or a run writes tells the dashboard, so its documents and lists read again.
    if (options.watch !== false) workWatcher = watchFolder(work, (paths) => push({ kind: 'event', event: { type: 'files', paths } }), () => {});
    const loaded = await loadSuite(work);
    name = loaded.ok ? loaded.suite.name : loaded.name;
    if (!loaded.ok) {
      const first = loaded.problems[0];
      log({ type: 'error', where: 'host', message: `The suite doesn't load: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`, stack: null, file: first?.file ?? null, line: first?.line ?? null });
    }
    gatesChanged([]);
    push({ kind: 'data', data });
    writeInfo();
    await rebuild(reason, []);
  }

  // ---- Saves in the suite folder --------------------------------------------------------------------------------
  let watcher: FSWatcher | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let mirroring: Promise<void> | null = null;

  /**
   * What was saved is read from the folder itself, not from the watcher's names: when many files change at once (a
   * branch switched), Windows drops most of them.
   */
  async function mirrorChanges(): Promise<void> {
    const after = treeOf(project.suite);
    const changes = savedBetween(tree, after);
    tree = after;
    const { files } = changes;
    if (files.length === 0 && changes.removedFolders.length === 0) return;
    await mirrorSaves(project.suite, work, data, changes);
    if (files.length === 0) return;
    const named = files.length > SAVES_NAMED ? [...files.slice(0, SAVES_NAMED), `and ${files.length - SAVES_NAMED} more`] : files;
    if (files.some((path) => path.startsWith('dashboard/'))) void rebuild('save', named);
    else reload('save', named);
  }

  const onSaves = () => {
    saveTimer = null;
    // Saves made during a big copy come after it.
    if (mirroring) return void mirroring.then(queueSaves);
    mirroring = mirrorChanges()
      .catch((error: unknown) => log({ type: 'error', where: 'host', message: `Couldn't copy a save into the scratch copy: ${(error as Error).message}`, stack: null, file: null, line: null }))
      .finally(() => (mirroring = null));
  };
  const queueSaves = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(onSaves, SAVE_DEBOUNCE_MS);
  };
  if (options.watch !== false) {
    watcher = watch(project.suite, { recursive: true }, (_event, filename) => {
      // No name: names were dropped, so anything may have changed.
      if (!filename || !isSkipped(filename)) queueSaves();
    });
    watcher.on('error', (error) => log({ type: 'error', where: 'host', message: `Watching the suite folder stopped: ${error.message}`, stack: null, file: null, line: null }));
  }

  // ---- Requests -------------------------------------------------------------------------------------------------
  async function post(path: string, body: Record<string, unknown>): Promise<unknown> {
    const current = host;
    if (!current) throw new Error('The dev server is still starting.');
    switch (path) {
      case '/call':
        return { result: await current.call(String(body['method'] ?? ''), body['params']) };
      // The page's stand-in for the app's Open dialog and drag and drop: the picked files' bytes, for inbox/.
      case '/import':
        return { result: await current.importUploads(String(body['method'] ?? ''), body['files'], body['accept']) };
      case '/gate': {
        const decision = body['decision'];
        if (decision !== 'approve' && decision !== 'reject') throw new Error('decision must be approve or reject.');
        current.decide(String(body['runId'] ?? ''), String(body['stepId'] ?? ''), decision);
        return {};
      }
      case '/data': {
        if (!isDataChoice(body['data'])) throw new Error('data must be demo, empty or worst.');
        if (body['data'] !== data) await useData(body['data'], 'data');
        return { data };
      }
      case '/log': {
        const text = (key: string, max: number) => (typeof body[key] === 'string' ? (body[key] as string).slice(0, max) : null);
        if (body['type'] === 'error') {
          log({ type: 'error', where: 'frame', message: text('message', 4000) ?? 'An error without a message.', stack: [text('stack', 20000), text('componentStack', 10000)].filter(Boolean).join('\n') || null, file: null, line: null });
        } else if (body['type'] === 'console') {
          const level = ['debug', 'log', 'info', 'warn', 'error'].includes(body['level'] as string) ? (body['level'] as 'log') : 'log';
          log({ type: 'console', level, message: summarize(text('message', 2000) ?? '') });
        } else if (body['type'] === 'reload') {
          version += 1;
          log({ type: 'reload', reason: 'manual', files: [] });
        }
        return {};
      }
      default:
        throw Object.assign(new Error('Not found.'), { status: 404 });
    }
  }

  function get(url: URL, request: IncomingMessage, response: ServerResponse, host: string): void {
    const path = url.pathname;
    if (path === '/' || path === '/index.html') {
      const html = pageHtml({ token: apiToken, frameUrl: `/frame/${frameToken}/index.html`, name, data, build, gates: hostGates() });
      return send(response, 200, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': PAGE_CSP, 'X-Frame-Options': 'DENY' });
    }
    if (path === '/setup') {
      void setupPreview().then((html) => send(response, 200, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': PAGE_CSP, 'X-Frame-Options': 'DENY' }));
      return;
    }
    if (path === '/health') return sendJson(response, 200, { ok: true, pid: process.pid, data });
    if (path === '/page.js') return sendAsset(response, assets.devPage, 'text/javascript; charset=utf-8');
    if (path === '/kit.css') return sendAsset(response, assets.kitCss, 'text/css; charset=utf-8');
    if (path === '/events') {
      if (!sameToken(url.searchParams.get('token'), apiToken)) return send(response, 403, 'text/plain; charset=utf-8', "This needs the dev page's token.");
      response.writeHead(200, { ...BASE_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
      response.write(`retry: 1000\n\ndata: ${JSON.stringify(scrub({ kind: 'state', data, build, gates: hostGates(), version, problems: recent }, secrets()))}\n\n`);
      clients.add(response);
      request.on('close', () => clients.delete(response));
      return;
    }
    const prefix = `/frame/${frameToken}/`;
    if (path.startsWith(prefix)) return frame(path.slice(prefix.length), url, request, response, `http://${host}/frame/${frameToken}`);
    send(response, 404, 'text/plain; charset=utf-8', 'Not found.');
  }

  const hostGates = () => host?.pending() ?? [];

  /** The setup preview, from the scratch copy's suite.yaml as it is now. */
  async function setupPreview(): Promise<string> {
    const loaded = await loadSuite(work);
    if (!loaded.ok) {
      const problems = loaded.problems.map((problem) => ({ severity: 'error' as const, line: problem.line, message: `${problem.file}: ${problem.message}`, fix: 'Run halfdesk validate for the fix.' }));
      return setupHtml({ name: loaded.name, onboarding: null, setup: null, browser: false, problems });
    }
    const text = await readOptional(join(work, MANIFEST_FILE));
    const parsed = text === null ? null : parseManifest(text);
    const problems = parsed?.ok ? setupProblems(parsed.manifest, parsed.lineOf) : [];
    const { onboarding, browser } = loaded.suite.declares;
    // Nothing connected, whatever keys.env holds: the preview shows everything people are asked.
    return setupHtml({ name: loaded.suite.name, onboarding: onboarding ?? null, setup: onboarding ? devSetup(loaded.suite, new Set()) : null, browser: !!browser, problems });
  }

  function sendAsset(response: ServerResponse, file: string, type: string, headers: Record<string, string> = {}): void {
    if (!existsSync(file)) return send(response, 404, 'text/plain; charset=utf-8', `${file} is missing: build the CLI (pnpm --filter @halfdesk/cli build).`);
    send(response, 200, type, readFileSync(file), headers);
  }

  function frame(rest: string, url: URL, request: IncomingMessage, response: ServerResponse, self: string): void {
    const headers = { 'Content-Security-Policy': frameCsp(self) };
    // As the app: encoded separators and dots are refused before decoding, then `\` and `..` after.
    if (/%2f|%5c|%2e/i.test(url.pathname)) return send(response, 400, 'text/plain; charset=utf-8', 'Bad path.', headers);
    let path: string;
    try {
      path = decodeURIComponent(rest);
    } catch {
      return send(response, 400, 'text/plain; charset=utf-8', 'Bad path.', headers);
    }
    if (path.includes('\\') || path.split('/').includes('..')) return send(response, 400, 'text/plain; charset=utf-8', 'Bad path.', headers);
    // The frame's origin is opaque, so its scripts load cross-origin: they answer with CORS, so their errors aren't muted.
    const cors = { ...headers, 'Access-Control-Allow-Origin': '*' };
    if (path === '' || path === 'index.html') return send(response, 200, 'text/html; charset=utf-8', frameHtml(String(version)), headers);
    if (path === '_app/runtime.js') return sendAsset(response, assets.runtimeJs, 'text/javascript; charset=utf-8', cors);
    if (path === '_app/kit.css') return sendAsset(response, assets.kitCss, 'text/css; charset=utf-8', headers);
    if (path === '_app/app.js') {
      // No good build yet: nothing renders, and the page shows the build's problems.
      return send(response, 200, 'text/javascript; charset=utf-8', script ?? '/* The dashboard has not built yet. */', cors);
    }
    if (path.startsWith('files/')) {
      const relative = path.slice('files/'.length);
      try {
        const problem = pathProblem(relative, 'read');
        if (problem) throw new Error(problem);
        const full = existingPath(work, relative);
        if (!statSync(full).isFile()) throw new Error('Not a file.');
        return sendFile(response, full, request.headers.range, headers);
      } catch (error) {
        return send(response, 404, 'text/plain; charset=utf-8', (error as Error).message, headers);
      }
    }
    send(response, 404, 'text/plain; charset=utf-8', 'Not found.', headers);
  }

  const server = createServer((request, response) => {
    try {
      handle(request, response);
    } catch (error) {
      if (!response.headersSent) send(response, 400, 'text/plain; charset=utf-8', `Bad request: ${(error as Error).message}`);
      else response.destroy();
    }
  });

  function handle(request: IncomingMessage, response: ServerResponse): void {
    const method = request.method ?? 'GET';
    const hostHeader = request.headers.host;
    const refused = refusal({ method, host: hostHeader, origin: request.headers.origin, token: request.headers[TOKEN_HEADER] }, port, apiToken);
    if (refused) return send(response, 403, 'text/plain; charset=utf-8', refused);
    const url = new URL(request.url ?? '/', `http://${hostHeader}`);
    if (method === 'GET' || method === 'HEAD') {
      try {
        return get(url, request, response, (hostHeader as string).toLowerCase());
      } catch (error) {
        return send(response, 500, 'text/plain; charset=utf-8', (error as Error).message);
      }
    }
    if (method !== 'POST') return send(response, 405, 'text/plain; charset=utf-8', 'Only GET and POST.');
    readBody(request)
      .then((body) => post(url.pathname, (body && typeof body === 'object' ? body : {}) as Record<string, unknown>))
      .then(
        (result) => sendJson(response, 200, { ok: true, ...(result as object) }),
        (error: Error & { status?: number }) => sendJson(response, error.status ?? 200, { ok: false, error: { message: scrub(error.message, secrets()) } }),
      );
  }

  // ---- Start ----------------------------------------------------------------------------------------------------
  const ports = options.port !== undefined ? [options.port] : Array.from({ length: PORT_TRIES }, (_, index) => FIRST_PORT + index);
  let bound = false;
  for (const candidate of ports) {
    if (await listen(server, candidate)) {
      port = candidate;
      bound = true;
      break;
    }
  }
  if (!bound) {
    watcher?.close();
    throw new CliError(
      EXIT.environment,
      options.port !== undefined ? `Port ${options.port} is taken.` : `No free port from ${FIRST_PORT} to ${FIRST_PORT + PORT_TRIES - 1}.`,
      options.port !== undefined ? 'Give another --port, or leave it out to take a free one.' : 'Stop another halfdesk dev, or give a --port.',
    );
  }
  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(': ping\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  try {
    await useData(data, 'start');
  } catch (error) {
    // A start that fails (the scratch folder in use, say) closes what it opened, so the command can exit.
    clearInterval(heartbeat);
    watcher?.close();
    (workWatcher as Watched | null)?.close();
    // useData may have made a host before it failed; TypeScript can't see that assignment from here.
    (host as DevHost | null)?.dispose();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    stopCompiler();
    throw error;
  }

  let closed = false;
  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    log: paths.devLog,
    data: () => data,
    name: () => name,
    async close() {
      if (closed) return;
      closed = true;
      watcher?.close();
      workWatcher?.close();
      if (saveTimer) clearTimeout(saveTimer);
      await mirroring;
      clearInterval(heartbeat);
      for (const client of clients) client.end();
      clients.clear();
      host?.dispose();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await building?.catch(() => {});
      stopCompiler();
      if (options.announce) {
        try {
          const info = JSON.parse(readFileSync(paths.server, 'utf8')) as ServerInfo;
          if (info.pid === process.pid && info.port === port) rmSync(paths.server, { force: true });
        } catch {
          // Gone already.
        }
      }
    },
  };
}
