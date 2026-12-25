import { presetOf, type ProviderEndpoint } from '@halfdesk/agents';
import type { ProviderKind } from '@halfdesk/types';
import { readKey, type Keychain } from '../keychain';
import type { SavedProvider, Settings } from '../settings';

/** The saved model providers (`settings.modelProviders`), as the engine and the providers service read them. */

export const CUSTOM_PREFIX = 'custom-';

/** A provider id's kind: a preset's or local server's from the presets table, `custom-…` for the user's own. */
export function kindOf(id: string): ProviderKind | null {
  const preset = presetOf(id);
  if (preset) return preset.kind;
  return id.startsWith(CUSTOM_PREFIX) ? 'custom' : null;
}

export const savedProviders = (settings: Settings): SavedProvider[] => settings.modelProviders ?? [];

/**
 * M6f: the engine's provider links from before (`providers` with agent `opencode`) move into `modelProviders`, as
 * presets connected with the same stored key. Null when there's nothing to move. A link to a provider that is no preset
 * any more is dropped.
 */
export function migrateProviders(settings: Settings): Settings | null {
  const links = settings.providers.filter((link) => link.agentId === 'opencode');
  if (links.length === 0) return null;
  const saved = savedProviders(settings);
  const moved = links
    .filter((link) => kindOf(link.provider) === 'preset' && !saved.some((item) => item.id === link.provider))
    .map((link): SavedProvider => ({ id: link.provider, keyName: link.keyName }));
  return {
    ...settings,
    providers: settings.providers.filter((link) => link.agentId !== 'opencode'),
    modelProviders: [...saved, ...moved],
  };
}

/** A provider's name for the UI and run details ("GLM-5 on OpenRouter"): a preset's, else the user's own. */
export const providerName = (saved: SavedProvider[], id: string): string => presetOf(id)?.name ?? saved.find((item) => item.id === id)?.name ?? id;

/** The local servers and custom providers the engine writes into its config. */
export function endpointsOf(saved: SavedProvider[]): ProviderEndpoint[] {
  return saved.flatMap((item): ProviderEndpoint[] => {
    const kind = kindOf(item.id);
    if (kind !== 'local' && kind !== 'custom') return [];
    const preset = presetOf(item.id);
    const baseUrl = item.baseUrl ?? preset?.baseUrl;
    if (!baseUrl) return [];
    return [{ id: item.id, name: providerName(saved, item.id), kind, baseUrl, models: item.models ?? [] }];
  });
}

/**
 * Each saved provider's key value by provider id, read from the keychain when the engine starts. When the keychain can't
 * be read, a provider that needs no key still runs; with none, the engine says why.
 */
export async function engineKeys(saved: SavedProvider[], keychain: Keychain): Promise<Record<string, string>> {
  const keys: Record<string, string> = {};
  for (const item of saved) {
    if (!item.keyName) continue;
    const { value, problem } = await readKey(keychain, item.keyName);
    if (problem && saved.every((other) => other.keyName)) throw new Error(problem);
    if (value) keys[item.id] = value;
  }
  return keys;
}

/** A new custom provider's id from its name: `custom-<slug>`, numbered when taken. */
export function customId(name: string, taken: string[]): string {
  const slug =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'provider';
  let id = `${CUSTOM_PREFIX}${slug}`;
  for (let n = 2; taken.includes(id); n++) id = `${CUSTOM_PREFIX}${slug}-${n}`;
  return id;
}
