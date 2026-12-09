#!/usr/bin/env node
// halfdesk-mcp: lets an MCP client (Claude Code, Claude Desktop, Cursor, Codex, Hermes…) control the Halfdesk app on
// this computer. It is only a doorway: it passes MCP messages between the client (stdio) and the running app (a local
// named pipe or Unix socket, with a token). The app holds the suites, records, keys, checkpoints and approvals.
//
// Source of truth: https://github.com/ArtKeyAi/halfdesk-mcp (Apache-2.0). The Halfdesk app ships a copy of this file.
// No dependencies, nothing downloaded, no network: it reads the app's connection file and talks to the app.
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const VERSION = '0.1.0';
const CONNECTION_FILE = 'agent-access.json';
/** How long to wait for the app to start when it was closed. */
const START_MS = 45_000;
const HELLO_MS = 10_000;
const RETRY_MS = 500;

const NOT_SET_UP =
  "Halfdesk isn't set up for other agents on this computer. Install Halfdesk (https://halfdesk.io), open it, and turn on Settings → Other agents → \"Let other agents control Halfdesk\".";
const DROPPED = 'Halfdesk closed the connection (it quit or restarted, or other agents were turned off). Call the tool again.';

class DoorwayError extends Error {
  /** @param {'absent' | 'refused' | 'failed'} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * The app's data folder: HALFDESK_USER_DATA when set (a test instance), else where Electron puts Halfdesk's.
 * @param {NodeJS.ProcessEnv} env @param {NodeJS.Platform} platform @param {string} home
 */
export function dataDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.HALFDESK_USER_DATA) return env.HALFDESK_USER_DATA;
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Halfdesk');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Halfdesk');
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Halfdesk');
}

/**
 * The connection file the app writes while "Let other agents control Halfdesk" is on: the pipe, a token and how to
 * start the app. Null when it isn't there (the setting is off, or Halfdesk isn't installed).
 * @param {string} dir
 * @returns {{ pipe: string, token: string, app: string, launch: { command: string, args: string[], env: Record<string, string> } | null } | null}
 */
export function readConnection(dir) {
  let raw;
  try {
    raw = readFileSync(join(dir, CONNECTION_FILE), 'utf8');
  } catch {
    return null;
  }
  try {
    const info = JSON.parse(raw);
    if (info && info.version === 1 && typeof info.pipe === 'string' && typeof info.token === 'string') return info;
  } catch {}
  return null;
}

/**
 * Connects to the app's pipe and says hello with the token. Resolves with the socket and any bytes after the app's
 * answer; rejects with `absent` (nothing listening), `refused` (the app said no) or `failed`.
 * @param {{ pipe: string, token: string }} info
 * @returns {Promise<{ socket: import('node:net').Socket, rest: Buffer, app: string | null }>}
 */
export function hello(info) {
  return new Promise((resolve, reject) => {
    const socket = connect(info.pipe);
    let buffer = Buffer.alloc(0);
    let settled = false;
    const fail = (/** @type {DoorwayError} */ error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => fail(new DoorwayError('failed', "Halfdesk didn't answer.")), HELLO_MS);
    socket.once('connect', () => socket.write(`${JSON.stringify({ halfdesk: 1, token: info.token, doorway: `halfdesk-mcp ${VERSION}` })}\n`));
    socket.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      const absent = error.code === 'ENOENT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTSOCK';
      fail(new DoorwayError(absent ? 'absent' : 'failed', `Couldn't reach Halfdesk: ${error.message}`));
    });
    socket.once('close', () => fail(new DoorwayError('absent', 'Halfdesk closed the connection.')));
    const onData = (/** @type {Buffer} */ chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(0x0a);
      if (end < 0) return;
      let answer;
      try {
        answer = JSON.parse(buffer.subarray(0, end).toString('utf8'));
      } catch {
        return fail(new DoorwayError('failed', "Halfdesk's answer wasn't understood."));
      }
      if (!answer || answer.ok !== true) return fail(new DoorwayError('refused', (answer && answer.error) || 'Halfdesk refused the connection.'));
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      socket.removeAllListeners('close');
      socket.removeAllListeners('error');
      resolve({ socket, rest: buffer.subarray(end + 1), app: typeof answer.app === 'string' ? answer.app : null });
    };
    socket.on('data', onData);
  });
}

