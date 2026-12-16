import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RunRecord } from '@halfdesk/suite';
import { BUNDLED_CATALOG, SERVICES_TOKEN_ENV, SERVICES_URL_ENV, type ServiceConnection, type ServiceError, type ServiceWaiting } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import { callUpstreamTool } from '../mcp-proxy';
import { connectFirst } from '../runs/connect';
import type { Live, RunKit } from '../runs/kit';
import { requirementsFor, type ConnectDeps } from '../suites/requirements';
import { boundKey, readSetup } from '../suites/setup';
import type { SuiteEntry } from '../suites/store';
import { cliSignedIn, serviceStates, type ServiceState } from './state';
import { readOnboarding } from './store';

/**
 * M11: the scripts' connection helper (the contract in `packages/types/src/setup.ts`). A script asks Halfdesk for a
 * service over loopback HTTP and gets whichever way the person connected it: MCP (its tools, called through the proxy
 * with the run's gates) or the key. While the service isn't connected, a request in a run waits: the run waits as it
 * does for any connection (the popup, the notification), the script's timeout is paused, and the request answers once
 * it's connected, or after about a minute with 202 "still waiting" (the script sends it again, and it joins the same
 * wait). `?wait=0`, a quick action (it has no run) or a service set to Later answer 409 at once.
 */

export interface HelperGrant {
  suiteId: string;
  /** The action's title, for the wait's card. */
  before: string;
  /** Keys withheld from this script (reserved for another action), never handed out. */
  withheld: readonly string[];
  /** The run it's a step of; null for a quick action, which never waits. */
  run: { kit: RunKit; record: RunRecord; state: Live } | null;
}

export interface HelperAccess {
  /** What the script's environment gets. */
  env: Record<string, string>;
  /** The script's timeout clock, paused while a request waits. */
  setClock(clock: { pause(): void; resume(): void }): void;
  revoke(): void;
}

export interface ServicesHelper {
  grant(grant: HelperGrant): Promise<HelperAccess>;
  close(): Promise<void>;
}

const BODY_MAX = 1024 * 1024;
/** How long one request waits for the person before it answers 202 (no HTTP client gives up first). */
export const HELPER_WAIT_MS = 55_000;

class StillWaiting extends Error {}

class Refusal extends Error {
  constructor(readonly body: ServiceError) {
    super(body.message);
  }
}

