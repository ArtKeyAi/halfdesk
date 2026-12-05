import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { imageType } from '@halfdesk/importer';
import { MARKET_HTTP } from '@halfdesk/types';
import { endpoint, type MarketClient } from './client';

/**
 * A listing's images (icons, avatars, screenshots), fetched by the orchestrator, checked to be PNG, JPEG or WebP by
 * their bytes, cached on disk (bounded) and handed to the renderer as `data:` URLs, so its CSP stays closed.
 */

const MEDIA_BYTES = 4 * 1024 * 1024;
const CACHE_FILES = 300;
const CACHE_BYTES = 64 * 1024 * 1024;

export async function mediaDataUrl(client: MarketClient, dir: string, id: string): Promise<string> {
  const file = join(dir, id);
  let data: Buffer | null = null;
  try {
    data = readFileSync(file);
    const now = new Date();
    utimesSync(file, now, now);
  } catch {
    data = null;
  }
  if (!data || !imageType(data)) {
    data = await client.bytes(endpoint(MARKET_HTTP.media, { id }), MEDIA_BYTES);
    if (!imageType(data)) throw new Error("The marketplace sent an image that isn't a PNG, JPEG or WebP, so it isn't shown.");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, data);
    prune(dir);
  }
  return `data:${imageType(data)};base64,${data.toString('base64')}`;
}

/** Keeps the cache under its size: the least recently used images go first. */
function prune(dir: string): void {
  const files = readdirSync(dir)
    .map((name) => {
      const info = statSync(join(dir, name));
      return { name, size: info.size, used: info.mtimeMs };
    })
    .sort((a, b) => b.used - a.used);
  let total = 0;
  for (const [index, file] of files.entries()) {
    total += file.size;
    if (index >= CACHE_FILES || total > CACHE_BYTES) rmSync(join(dir, file.name), { force: true });
  }
}