/** Starts the app in the tray (no window), detached, so it keeps running after this doorway ends. */
function launchApp(/** @type {{ command: string, args: string[], env?: Record<string, string> }} */ launch, /** @type {NodeJS.ProcessEnv} */ env) {
  const childEnv = { ...env, ...(launch.env || {}) };
  // The in-app doorway runs with the app's binary as Node: the app itself must not.
  delete childEnv.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, [...launch.args, '--hidden'], { detached: true, stdio: 'ignore', env: childEnv });
    child.once('error', (error) => reject(new DoorwayError('failed', `Couldn't start Halfdesk (${launch.command}): ${error.message}. Open it yourself, then try again.`)));
    child.once('spawn', () => {
      child.unref();
      resolve(undefined);
    });
  });
}

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reaches the running app, starting it when it's closed and the connection file says how.
 * @param {{ env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string, startMs?: number, log?: (line: string) => void }} options
 */
export async function reachApp({ env, platform, home, startMs = START_MS, log = () => {} }) {
  const dir = dataDir(env, platform, home);
  let info = readConnection(dir);
  if (!info) throw new DoorwayError('refused', NOT_SET_UP);
  try {
    return await hello(info);
  } catch (error) {
    // A refusal for an old token: the app restarted since the file was read.
    if (!(error instanceof DoorwayError) || error.code === 'failed') throw error;
    if (error.code === 'refused') {
      const fresh = readConnection(dir);
      if (!fresh || fresh.token === info.token) throw error;
      info = fresh;
      return await hello(info);
    }
  }
  if (!info.launch) throw new DoorwayError('absent', "Halfdesk isn't running. Open it, then try again.");
  log('Halfdesk is closed: starting it in the tray.');
  await launchApp(info.launch, env);
  const deadline = Date.now() + startMs;
  let last = /** @type {Error | null} */ (null);
  while (Date.now() < deadline) {
    await sleep(RETRY_MS);
    const now = readConnection(dir);
    if (!now) throw new DoorwayError('refused', NOT_SET_UP);
    try {
      return await hello(now);
    } catch (error) {
      last = /** @type {Error} */ (error);
      // Not listening yet, or its new token isn't in the file yet: try again.
      if (!(error instanceof DoorwayError) || error.code === 'failed') throw error;
    }
  }
  throw new DoorwayError('failed', `Halfdesk didn't start within ${Math.round(startMs / 1000)} seconds${last ? ` (${last.message})` : ''}. Open it yourself, then try again.`);
}

/** @param {unknown} message */
const isRequest = (message) => !!message && typeof message === 'object' && 'method' in message && 'id' in message;
/** @param {unknown} message */
const isResponse = (message) => !!message && typeof message === 'object' && !('method' in message) && 'id' in message;
const idKey = (/** @type {unknown} */ id) => JSON.stringify(id);

/**
 * Passes MCP messages between the client (stdin and stdout, one JSON message a line) and the app. Connects on the
 * client's first message; when the app goes away mid-session, answers the calls in flight with an error and, on the
 * next message, connects again and replays the client's `initialize` so the app's new session knows it.
 * @param {{ stdin: NodeJS.ReadableStream, stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string, startMs?: number }} io
 * @returns {Promise<void>} when the client closes stdin
 */
