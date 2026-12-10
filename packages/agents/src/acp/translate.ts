import { z } from 'zod';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { AgentEvent, ToolKind } from '@halfdesk/types';
import type { ImageData } from '../images';
import { usageLimitError } from '../limits';
import { isInside, normalizePath, normalizeText } from './paths';

/** ACP messages to our events. Lenient: unknown update types are skipped, and a malformed message becomes an `error` event. */

const KINDS: Record<string, ToolKind> = {
  read: 'read',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  search: 'search',
  execute: 'execute',
  fetch: 'fetch',
};
export const toolKind = (kind: string | null | undefined): ToolKind => KINDS[kind ?? ''] ?? 'other';

const ToolCall = z.object({
  toolCallId: z.string(),
  name: z.string().nullish().catch(null),
  kind: z.string().nullish().catch(null),
  title: z.string().nullish().catch(null),
  status: z.string().nullish().catch(null),
  locations: z.array(z.object({ path: z.string() })).nullish().catch(null),
  rawInput: z.unknown().optional(),
  content: z.array(z.unknown()).nullish().catch(null),
});
type ToolCall = z.infer<typeof ToolCall>;

const Notification = z.object({ sessionId: z.string(), update: z.looseObject({ sessionUpdate: z.string() }) });
const Chunk = z.object({ content: z.looseObject({ type: z.string(), text: z.string().optional() }) });
const PermissionParams = z.object({
  sessionId: z.string(),
  toolCall: ToolCall,
  options: z.array(z.object({ optionId: z.string(), kind: z.string() })).min(1),
});
const Diff = z.object({ type: z.literal('diff'), newText: z.string().nullish(), oldText: z.string().nullish() });
const PromptUsage = z.object({ inputTokens: z.number().nullish(), outputTokens: z.number().nullish() });

/** A permission request the adapter holds until it, or the user, answers. */
export interface PermissionAsk {
  toolCallId: string;
  toolName: string;
  kind: ToolKind;
  title: string;
  detail: string | null;
  paths: string[];
  allowOptionId: string | null;
  rejectOptionId: string | null;
}

type ToolStatus = Extract<AgentEvent, { type: 'tool' }>['status'];
interface ToolState {
  name: string;
  kind: ToolKind;
  title: string;
  paths: string[];
  status: ToolStatus;
  /** Whether a `tool` event has gone out for this call yet. */
  announced: boolean;
}

const clip = (text: string, max = 200) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

/** The command, or a short description of the change. */
function detailOf(kind: ToolKind, call: ToolCall): string | null {
  const input = record(call.rawInput);
  if (kind === 'execute') return text(input['CommandLine']) ?? text(input['command']) ?? call.title ?? null;
  if (kind !== 'edit') return null;
  const target = text(input['Target']);
  const replacement = text(input['Replacement']);
  if (target !== undefined && replacement !== undefined) return `Replace "${clip(target, 80)}" with "${clip(replacement, 80)}"`;
  const diff = (call.content ?? []).map((item) => Diff.safeParse(item)).find((parsed) => parsed.success)?.data;
  const written = text(input['Content']) ?? diff?.newText ?? undefined;
  return written === undefined ? null : `Write: ${clip(written)}`;
}

