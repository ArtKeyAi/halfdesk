import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BROWSER_EXTENSION_IDS, BrowserKind, type BrowserPairing } from '@halfdesk/types';
import { z } from 'zod';

/**
 * M12: how Halfdesk's browser extension pairs with the app. Chrome runs the native messaging host
 * (`halfdesk-browser-host.mjs`) for the extension's hello; the host reaches the orchestrator here, on a local pipe (a
 * named pipe on Windows, a Unix socket elsewhere, never a network port) named in `<data>/browser/host.json`. One line
 * in, one line out: a hello from an allowed extension gets the pairing secret, anything else is refused.
 */

export const HOST_INFO_FILE = join('browser', 'host.json');
/** A hello must arrive within this, and fit in this many bytes. */
const HELLO_MS = 5_000;
const HELLO_MAX = 4_096;

/** The pipe for a data folder, so a test instance never meets the installed app. */
export function pairingPipe(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  const hash = createHash('sha256').update(dataDir).digest('hex').slice(0, 16);
  if (platform === 'win32') return `\\\\.\\pipe\\halfdesk-browser-${hash}`;
  // A Unix socket's path holds at most about 104 bytes (macOS).
  const inData = join(dataDir, 'browser.sock');
  return Buffer.byteLength(inData) < 100 ? inData : join(tmpdir(), `halfdesk-browser-${hash}.sock`);
}

/** What the host passes along: the extension's hello, the caller's origin (from Chrome) and which browser ran it. */
export const PairingHello = z.object({
  type: z.literal('hello'),
  origin: z.string().max(200),
  browser: BrowserKind,
  version: z.string().min(1).max(50),
});

/** The extension's id from its origin (`chrome-extension://<id>/`), when it's one of Halfdesk's. */
export function extensionIdOf(origin: string, ids: readonly string[] = BROWSER_EXTENSION_IDS): string | null {
  const match = /^chrome-extension:\/\/([a-p]{32})\/$/.exec(origin);
  return match && ids.includes(match[1]!) ? match[1]! : null;
}

export type PairingAnswer = { ok: true; secret: string; app: string } | { ok: false; error: string };

/** Checks one request line; a valid hello becomes the pairing to record. */
export function checkHello(line: string, now: number, ids: readonly string[] = BROWSER_EXTENSION_IDS): BrowserPairing | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const hello = PairingHello.safeParse(parsed);
  if (!hello.success) return null;
  const extensionId = extensionIdOf(hello.data.origin, ids);
  return extensionId ? { extensionId, version: hello.data.version, browser: hello.data.browser, at: now } : null;
}

function readLine(socket: Socket): Promise<string | null> {
  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    const done = (value: string | null) => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('close', onClose);
      resolve(value);
    };
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(0x0a);
      if (end >= 0 && end <= HELLO_MAX) done(buffer.subarray(0, end).toString('utf8'));
      else if (buffer.length > HELLO_MAX) done(null);
    };
    const onClose = () => done(null);
    const timer = setTimeout(() => done(null), HELLO_MS);
    socket.on('data', onData);
    socket.once('close', onClose);
  });
}

export interface Pairing {
  readonly pipe: string;
  close(): Promise<void>;
}

export interface PairingOptions {
  dataDir: string;
  /** A valid hello: record it, and give the secret and the app's version. */
  onHello(pairing: BrowserPairing): Promise<{ secret: string; app: string }>;
  ids?: readonly string[];
  now?: () => number;
  log?: (line: string) => void;
}

/** Listens on the pipe and writes `host.json`, so the host can find it. */
export async function openPairing({ dataDir, onHello, ids = BROWSER_EXTENSION_IDS, now = Date.now, log = () => {} }: PairingOptions): Promise<Pairing> {
  const pipe = pairingPipe(dataDir);
  const sockets = new Set<Socket>();
  const reply = (socket: Socket, answer: PairingAnswer) => socket.end(`${JSON.stringify(answer)}\n`);
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    void readLine(socket).then(async (line) => {
      if (line === null) return socket.destroy();
      const pairing = checkHello(line, now(), ids);
      if (!pairing) {
        log("refused a hello that isn't from Halfdesk's extension.");
        return reply(socket, { ok: false, error: 'refused' });
      }
      try {
        reply(socket, { ok: true, ...(await onHello(pairing)) });
      } catch (error) {
        log(`couldn't answer a hello (${(error as Error).message}).`);
        reply(socket, { ok: false, error: 'failed' });
      }
    });
  });
  // A socket file left by an orchestrator that didn't end cleanly would block listening (POSIX only).
  if (process.platform !== 'win32') rmSync(pipe, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, () => {
      server.off('error', reject);
      resolve();
    });
  });
  if (process.platform !== 'win32') chmodSync(pipe, 0o600);
  // No secret in it: only where to knock.
  const file = join(dataDir, HOST_INFO_FILE);
  mkdirSync(join(dataDir, 'browser'), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ version: 1, pipe }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
  return {
    pipe,
    async close() {
      rmSync(file, { force: true });
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') rmSync(pipe, { force: true });
    },
  };
}
