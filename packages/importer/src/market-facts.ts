import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadSuite, MANIFEST_FILE, parseManifest, setupFindings } from '@halfdesk/suite';
import type { GateSpec, MarketPermissions, SetupFinding } from '@halfdesk/types';

/**
 * M8: what a marketplace listing says about a suite, read from its unpacked package (never from the publisher's
 * words): its name, version and licence, and what it can do. The server calls it on every upload, so a listing can't
 * claim less than the package does.
 */

export interface PackageFacts {
  name: string;
  description: string | null;
  /** `suite.yaml`'s `version:`; null when it has none (the server then refuses the package). */
  version: string | null;
  license: string | null;
  /** True when the folder has its own `icon.png`. */
  hasIcon: boolean;
  permissions: MarketPermissions;
  /** M11: the setup rules' findings (`halfdesk validate`'s), against the bundled catalog. The admin page shows them. */
  setup: SetupFinding[];
}

export class PackageFactsError extends Error {}

const gateText = (gate: GateSpec, what: string) => ({ kind: gate.kind, what: gate.label ?? what });

export async function packageFacts(folder: string): Promise<PackageFacts> {
  const loaded = await loadSuite(folder);
  if (!loaded.ok) {
    const first = loaded.problems[0];
    throw new PackageFactsError(`The suite doesn't load: ${first ? `${first.file}: ${first.message}` : 'unknown problem'}.`);
  }
  const { suite } = loaded;
  const declares = suite.declares;
  const gates: MarketPermissions['gates'] = [];
  for (const action of declares.actions ?? []) if (action.gate) gates.push(gateText(action.gate, action.title));
  for (const policy of declares.agentPolicies ?? []) if (policy.gate) gates.push(gateText(policy.gate, `The ${policy.agent} subagent`));
  const parsed = parseManifest(await readFile(join(folder, MANIFEST_FILE), 'utf8').catch(() => ''));
  const setup = parsed.ok ? setupFindings(parsed.manifest, parsed.lineOf) : [];
  const mcp = new Set([...declares.mcpServers.map((server) => server.name), ...(declares.requirements.mcp ?? []).map((need) => need.name)]);
  return {
    name: suite.name,
    description: suite.description,
    version: suite.version ?? null,
    license: declares.license,
    hasIcon: existsSync(join(folder, 'icon.png')),
    permissions: {
      keys: declares.keys.map((key) => ({ name: key.name, purpose: key.description })),
      domains: declares.domains.map((domain) => domain.host),
      mcpServers: [...mcp],
      gates,
      actions: (declares.actions ?? []).map((action) => action.title),
      requirements: declares.requirements.tools,
      minTier: declares.minTier,
      ...(declares.browser ? { browser: declares.browser } : {}),
    },
    setup,
  };
}
