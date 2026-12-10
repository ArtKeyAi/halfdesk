import { z } from 'zod';
import { ServiceId } from './setup';
import bundled from './catalog.json';

/**
 * M11: the service catalog. A suite writes `services: { elevenlabs: { mcp: official, key: ELEVENLABS_API_KEY } }` and
 * inherits the entry: its official MCP server with OAuth, the exact key page, short steps, whether a free plan works,
 * and a cheap key check. The app ships `catalog.json` and refreshes it from `GET https://api.halfdesk.io/v1/services`,
 * taking whichever copy has the later `updated`, so a changed link is fixed without an app update.
 */

export const CATALOG_URL = 'https://api.halfdesk.io/v1/services';

/** `{{NAME}}` in a link or a check: the value of that key field. */
export const TEMPLATE_REFERENCE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

const Https = z.string().regex(/^https:\/\/\S+$/, 'Use an https address.');
/** An https address, or one that starts with a non-secret field's value, such as `{{WORDPRESS_URL}}/wp-admin/…`. */
const LinkTemplate = z.string().regex(/^(https:\/\/|\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\})\S*$/, 'Use an https address, or start with {{NAME}} of a site address field.');
const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Use letters, digits and _, not starting with a digit.');

export const CatalogKeyField = z.object({
  /** The environment variable scripts read. Suites use this name. */
  env: EnvName,
  title: z.string().min(1).max(60),
  /** False for a value that isn't secret, such as a site address: shown unmasked. */
  secret: z.boolean(),
  /** What a value looks like, such as `https://example.com` or `sk_…`. */
  placeholder: z.string().max(80).optional(),
});
export type CatalogKeyField = z.infer<typeof CatalogKeyField>;

/**
 * A cheap request that proves a key works without spending anything: a 2xx (or one of `ok`) means it works. `url`,
 * `headers` and `basic` may hold `{{NAME}}`. The app sends it only over https, to the service's own hosts (or the
 * address the person typed into a non-secret field), and never sends a key anywhere else.
 */
export const KeyCheck = z.object({
  method: z.enum(['GET', 'POST']),
  url: LinkTemplate,
  headers: z.record(z.string(), z.string()),
  /** HTTP Basic auth, as `user` and `password` templates. */
  basic: z.object({ user: z.string(), password: z.string() }).optional(),
  /** A JSON body for a POST. */
  body: z.unknown().optional(),
  /** Statuses that also mean the key works (a send-only key that can't list, say). Default: any 2xx. */
  ok: z.array(z.number().int()).optional(),
  /** A dotted path into the JSON answer for "Connected as …", such as `email` or `data.login`. */
  name: z.string().optional(),
});
export type KeyCheck = z.infer<typeof KeyCheck>;

export const CatalogKey = z.object({
  fields: z.array(CatalogKeyField).min(1),
  /** The exact page where the key is made, or a template on a site address field. Null only when it depends on the provider (a mail server). */
  link: LinkTemplate.nullable(),
  /** Short steps, one line each, from opening the link to copying the key. */
  steps: z.array(z.string().min(1).max(160)).min(1),
  check: KeyCheck.nullable(),
  /** The service's own docs on its keys. */
  docs: Https,
});
export type CatalogKey = z.infer<typeof CatalogKey>;

/** The service's official remote MCP server, signed in with OAuth in the browser. */
export const CatalogMcp = z.object({
  url: Https,
  transport: z.enum(['http', 'sse']),
  /** The service's own docs on its MCP server. */
  docs: Https,
  /** One line the connect card shows beside the sign-in, such as a plan it needs. */
  note: z.string().max(160).optional(),
});
export type CatalogMcp = z.infer<typeof CatalogMcp>;

export const CatalogService = z.object({
  id: ServiceId,
  title: z.string().min(1).max(60),
  /** One line on what it is, such as "Voices and speech from text". */
  about: z.string().min(1).max(120),
  /** The service's site, for its logo and "Open". Absent for a kind of service rather than one company (a mail server). */
  domain: z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Use a domain, such as elevenlabs.io.').optional(),
  /** An https logo, when the catalog has one; otherwise the app shows a monogram. */
  logo: Https.optional(),
  /** Whether a free plan or free key is enough. */
  free: z.boolean(),
  /** One line on the price or the free plan's limits. */
  note: z.string().max(160).optional(),
  /** Offered first, when present. */
  mcp: CatalogMcp.nullable(),
  /** The fallback (or the only way, without an MCP server). */
  key: CatalogKey.nullable(),
});
export type CatalogService = z.infer<typeof CatalogService>;

export const ServiceCatalog = z.object({
  version: z.literal(1),
  /** The day it last changed (`YYYY-MM-DD`): the app keeps whichever copy is later. */
  updated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  services: z.array(CatalogService),
});
export type ServiceCatalog = z.infer<typeof ServiceCatalog>;

/** The catalog shipped with this build. A test parses it with `ServiceCatalog`. */
export const BUNDLED_CATALOG = bundled as ServiceCatalog;

export function catalogService(catalog: ServiceCatalog, id: string): CatalogService | null {
  return catalog.services.find((service) => service.id === id) ?? null;
}

/** The later of two catalogs (the bundled one and the server's), by `updated`. */
export function newerCatalog(a: ServiceCatalog, b: ServiceCatalog | null): ServiceCatalog {
  return b && b.updated > a.updated ? b : a;
}

/** `{{NAME}}` filled from the values, with a trailing `/` of a value dropped before a path. Null when a value is missing. */
export function fillTemplate(template: string, values: Record<string, string | undefined>): string | null {
  let missing = false;
  const filled = template.replace(TEMPLATE_REFERENCE, (_match, name: string, offset: number) => {
    const value = values[name]?.trim();
    if (!value) {
      missing = true;
      return '';
    }
    return template[offset + _match.length] === '/' ? value.replace(/\/+$/, '') : value;
  });
  return missing ? null : filled;
}

/** The names a template refers to. */
export const templateNames = (template: string): string[] => [...template.matchAll(TEMPLATE_REFERENCE)].map((match) => match[1]!);
