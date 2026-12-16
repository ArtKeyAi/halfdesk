import { fillTemplate, templateNames, type CatalogService, type DeclaredKey, type KeyCheckResult, type SuiteService } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import type { HandlerGroup } from '../handlers';
import { boundKey, readSetup } from '../suites/setup';
import { requirementsFor, type ConnectDeps } from '../suites/requirements';
import type { SuiteEntry } from '../suites/store';
import type { CatalogStore } from './catalog';
import { checkKey } from './check';
import { cliSignedIn, serviceStates, type ServiceState } from './state';
import { readOnboarding, updateOnboarding } from './store';

/**
 * M11: the services a suite connects to, for the connect card (`services.*`): the suite's `services:` merged with the
 * catalog, how each is connected now, MCP sign-in first, and the key as the fallback with its exact page, short
 * steps and an instant check. Key values come in only from the card's secure fields and go straight to the keychain.
 */

type ServicesMethod = 'services.list' | 'services.signIn' | 'services.saveKeys' | 'services.check' | 'services.later';

export interface ServicesDeps {
  context: ServiceContext;
  catalog: CatalogStore;
  entry(suiteId: string): SuiteEntry;
  connect: ConnectDeps;
}

/** Only the app's own card sends key values: never the chat, a dashboard or another agent. */
function fromTheCard(origin: CallOrigin | undefined): void {
  if (origin && origin.by !== 'host') throw new Error('Keys go in only through the connect card’s secure field in Halfdesk.');
}

