import type { EventOf, MethodName, OrchestratorApi, OrchestratorEvents, Params, Result, ServiceCatalog } from '@halfdesk/types';
import type { Activity } from './activity';
import type { Registry } from './agents/registry';
import type { Bridge } from './bridge';
import type { BrowserService } from './browser';
import type { Clis } from './clis';
import type { ServicesHelper } from './services/helper';
import type { Emit } from './handlers';
import type { SeenKeychain } from './keychain';
import type { Routing } from './routing';
import type { SettingsStore } from './settings';

/**
 * Who made a call (M5b). Requests from the app's own UI carry none and count as `host`. The chat's tools and a
 * dashboard's SDK calls say so, because some actions depend on it: who started a run, who wrote a record, and that
 * neither code in a dashboard nor a chat turn a dashboard message started may decide an always-ask gate.
 */
export interface CallOrigin {
  /** `agent` (2026-12-10): another agent on this computer, through the MCP doorway ("Let other agents control Halfdesk"). */
  by: 'host' | 'chat' | 'dashboard' | 'schedule' | 'agent';
  /**
   * A chat turn started by a dashboard's `chat.send`. M6: also a run fired by a schedule that a dashboard or an agent
   * proposed, so it gets no reserved keys and can't be pre-approved.
   */
  fromDashboard?: boolean;
  /** M6: the schedule that fired this call (`by: 'schedule'`). */
  scheduleId?: string;
  /** `by: 'agent'`: the MCP client, as it introduced itself (for example "Claude Code"). */
  client?: string;
}

export const HOST_ORIGIN: CallOrigin = { by: 'host' };

/** What the M3 services (suites and runs, chats) get from the orchestrator. */
export interface ServiceContext {
  dataDir: string;
  /** Where suite folders live (`~/Halfdesk`, or `HALFDESK_SUITES_DIR`). */
  suitesDir: string;
  settings: SettingsStore;
  keychain: SeenKeychain;
  /** Sends an event to the app. Services inside the orchestrator see it too, through `on`. */
  emit: Emit;
  on(listener: (event: EventOf<OrchestratorEvents>) => void): () => void;
  registry: Registry;
  /** M6b: which agent and model run each piece of work. */
  routing: Routing;
  activity: Activity;
  /**
   * The bridge that gives chat and coordinator sessions the app's tools, started on first use.
   * Agents give up on a tool call after 3 to 5 minutes (Antigravity 180 s, Claude Code 300 s idle), so every tool
   * must answer within about 120 s; a longer wait answers "still waiting, call again" (see `m3/bridge.md`).
   */
  bridge(): Promise<Bridge>;
  /**
   * Calls any orchestrator method by name, with its params checked like a request from the app (the chat's tools and
   * dashboards use it). `origin` defaults to the host; handlers get it as their second argument.
   */
  call<M extends MethodName<OrchestratorApi>>(method: M, params: Params<OrchestratorApi, M>, origin?: CallOrigin): Promise<Result<OrchestratorApi, M>>;
  /** The `Authorization` header for a signed-in shared MCP server (refreshed when near expiry); null when there's none. */
  mcpAuthHeader?: (serverId: string) => Promise<string | null>;
  /** M11: the scripts' connection helper (`HALFDESK_SERVICES_URL`). Absent in tests that don't need it. */
  servicesHelper?: ServicesHelper;
  /** M11: the service catalog as it is now (the bundled copy, or the server's newer one). */
  catalog?: () => ServiceCatalog;
  /** The services' command-line tools (`cli: official`): installed and signed in, as last checked. Absent in tests that don't need it. */
  clis?: Pick<Clis, 'ensure' | 'signedIn' | 'status'>;
  /** M11: a signed-in server refused its token: refreshed once, else signed out (`McpAuth.rejected`). True when refreshed. */
  mcpRejected?: (serverId: string) => Promise<boolean>;
  /** M10: the person's own browser (Playwright MCP), for suites that declare `browser:`. Absent in tests that don't need it. */
  browser?: Pick<BrowserService, 'upstream' | 'state' | 'noteFailure'>;
}