export function createServicesHelper({
  context,
  entry,
  connect,
  waitMs = HELPER_WAIT_MS,
}: {
  context: ServiceContext;
  entry(suiteId: string): SuiteEntry;
  connect: ConnectDeps;
  waitMs?: number;
}): ServicesHelper {
  const grants = new Map<string, HelperGrant & { clock: { pause(): void; resume(): void } | null }>();
  let listening: Promise<string> | null = null;
  const server = createServer((request, response) => void answer(request, response));

  const start = () =>
    (listening ??= new Promise<string>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
    }));

  async function stateOf(grant: HelperGrant, service: string): Promise<ServiceState | null> {
    const checked = await requirementsFor(context, entry(grant.suiteId), connect);
    if (!checked) return null;
    const onboarding = checked.suite.declares.onboarding;
    const catalog = context.catalog?.() ?? BUNDLED_CATALOG;
    const signedIn = await cliSignedIn(context, onboarding, catalog);
    return serviceStates(onboarding, checked.items, catalog, signedIn).find((item) => item.service.id === service) ?? null;
  }

  /** The service, connected: at once, or after the run waited for the person to connect it. */
  async function connected(grant: HelperGrant, service: string, wait: boolean): Promise<ServiceState> {
    const state = await stateOf(grant, service);
    if (!state) throw new Refusal({ error: 'unknown_service', service, message: `This suite declares no service "${service}" (services: in suite.yaml).` });
    if (state.via) return state;
    const notConnected = (message: string) => new Refusal({ error: 'not_connected', service, message });
    const later = readOnboarding(context.dataDir, grant.suiteId).later.includes(service);
    if (!wait || !grant.run || later) throw notConnected(`${state.title} isn't connected${later ? ' (the person chose Later)' : ''}. Go on without it, or stop and say so.`);
    const { kit, record, state: live } = grant.run;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), waitMs)));
    // A second request joins the run's same wait (`connectFirst` shares it).
    const ready = await Promise.race([connectFirst(kit, record, live, { before: grant.before, also: [service] }), late]).finally(() => clearTimeout(timer));
    if (ready === 'late') throw new StillWaiting();
    if (ready === 'stopped') throw notConnected('The run was stopped.');
    if (ready !== 'ready') throw notConnected(ready.refusal);
    const after = await stateOf(grant, service);
    if (!after?.via) throw notConnected(`${state.title} isn't connected (the person chose Later). Go on without it, or stop and say so.`);
    return after;
  }

  async function keysOf(grant: HelperGrant, state: ServiceState): Promise<Record<string, string>> {
    const setup = readSetup(context.dataDir, grant.suiteId);
    const values: Record<string, string> = {};
    for (const name of state.service.keys) {
      const bound = grant.withheld.includes(name) ? null : boundKey(setup, name);
      const value = bound ? await context.keychain.get(bound).catch(() => null) : null;
      if (value) values[name] = value;
    }
    return values;
  }

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
    const grant = token ? grants.get(token) : undefined;
    if (!grant) return send(401, { error: 'This helper is only for the script Halfdesk started.' });
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const [service, tools, tool, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const wait = url.searchParams.get('wait') !== '0';
    // Waiting on the person (or a gate) isn't the script's time.
    grant.clock?.pause();
    try {
      if (!service || rest.length > 0) return send(404, { error: 'Use GET /<service> or POST /<service>/tools/<tool>.' });
      if (request.method === 'GET' && !tools) {
        const state = await connected(grant, service, wait);
        const reply: ServiceConnection =
          state.via === 'mcp'
            ? { service, via: 'mcp' }
            : state.via === 'cli' && state.entry?.cli
              ? { service, via: 'cli', command: state.entry.cli.command }
              : { service, via: 'key', keys: await keysOf(grant, state) };
        return send(200, reply);
      }
      if (request.method === 'POST' && tools === 'tools' && tool) {
        const args = await readBody(request);
        const state = await connected(grant, service, wait);
        if (state.via !== 'mcp') {
          const how = state.via === 'cli' ? `through its command-line tool (${state.entry?.cli?.command ?? service}): run it yourself` : `with a key: GET /${service} for its values`;
          throw new Refusal({ error: 'connected_by_key', service, message: `${state.title} is connected ${how}, not MCP.` });
        }
        try {
          return send(200, await callUpstreamTool(context, grant.suiteId, service, tool, args, grant.run?.record.id));
        } catch (error) {
          return send(200, { content: [{ type: 'text', text: (error as Error).message }], isError: true });
        }
      }
      return send(404, { error: 'Use GET /<service> or POST /<service>/tools/<tool>.' });
    } catch (error) {
      if (error instanceof StillWaiting) return send(202, { status: 'waiting', service: service ?? '' } satisfies ServiceWaiting);
      if (error instanceof Refusal) return send(409, error.body);
      return send(400, { error: (error as Error).message });
    } finally {
      grant.clock?.resume();
    }
  }

  return {
    async grant(grant) {
      const url = await start();
      const token = randomBytes(24).toString('base64url');
      const held = { ...grant, clock: null as { pause(): void; resume(): void } | null };
      grants.set(token, held);
      return {
        env: { [SERVICES_URL_ENV]: url, [SERVICES_TOKEN_ENV]: token },
        setClock: (clock) => (held.clock = clock),
        revoke: () => grants.delete(token),
      };
    },
    async close() {
      grants.clear();
      if (listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > BODY_MAX) throw new Error('The arguments are over 1 MB.');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const value = JSON.parse(text) as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error("The body must be the tool's arguments, as a JSON object.");
  return value as Record<string, unknown>;
}
