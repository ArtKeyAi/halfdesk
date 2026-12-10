import { z } from 'zod';
import { KeyName } from './environment';
import type { Contract } from './rpc';
import { ServiceId } from './setup';
import { SuiteId } from './suites';

/**
 * M11: the services a suite connects to, as the connect card shows them: the suite's `services:` merged with the
 * catalog (`catalog.ts`), and how each is connected now. The card is the same everywhere: the setup chat, the
 * just-in-time popup, the checklist and Connect. MCP sign-in comes first; the key is the fallback.
 */

export const ServiceKeyField = z.object({
  /** The environment variable scripts read, which is also the key's name in the keychain. */
  env: z.string(),
  title: z.string(),
  /** False for a value that isn't secret, such as a site address: an ordinary field, shown as typed. */
  secret: z.boolean(),
  placeholder: z.string().nullable(),
  /** In the keychain and linked to the suite. */
  stored: z.boolean(),
});
export type ServiceKeyField = z.infer<typeof ServiceKeyField>;

export const SuiteService = z.object({
  id: ServiceId,
  title: z.string(),
  /** One line on what it is, from the catalog. */
  about: z.string().nullable(),
  /** The service's site, for its logo; null outside the catalog. */
  domain: z.string().nullable(),
  logo: z.string().nullable(),
  /** Whether a free plan is enough (null: unknown), and a line on the price. */
  free: z.boolean().nullable(),
  note: z.string().nullable(),
  /** How it's connected now; null while it isn't. */
  via: z.enum(['mcp', 'key']).nullable(),
  /** Its official MCP server, signed in with OAuth: offered first. Null when there's none (or the suite didn't take it). */
  signIn: z.object({ serverId: z.string().nullable(), signedIn: z.boolean() }).nullable(),
  /** The key fallback; null when signing in is the only way. */
  key: z
    .object({
      fields: z.array(ServiceKeyField).min(1),
      /** The exact page where the key is made, built for this person when it can be; null until `linkNeeds` are filled, or when there's none. */
      link: z.string().nullable(),
      /** Non-secret fields the link is built from (a site address), still empty. */
      linkNeeds: z.array(z.string()),
      /** The link as a template (`{{WORDPRESS_URL}}/wp-admin/…`), so the card builds it as the address is typed. */
      template: z.string().nullable(),
      steps: z.array(z.string()),
      /** True when a saved key is checked at once ("Connected as …"). */
      checks: z.boolean(),
    })
    .nullable(),
  /** "Connected as …", from the last check of its key; null when unknown. */
  account: z.string().nullable(),
  /** The features that need it, by title (what connecting it unlocks). */
  usedBy: z.array(z.string()),
  /** The person chose Later for it in setup. */
  later: z.boolean(),
});
export type SuiteService = z.infer<typeof SuiteService>;

/** A key's instant check. `ok` null: the service has no check, so it's taken as given. */
export const KeyCheckResult = z.object({ ok: z.boolean().nullable(), account: z.string().nullable(), error: z.string().nullable() });
export type KeyCheckResult = z.infer<typeof KeyCheckResult>;

const service = z.object({ suiteId: SuiteId, service: ServiceId });

export const servicesApi = {
  /** The suite's services, merged with the catalog, each with how it's connected now. */
  'services.list': { params: z.object({ suiteId: SuiteId }), result: z.array(SuiteService) },
  /**
   * Signs in to the service's official MCP server: adds it to Halfdesk (once, shared by every suite), links it, and
   * starts the browser sign-in (`mcp.openUrl`); the result comes as `mcp.changed`.
   */
  'services.signIn': { params: service, result: z.object({ url: z.string() }) },
  /**
   * The key fallback, from the connect card's secure fields only (never the chat or a dashboard): each value goes
   * straight to the keychain under its field's name, is linked to the suite, and is checked at once.
   */
  'services.saveKeys': {
    params: service.extend({ values: z.record(KeyName, z.string().min(1).max(4096)) }),
    result: z.object({ service: SuiteService, check: KeyCheckResult }),
  },
  /** Checks the stored key again ("Connected as …"). */
  'services.check': { params: service, result: KeyCheckResult },
  /** "Later" in setup or the popup: it's asked again when it's needed. False takes it back. */
  'services.later': { params: service.extend({ later: z.boolean() }), result: SuiteService },
} satisfies Contract;
export type ServicesApi = typeof servicesApi;
