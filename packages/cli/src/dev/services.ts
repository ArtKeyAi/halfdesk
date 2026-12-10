import { randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Suite } from '@halfdesk/suite';
import { SERVICES_TOKEN_ENV, SERVICES_URL_ENV, type ServiceConnection, type ServiceError } from '@halfdesk/types';
import type { DevKeys } from './keys';

/**
 * The connection helper as `dev` and `run` serve it, for one action's run: the app's contract
 * (`HALFDESK_SERVICES_URL`), connected by key only. A service is connected when every one of its keys has a real value
 * in `.halfdesk-dev/keys.env`; a placeholder never reaches a script as a connection. MCP sign-in runs in the app. Nothing
 * waits here: a service that isn't connected answers 409 at once, as `?wait=0` does in the app.
 */

export interface DevServices {
  env: Record<string, string>;
  close: () => Promise<void>;
}

export async function devServices(suite: Suite, keys: DevKeys, withheld: ReadonlySet<string>): Promise<DevServices | null> {
  const services = suite.declares.onboarding?.services ?? [];
  if (services.length === 0) return null;
  const token = randomBytes(16).toString('hex');
  const server = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) return send(response, 401, { error: 'unknown_service', service: '', message: 'Send the run\'s HALFDESK_SERVICES_TOKEN as a Bearer token.' });
    const [id = '', part] = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1).split('/').map(decodeURIComponent);
    const service = services.find((candidate) => candidate.id === id);
    if (!service) return send(response, 404, { error: 'unknown_service', service: id, message: `This suite declares no service "${id}" under services:.` });
    if (part === 'tools') {
      return send(response, 409, { error: 'not_connected', service: id, message: `${id}'s MCP tools run in the app: halfdesk dev connects services by key only ("halfdesk open" tries it in the app).` });
    }
    const missing = service.keys.filter((name) => withheld.has(name) || !keys.real.includes(name));
    if (service.keys.length === 0 || missing.length > 0) {
      const message =
        service.keys.length === 0
          ? `${id} connects only by MCP sign-in, which runs in the app ("halfdesk open").`
          : `${id} isn't connected in dev: ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no value in .halfdesk-dev/keys.env${missing.some((name) => withheld.has(name)) ? ', or another action reserves it' : ''}.`;
      return send(response, 409, { error: 'not_connected', service: id, message });
    }
    const connection: ServiceConnection = { service: id, via: 'key', keys: Object.fromEntries(service.keys.map((name) => [name, keys.values[name]!])) };
    send(response, 200, connection);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    env: { [SERVICES_URL_ENV]: `http://127.0.0.1:${port}`, [SERVICES_TOKEN_ENV]: token },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function send(response: ServerResponse, status: number, body: ServiceConnection | ServiceError): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
