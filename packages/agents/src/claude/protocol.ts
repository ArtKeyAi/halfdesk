import { z } from 'zod';
import type { RequestAnswer } from '@halfdesk/types';
import type { ImageData } from '../images';

/**
 * Claude Code's stream-json protocol (`claude -p --input-format stream-json --output-format stream-json`).
 * Schemas are lenient: only the fields we read are declared, and unknown fields are dropped.
 */

const Json = z.record(z.string(), z.unknown());
const parent = z.string().nullish();

const ContentBlock = z.object({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: Json.optional(),
  tool_use_id: z.string().optional(),
  is_error: z.boolean().optional(),
});
export type ContentBlock = z.infer<typeof ContentBlock>;

const ModelUsage = z.object({
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  cacheReadInputTokens: z.number().optional(),
  cacheCreationInputTokens: z.number().optional(),
  costUSD: z.number().optional(),
});

/** M6: what the CLI says about a plan limit (`rate_limit_event`, and an assistant error's `apiErrorParams`). */
const RateLimitInfo = z.object({
  /** `allowed`, `allowed_warning` or `rejected` (the plan window is used up). */
  status: z.string().optional(),
  /** Epoch seconds. */
  resetsAt: z.number().optional(),
  rateLimitType: z.string().optional(),
  isUsingOverage: z.boolean().optional(),
});

const Assistant = z.object({
  type: z.literal('assistant'),
  parent_tool_use_id: parent,
  message: z.object({ id: z.string().optional(), model: z.string().optional(), content: z.array(ContentBlock) }),
  /** M6, from the binary (not seen on the wire): `rate_limit` on a 429, with `apiError: usage_limit_reached` for a plan window. */
  error: z.string().optional(),
  apiError: z.string().optional(),
  apiErrorParams: z.object({ rate_limit_info: RateLimitInfo.optional() }).optional(),
});

const User = z.object({
  type: z.literal('user'),
  parent_tool_use_id: parent,
  message: z.object({ content: z.union([z.string(), z.array(ContentBlock)]) }),
  tool_result_meta: z
    .array(
      z.object({
        id: z.string(),
        non_execution_kind: z.string().optional(),
        permission_decision: z.object({ decision: z.string().optional() }).optional(),
      }),
    )
    .optional(),
});

const System = z.object({
  type: z.literal('system'),
  subtype: z.string(),
  session_id: z.string().optional(),
  model: z.string().optional(),
  task_id: z.string().optional(),
  tool_use_id: z.string().optional(),
});

const StreamEvent = z.object({
  type: z.literal('stream_event'),
  parent_tool_use_id: parent,
  event: z.object({
    type: z.string(),
    message: z.object({ id: z.string().optional() }).optional(),
    delta: z.object({ type: z.string().optional(), text: z.string().optional(), thinking: z.string().optional() }).optional(),
  }),
});

const Result = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean().optional(),
  terminal_reason: z.string().optional(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
  session_id: z.string().optional(),
  model_usage_since_last_result: z.record(z.string(), ModelUsage).optional(),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
    })
    .optional(),
});

export const RateLimitWindow = z.object({ utilization: z.number().optional(), resetsAt: z.number().optional(), status: z.string().optional() });

const RateLimit = z.object({
  type: z.literal('rate_limit_event'),
  rate_limit_info: RateLimitInfo.extend({ unifiedWindows: z.record(z.string(), RateLimitWindow).optional() }),
});

const ControlRequest = z.object({
  type: z.literal('control_request'),
  request_id: z.string(),
  request: z.looseObject({ subtype: z.string() }),
});

const ControlResponse = z.object({
  type: z.literal('control_response'),
  response: z.object({
    subtype: z.string(),
    request_id: z.string(),
    response: Json.optional(),
    error: z.string().optional(),
  }),
});

const ControlCancel = z.object({ type: z.literal('control_cancel_request'), request_id: z.string() });

export const CanUseTool = z.object({
  subtype: z.literal('can_use_tool'),
  tool_name: z.string(),
  input: Json.optional(),
  description: z.string().optional(),
  agent_id: z.string().optional(),
  requires_user_interaction: z.boolean().optional(),
});
export type CanUseTool = z.infer<typeof CanUseTool>;

const SCHEMAS = {
  assistant: Assistant,
  user: User,
  system: System,
  stream_event: StreamEvent,
  result: Result,
  rate_limit_event: RateLimit,
  control_request: ControlRequest,
  control_response: ControlResponse,
  control_cancel_request: ControlCancel,
} as const;

type Schemas = typeof SCHEMAS;
export type CliMessage = { [K in keyof Schemas]: z.infer<Schemas[K]> }[keyof Schemas];

export type ParsedLine =
  | { kind: 'message'; message: CliMessage }
  | { kind: 'ignored'; type: string }
  | { kind: 'malformed'; reason: string };

/** Parses one stdout line. Types we don't use are ignored; a broken message is reported, never thrown. */
export function parseLine(line: string): ParsedLine {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { kind: 'malformed', reason: 'not JSON' };
  }
  const type = (raw as { type?: unknown } | null)?.type;
  if (typeof type !== 'string') return { kind: 'malformed', reason: 'no message type' };
  if (!(type in SCHEMAS)) return { kind: 'ignored', type };
  const parsed = SCHEMAS[type as keyof Schemas].safeParse(raw);
  return parsed.success
    ? { kind: 'message', message: parsed.data as CliMessage }
    : { kind: 'malformed', reason: `unexpected ${type} message` };
}

// ---- What we write to the CLI's stdin ----

/** A user message: plain text, or the text then each image as a base64 image block. */
export function userMessage(text: string, images: readonly ImageData[] = []) {
  const content = images.length
    ? [
        { type: 'text', text },
        ...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data } })),
      ]
    : text;
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' };
}

export function controlRequest(requestId: string, request: Record<string, unknown>) {
  return { type: 'control_request', request_id: requestId, request };
}

export function controlSuccess(requestId: string, response: Record<string, unknown>) {
  return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } };
}

export function controlError(requestId: string, error: string) {
  return { type: 'control_response', response: { subtype: 'error', request_id: requestId, error } };
}

/** A `can_use_tool` request we are waiting on the user to answer. */
export interface PendingRequest {
  kind: 'permission' | 'question';
  input: Record<string, unknown>;
}

const DEFAULT_DENY = 'The user declined this action.';

/** The `can_use_tool` reply for a user's answer. Throws when the answer doesn't fit the request. */
export function answerResponse(pending: PendingRequest, answer: RequestAnswer): Record<string, unknown> {
  if (answer.type !== pending.kind) throw new Error(`That request needs a ${pending.kind} answer.`);
  if (answer.type === 'question') return { behavior: 'allow', updatedInput: { ...pending.input, answers: answer.answers } };
  return answer.decision === 'allow'
    ? { behavior: 'allow', updatedInput: pending.input }
    : { behavior: 'deny', message: answer.message || DEFAULT_DENY };
}
