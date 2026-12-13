import { lookup as dnsLookup, promises as dns, type LookupAddress, type LookupOptions } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { pipeline } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/**
 * `web_fetch` for the agent search: https pages on public hosts only, no cookies, the first 300 KB, 15 s and 5 redirects
 * (each hop checked again), HTML reduced to text with its links kept so the agent can follow them to a key page.
 */

export const FETCH_LIMITS = { bytes: 300 * 1024, timeoutMs: 15_000, redirects: 5, textChars: 24_000 };

/** Private, loopback, link-local and other non-public ranges. IPv4-mapped IPv6 addresses are checked against the IPv4 rules. */
const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv6');
}

/** True for an address that isn't public (or isn't an address at all). */
export function isPrivateAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 0) return true;
  return PRIVATE.check(address, kind === 6 ? 'ipv6' : 'ipv4');
}

/** Every address a host name resolves to. */
export type Lookup = (host: string) => Promise<string[]>;
export const systemLookup: Lookup = async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((item) => item.address);

/**
 * Why a URL may not be fetched or probed (https only, a public host), or null when it may. `http`: plain http is
 * allowed too (reading the person's own website, which may have no https).
 */
export async function urlProblem(raw: string, lookup: Lookup, http = false): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return `${raw.slice(0, 200)} isn't a valid URL.`;
  }
  if (url.protocol !== 'https:' && !(http && url.protocol === 'http:')) return 'Only https:// URLs can be fetched.';
  if (url.username || url.password) return "URLs with a user name or password can't be fetched.";
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|home\.arpa)$/.test(host)) return `${host || 'That host'} is a local address.`;
  if (isIP(host)) return isPrivateAddress(host) ? `${host} is a private or local address.` : null;
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    return `Couldn't find the host ${host}.`;
  }
  if (addresses.length === 0) return `Couldn't find the host ${host}.`;
  if (addresses.some(isPrivateAddress)) return `${host} points to a private or local address.`;
  return null;
}

/** One hop's answer: redirects aren't followed, so the caller checks each one. */
export interface Hop {
  status: number;
  location: string | null;
  contentType: string | null;
  body: AsyncIterable<Uint8Array>;
  /** Drops the rest of the body. */
  cancel(): void;
}
export type Fetcher = (url: URL, signal: AbortSignal) => Promise<Hop>;

const ACCEPT = 'text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.5';
/** Says who it is, in the form sites' firewalls expect (a bare "Halfdesk" is refused by more of them). */
const USER_AGENT = 'Mozilla/5.0 (compatible; Halfdesk; +https://halfdesk.io)';

/**
 * Resolves like the system does, but refuses a host with any private address. It runs when the socket connects, so a
 * host that resolves to a public address at the check and a private one at the fetch (DNS rebinding) is refused too.
 */
function guardedLookup(
  hostname: string,
  options: LookupOptions,
  callback: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error, '');
    if (addresses.length === 0 || addresses.some((item) => isPrivateAddress(item.address))) {
      return callback(Object.assign(new Error(`${hostname} points to a private or local address.`), { code: 'EPRIVATE' }), '');
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
}

const one = (value: string | string[] | undefined): string | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));

/** The app's own fetcher: node's https (or http, when the caller allows it) with the guarded lookup, no agent pool and no cookies. */
export const httpsFetcher: Fetcher = (url, signal) =>
  new Promise((resolve, reject) => {
    const req = (url.protocol === 'http:' ? httpRequest : request)(
      url,
      { method: 'GET', headers: { accept: ACCEPT, 'accept-encoding': 'gzip, deflate, br', 'user-agent': USER_AGENT }, lookup: guardedLookup as LookupFunction, signal, agent: false },
      (res) => {
        const encoding = one(res.headers['content-encoding'])?.toLowerCase() ?? '';
        const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : null;
        const body = decoder ? pipeline(res, decoder, () => {}) : res;
        resolve({
          status: res.statusCode ?? 0,
          location: one(res.headers.location),
          contentType: one(res.headers['content-type']),
          body: body as AsyncIterable<Uint8Array>,
          cancel: () => res.destroy(),
        });
      },
    );
    req.on('error', reject);
    req.end();
  });

