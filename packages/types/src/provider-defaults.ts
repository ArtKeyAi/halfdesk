import { z } from 'zod';
import bundled from './provider-defaults.json';
import { ModelSlot, ProviderId } from './providers';

/**
 * The default model for each slot of each model provider, which the Use dialog selects before the person changes
 * anything. The app ships `provider-defaults.json` and refreshes it from `GET <server>/v1/provider-defaults`, which the
 * owner edits on the admin page; whichever copy has the later `updated` wins, so a better default reaches every app
 * without a release. A person's own choice in the dialog always wins over it.
 */

/** A model as the provider names it, without the provider: `z-ai/glm-5` on OpenRouter, `qwen3:8b` on Ollama. */
export const ModelRef = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/, 'Use a model id as the provider lists it, such as z-ai/glm-5 or qwen3:8b.');
export type ModelRef = z.infer<typeof ModelRef>;

/**
 * Per slot, models best first: the first one the provider serves is the default. For a local server, the person has
 * downloaded some of them: a bare name (`qwen3`) matches any of its tags (`qwen3:8b`).
 */
export const SlotDefaults = z.partialRecord(
  ModelSlot,
  z
    .array(ModelRef)
    .min(1)
    .max(12)
    .refine((ids) => new Set(ids).size === ids.length, 'A model is listed twice in one slot.'),
);
export type SlotDefaults = z.infer<typeof SlotDefaults>;

export const ProviderDefaults = z.object({
  version: z.literal(1),
  /** When it last changed (ISO date and time): the app keeps whichever copy is later. */
  updated: z.iso.datetime({ offset: true }),
  providers: z.record(ProviderId, SlotDefaults),
});
export type ProviderDefaults = z.infer<typeof ProviderDefaults>;

/** The defaults shipped with this build. A test parses them with `ProviderDefaults`. */
export const BUNDLED_PROVIDER_DEFAULTS = bundled as ProviderDefaults;

/** The later of two copies (the bundled one and the server's), by `updated`. */
export function newerDefaults(a: ProviderDefaults, b: ProviderDefaults | null): ProviderDefaults {
  return b && Date.parse(b.updated) > Date.parse(a.updated) ? b : a;
}

/** The slots in the order the dialog and the admin page show them. */
export const SLOT_ORDER: readonly ModelSlot[] = ['chat', 'standard', 'strong', 'fast'];
