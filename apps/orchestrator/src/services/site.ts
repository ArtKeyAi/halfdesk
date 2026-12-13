import type { SiteProfile } from '@halfdesk/types';
import { fetchPage, httpsFetcher, systemLookup, type FetchDeps } from '../env/find/fetch';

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

/** The address as typed, made https ("halfdesk.io" → https://halfdesk.io). */
export function siteUrl(raw: string): string {
  const typed = raw.trim();
  return /^https?:\/\//i.test(typed) ? typed.replace(/^http:/i, 'https:') : `https://${typed}`;
}

/** The page's head, read at once. */
export async function readSite(raw: string, deps: FetchDeps = { fetcher: httpsFetcher, lookup: systemLookup }): Promise<SiteProfile> {
  const page = await fetchPage(siteUrl(raw), deps);
  return profileOf(page.html ?? '', page.url);
}