export function runDoorway({ stdin, stdout, stderr, env = process.env, platform = process.platform, home = homedir(), startMs }) {
  const log = (/** @type {string} */ line) => stderr.write(`[halfdesk-mcp] ${line}\n`);
  /** @type {import('node:net').Socket | null} */
  let socket = null;
  /** @type {Promise<void> | null} */
  let connecting = null;
  /** Lines from the client waiting for a connection. @type {string[]} */
  let waiting = [];
  /** The client's requests the app hasn't answered, by id. @type {Map<string, unknown>} */
  const inFlight = new Map();
  /** The client's `initialize`, replayed after a reconnect. @type {{ id: unknown, [key: string]: unknown } | null} */
  let initialize = null;
  let initialized = false;
  let everConnected = false;
  /** The app's session takes the client's messages (after a replayed initialize, once the app has answered it). */
  let ready = false;
  let replays = 0;
  let ended = false;

  const toClient = (/** @type {unknown} */ message) => stdout.write(`${JSON.stringify(message)}\n`);
  const failRequest = (/** @type {unknown} */ id, /** @type {string} */ message) => toClient({ jsonrpc: '2.0', id, error: { code: -32000, message } });

  /** Answers every request still waiting with `message`. */
  function failWaiting(/** @type {string} */ message) {
    for (const line of waiting) {
      try {
        const parsed = JSON.parse(line);
        if (isRequest(parsed)) {
          inFlight.delete(idKey(parsed.id));
          failRequest(parsed.id, message);
        }
      } catch {}
    }
    waiting = [];
  }

  function attach(/** @type {import('node:net').Socket} */ next, /** @type {Buffer} */ rest, /** @type {() => void} */ onReady) {
    socket = next;
    ready = false;
    let buffer = '';
    /** The replayed `initialize`'s id: its answer is for this doorway, not the client. */
    let replayId = /** @type {string | null} */ (null);
    const fromApp = (/** @type {string} */ line) => {
      if (!line.trim()) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return log('Dropped a line from Halfdesk that was not JSON.');
      }
      if (isResponse(message)) {
        if (replayId !== null && idKey(message.id) === replayId) {
          replayId = null;
          if (initialized) next.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
          onReady();
          return;
        }
        inFlight.delete(idKey(message.id));
      }
      stdout.write(`${line}\n`);
    };
    next.setEncoding('utf8');
    next.on('data', (/** @type {string} */ chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        fromApp(line);
      }
    });
    next.on('error', () => {});
    next.once('close', () => {
      if (socket !== next) return;
      socket = null;
      ready = false;
      if (ended) return;
      log('Halfdesk closed the connection.');
      for (const id of inFlight.keys()) failRequest(JSON.parse(id), DROPPED);
      inFlight.clear();
    });
    if (rest.length > 0) next.emit('data', rest.toString('utf8'));
    if (everConnected && initialize) {
      // A new session in the app: it needs the client's initialize before anything else.
      replayId = idKey(`halfdesk-mcp-replay-${++replays}`);
      next.write(`${JSON.stringify({ ...initialize, id: JSON.parse(replayId) })}\n`);
    } else {
      onReady();
    }
    everConnected = true;
  }

  function flush() {
    ready = true;
    const lines = waiting;
    waiting = [];
    for (const line of lines) socket?.write(`${line}\n`);
  }

  function ensureConnected() {
    if (socket || connecting) return;
    connecting = reachApp({ env, platform, home, startMs, log })
      .then(({ socket: next, rest }) => {
        if (ended) return void next.destroy();
        attach(next, rest, flush);
      })
      .catch((/** @type {Error} */ error) => {
        log(error.message);
        failWaiting(error.message);
      })
      .finally(() => {
        connecting = null;
      });
  }

  function fromClient(/** @type {string} */ line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return log('Dropped a line from the client that was not JSON.');
    }
    if (isRequest(message)) {
      if (message.method === 'initialize') initialize = message;
      inFlight.set(idKey(message.id), true);
    } else if (message && message.method === 'notifications/initialized') {
      initialized = true;
    } else if (isResponse(message) && !socket) {
      // An answer (to an elicitation) for a session that's gone: nobody waits for it.
      return;
    }
    if (socket && ready) socket.write(`${line}\n`);
    else {
      waiting.push(line);
      ensureConnected();
    }
  }

  return new Promise((resolve) => {
    const lines = createInterface({ input: stdin, crlfDelay: Infinity });
    lines.on('line', fromClient);
    lines.once('close', () => {
      ended = true;
      socket?.end();
      resolve(undefined);
    });
  });
}

/** `--check`: connects once (starting the app if needed), says what it found, and exits. */
async function check() {
  try {
    const { socket, app } = await reachApp({ env: process.env, platform: process.platform, home: homedir(), log: (line) => process.stderr.write(`${line}\n`) });
    socket.destroy();
    process.stdout.write(`Connected to Halfdesk${app ? ` ${app}` : ''}. Other agents can control it.\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${/** @type {Error} */ (error).message}\n`);
    return 1;
  }
}

const HELP = `halfdesk-mcp ${VERSION}: connects an MCP client to the Halfdesk app on this computer.

Add it to your agent as a stdio MCP server:
  npx -y halfdesk-mcp@${VERSION}

Options:
  --check     connect once (starting Halfdesk if it's closed), say whether it works, and exit
  --version   print the version
  --help      show this

Halfdesk must be installed, with Settings → Other agents → "Let other agents control Halfdesk" on.
Docs: https://halfdesk.io/docs/mcp`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--version')) return void process.stdout.write(`${VERSION}\n`);
  if (args.includes('--help') || args.includes('-h')) return void process.stdout.write(`${HELP}\n`);
  if (args.includes('--check')) process.exit(await check());
  await runDoorway({ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
  process.exit(0);
}

/** Run as a program (node, npx, or the app's binary as Node), not when a test imports it. */
function invoked() {
  if (!process.argv[1]) return false;
  try {
    const self = fileURLToPath(import.meta.url);
    const run = realpathSync(process.argv[1]);
    return process.platform === 'win32' ? self.toLowerCase() === run.toLowerCase() : self === run;
  } catch {
    return false;
  }
}

if (invoked()) void main();
