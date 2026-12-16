import { BUNDLED_CATALOG, catalogService, type ServiceCatalog, type SetupFinding } from '@halfdesk/types';
import { isSetupPlan, type Manifest } from './manifest';
import { serviceKeyNames, serviceKeyOwners } from './onboarding';

/**
 * M11's setup rules, against a catalog (the bundled one by default): `halfdesk validate` reports them, and the
 * Marketplace's package check shows them on the admin page before publishing. Every key has a page to get it (its
 * catalog service, or the service's own link and steps), every service is needed by a feature, and the MCP sign-in is
 * offered first when the service has one. Text the setup shows stays a line. Deliberately not rules: how many steps
 * there are or how long they are, and a missing first win (it's optional).
 */

type LineOf = (path: Array<string | number>) => number | null;

const SEE_SERVICES = '"halfdesk docs services" lists the catalog.';

/** More than two sentences, or longer than a line people read at a glance. */
const PARAGRAPH_CHARS = 160;
const sentences = (text: string) => text.trim().split(/(?<=[.!?])\s+(?=["'“(]?[A-Z0-9])/).filter((part) => part.trim().length > 0).length;
export const isParagraph = (text: string) => sentences(text) > 2 || text.trim().length > PARAGRAPH_CHARS;

export function setupFindings(manifest: Manifest, lineOf: LineOf, catalog: ServiceCatalog = BUNDLED_CATALOG): SetupFinding[] {
  const findings: SetupFinding[] = [];
  const error = (path: Array<string | number>, message: string, fix: string) => findings.push({ severity: 'error', line: lineOf(path), message, fix });
  const warning = (path: Array<string | number>, message: string, fix: string) => findings.push({ severity: 'warning', line: lineOf(path), message, fix });

  const needed = new Set((manifest.features ?? []).flatMap((feature) => (feature.needs ?? []).flat()));
  for (const [id, service] of Object.entries(manifest.services ?? {})) {
    const at = ['services', id];
    const entry = catalogService(catalog, id);
    if (!needed.has(id)) {
      error(at, `No feature needs the service ${id}, so people would connect it for nothing.`, `Name ${id} in a feature's needs: under features:, or remove the service.`);
    }
    if (service.mcp === 'official' && !entry?.mcp) {
      error(
        [...at, 'mcp'],
        entry ? `The catalog's ${entry.title} has no official MCP server with sign-in.` : `${id} isn't in the service catalog, so it has no official MCP server.`,
        `Remove mcp: official and connect it with a key. ${SEE_SERVICES}`,
      );
    }
    if (service.cli === 'official' && !entry?.cli) {
      error(
        [...at, 'cli'],
        entry ? `The catalog's ${entry.title} has no official command-line tool.` : `${id} isn't in the service catalog, so it has no official command-line tool.`,
        `Remove cli: official, or use a catalog id whose service has one. ${SEE_SERVICES}`,
      );
    }
    if (!entry) {
      const missing = [service.title ? null : 'title:', service.key && !service.link ? 'link:' : null, service.key && !service.steps ? 'steps:' : null].filter((part) => part !== null);
      if (missing.length > 0) {
        error(
          at,
          `${id} isn't in the service catalog, so it needs its own ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`,
          `Give it ${missing.join(' ')} (link: is the exact page where people make the key; steps: are short lines from there to the key), or use a catalog id. ${SEE_SERVICES}`,
        );
      }
    } else {
      const envs = entry.key?.fields.map((field) => field.env) ?? [];
      for (const key of serviceKeyNames(service.key)) {
        if (envs.includes(key) || manifest.keys?.[key]) continue;
        error(
          [...at, 'key'],
          envs.length > 0 ? `${key} isn't one of ${entry.title}'s keys in the catalog (${envs.join(', ')}).` : `${entry.title} connects only by MCP sign-in in the catalog, so ${key} has no key page.`,
          envs.length > 0 ? `Use the catalog's names (${envs.join(', ')}), or declare ${key} under keys: with a title.` : `Remove key:, or declare ${key} under keys: with a title.`,
        );
      }
      if (entry.mcp && service.key && service.mcp !== 'official') {
        warning(at, `${entry.title} has an official MCP server with sign-in, but the suite only offers a key.`, 'Add mcp: official, so people connect in one click; the key stays the fallback.');
      }
    }
  }

  const owners = serviceKeyOwners(manifest);
  for (const [key, spec] of Object.entries(manifest.keys ?? {})) {
    if (spec.secret === false || owners.has(key)) continue;
    error(
      ['keys', key],
      `${key} belongs to no service, so it has no page to get it and no feature uses it.`,
      `List it under a service's key: (a catalog service, or one with its own link: and steps:) and name that service in a feature's needs:. ${SEE_SERVICES}`,
    );
  }

  const texts: Array<{ path: Array<string | number>; what: string; text: string | undefined }> = [
    { path: ['description'], what: "The suite's description", text: manifest.description },
    ...(manifest.features ?? []).map((feature, index) => ({ path: ['features', index, 'unlocks'], what: `The feature ${feature.id}'s unlocks`, text: feature.unlocks })),
    ...Object.entries(manifest.keys ?? {}).map(([key, spec]) => ({ path: ['keys', key, 'description'], what: `The key ${key}'s description`, text: spec.description })),
    ...Object.entries(manifest.mcp ?? {}).map(([name, need]) => ({ path: ['mcp', name, 'why'], what: `The MCP server ${name}'s why`, text: need.why })),
    ...(isSetupPlan(manifest.setup)
      ? (manifest.setup.questions ?? []).map((question, index) => ({ path: ['setup', 'questions', index, 'ask'], what: 'This question', text: question.ask }))
      : Object.entries(manifest.setup ?? {}).map(([id, field]) => ({ path: ['setup', id, 'description'], what: `The setup field ${id}'s description`, text: field.description }))),
  ];
  for (const { path, what, text } of texts) {
    if (!text || !isParagraph(text)) continue;
    warning(path, `${what} reads as a paragraph, but the setup shows one short line.`, 'Keep it to one line on what it does for the person; the connect card shows the steps, and "Explain" in the chat gives the detail.');
  }
  return findings;
}