export function createServices({ context, catalog, entry, connect }: ServicesDeps): HandlerGroup<ServicesMethod> {
  const changed = (suiteId: string) => context.emit({ name: 'services.changed', payload: { suiteId } });

  async function states(suiteId: string): Promise<{ states: ServiceState[]; features: Map<string, string[]>; keys: DeclaredKey[] }> {
    const checked = await requirementsFor(context, entry(suiteId), connect);
    if (!checked) throw new Error("The suite doesn't load, so its services can't be read.");
    const onboarding = checked.suite.declares.onboarding;
    const features = new Map<string, string[]>();
    for (const feature of onboarding?.features ?? []) {
      for (const name of feature.needs.flat()) features.set(name, [...(features.get(name) ?? []), feature.title]);
    }
    const current = catalog.current();
    return { states: serviceStates(onboarding, checked.items, current, await cliSignedIn(context, onboarding, current)), features, keys: checked.suite.declares.keys };
  }

  async function stateOf(suiteId: string, service: string): Promise<{ state: ServiceState; features: Map<string, string[]>; keys: DeclaredKey[] }> {
    const read = await states(suiteId);
    const state = read.states.find((item) => item.service.id === service);
    if (!state) throw new Error(`This suite has no service "${service}".`);
    return { state, features: read.features, keys: read.keys };
  }

  /** The stored values of the service's keys this suite is linked to, by field name (never sent back to the app). */
  async function storedValues(suiteId: string, state: ServiceState): Promise<Record<string, string>> {
    const setup = readSetup(context.dataDir, suiteId);
    const values: Record<string, string> = {};
    for (const name of state.service.keys) {
      const bound = boundKey(setup, name);
      const value = bound ? await context.keychain.get(bound).catch(() => null) : null;
      if (value) values[name] = value;
    }
    return values;
  }

  async function view(suiteId: string, state: ServiceState, features: Map<string, string[]>, declared: DeclaredKey[]): Promise<SuiteService> {
    const { service, entry: listed } = state;
    const onboarding = readOnboarding(context.dataDir, suiteId);
    const stored = await storedValues(suiteId, state);
    const mcp = service.mcp && listed?.mcp?.transport === 'http' ? listed.mcp : null;
    const server = mcp ? context.settings.get().mcpServers.find((item) => item.transport.type === 'http' && item.transport.url === mcp.url) : undefined;
    const fields = keyFields(service.keys, listed, declared);
    const template = service.link ?? listed?.key?.link ?? null;
    // A link built on a site address (`{{WORDPRESS_URL}}/wp-admin/…`) needs that address first; it's never secret.
    const plain = Object.fromEntries(fields.filter((field) => !field.secret && stored[field.env]).map((field) => [field.env, stored[field.env]!]));
    const linkNeeds = template ? templateNames(template).filter((name) => !plain[name]) : [];
    return {
      id: service.id,
      title: state.title,
      about: listed?.about ?? null,
      domain: listed?.domain ?? null,
      logo: listed?.logo ?? null,
      free: listed ? listed.free : null,
      note: listed?.note ?? null,
      via: state.via,
      signIn: mcp ? { serverId: server?.id ?? null, signedIn: state.via === 'mcp' } : null,
      key:
        fields.length > 0
          ? {
              fields: fields.map((field) => ({ ...field, stored: stored[field.env] !== undefined })),
              link: template && linkNeeds.length === 0 ? fillTemplate(template, plain) : null,
              linkNeeds,
              template,
              steps: service.steps.length > 0 ? service.steps : (listed?.key?.steps ?? []),
              checks: !!listed?.key?.check,
            }
          : null,
      cli: service.cli && listed?.cli ? await context.clis?.status(listed.cli.command) ?? null : null,
      account: state.via === 'key' ? (onboarding.accounts[service.id] ?? null) : null,
      usedBy: features.get(service.id) ?? [],
      later: onboarding.later.includes(service.id),
    };
  }

  async function check(suiteId: string, state: ServiceState, values: Record<string, string>): Promise<KeyCheckResult> {
    if (!state.entry) return { ok: null, account: null, error: null };
    const result = await checkKey(state.entry, values);
    if (result.ok && result.account) updateOnboarding(context.dataDir, suiteId, (current) => ({ ...current, accounts: { ...current.accounts, [state.service.id]: result.account! } }));
    return result;
  }

  return {
    'services.list': async ({ suiteId }) => {
      const read = await states(suiteId);
      return Promise.all(read.states.map((state) => view(suiteId, state, read.features, read.keys)));
    },

    'services.signIn': async ({ suiteId, service }) => {
      const { state } = await stateOf(suiteId, service);
      const mcp = state.service.mcp ? state.entry?.mcp : null;
      if (!mcp || mcp.transport !== 'http') throw new Error(`${state.title} has no sign-in here. Use its key instead.`);
      // One server per service, shared by every suite that uses it, so signing in once counts everywhere.
      const existing = context.settings.get().mcpServers.find((item) => item.transport.type === 'http' && item.transport.url === mcp.url);
      const server =
        existing ??
        (await context.call('mcp.add', { name: service, title: state.title, registryName: null, transport: { type: 'http', url: mcp.url, headers: {} }, auth: 'oauth' }));
      await context.call('suites.setSetup', { suiteId, mcp: { [service]: server.id } });
      changed(suiteId);
      return context.call('mcp.signIn', { id: server.id });
    },

    'services.saveKeys': async ({ suiteId, service, values }, origin?: CallOrigin) => {
      fromTheCard(origin);
      const { state, features, keys } = await stateOf(suiteId, service);
      const unknown = Object.keys(values).filter((name) => !state.service.keys.includes(name));
      if (unknown.length > 0) throw new Error(`${state.title} has no field ${unknown.join(', ')}.`);
      // Checked before it's kept: a refused key never replaces a working one, and a waiting run doesn't go on with it.
      const merged = { ...(await storedValues(suiteId, state)), ...values };
      const result = await check(suiteId, state, merged);
      if (result.ok === false) return { service: await view(suiteId, state, features, keys), check: result };
      for (const [name, value] of Object.entries(values)) await context.call('keys.set', { name, value, label: state.title });
      await context.call('suites.setSetup', { suiteId, keys: Object.fromEntries(Object.keys(values).map((name) => [name, name])) });
      if (readOnboarding(context.dataDir, suiteId).later.includes(service)) {
        updateOnboarding(context.dataDir, suiteId, (current) => ({ ...current, later: current.later.filter((id) => id !== service) }));
      }
      changed(suiteId);
      const after = await stateOf(suiteId, service);
      return { service: await view(suiteId, after.state, after.features, after.keys), check: result };
    },

    'services.check': async ({ suiteId, service }) => {
      const { state } = await stateOf(suiteId, service);
      return check(suiteId, state, await storedValues(suiteId, state));
    },

    'services.later': async ({ suiteId, service, later }) => {
      const { state, features, keys } = await stateOf(suiteId, service);
      updateOnboarding(context.dataDir, suiteId, (current) => ({
        ...current,
        later: later ? [...new Set([...current.later, service])] : current.later.filter((id) => id !== service),
      }));
      changed(suiteId);
      return view(suiteId, state, features, keys);
    },
  };
}

/** The key fields, in the suite's order: the catalog's title and secrecy where it lists the field, else the suite's own. */
function keyFields(names: string[], listed: CatalogService | null, declared: DeclaredKey[]) {
  return names.map((env) => {
    const field = listed?.key?.fields.find((candidate) => candidate.env === env);
    const own = declared.find((key) => key.name === env);
    return { env, title: field?.title ?? own?.title ?? env, secret: field?.secret ?? own?.secret !== false, placeholder: field?.placeholder ?? null };
  });
}
