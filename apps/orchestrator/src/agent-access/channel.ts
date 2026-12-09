import { createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

/**
 * The local channel the doorway (`halfdesk-mcp`) reaches the app through: a named pipe on Windows, a Unix socket
 * elsewhere, never a network port. The doorway's first line is its hello with the token from the connection file;
 * after the app's `ok`, both sides speak MCP as newline-delimited JSON-RPC, exactly as over stdio.
 *
 * The connection file (`agent-access.json` in the data folder, readable by this user only) holds the pipe, a token
 * made fresh each time the orchestrator starts, and how to start the app when it's closed. It exists only while
 * "Let other agents control Halfdesk" is on.
 */

export const CONNECTION_FILE = 'agent-access.json';
/** The doorway's hello must arrive within this, and fit in this many bytes. */
const HELLO_MS = 5_000;
const HELLO_MAX = 4_096;

/** How the doorway starts the app when it's closed (`--hidden`: in the tray, with no window). */
export interface Launch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface ConnectionInfo {
  version: 1;
  pipe: string;
  token: string;
  /** The app's version. */
  app: string;
  launch: Launch | null;
}

/** The pipe for a data folder, so a test instance never meets the installed app. */
export function pipePath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  const hash = createHash('sha256').update(dataDir).digest('hex').slice(0, 16);
  if (platform === 'win32') return `\\\\.\\pipe\\halfdesk-agents-${hash}`;
  // A Unix socket's path holds at most about 104 bytes (macOS).
  const inData = join(dataDir, 'agents.sock');
  return Buffer.byteLength(inData) < 100 ? inData : join(tmpdir(), `halfdesk-agents-${hash}.sock`);
}

/** Written to a temporary file, then renamed, so the doorway never reads half of it. This user only. */
export function writeConnectionFile(dataDir: string, info: ConnectionInfo): void {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, CONNECTION_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

export function removeConnectionFile(dataDir: string): void {
  rmSync(join(dataDir, CONNECTION_FILE), { force: true });
}

const sameToken = (given: unknown, token: string): boolean =>
  typeof given === 'string' && Buffer.byteLength(given) === Buffer.byteLength(token) && timingSafeEqual(Buffer.from(given), Buffer.from(token));

/** The doorway's hello: `{"halfdesk":1,"token":"…","doorway":"halfdesk-mcp 0.1.0"}`. */
export interface Hello {
  doorway: string | null;
}

/**
 * Checks a hello line against the token. Returns the hello, or why it's refused (the doorway shows the reason).
 */
export function checkHello(line: string, token: string): Hello | { refused: string } {
  let hello: unknown;
  try {
    hello = JSON.parse(line);
  } catch {
    return { refused: 'Expected a hello from halfdesk-mcp.' };
  }
  const value = (hello ?? {}) as { halfdesk?: unknown; token?: unknown; doorway?: unknown };
  if (value.halfdesk !== 1) return { refused: 'Expected a hello from halfdesk-mcp.' };
  if (!sameToken(value.token, token)) return { refused: 'The token is out of date. Halfdesk restarted: connect again.' };
  return { doorway: typeof value.doorway === 'string' ? value.doorway.slice(0, 100) : null };
}

/** Reads the first line, up to `HELLO_MAX` bytes and `HELLO_MS`; the bytes after it belong to the session. */
function readHello(socket: Socket): Promise<{ line: string; rest: Buffer } | null> {
  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    const done = (value: { line: string; rest: Buffer } | null) => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('close', onClose);
      resolve(value);
    };
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(0x0a);
      if (end >= 0) done({ line: buffer.subarray(0, end).toString('utf8').replace(/\r$/, ''), rest: buffer.subarray(end + 1) });
      else if (buffer.length > HELLO_MAX) done(null);
    };
    const onClose = () => done(null);
    const timer = setTimeout(() => done(null), HELLO_MS);
    socket.on('data', onData);
    socket.once('close', onClose);
  });
}

const answer = (socket: Socket, value: object) => socket.write(`${JSON.stringify({ halfdesk: 1, ...value })}\n`);

/** MCP over the socket, after the hello: newline-delimited JSON-RPC, as the SDK's stdio transport speaks it. */
export class SocketTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly buffer = new ReadBuffer();
  private closed = false;

  constructor(
    private readonly socket: Socket,
    private readonly rest: Buffer,
  ) {}

  async start(): Promise<void> {
    this.socket.on('data', (chunk: Buffer) => this.take(chunk));
    this.socket.on('error', (error) => this.onerror?.(error));
    this.socket.on('close', () => {
      if (this.closed) return;
      this.closed = true;
      this.onclose?.();
    });
    if (this.rest.length > 0) this.take(this.rest);
  }

  private take(chunk: Buffer): void {
    this.buffer.append(chunk);
    for (;;) {
      let message: JSONRPCMessage | null;
      try {
        message = this.buffer.readMessage();
      } catch (error) {
        // The bad line is already read out of the buffer: report it and go on with the next.
        this.onerror?.(error as Error);
        continue;
      }
      if (message === null) return;
      this.onmessage?.(message);
    }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed || !this.socket.writable) return;
    this.socket.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    this.socket.end();
  }
}

export interface Channel {
  readonly pipe: string;
  /** Stops listening and ends every session. */
  close(): Promise<void>;
}

export interface ChannelOptions {
  pipe: string;
  token: string;
  /** The app's version, told to the doorway with its `ok`. */
  app?: string;
  /** A doorway passed its hello: the session's MCP transport. */
  onSession(transport: SocketTransport, hello: Hello, socket: Socket): void;
  log?: (line: string) => void;
}

/** Listens on the pipe. Every connection must say hello with the token first, or it's closed. */
export async function openChannel({ pipe, token, app, onSession, log = () => {} }: ChannelOptions): Promise<Channel> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    void readHello(socket).then((read) => {
      if (!read) return socket.destroy();
      const hello = checkHello(read.line, token);
      if ('refused' in hello) {
        log(`agent access: refused a connection (${hello.refused})`);
        answer(socket, { ok: false, error: hello.refused });
        return socket.end();
      }
      answer(socket, { ok: true, ...(app ? { app } : {}) });
      onSession(new SocketTransport(socket, read.rest), hello, socket);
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
  return {
    pipe,
    async close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') rmSync(pipe, { force: true });
    },
  };
}
