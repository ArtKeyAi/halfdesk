import { z } from 'zod';
import { ModelInfo, Tier } from './agents';
import { KeyName } from './environment';
import type { Contract } from './rpc';

/**
 * M6f: model providers. The app runs them through its own private OpenCode (agent `opencode`, "the engine"), which
 * never shows by that name: the user sees providers. Three kinds:
 * - `local`: a model server on this computer (Ollama, LM Studio), OpenAI-compatible, no key; listed first;
 * - `preset`: a provider the engine knows (OpenCode Go, OpenRouter, OpenAI, Anthropic, Google Gemini…), connected with
 *   a stored key;
 * - `custom`: any OpenAI-compatible endpoint the user adds: a base URL, an optional key and its models.
 */
export const ProviderKind = z.enum(['local', 'preset', 'custom']);
export type ProviderKind = z.infer<typeof ProviderKind>;

/** A provider's id: a preset's or local server's own ("openrouter", "ollama"), or "custom-<slug>". */
export const ProviderId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export type ProviderId = z.infer<typeof ProviderId>;

/**
 * A model of a local or custom provider, as the user lists it. `strength` lets automatic picks use it (the user's
 * call: its price and strength are unknown otherwise); null: it runs only where the user picks it.
 */
export const EndpointModel = z.object({
  id: z.string().min(1).max(200),
  /** Its name in the UI; absent: the id. */
  name: z.string().min(1).max(100).optional(),
  strength: Tier.nullable(),
});
export type EndpointModel = z.infer<typeof EndpointModel>;

/**
 * What a provider's Use dialog sets a model for. Routing aims each piece of work at a strength (its kind's, raised to
 * the tier it asks for), and each strength has its slot: `strong` (writing, reviews, imports), `standard` (suite runs,
 * dashboards, Create), `fast` (summaries, extraction, learning rules). `chat` is the app chat's and the suites' chats,
 * which otherwise run at standard.
 */
export const ModelSlot = z.enum(['chat', 'strong', 'standard', 'fast']);
export type ModelSlot = z.infer<typeof ModelSlot>;

/** A model per slot, by the id `ProviderInfo.models` lists ("openrouter/z-ai/glm-5"). One model may fill several. */
export const SlotModels = z.partialRecord(ModelSlot, z.string().min(1).max(200));
export type SlotModels = z.infer<typeof SlotModels>;

export const ProviderInfo = z.object({
  id: ProviderId,
  name: z.string(),
  kind: ProviderKind,
  /** One plain line on what it is ("Models on this computer", "Many providers behind one key"). */
  description: z.string().nullable(),
  /** A local or custom provider's OpenAI-compatible base URL (".../v1"); null for a preset. */
  baseUrl: z.string().nullable(),
  /** False for a local server, and a custom one the user added without a key. */
  needsKey: z.boolean(),
  /** Where the user gets a key (https), for presets. */
  keyUrl: z.string().nullable(),
  /** The stored key it uses, when it has one. */
  keyName: KeyName.nullable(),
  connected: z.boolean(),
  /** What it serves now, as routing sees them (`ModelInfo.provider` is this id). Empty while not connected. */
  models: z.array(ModelInfo),
  /** A local or custom provider's own list, with the strengths the user gave. Empty for presets. */
  endpointModels: z.array(EndpointModel),
  /** Why it couldn't be reached or listed, in plain words; null when fine. */
  error: z.string().nullable(),
  /**
   * The model each slot runs while this provider is in use: the person's own choice from its Use dialog, else the
   * default. Empty while it lists no models.
   */
  slots: SlotModels,
  /**
   * Each slot's default: the first model of the admin's list (`ProviderDefaults`) that it serves, else routing's own
   * pick for that strength, else its first model.
   */
  defaults: SlotModels,
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

/** The engine every provider runs on: Halfdesk's private OpenCode, downloaded on the first connect. */
export const ProviderEngine = z.object({
  installed: z.boolean(),
  /** Why the last download or start failed; null when fine. Download progress comes as `agents.download` (`opencode`). */
  error: z.string().nullable(),
});
export type ProviderEngine = z.infer<typeof ProviderEngine>;

/** What takes over when the provider in use is removed: another connected provider, else another agent. */
export const ProviderInstead = z.object({ kind: z.enum(['provider', 'agent']), id: z.string(), name: z.string() });
export type ProviderInstead = z.infer<typeof ProviderInstead>;

export const ProvidersState = z.object({
  engine: ProviderEngine,
  /** Local servers first, then presets (connected ones first), then custom providers. */
  providers: z.array(ProviderInfo),
  /**
   * The provider whose models run by default (the last one Used), while the model providers are the default agent and
   * it's connected; null otherwise.
   */
  inUse: ProviderId.nullable(),
  /** What would run instead if the provider in use were removed now; null when nothing could (or none is in use). */
  instead: ProviderInstead.nullable(),
});
export type ProvidersState = z.infer<typeof ProvidersState>;

/** What removing the provider in use means for the person's work, before they confirm it. */
export function insteadText(instead: ProviderInstead | null): string {
  if (!instead) return "Halfdesk runs on it now, and nothing else is ready to take over: your chats and suites can't run until you connect a model provider or sign in to an agent.";
  const runs = instead.kind === 'provider' ? `Models from ${instead.name}` : `Your ${instead.name}`;
  return `Halfdesk runs on it now. ${runs} will run your chats and suites instead.`;
}

/** What `providers.save` writes: a local server's settings, or a custom provider (new when `id` is absent). */
export const EndpointProviderInput = z.object({
  id: ProviderId.optional(),
  name: z.string().trim().min(1).max(60),
  baseUrl: z.url({ protocol: /^https?$/ }),
  keyName: KeyName.nullable(),
  models: z.array(EndpointModel).max(200),
});
export type EndpointProviderInput = z.infer<typeof EndpointProviderInput>;

const provider = z.object({ providerId: ProviderId });

export const providersApi = {
  /** `refresh`: ask the server for newer defaults too (the Agents page, on open); a newer copy comes as `providers.changed`. */
  'providers.list': { params: z.object({ refresh: z.boolean().optional() }), result: ProvidersState },
  /**
   * Uses a connected provider: the model providers become the default agent, and each slot runs the model given (any of
   * the provider's, by its listed id or the provider's own; the same one in several slots if wanted). A slot left out
   * keeps the model it runs now; a slot given its default follows the default, so a newer default reaches it.
   */
  'providers.use': { params: z.object({ providerId: ProviderId, models: SlotModels }), result: ProvidersState },
  /** Connects a preset with a stored key, or disconnects it (null). Downloads the engine first when it's missing. */
  'providers.connect': { params: z.object({ providerId: ProviderId, keyName: KeyName.nullable() }), result: ProvidersState },
  /** Saves a local server (its URL and model strengths) or a custom provider, and connects it. */
  'providers.save': { params: z.object({ provider: EndpointProviderInput }), result: ProvidersState },
  /**
   * Disconnects a preset or local server, or deletes a custom provider. Its stored key stays in Keys. When it was the one
   * in use, `ProvidersState.instead` takes over, for the chats and suites set to it too.
   */
  'providers.remove': { params: provider, result: ProvidersState },
  /** Lists the models an OpenAI-compatible endpoint serves (`GET <baseUrl>/models`), for the provider form. */
  'providers.discover': {
    params: z.object({ baseUrl: z.url({ protocol: /^https?$/ }), keyName: KeyName.nullable() }),
    result: z.object({ models: z.array(z.object({ id: z.string(), name: z.string().nullable() })) }),
  },
} satisfies Contract;

export const ProvidersChanged = ProvidersState;
