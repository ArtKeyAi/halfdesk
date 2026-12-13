import { isIP } from 'node:net';
import type { SiteProfile } from '@halfdesk/types';
import { FETCH_LIMITS, fetchPage, httpsFetcher, systemLookup, urlProblem, type FetchDeps } from '../env/find/fetch';

/**
 * M11: the setup chat's "Drop your website link": the page is read the way the agent search reads one (https, public
 * hosts only, no cookies, 300 KB, 15 s), and its head gives the profile card: the name, what it does, the language,
 * a logo and the brand colours. Nothing is guessed: what the page doesn't say stays empty, for the person to fill in.
 * The agent's reading of the rest of the site (`site-read.ts`) comes after it.
 */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (text: string) =>
  text
    .replace(/&#(\d{1,7});/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/\s+/g, ' ')
    .trim();

/** The attributes of each tag named `tag` in the HTML, lower-cased names. */
function tags(html: string, tag: string): Array<Record<string, string>> {
  const found: Array<Record<string, string>> = [];
  for (const match of html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'gi'))) {
    const attrs: Record<string, string> = {};
    for (const attr of match[1]!.matchAll(/([a-zA-Z_:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[attr[1]!.toLowerCase()] = decode(attr[3] ?? attr[4] ?? attr[5] ?? '');
    }
    found.push(attrs);
  }
  return found;
}

const meta = (metas: Array<Record<string, string>>, ...names: string[]) =>
  metas.find((item) => names.includes((item['property'] ?? item['name'] ?? '').toLowerCase()) && item['content'])?.['content'] ?? '';

const httpsUrl = (href: string, base: string): string => {
  try {
    const url = new URL(href, base);
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
};

/** Six-digit hex, lower case; three-digit hex widened. Near-white, near-black and greys are left out: they aren't a brand. */
function brandColor(raw: string): string | null {
  let hex = raw.toLowerCase().replace('#', '');
  if (hex.length === 3) hex = [...hex].map((digit) => digit + digit).join('');
  if (!/^[0-9a-f]{6}$/.test(hex)) return null;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  return spread < 24 ? null : `#${hex}`;
}

/** Reads the profile card's facts out of a page's HTML (pure, for tests). */
export function profileOf(html: string, url: string): SiteProfile {
  const head = html.slice(0, 200_000);
  const metas = tags(head, 'meta');
  const links = tags(head, 'link');
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? '');
  // "Acme — Shoes for runners" names the site in its first part.
  const name = meta(metas, 'og:site_name', 'application-name') || title.split(/\s[|–—·-]\s/)[0]!.trim();
  const description = meta(metas, 'description', 'og:description', 'twitter:description');
  const icon = (rel: string) => links.find((link) => (link['rel'] ?? '').toLowerCase().split(/\s+/).includes(rel) && link['href'])?.['href'];
  const logo = httpsUrl(icon('apple-touch-icon') ?? icon('icon') ?? meta(metas, 'og:image') ?? '', url);
  const counts = new Map<string, number>();
  const theme = brandColor(meta(metas, 'theme-color'));
  if (theme) counts.set(theme, 1_000);
  for (const match of head.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)) {
    const color = brandColor(match[0]);
    if (color) counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const colors = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([color]) => color);
  const language = /<html\b[^>]*\blang\s*=\s*["']?([a-zA-Z-]{2,12})/i.exec(head)?.[1] ?? '';
  const empty = { country: '', audience: '', voice: '' };
  return { name: name.slice(0, 200), website: new URL(url).origin, description: description.slice(0, 1000), language, logo, colors, ...empty };
}

/** Images a page marks as its logo (an `<img>` whose src, alt, class or id says "logo"), as https URLs. */
export function logosOf(html: string, url: string): string[] {
  const found = tags(html, 'img')
    .filter((img) => /logo/i.test([img['src'], img['alt'], img['class'], img['id']].join(' ')))
    .map((img) => httpsUrl(img['src'] ?? '', url))
    .filter(Boolean);
  return [...new Set(found)].slice(0, 5);
}

/** A profile that has only the address: what's kept when the site can't be read. */
export const blankProfile = (website: string): SiteProfile => ({
  name: '',
  website,
  description: '',
  language: '',
  logo: '',
  colors: [],
  country: '',
  audience: '',
  voice: '',
});

/**
 * The address as the person typed it, made a URL: quotes and a sentence's end dropped, https:// added when there's
 * no scheme ("halfdesk.io" → https://halfdesk.io/, "acme.de:8080/shop." → https://acme.de:8080/shop). Null when it
 * can't be a web address at all.
 */
export function siteUrl(raw: string): string | null {
  let text = raw.trim().replace(/^[<("'\u201c\u2018[]+/, '').replace(/[>)"'\u201d\u2019\].,;:!?]+$/, '');
  if (!/^https?:\/\//i.test(text)) {
    // "mailto:" and other schemes aren't websites; "acme.de:8080" is a host with its port.
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:/]+:\d/.test(text)) return null;
    text = `https://${text.replace(/^\/+/, '')}`;
  }
  try {
    const url = new URL(text);
    if (!url.hostname) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/** Where to look for the site, in order: as typed over https, with www., then over plain http (many small sites have no https). */
export function siteTries(address: string): string[] {
  const url = new URL(address);
  const tries = [Object.assign(new URL(url), { protocol: 'https:' }).href];
  if (!url.hostname.startsWith('www.') && !isIP(url.hostname.replace(/^\[|\]$/g, ''))) tries.push(Object.assign(new URL(tries[0]!), { hostname: `www.${url.hostname}` }).href);
  tries.push(Object.assign(new URL(url), { protocol: 'http:' }).href);
  return [...new Set(tries)];
}

/** The page's head, read at once. */
export async function readSite(raw: string, deps: FetchDeps = { fetcher: httpsFetcher, lookup: systemLookup }): Promise<SiteProfile> {
  const page = await fetchPage(siteUrl(raw) ?? raw, deps);
  return profileOf(page.html ?? '', page.url);
}

// ---- The logo, for the profile card ------------------------------------------------------------------------------

/** The image types the profile card shows a logo in. */
const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon']);
export const LOGO_BYTES = 256 * 1024;

const logoType = (contentType: string | null): string | null => {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  return LOGO_TYPES.has(type) ? type : null;
};

/** The logo as a data: URL, when it's one of those image types and at most 256 KB; null otherwise (pure, for tests). */
export function logoDataUrl(contentType: string | null, bytes: Uint8Array): string | null {
  const type = logoType(contentType);
  if (!type || bytes.byteLength === 0 || bytes.byteLength > LOGO_BYTES) return null;
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
}

/**
 * The logo, fetched the way a page of the site is (public hosts only, each redirect checked again, no cookies, 15 s)
 * and read only while it stays under 256 KB, as a data: URL (the window loads no outside images). Null when it can't be.
 */
export async function fetchLogo(raw: string, deps: FetchDeps): Promise<string | null> {
  const signal = AbortSignal.timeout(FETCH_LIMITS.timeoutMs);
  let url = raw;
  try {
    for (let hop = 0; hop <= FETCH_LIMITS.redirects; hop++) {
      if (await urlProblem(url, deps.lookup, deps.http)) return null;
      const answer = await deps.fetcher(new URL(url), signal);
      if (answer.status >= 300 && answer.status < 400 && answer.location) {
        answer.cancel();
        url = new URL(answer.location, url).href;
        continue;
      }
      if (answer.status !== 200 || !logoType(answer.contentType)) {
        answer.cancel();
        return null;
      }
      const parts: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of answer.body) {
        total += chunk.byteLength;
        if (total > LOGO_BYTES) {
          answer.cancel();
          return null;
        }
        parts.push(chunk);
      }
      return logoDataUrl(answer.contentType, Buffer.concat(parts));
    }
    return null;
  } catch {
    return null;
  }
}

// ---- The site's important pages, for the agent ------------------------------------------------------------------

/** Kinds of page that say the most about a business, by words in their address (English, German, French, Spanish, Italian, Dutch). */
const KEY_PAGES: Array<[RegExp, number]> = [
  [/about|company|story|team|who-we-are|ueber-uns|uber-uns|a-propos|qui-sommes|nosotros|quienes-somos|chi-siamo|over-ons/, 6],
  [/services?|products?|solutions?|features?|offer|what-we-do|leistungen|angebot|produkte|prestations|servicios|servizi|diensten/, 5],
  [/pricing|plans?|prices?|preise|tarifs?|precios|prezzi|prijzen/, 5],
  [/customers?|clients?|case-stud|testimonials|references|industries|who-we-serve|kunden|referenzen|clientes|klanten/, 4],
  [/contact|kontakt|imprint|impressum|legal-notice|mentions-legales|aviso-legal|location|standort/, 4],
];
const NOT_ABOUT_THEM = /log-?in|sign-?in|sign-?up|register|cart|checkout|account|privacy|cookie|terms|datenschutz|agb|careers?|jobs|feed|\/tags?\/|\/category\/|\/wp-|search/;
const ASSET = /\.(png|jpe?g|gif|svg|webp|avif|ico|pdf|zip|css|js|mjs|json|xml|txt|mp4|webm|mp3|woff2?)$/i;

/**
 * The site's pages that say the most about the business, most useful first: about, offers and pricing, customers,
 * contact or imprint (for the address). Pages that aren't about them (sign-in, cart, privacy, jobs) and deep pages that
 * match nothing (blog posts) are left out. Pure, for tests.
 */
export function keyPages(urls: string[], onSite: (url: string) => boolean, max = 12): string[] {
  const best = new Map<string, number>();
  for (const raw of urls) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !onSite(url.href)) continue;
    const path = decodeURIComponent(url.pathname).toLowerCase().replace(/\/+$/, '');
    if (!path || ASSET.test(path) || NOT_ABOUT_THEM.test(path)) continue;
    const depth = path.split('/').filter(Boolean).length;
    const weight = Math.max(0, ...KEY_PAGES.map(([words, value]) => (words.test(path) ? value : 0)));
    if (weight === 0 && depth > 1) continue;
    const page = `${url.origin}${url.pathname.replace(/\/+$/, '') || '/'}`;
    const score = weight - depth * 0.5;
    if ((best.get(page) ?? -Infinity) < score) best.set(page, score);
  }
  return [...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([page]) => page);
}

/** Every link on a page, made absolute. */
export const linksOf = (html: string, url: string): string[] =>
  tags(html, 'a').flatMap((link) => {
    try {
      return link['href'] ? [new URL(link['href'], url).href] : [];
    } catch {
      return [];
    }
  });

/** The addresses a sitemap lists (`<loc>`). */
export const sitemapLinks = (xml: string): string[] => [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((match) => decode(match[1]!));
