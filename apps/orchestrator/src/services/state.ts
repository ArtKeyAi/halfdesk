import { catalogService, type CatalogService, type DeclaredService, type RequirementItem, type ServiceCatalog, type SuiteOnboarding } from '@halfdesk/types';

/**
 * M11: how each of a suite's services is connected, read from its requirements: its official MCP server (the need
 * named after the service) signed in and linked, or every one of its keys stored and linked. Pure, so the connect
 * card, a run's wait and the connection helper agree.
 */
export interface ServiceState {
  service: DeclaredService;
  entry: CatalogService | null;
  title: string;
  via: 'mcp' | 'key' | null;
}

const met = (items: RequirementItem[], id: string) => items.find((item) => item.id === id)?.state === 'met';

export function serviceStates(onboarding: SuiteOnboarding | undefined, items: RequirementItem[], catalog: ServiceCatalog): ServiceState[] {
  return (onboarding?.services ?? []).map((service) => {
    const entry = catalogService(catalog, service.id);
    const mcp = service.mcp && met(items, `mcp:${service.id}`);
    const key = service.keys.length > 0 && service.keys.every((name) => met(items, `key:${name}`));
    return { service, entry, title: service.title ?? entry?.title ?? service.id, via: mcp ? 'mcp' : key ? 'key' : null };
  });
}

/** The service a requirement belongs to (its MCP need, or one of its keys), by id. */
export function serviceOf(onboarding: SuiteOnboarding | undefined, requirementId: string): string | null {
  for (const service of onboarding?.services ?? []) {
    if (service.mcp && requirementId === `mcp:${service.id}`) return service.id;
    if (service.keys.some((name) => requirementId === `key:${name}`)) return service.id;
  }
  return null;
}