async function* chunks(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Uint8Array> {
  if (!body) return;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** A fetcher over a `fetch` (tests pass a fake one). Redirects come back to the caller; no credentials are sent. */
export function fetchFetcher(fetchImpl: typeof fetch): Fetcher {
  return async (url, signal) => {
    const response = await fetchImpl(url, { redirect: 'manual', credentials: 'omit', signal, headers: { accept: ACCEPT } });
    return {
      status: response.status,
      location: response.headers.get('location'),
      contentType: response.headers.get('content-type'),
      body: chunks(response.body),
      cancel: () => void response.body?.cancel().catch(() => {}),
    };
  };
}

export interface FetchDeps {
  fetcher: Fetcher;
  lookup: Lookup;
  /** Plain http is allowed too (the person's own website). */
  http?: boolean;
}

export interface FetchedPage {
  url: string;
  text: string;
  truncated: boolean;
  /** M11: an HTML page's own source, for reading its head (the setup chat's profile card). */
  html?: string;
}

const TEXT_TYPE = /^(text\/[\w.+-]+|application\/(json|xml|xhtml\+xml|x-yaml|yaml|[\w.-]+\+(json|xml)))$/;

/** Fetches a page as text. Throws with a reason the agent can read when it can't. */
export async function fetchPage(raw: string, deps: FetchDeps, outer?: AbortSignal): Promise<FetchedPage> {
  const timeout = AbortSignal.timeout(FETCH_LIMITS.timeoutMs);
  const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
  const late = () => (timeout.aborted ? `It took longer than ${FETCH_LIMITS.timeoutMs / 1000} seconds.` : 'The fetch was stopped.');
  let url = raw;
  for (let hop = 0; ; hop++) {
    const problem = await urlProblem(url, deps.lookup, deps.http);
    if (problem) throw new Error(hop === 0 ? problem : `It redirected to ${url.slice(0, 300)}, which can't be fetched: ${problem}`);
    let answer: Hop;
    try {
      answer = await deps.fetcher(new URL(url), signal);
    } catch (error) {
      throw new Error(signal.aborted ? late() : `Couldn't fetch ${url.slice(0, 300)}: ${(error as Error).message}`);
    }
    if (answer.status >= 300 && answer.status < 400 && answer.location) {
      answer.cancel();
      if (hop >= FETCH_LIMITS.redirects) throw new Error(`It redirected more than ${FETCH_LIMITS.redirects} times.`);
      url = new URL(answer.location, url).href;
      continue;
    }
    if (answer.status < 200 || answer.status >= 300) {
      answer.cancel();
      throw new Error(`The page answered with HTTP ${answer.status}.`);
    }
    const type = (answer.contentType ?? '').split(';')[0]!.trim().toLowerCase();
    if (type && !TEXT_TYPE.test(type)) {
      answer.cancel();
      throw new Error(`It isn't a text page (${type}).`);
    }
    // A longer page is read up to the limit and marked truncated: its head (name, description, logo) and the start of
    // its text come first, and a site's home page is often over 300 KB once its framework inlines its data.
    const parts: Uint8Array[] = [];
    let total = 0;
    let cut = false;
    try {
      for await (const chunk of answer.body) {
        const room = FETCH_LIMITS.bytes - total;
        if (chunk.byteLength > room) {
          parts.push(chunk.subarray(0, room));
          cut = true;
          answer.cancel();
          break;
        }
        parts.push(chunk);
        total += chunk.byteLength;
      }
    } catch (error) {
      if (signal.aborted) throw new Error(late());
      throw error;
    }
    const body = new TextDecoder().decode(Buffer.concat(parts));
    const text = type.includes('html') ? htmlToText(body, url) : body.trim();
    const truncated = cut || text.length > FETCH_LIMITS.textChars;
    return { url, text: truncated ? text.slice(0, FETCH_LIMITS.textChars) : text, truncated, ...(type.includes('html') ? { html: body } : {}) };
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

const stripTags = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** An http(s) link made absolute against the page, or null (anchors, mailto:, javascript:). */
function absolute(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** HTML as readable text: scripts and styles dropped, blocks on their own lines, each link as `label (url)`. */
export function htmlToText(html: string, base: string): string {
  let text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head\s*>/i, (head) => {
      const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
      return title ? `${stripTags(title)}\n` : ' ';
    });
  text = text.replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]{0,2000}?)<\/a\s*>/gi, (_whole, a?: string, b?: string, c?: string, inner = '') => {
    const label = stripTags(inner);
    const link = absolute(decodeEntities(a ?? b ?? c ?? ''), base);
    if (!link) return ` ${label} `;
    return label && label !== link ? ` ${label} (${link}) ` : ` ${link} `;
  });
  text = text
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|nav|main|pre|blockquote|table|ul|ol|dt|dd)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text)
    .replace(/[ \t\f\v\r ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
