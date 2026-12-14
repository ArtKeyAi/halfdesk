import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLED_PROVIDER_DEFAULTS, MARKET_HTTP, newerDefaults, ProviderDefaults } from '@halfdesk/types';
import { createMarketClient, endpoint } from '../market/client';
import { writeJsonAtomic } from '../runs/files';

/**
 * The providers' default models, as the service catalog works: the app ships `provider-defaults.json` and asks the
 * server (`GET <server>/v1/provider-defaults`, which the owner edits on the admin page) at start, once a day and when
 * the Agents page opens, keeping whichever copy has the later `updated` in `<data>/provider-defaults.json`. Public
 * requests only: no ids.
 */

const REFRESH_EVERY_MS = 24 * 60 * 60_000;
const ASK_TIMEOUT_MS = 10_000;

export interface DefaultsFeed {
  current(): ProviderDefaults;
  /** Asks the server; true when its copy was newer and is used from now on. Never throws; one question at a time. */
  refresh(): Promise<boolean>;
  close(): void;
}

export function openDefaultsFeed({
  dataDir,
  serverUrl,
  firstRefreshMs = 15_000,
  onChange = () => {},
  ask = (url) => createMarketClient(url).json(endpoint(MARKET_HTTP.providerDefaults), ProviderDefaults, undefined, { timeoutMs: ASK_TIMEOUT_MS }),
}: {
  dataDir: string;
  serverUrl: string | null;
  /** Null: no timed refresh (tests). */
  firstRefreshMs?: number | null;
  /** A newer copy arrived through a timed refresh. */
  onChange?: () => void;
  /** The server's copy (tests replace it). */
  ask?: (serverUrl: string) => Promise<ProviderDefaults>;
}): DefaultsFeed {
  const file = join(dataDir, 'provider-defaults.json');
  let kept: ProviderDefaults | null = null;
  try {
    kept = existsSync(file) ? ProviderDefaults.parse(JSON.parse(readFileSync(file, 'utf8'))) : null;
  } catch (error) {
    console.error(`[orchestrator] Read damaged provider defaults as missing (${(error as Error).message}).`);
  }
  const current = () => newerDefaults(BUNDLED_PROVIDER_DEFAULTS, kept);
  let asking: Promise<boolean> | null = null;

  async function fetchNewer(): Promise<boolean> {
    if (!serverUrl) return false;
    try {
      const fetched = await ask(serverUrl);
      if (newerDefaults(current(), fetched) !== fetched) return false;
      kept = fetched;
      writeJsonAtomic(file, fetched);
      return true;
    } catch (error) {
      console.error(`[orchestrator] Couldn't refresh the providers' default models: ${(error as Error).message}`);
      return false;
    }
  }
  const refresh = () => (asking ??= fetchNewer().finally(() => (asking = null)));
  const timed = () => void refresh().then((changed) => changed && onChange());

  const timers: NodeJS.Timeout[] = [];
  if (serverUrl && firstRefreshMs !== null) timers.push(setTimeout(timed, firstRefreshMs).unref(), setInterval(timed, REFRESH_EVERY_MS).unref());
  return { current, refresh, close: () => timers.forEach(clearTimeout) };
}
