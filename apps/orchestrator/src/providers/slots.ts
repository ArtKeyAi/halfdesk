import { pickModel, type Strength } from '@halfdesk/agents';
import { ModelSlot, type AgentId, type ModelInfo, type ModelPick, type ProviderDefaults, type ProviderInstead, type SlotModels } from '@halfdesk/types';
import type { Settings } from '../settings';

/**
 * A provider's Use dialog: the model each slot runs. Defaults come from the admin's table (`ProviderDefaults`), then
 * routing's own pick for the slot's strength; the person's own choices win over both.
 */

/** The strength each slot aims at: a chat runs at standard. */
const SLOT_STRENGTH: Record<ModelSlot, Strength> = { chat: 2, strong: 3, standard: 2, fast: 1 };

/** A listed model's id as its provider names it: "openrouter/z-ai/glm-5" → "z-ai/glm-5". */
const ownId = (providerId: string, id: string) => (id.startsWith(`${providerId}/`) ? id.slice(providerId.length + 1) : id);

const lastPart = (id: string) => id.slice(id.lastIndexOf('/') + 1);

/**
 * True when a model in the admin's list names this listed model, case aside: the same id, a bare name for any of its
 * tags (`qwen3` → `qwen3:8b`), or the same model with or without its publisher (`qwen/qwen3-8b` and `qwen3-8b`, as
 * LM Studio versions list it).
 */
export function refMatches(ref: string, own: string): boolean {
  const [a, b] = [ref.toLowerCase(), own.toLowerCase()];
  if (a === b) return true;
  if (!a.includes(':') && b.startsWith(`${a}:`)) return true;
  return a.includes('/') !== b.includes('/') && lastPart(a) === lastPart(b);
}

/**
 * Each slot's default among one provider's models: the first model of the admin's list for that slot that it serves
 * (for a local server, the best one the person has downloaded), else routing's own pick for the slot's strength, else
 * its first model. Empty when it lists no models.
 */
export function slotDefaults(providerId: string, models: ModelInfo[], table: ProviderDefaults): SlotModels {
  const first = models[0];
  if (!first) return {};
  const listed = table.providers[providerId] ?? {};
  const defaults: SlotModels = {};
  for (const slot of ModelSlot.options) {
    let found: ModelInfo | undefined;
    for (const ref of listed[slot] ?? []) {
      found = models.find((model) => refMatches(ref, ownId(providerId, model.id)));
      if (found) break;
    }
    defaults[slot] = (found ?? pickModel(models, SLOT_STRENGTH[slot]) ?? first).id;
  }
  return defaults;
}

/** The slots that run: the person's own choices the provider still lists, over the defaults. */
export function effectiveSlots(defaults: SlotModels, own: SlotModels, models: ModelInfo[]): SlotModels {
  const listed = new Set(models.map((model) => model.id));
  const slots: SlotModels = { ...defaults };
  for (const slot of ModelSlot.options) {
    const id = own[slot];
    if (id && listed.has(id)) slots[slot] = id;
  }
  return slots;
}

/** What a Use keeps: only the slots set to another model than their default, so a newer default reaches the rest. */
export function ownChoices(chosen: SlotModels, defaults: SlotModels): SlotModels {
  const own: SlotModels = {};
  for (const slot of ModelSlot.options) {
    const id = chosen[slot];
    if (id && id !== defaults[slot]) own[slot] = id;
  }
  return own;
}

/**
 * A provider's own choices: its entry in `providerChoices`, else, in settings saved before choices were kept per
 * provider, `providerUse.models` when it was the one in use.
 */
export function ownOf(settings: Settings, providerId: string): SlotModels {
  const use = settings.providerUse;
  return settings.providerChoices?.[providerId] ?? (use?.providerId === providerId ? (use.models ?? {}) : {});
}

/**
 * Settings after a Use: this provider in use with its own choices, every other provider's choices kept (an old
 * `providerUse.models` moves into `providerChoices`).
 */
export function withUse(settings: Settings, providerId: string, own: SlotModels): Settings {
  const before = settings.providerUse;
  const kept = before?.models && !settings.providerChoices?.[before.providerId] ? { [before.providerId]: before.models } : {};
  return { ...settings, defaultAgent: 'opencode', providerUse: { providerId }, providerChoices: { ...kept, ...settings.providerChoices, [providerId]: own } };
}

/** Whether a pick is one of this provider's models. */
export const pickOf = (providerId: string, pick: ModelPick | undefined): boolean => pick?.agentId === 'opencode' && pick.model.startsWith(`${providerId}/`);

/** The picks left once a provider's models are gone: work set to one goes back to Automatic. */
export const picksWithout = <T extends Partial<Record<string, ModelPick>>>(picks: T, providerId: string): T =>
  Object.fromEntries(Object.entries(picks).filter(([, pick]) => !pickOf(providerId, pick))) as T;

/**
 * Settings after a provider is removed: its choices and the picks of its models go. `instead`: what runs in its place
 * when it was the one in use (null: nothing can); undefined when something else ran, which goes on.
 */
export function withoutProvider(settings: Settings, providerId: string, instead?: ProviderInstead | null): Settings {
  const { [providerId]: _gone, ...providerChoices } = settings.providerChoices ?? {};
  const { providerUse, ...rest } = settings;
  const kept: Settings = { ...rest, providerChoices, ...(rest.routing?.picks ? { routing: { ...rest.routing, picks: picksWithout(rest.routing.picks, providerId) } } : {}) };
  if (instead === undefined) return providerUse ? { ...kept, providerUse } : kept;
  if (instead?.kind === 'provider') return { ...kept, providerUse: { providerId: instead.id } };
  // No provider is left to run the engine, so it can't stay the default.
  return kept.defaultAgent === 'opencode' ? { ...kept, defaultAgent: (instead?.id as AgentId | undefined) ?? null } : kept;
}

/** The engine's model ids of one provider. */
export const providerModels = (engineModels: ModelInfo[], providerId: string) => engineModels.filter((model) => model.provider === providerId);

/**
 * The slots routing gives the engine: the Used provider's, while it lists models. Null when none was Used, or it
 * lists none now (disconnected, or not checked yet): routing picks among every provider's models then.
 */
export function engineSlots(settings: Settings, engineModels: ModelInfo[], table: ProviderDefaults): SlotModels | null {
  const use = settings.providerUse;
  if (!use) return null;
  const models = providerModels(engineModels, use.providerId);
  if (models.length === 0) return null;
  return effectiveSlots(slotDefaults(use.providerId, models, table), ownOf(settings, use.providerId), models);
}
