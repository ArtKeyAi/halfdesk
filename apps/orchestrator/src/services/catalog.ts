import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLED_CATALOG, newerCatalog, ServiceCatalog } from '@halfdesk/types';
import { createMarketClient } from '../market/client';
import { writeJsonAtomic } from '../runs/files';

/**
 * M11: the service catalog. The app ships `catalog.json` (`BUNDLED_CATALOG`) and refreshes it from the server
 * (`GET <server>/v1/services`, the same server as the Marketplace), keeping whichever copy has the later `updated` in
 * `<data>/catalog.json`, so a changed key page is fixed without an app update. Public requests only: no ids.
 */

const REFRESH_EVERY_MS = 24 * 60 * 60_000;

export interface CatalogStore {
  current(): ServiceCatalog;
  /** Reads the server's copy; true when it was newer and is used from now on. Never throws. */
  refresh(): Promise<boolean>;
  close(): void;
}

export function openCatalog({ dataDir, serverUrl, firstRefreshMs = 15_000 }: { dataDir: string; serverUrl: string | null; firstRefreshMs?: number | null }): CatalogStore {
  const file = join(dataDir, 'catalog.json');
  let cached: ServiceCatalog | null = null;
  try {
    cached = existsSync(file) ? ServiceCatalog.parse(JSON.parse(readFileSync(file, 'utf8'))) : null;
  } catch (error) {
    console.error(`[orchestrator] Read a damaged service catalog as missing (${(error as Error).message}).`);
  }
  const current = () => newerCatalog(BUNDLED_CATALOG, cached);

  async function refresh(): Promise<boolean> {
    if (!serverUrl) return false;
    try {
      const fetched = await createMarketClient(serverUrl).json({ method: 'GET', path: '/v1/services' }, ServiceCatalog);
      if (newerCatalog(current(), fetched) !== fetched) return false;
      cached = fetched;
      writeJsonAtomic(file, fetched);
      return true;
    } catch (error) {
      console.error(`[orchestrator] Couldn't refresh the service catalog: ${(error as Error).message}`);
      return false;
    }
  }

  const timers: NodeJS.Timeout[] = [];
  if (serverUrl && firstRefreshMs !== null) {
    timers.push(setTimeout(() => void refresh(), firstRefreshMs).unref(), setInterval(() => void refresh(), REFRESH_EVERY_MS).unref());
  }
  return { current, refresh, close: () => timers.forEach(clearTimeout) };
}
