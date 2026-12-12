import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserExtensionListing, MARKET_HTTP } from '@halfdesk/types';
import { createMarketClient, endpoint } from '../market/client';
import { writeJsonAtomic } from '../runs/files';

/**
 * Whether Halfdesk's extension is live on the Chrome Web Store: a switch the owner turns on in the server's admin page
 * once Google approves it (`GET <server>/v1/browser-extension`). Until then the browser setup says the extension is
 * waiting for approval instead of opening a blank store page. Asked at start and when the setup is shown, never on a
 * timer; the last answer is kept in `<data>/browser/store.json`. A build without a server counts it as live, so
 * development and test builds keep the store flow. The request is the Marketplace's: no ids.
 */

export interface StoreSwitch {
  live(): boolean;
  /** Asks the server; true when its answer changed what `live()` says. Never throws; one question at a time. */
  refresh(): Promise<boolean>;
}

/** The decision: no server, live; else the server's last answer, kept across restarts; none yet, waiting. */
export function storeLive(serverUrl: string | null, kept: boolean | null): boolean {
  return serverUrl === null || kept === true;
}

const ASK_TIMEOUT_MS = 10_000;

export function openStoreSwitch({
  dataDir,
  serverUrl,
  ask = (url) => createMarketClient(url).json(endpoint(MARKET_HTTP.browserExtension), BrowserExtensionListing, undefined, { timeoutMs: ASK_TIMEOUT_MS }),
}: {
  dataDir: string;
  serverUrl: string | null;
  /** The server's answer (tests replace it). */
  ask?: (serverUrl: string) => Promise<BrowserExtensionListing>;
}): StoreSwitch {
  const file = join(dataDir, 'browser', 'store.json');
  let kept: boolean | null = null;
  try {
    kept = existsSync(file) ? BrowserExtensionListing.parse(JSON.parse(readFileSync(file, 'utf8'))).storeLive : null;
  } catch {
    kept = null;
  }
  let asking: Promise<boolean> | null = null;

  async function refresh(): Promise<boolean> {
    if (!serverUrl) return false;
    try {
      const { storeLive: answer } = await ask(serverUrl);
      if (answer === kept) return false;
      const before = storeLive(serverUrl, kept);
      kept = answer;
      writeJsonAtomic(file, { storeLive: answer });
      return storeLive(serverUrl, kept) !== before;
    } catch (error) {
      console.error(`[orchestrator] Browser: couldn't ask whether the extension is in the store (${(error as Error).message}).`);
      return false;
    }
  }

  return {
    live: () => storeLive(serverUrl, kept),
    refresh: () => (asking ??= refresh().finally(() => (asking = null))),
  };
}
