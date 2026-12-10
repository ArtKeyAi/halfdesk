import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { PromptImage } from '../adapter';

/** OpenCode 2.3.2 server API shapes, lenient: only the fields the adapter reads. */

const Rule = z.object({ action: z.string(), resource: z.string(), effect: z.enum(['allow', 'deny', 'ask']) });
const ModelRef = z.object({ id: z.string(), providerID: z.string() });
const ErrorInfo = z.object({ type: z.string(), message: z.string(), status: z.number().optional() });
const Tokens = z.object({
  input: z.number().default(0),
  output: z.number().default(0),
  reasoning: z.number().default(0),
  cache: z.object({ read: z.number().default(0), write: z.number().default(0) }).optional(),
});

export const FormField = z.object({
  key: z.string(),
  type: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  hidden: z.boolean().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string(), description: z.string().optional() })).optional(),
});
export type FormField = z.infer<typeof FormField>;

const session = { sessionID: z.string() };

/** Data schemas for the events the adapter acts on. Every other event type is ignored. */
export const EVENT_DATA = {
  'session.created': z.object({ ...session, parentID: z.string().optional(), model: ModelRef.optional() }),
  'session.text.delta': z.object({ ...session, assistantMessageID: z.string(), ordinal: z.number().optional(), delta: z.string() }),
  'session.text.ended': z.object({ ...session, assistantMessageID: z.string(), ordinal: z.number().optional(), text: z.string() }),
  'session.reasoning.delta': z.object({ ...session, delta: z.string() }),
  'session.tool.input.started': z.object({ ...session, id: z.string(), name: z.string() }),
  'session.tool.called': z.object({ ...session, id: z.string(), input: z.record(z.string(), z.unknown()) }),
  'session.tool.success': z.object({ ...session, id: z.string() }),
  'session.tool.failed': z.object({ ...session, id: z.string(), error: ErrorInfo }),
  'session.step.started': z.object({ ...session, model: ModelRef.optional() }),
  'session.step.ended': z.object({ ...session, cost: z.number().default(0), tokens: Tokens.optional() }),
  'session.execution.started': z.object(session),
  'session.execution.succeeded': z.object(session),
  'session.execution.interrupted': z.object({ ...session, reason: z.string().optional() }),
  'session.execution.failed': z.object({ ...session, error: ErrorInfo }),
  'permission.asked': z.object({
    id: z.string(),
    ...session,
    action: z.string(),
    resources: z.array(z.string()),
    metadata: z.record(z.string(), z.unknown()).optional(),
    source: z.object({ id: z.string() }).optional(),
  }),
  'permission.replied': z.object({ ...session, requestID: z.string(), reply: z.string() }),
  'form.created': z.object({ form: z.object({ id: z.string(), sessionID: z.string(), title: z.string().optional(), fields: z.array(FormField) }) }),
  'form.replied': z.object({ id: z.string(), sessionID: z.string() }),
  'form.cancelled': z.object({ id: z.string(), sessionID: z.string() }),
} as const;

export type EventType = keyof typeof EVENT_DATA;
export type EventData<T extends EventType> = z.infer<(typeof EVENT_DATA)[T]>;

export const Envelope = z.object({ type: z.string(), data: z.unknown() });

export type ParsedEvent =
  | { [T in EventType]: { type: T; data: EventData<T> } }[EventType]
  | { type: 'ignored' }
  | { type: 'malformed'; eventType: string | null };

export function parseEvent(raw: unknown): ParsedEvent {
  const envelope = Envelope.safeParse(raw);
  if (!envelope.success) return { type: 'malformed', eventType: null };
  const type = envelope.data.type;
  if (!(type in EVENT_DATA)) return { type: 'ignored' };
  const data = EVENT_DATA[type as EventType].safeParse(envelope.data.data);
  if (!data.success) return { type: 'malformed', eventType: type };
  return { type, data: data.data } as ParsedEvent;
}

/** Splits a server-sent-events stream into the payloads of its `data:` lines, one per event. */
export function createSseParser() {
  let buffer = '';
  return (chunk: string): string[] => {
    buffer += chunk.replace(/\r\n?/g, '\n');
    const payloads: string[] = [];
    let index: number;
    while ((index = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) payloads.push(data);
    }
    return payloads;
  };
}

// API answers.
export const SessionInfo = z.object({ data: z.object({ id: z.string(), model: ModelRef.optional() }) });
export const AgentList = z.object({ data: z.array(z.object({ id: z.string(), permissions: z.array(Rule).default([]) })) });
export const ProviderList = z.object({ data: z.array(z.object({ id: z.string(), name: z.string().optional() })) });
/** One `GET /api/model` entry: only the fields the app reads (M6b spike §2). Prices are US dollars per million tokens. */
export const CatalogModel = z.object({
  id: z.string(),
  modelID: z.string().optional(),
  providerID: z.string(),
  name: z.string().optional(),
  family: z.string().nullish().catch(null),
  enabled: z.boolean().optional(),
  status: z.string().optional(),
  capabilities: z.object({ tools: z.boolean().optional() }).optional(),
  /** `cost[0]` is the base price; later entries are context tiers (`tier: { type: "context", size }`). */
  cost: z.array(z.object({ input: z.number(), output: z.number() })).optional(),
  limit: z.object({ context: z.number().nullish() }).nullish().catch(null),
  /** Reasoning settings (`low`, `high`, `max`…); none for a model without reasoning. */
  variants: z.array(z.object({ id: z.string() })).nullish().catch(null),
});
export type CatalogModel = z.infer<typeof CatalogModel>;
export const ModelList = z.object({ data: z.array(z.unknown()) });
export const DefaultModel = z.object({ data: z.object({ providerID: z.string(), id: z.string().optional(), modelID: z.string().optional() }).nullable() });
export const ErrorBody = z.object({ message: z.string() });

/** A `POST /api/session/:id/prompt` body: the text, and each image as a `file:` URI the engine reads itself. */
export function promptBody(text: string, images: readonly PromptImage[] = []) {
  return images.length ? { text, files: images.map((image) => ({ uri: pathToFileURL(image.path).href })) } : { text };
}