export function createTranslator(agentName: string, cwd: string, platform: NodeJS.Platform = process.platform) {
  const tools = new Map<string, ToolState>();
  const declined = new Set<string>();
  const unreadable = (what: string): AgentEvent => ({ type: 'error', message: `${agentName} sent ${what} the app couldn't read.` });

  /** Merges a tool call into what is known about it so far. `announce` marks it as reported. */
  function merge(call: ToolCall, announce: boolean): ToolState & { changed: boolean } {
    const before = tools.get(call.toolCallId);
    const kind = call.kind ? toolKind(call.kind) : (before?.kind ?? 'other');
    const paths = call.locations?.length ? call.locations.map((location) => normalizePath(location.path, cwd, platform)) : (before?.paths ?? []);
    const name = call.name ?? before?.name ?? kind;
    const outside = paths.filter((path) => !isInside(path, cwd, platform));
    const title =
      kind === 'edit' && outside.length > 0
        ? `Outside the folder: ${outside.join(', ')}`
        : (before?.title ?? normalizeText(call.title ?? name, platform));
    let status: ToolStatus = before?.status ?? 'running';
    if (call.status === 'completed') status = 'done';
    else if (call.status === 'failed') status = declined.has(call.toolCallId) ? 'declined' : 'failed';
    else if (call.status === 'pending' || call.status === 'in_progress') status = 'running';
    const changed = !before?.announced || before.status !== status || before.title !== title;
    const next = { name, kind, title, paths, status, announced: announce || (before?.announced ?? false) };
    tools.set(call.toolCallId, next);
    return { ...next, changed };
  }

  return {
    /** A `session/update` notification's params. */
    update(params: unknown): AgentEvent[] {
      const parsed = Notification.safeParse(params);
      if (!parsed.success) return [unreadable('an update')];
      const update = parsed.data.update;
      switch (update.sessionUpdate) {
        case 'agent_message_chunk':
        case 'agent_thought_chunk': {
          const chunk = Chunk.safeParse(update);
          if (!chunk.success) return [unreadable('a message chunk')];
          const delta = chunk.data.content.type === 'text' ? (chunk.data.content.text ?? '') : '';
          if (!delta) return [];
          return [{ type: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking', delta }];
        }
        case 'tool_call':
        case 'tool_call_update': {
          const call = ToolCall.safeParse(update);
          if (!call.success) return [unreadable('a tool update')];
          const state = merge(call.data, true);
          if (!state.changed) return [];
          return [{ type: 'tool', id: call.data.toolCallId, name: state.name, kind: state.kind, title: state.title, status: state.status }];
        }
        default:
          return [];
      }
    },

    /** A `session/request_permission` request's params, or null if it can't be read. */
    permission(params: unknown): PermissionAsk | null {
      const parsed = PermissionParams.safeParse(params);
      if (!parsed.success) return null;
      const { toolCall, options } = parsed.data;
      const state = merge({ ...toolCall, status: null }, false);
      return {
        toolCallId: toolCall.toolCallId,
        toolName: state.name,
        kind: state.kind,
        title: state.title,
        detail: detailOf(state.kind, toolCall),
        paths: state.paths,
        allowOptionId: options.find((option) => option.kind === 'allow_once')?.optionId ?? null,
        rejectOptionId: options.find((option) => option.kind === 'reject_once')?.optionId ?? null,
      };
    },

    /** Marks a tool call the user denied, so its failure reads as `declined`. */
    decline(toolCallId: string): void {
      declined.add(toolCallId);
    },
  };
}

export type Translator = ReturnType<typeof createTranslator>;

/** The events that close a `session/prompt` turn, from its reply. */
/** Antigravity's quota errors (M6 spike §3: the message, or gRPC's status). Its shape over ACP wasn't observed. */
const QUOTA = /exhausted your quota|out of quota|RESOURCE_EXHAUSTED/i;

/** The error of a failed `session/prompt`: a used-up quota is marked as the usage limit, with no reset (agy gives none). */
export function promptFailure(message: string): string {
  return QUOTA.test(message) ? usageLimitError(message, null) : message;
}

export function turnEndEvents(response: unknown): AgentEvent[] {
  const reply = record(response);
  const events: AgentEvent[] = [];
  const usage = PromptUsage.safeParse(reply['usage']);
  if (usage.success) {
    events.push({ type: 'usage', inputTokens: usage.data.inputTokens ?? null, outputTokens: usage.data.outputTokens ?? null, costUsd: null });
  }
  const failed = (error: string): AgentEvent => ({ type: 'turnEnd', status: 'failed', error });
  switch (reply['stopReason']) {
    case 'cancelled':
      events.push({ type: 'turnEnd', status: 'interrupted', error: null });
      break;
    case 'max_tokens':
      events.push(failed('The reply hit the model\'s output limit.'));
      break;
    case 'max_turn_requests':
      events.push(failed('The turn hit its step limit.'));
      break;
    case 'refusal':
      events.push(failed('The model refused to continue.'));
      break;
    default:
      events.push({ type: 'turnEnd', status: 'completed', error: null });
  }
  return events;
}

/** A `session/prompt`'s content: the text, then each image. An agent that takes no images gets their paths in the text. */
export function promptContent(text: string, images: readonly ImageData[], takesImages: boolean): ContentBlock[] {
  if (images.length && !takesImages) {
    return [{ type: 'text', text: `${text}\n\nAttached images:\n${images.map((image) => `- ${image.path}`).join('\n')}` }];
  }
  return [{ type: 'text', text }, ...images.map((image): ContentBlock => ({ type: 'image', data: image.data, mimeType: image.mime }))];
}
