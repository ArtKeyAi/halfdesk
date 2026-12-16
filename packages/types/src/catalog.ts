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

/**
 * One argument of a CLI command. Each is passed single-quoted to the shell (PowerShell on Windows, bash elsewhere), so
 * quotes, backticks, `$` and whitespace are refused: the catalog can't hide a second command in one.
 */
const CliArg = z.string().regex(/^[A-Za-z0-9@%+=:,./_()[\]{}*!?#~^-]{1,120}$/, 'Use one plain argument: no spaces, quotes, $ or backticks.');
function isPattern(value: string): boolean {
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}
/** A one-line install script, as a person would paste it in a terminal (`winget install …`, `brew install …`). */
const InstallScript = z.string().min(1).max(500).regex(/^[^\r\n]+$/, 'Use one line.');

/**
 * The service's official command-line tool, which a suite's agents run (`gh`, `gcloud`). Halfdesk installs it with its
 * official installer (with no window, as it installs agents) and starts its own sign-in, which opens the browser; it
 * then reads the tool's own status command. Halfdesk never sees the token and never reads the tool's files.
 */
export const CatalogCli = z.object({
  /** The program, as typed in a terminal. */
  command: z.string().regex(/^[a-z][a-z0-9._-]{0,39}$/, 'Use the program name, such as gh.'),
  /** Its name, such as "GitHub CLI". */
  title: z.string().min(1).max(60),
  /** The official install, one line per system (PowerShell on Windows, bash elsewhere). Null: there's none that runs without a window, so the card links `docs`. */
  install: z.object({ win32: InstallScript.nullable(), darwin: InstallScript.nullable(), linux: InstallScript.nullable() }),
  /** One line the card shows with Install, such as the systems it runs on. */
  note: z.string().max(160).optional(),
  /** Arguments that print its version: it's installed when this answers. */
  version: z.array(CliArg).max(5),
  /**
   * Its own sign-in, which opens the browser or prints a page and a code to finish there. `terminal`: it signs in only
   * in a terminal (it asks for a code typed back), so Sign in opens one; Halfdesk never relays what's typed there.
   */
  signIn: z.object({ args: z.array(CliArg).min(1).max(10), terminal: z.boolean().optional() }),
  /**
   * Its own check: signed in when it exits with 0 and prints something (`gcloud auth list` prints nothing when signed
   * out). `account`: a pattern whose first group is the account shown ("Signed in as octocat").
   */
  status: z.object({ args: z.array(CliArg).min(1).max(10), account: z.string().max(200).refine(isPattern, 'Use a valid regular expression.').optional() }),
  /** The tool's own docs on installing it and signing in. */
  docs: Https,
});
export type CatalogCli = z.infer<typeof CatalogCli>;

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
  /** Its official command-line tool, for a suite that takes it (`cli: official`). */
  cli: CatalogCli.optional(),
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
