import { createWriteStream, rmSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { MarketError } from '@halfdesk/types';
import type { z } from 'zod';
import { appVersion } from '../app-version';

/**
 * The marketplace server's public HTTP API (`MARKET_HTTP`, `SUBMISSION_HTTP`). Requests carry only
 * `User-Agent: Halfdesk/<version> (<os>)`: no ids, no cookies and no tokens. Every answer is checked with the
 * contract's schema before anything reads it.
 */

export const NOT_SET_UP = "The marketplace isn't set up in this build.";
const JSON_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

/** The build's server URL (`HALFDESK_SERVER_URL`), or null when it has none or it isn't an http(s) URL. */
export function serverUrlOf(env: NodeJS.ProcessEnv): string | null {
  const raw = env['HALFDESK_SERVER_URL']?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

/** The server answered with an error status; `message` is its own words when it gave any. */
export class MarketHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A download passed the size it was allowed. */
export class TooBigError extends Error {}

interface Options {
  timeoutMs?: number;
  /** Stops the request (and a download's body) when aborted, as Cancel does. */
  signal?: AbortSignal;
}

/** A request's method and path, from a `MARKET_HTTP` entry. */
export interface Endpoint {
  method: string;
  path: string;
}

/** `endpoint(MARKET_HTTP.suite, { slug })`: the entry's method, and its path with the parameters and query encoded. */
export function endpoint(entry: string, params: Record<string, string> = {}, query: Record<string, string | number | undefined> = {}): Endpoint {
  const [method = 'GET', template = '/'] = entry.split(' ');
  const path = template.replace(/:([a-z]+)/gi, (_, name: string) => encodeURIComponent(params[name] ?? ''));
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));
  return { method, path: search.size > 0 ? `${path}?${search}` : path };
}

export interface MarketClient {
  readonly url: string;
  json<T>(to: Endpoint, schema: z.ZodType<T>, body?: object | FormData, options?: Options): Promise<T>;
  /** A small file's bytes, refused over `maxBytes`. */
  bytes(to: Endpoint, maxBytes: number, options?: Options): Promise<Buffer>;
  /** Streams a file to `file` (made new), refused and removed over `maxBytes`. `onBytes` hears the total so far. */
  download(to: Endpoint, file: string, maxBytes: number, options?: Options & { onBytes?: (received: number) => void }): Promise<void>;
}

export function createMarketClient(url: string): MarketClient {
  const userAgent = `Halfdesk/${appVersion()} (${process.platform})`;

  async function request({ method, path }: Endpoint, body: object | FormData | undefined, options: Options): Promise<Response> {
    const headers: Record<string, string> = { 'user-agent': userAgent, accept: 'application/json' };
    if (body !== undefined && !(body instanceof FormData)) headers['content-type'] = 'application/json';
    const timeout = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${url}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        // Public files may come from the storage a redirect names.
        redirect: 'follow',
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      });
    } catch (error) {
      if (options.signal?.aborted) throw new Error('The download was stopped.');
      const name = (error as Error).name;
      throw new Error(`Couldn't reach the marketplace: ${name === 'TimeoutError' ? 'it took too long to answer' : (error as Error).message}.`);
    }
    if (response.ok) return response;
    const text = await readCapped(response, 64 * 1024)
      .then((data) => data.toString('utf8'))
      .catch(() => '');
    let said: string | null = null;
    try {
      said = MarketError.parse(JSON.parse(text)).error;
    } catch {
      said = null;
    }
    throw new MarketHttpError(said ?? `The marketplace answered with HTTP ${response.status}.`, response.status);
  }

  return {
    url,
    async json(to, schema, body, options = {}) {
      const response = await request(to, body, options);
      const data = await readCapped(response, JSON_BYTES);
      let parsed: unknown;
      try {
        parsed = data.length === 0 ? {} : JSON.parse(data.toString('utf8'));
      } catch {
        parsed = undefined;
      }
      const checked = schema.safeParse(parsed);
      if (!checked.success) throw new Error("The marketplace sent an answer this version of Halfdesk can't read.");
      return checked.data;
    },
    async bytes(to, maxBytes, options = {}) {
      return readCapped(await request(to, undefined, options), maxBytes);
    },
    async download(to, file, maxBytes, options = {}) {
      const response = await request(to, undefined, options);
      if (Number(response.headers.get('content-length') ?? 0) > maxBytes || !response.body) {
        await response.body?.cancel();
        throw new TooBigError('The download is bigger than the marketplace says it is.');
      }
      let total = 0;
      const cap = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          total += chunk.length;
          options.onBytes?.(total);
          done(total > maxBytes ? new TooBigError('The download is bigger than the marketplace says it is.') : null, chunk);
        },
      });
      try {
        await pipeline(Readable.fromWeb(response.body as WebReadableStream), cap, createWriteStream(file, { flags: 'wx' }));
      } catch (error) {
        rmSync(file, { force: true });
        if (options.signal?.aborted) throw new Error('The download was stopped.');
        const name = (error as Error).name;
        if (name === 'TimeoutError' || name === 'AbortError') throw new Error("Couldn't reach the marketplace: the download took too long.");
        throw error;
      }
    },
  };
}

/** A response's body, refused once it passes `max` bytes. */
async function readCapped(response: Response, max: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  if (Number(response.headers.get('content-length') ?? 0) > max) {
    await response.body.cancel();
    throw new Error('The marketplace sent more than this app accepts.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new Error('The marketplace sent more than this app accepts.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
