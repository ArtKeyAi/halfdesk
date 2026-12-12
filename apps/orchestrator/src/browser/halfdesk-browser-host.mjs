#!/usr/bin/env node
// halfdesk-browser-host: Halfdesk's native messaging host (io.halfdesk.browser). Chrome or Edge runs it for Halfdesk's
// browser extension only (the manifest's allowed_origins), through a small wrapper that runs the app's own binary as
// Node. It is only a doorway: for each message from the extension it reaches the running app over its local pipe
// (named in <data>/browser/host.json), passes the hello along with the caller's origin, and returns the app's answer.
//
// No dependencies, nothing downloaded, no network. Nothing but native messages goes to stdout; nothing it logs carries
// the pairing secret.
import { readFileSync, realpathSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '1';
/** The browsers Halfdesk supports (BrowserKind). */
const KINDS = ['chrome', 'msedge', 'brave'];
const HOST_FILE = join('browser', 'host.json');
/** A message from the browser, and an answer to it, are at most this big (Chrome's own cap on answers). */
const MAX_MESSAGE = 1024 * 1024;
/** The app answers a hello within this. */
const ANSWER_MS = 10_000;
const ANSWER_MAX = 64 * 1024;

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
 * The caller's extension id, when Chrome named an allowed one (`chrome-extension://<id>/`, its first argument).
 * @param {string | undefined} origin @param {string | undefined} ids comma-separated, from the wrapper
 * @returns {string | null}
 */
export function allowedId(origin, ids) {
  const match = /^chrome-extension:\/\/([a-p]{32})\/$/.exec(origin ?? '');
  if (!match) return null;
  const allowed = (ids ?? '').split(',').map((id) => id.trim()).filter((id) => /^[a-p]{32}$/.test(id));
  return allowed.includes(match[1]) ? match[1] : null;
}

/** @param {string} dir @returns {string | null} the app's pipe, while it runs */
function readPipe(dir) {
  try {
    const info = JSON.parse(readFileSync(join(dir, HOST_FILE), 'utf8'));
    return info && info.version === 1 && typeof info.pipe === 'string' ? info.pipe : null;
  } catch {
    return null;
  }
}

/**
 * One line to the app, one line back.
 * @param {string} pipe @param {object} request
 * @returns {Promise<object>}
 */
function ask(pipe, request) {
  return new Promise((resolve) => {
    const socket = connect(pipe);
    let buffer = Buffer.alloc(0);
    let settled = false;
    const done = (/** @type {object} */ answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => done({ ok: false, error: 'Halfdesk did not answer' }), ANSWER_MS);
    socket.once('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      const absent = error.code === 'ENOENT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTSOCK';
      process.stderr.write(`[halfdesk-browser-host] couldn't reach Halfdesk (${error.code ?? 'error'})\n`);
      done({ ok: false, error: absent ? 'not-running' : 'unreachable' });
    });
    socket.once('close', () => done({ ok: false, error: 'not-running' }));
    socket.on('data', (/** @type {Buffer} */ chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(0x0a);
      if (end < 0) {
        if (buffer.length > ANSWER_MAX) done({ ok: false, error: 'answer too long' });
        return;
      }
      try {
        const answer = JSON.parse(buffer.subarray(0, end).toString('utf8'));
        done(answer && typeof answer === 'object' && typeof answer.ok === 'boolean' ? answer : { ok: false, error: 'answer not understood' });
      } catch {
        done({ ok: false, error: 'answer not understood' });
      }
    });
  });
}

/**
 * The answer to one message from the extension.
 * @param {unknown} message
 * @param {{ origin: string | undefined, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string }} context
 */
export async function answer(message, { origin, env, platform, home }) {
  if (!allowedId(origin, env.HALFDESK_BROWSER_IDS)) return { ok: false, error: 'refused' };
  const hello = /** @type {{ type?: unknown, version?: unknown, browser?: unknown }} */ (message ?? {});
  if (hello.type !== 'hello') return { ok: false, error: 'unknown message' };
  const pipe = readPipe(dataDir(env, platform, home));
  if (!pipe) return { ok: false, error: 'not-running' };
  const version = typeof hello.version === 'string' ? hello.version.slice(0, 50) : '';
  // The extension names its browser (Brave reads Chrome's place); else the browser whose place ran this host.
  const browser = typeof hello.browser === 'string' && KINDS.includes(hello.browser) ? hello.browser : env.HALFDESK_BROWSER_KIND;
  return ask(pipe, { type: 'hello', origin, browser, version });
}

/**
 * Native messaging on stdio: each message is a 4-byte little-endian length, then that much UTF-8 JSON. Answers go out
 * in order, one per message; the host ends when the browser closes stdin.
 * @param {{ stdin: NodeJS.ReadableStream, stdout: NodeJS.WritableStream, argv?: string[], env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, home?: string }} io
 * @returns {Promise<void>}
 */
export function runHost({ stdin, stdout, argv = process.argv, env = process.env, platform = process.platform, home = homedir() }) {
  const origin = argv[2];
  let buffer = Buffer.alloc(0);
  let queue = Promise.resolve();
  let stopped = false;

  const send = (/** @type {object} */ value) => {
    let body = Buffer.from(JSON.stringify(value), 'utf8');
    if (body.length > MAX_MESSAGE) body = Buffer.from(JSON.stringify({ ok: false, error: 'answer too long' }), 'utf8');
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length, 0);
    return new Promise((resolve) => stdout.write(Buffer.concat([head, body]), () => resolve(undefined)));
  };

  return new Promise((resolve) => {
    const finish = () => {
      if (stopped) return;
      stopped = true;
      void queue.then(() => resolve(undefined));
    };
    stdin.on('data', (/** @type {Buffer} */ chunk) => {
      if (stopped) return;
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32LE(0);
        if (length > MAX_MESSAGE) {
          queue = queue.then(() => send({ ok: false, error: 'message too long' }));
          return finish();
        }
        if (buffer.length < 4 + length) return;
        const raw = buffer.subarray(4, 4 + length).toString('utf8');
        buffer = buffer.subarray(4 + length);
        queue = queue.then(async () => {
          let message;
          try {
            message = JSON.parse(raw);
          } catch {
            return send({ ok: false, error: 'message not understood' });
          }
          const reply = await answer(message, { origin, env, platform, home }).catch(() => ({ ok: false, error: 'failed' }));
          return send(reply);
        });
      }
    });
    stdin.once('end', finish);
    stdin.once('close', finish);
    stdin.on('error', finish);
  });
}

/** Run as a program (by the wrapper, with the app's binary as Node), not when a test imports it. */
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

if (invoked()) void runHost({ stdin: process.stdin, stdout: process.stdout }).then(() => process.exit(0));
