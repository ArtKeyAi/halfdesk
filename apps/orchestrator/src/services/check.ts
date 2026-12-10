import { scrub } from '@halfdesk/host';
import { fillTemplate, type CatalogService, type KeyCheckResult } from '@halfdesk/types';

/**
 * M11: a key's instant check ("✓ Connected as …"): the catalog's cheap request, sent with the key filled in. Only over
 * https, only to the service's own hosts or the site address the person typed into a non-secret field, never
 * following a redirect, and no key value ever appears in what it answers.
 */

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 256 * 1024;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** True for the service's domain and its subdomains, and for the hosts of the non-secret values given. */
function allowedHost(host: string, service: CatalogService, values: Record<string, string>): boolean {
  const own = host === service.domain || host.endsWith(`.${service.domain}`);
  const typed = (service.key?.fields ?? [])
    .filter((field) => !field.secret && values[field.env])
    .some((field) => {
      try {
        return new URL(values[field.env]!).hostname === host;
      } catch {
        return false;
      }
    });
  return own || typed;
}

/** Fills `{{NAME}}` in every string of a JSON body; null when a value is missing. */
function fillBody(body: unknown, values: Record<string, string>): unknown {
  if (typeof body === 'string') return fillTemplate(body, values);
  if (Array.isArray(body)) return body.map((item) => fillBody(item, values));
  if (body && typeof body === 'object') return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, fillBody(value, values)]));
  return body;
}

function pathIn(json: unknown, path: string): string | null {
  let at: unknown = json;
  for (const part of path.split('.')) {
    if (!at || typeof at !== 'object') return null;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'string' || typeof at === 'number' ? String(at).slice(0, 120) : null;
}

export async function checkKey(service: CatalogService, values: Record<string, string>, fetchFn: FetchLike = fetch): Promise<KeyCheckResult> {
  const check = service.key?.check;
  if (!check) return { ok: null, account: null, error: null };
  const secrets = (service.key?.fields ?? []).filter((field) => field.secret && values[field.env]).map((field) => ({ value: values[field.env]!, label: `[${field.env}]` }));
  const fail = (error: string): KeyCheckResult => ({ ok: false, account: null, error: scrub(error, secrets) });

  const url = fillTemplate(check.url, values);
  if (!url) return fail('Fill in every field first.');
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return fail("The address to check isn't a web address.");
  }
  if (target.protocol !== 'https:') return fail('Keys are checked only over https.');
  if (!allowedHost(target.hostname, service, values)) return fail(`Halfdesk checks ${service.title} keys only with ${service.domain}.`);

  const headers: Record<string, string> = { accept: 'application/json' };
  for (const [name, template] of Object.entries(check.headers)) {
    const value = fillTemplate(template, values);
    if (value === null) return fail('Fill in every field first.');
    headers[name] = value;
  }
  if (check.basic) {
    const user = fillTemplate(check.basic.user, values);
    const password = fillTemplate(check.basic.password, values);
    if (user === null || password === null) return fail('Fill in every field first.');
    headers['authorization'] = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  }
  let body: string | undefined;
  if (check.body !== undefined) {
    body = JSON.stringify(fillBody(check.body, values));
    headers['content-type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetchFn(target.href, { method: check.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    return fail(`Couldn't reach ${target.hostname} to check it (${(error as Error).name === 'TimeoutError' ? 'no answer in 15 s' : (error as Error).message}).`);
  }
  const works = (response.status >= 200 && response.status < 300) || (check.ok ?? []).includes(response.status);
  if (!works) {
    if (response.status === 401 || response.status === 403) return fail(`${service.title} refused the key (HTTP ${response.status}). Check you copied all of it, with no spaces.`);
    return fail(`${service.title} answered HTTP ${response.status} to the check.`);
  }
  let account: string | null = null;
  if (check.name) {
    const text = (await response.text().catch(() => '')).slice(0, MAX_BYTES);
    try {
      account = pathIn(JSON.parse(text), check.name);
    } catch {
      account = null;
    }
  }
  return { ok: true, account: account && scrub(account, secrets), error: null };
}
