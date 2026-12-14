import { isAbsolute, resolve } from 'node:path';
import type { AgentEvent, Question, RequestAnswer, ToolKind } from '@halfdesk/types';
import { usageLimitError } from '../limits';
import { parseEvent, type EventData, type FormField } from './protocol';

/** Turns OpenCode server events into AgentEvents for one root session and its subagent children. */

export interface PendingRequest {
  kind: 'permission' | 'question';
  /** The session that asked: the root, or a subagent child. Answers go there. */
  sessionId: string;
  toolCallId: string | null;
  fields: FormField[];
}

export interface TranslateStep {
  events: AgentEvent[];
  /** A subagent session that just appeared under this tree. */
  childSessionId?: string;
}

const TOOL_KINDS: Record<string, ToolKind> = {
  write: 'edit',
  edit: 'edit',
  patch: 'edit',
  read: 'read',
  glob: 'search',
  grep: 'search',
  list: 'search',
  shell: 'execute',
  webfetch: 'fetch',
  websearch: 'search',
  question: 'question',
};
const kindOf = (name: string): ToolKind => TOOL_KINDS[name] ?? 'other';

/**
 * M6: `session.execution.failed` error types that mean a plan or quota is used up (strings in OpenCode 2.3.2). The
 * budget variant's exact name wasn't found, so any `provider.…budget…` type counts.
 */
const USAGE_LIMITS = new Set(['provider.quota', 'provider.free-limit', 'provider.go-limit', 'provider.rate-limit']);
const isUsageLimit = (type: string) => USAGE_LIMITS.has(type) || /^provider\..*budget/.test(type);
/** OpenCode 2.3's Code Mode: MCP tools are called from code the model runs in this one tool. */
const CODE_MODE_TOOL = 'execute';

function guessToolName(input: Record<string, unknown>): string {
  if ('command' in input) return 'shell';
  if ('oldString' in input) return 'edit';
  if ('content' in input) return 'write';
  if ('url' in input) return 'webfetch';
  if ('query' in input) return 'websearch';
  if ('pattern' in input) return 'grep';
  if ('path' in input) return 'read';
  return 'tool';
}

function toolTitle(name: string, input: Record<string, unknown>): string {
  for (const key of ['command', 'path', 'filePath', 'pattern', 'url', 'query', 'description']) {
    const value = input[key];
    if (typeof value === 'string' && value) return value;
  }
  return name;
}

const PERMISSION_VERBS: Record<string, string> = {
  edit: 'Edit',
  shell: 'Run',
  read: 'Read',
  glob: 'Search for',
  grep: 'Search for',
  webfetch: 'Fetch',
  websearch: 'Search the web for',
  external_directory: 'Work outside the folder:',
};
const PATH_ACTIONS = new Set(['edit', 'read', 'external_directory']);

function editSummary(metadata: Record<string, unknown> | undefined): string | null {
  const files = metadata?.['files'];
  if (!Array.isArray(files)) return null;
  const lines = files.flatMap((file: unknown) => {
    if (!file || typeof file !== 'object') return [];
    const { file: name, status, additions, deletions } = file as Record<string, unknown>;
    return typeof name === 'string' ? [`${name} (${String(status ?? 'changed')}, +${Number(additions ?? 0)} -${Number(deletions ?? 0)})`] : [];
  });
  return lines.length ? lines.join('\n') : null;
}

function formQuestions(fields: FormField[]): Question[] {
  return fields
    .filter((field) => !field.hidden && field.type !== 'external')
    .map((field) => ({
      question: field.description ?? field.title ?? field.key,
      header: field.title ?? null,
      options: (field.options ?? []).map((option) => ({ label: option.label, description: option.description ?? null })),
      multiSelect: field.type === 'multiselect',
    }));
}

/** OpenCode's reply body for a permission answer. "Always" is never sent: the app keeps its own. */
export function permissionReply(answer: RequestAnswer): { decision: 'once' } | { decision: 'reject'; message?: string } {
  if (answer.type !== 'permission') throw new Error('That request needs a permission answer.');
  if (answer.decision === 'allow') return { decision: 'once' };
  return answer.message ? { decision: 'reject', message: answer.message } : { decision: 'reject' };
}

/** Maps question-text-to-label answers back onto the form's field keys and option values. */
export function formReply(fields: FormField[], answer: RequestAnswer): { answer: Record<string, string | number | boolean | string[]> } {
  if (answer.type !== 'question') throw new Error('That request needs a question answer.');
  const reply: Record<string, string | number | boolean | string[]> = {};
  for (const field of fields) {
    const given = answer.answers[field.description ?? ''] ?? answer.answers[field.title ?? ''] ?? answer.answers[field.key];
    if (given === undefined) continue;
    const value = (label: string) => field.options?.find((option) => option.label === label)?.value ?? label;
    if (field.type === 'multiselect') reply[field.key] = given.split(', ').filter(Boolean).map(value);
    else if (field.type === 'boolean') reply[field.key] = /^(true|yes)$/i.test(given);
    else if (field.type === 'number' || field.type === 'integer') reply[field.key] = Number(given);
    else reply[field.key] = value(given);
  }
  return { answer: reply };
}

/** `providerNames`: each provider's name by id, so an error names it in the user's words ("OpenRouter"). */
export function createTranslator({ cwd, providerNames = {} }: { cwd: string; providerNames?: Record<string, string> }) {
  let root: string | null = null;
  let provider: string | null = null;
  const tree = new Set<string>();
  const toolNames = new Map<string, string>();
  const toolTitles = new Map<string, string>();
  const pending = new Map<string, PendingRequest>();
  const declinedTools = new Set<string>();
  const streamed = new Set<string>();
  let usage = { input: 0, output: 0, cost: 0, steps: 0 };

  const subagent = (sessionId: string) => (sessionId === root ? undefined : sessionId);

  function cancelPending(events: AgentEvent[]): void {
    for (const requestId of pending.keys()) events.push({ type: 'requestCancelled', requestId });
    pending.clear();
  }

  function endTurn(events: AgentEvent[], status: 'completed' | 'interrupted' | 'failed', error: string | null): void {
    cancelPending(events);
    if (usage.steps > 0) events.push({ type: 'usage', inputTokens: usage.input, outputTokens: usage.output, costUsd: usage.cost });
    usage = { input: 0, output: 0, cost: 0, steps: 0 };
    events.push({ type: 'turnEnd', status, error });
  }

  function failed(data: EventData<'session.execution.failed'>, events: AgentEvent[]): void {
    const { type, message, status } = data.error;
    if (type === 'provider.auth') {
      const who = provider ? (providerNames[provider] ?? provider) : 'The model provider';
      const text = `${who} rejected its sign-in or key${status ? ` (${status})` : ''}: ${message}`;
      events.push({ type: 'error', message: text });
      endTurn(events, 'failed', text);
    } else if (isUsageLimit(type)) {
      // OpenCode gives no reset time; a rate limit that reaches here is one it stopped retrying.
      endTurn(events, 'failed', usageLimitError(message, null));
    } else {
      endTurn(events, 'failed', message);
    }
  }

  function handle(event: Exclude<ReturnType<typeof parseEvent>, { type: 'ignored' | 'malformed' }>, step: TranslateStep): void {
    const { events } = step;
    switch (event.type) {
      case 'session.created': {
        const { sessionID, parentID } = event.data;
        if (parentID && tree.has(parentID) && !tree.has(sessionID)) {
          tree.add(sessionID);
          step.childSessionId = sessionID;
        }
        return;
      }
      case 'session.text.delta':
        if (event.data.sessionID !== root) return;
        streamed.add(`${event.data.assistantMessageID}:${event.data.ordinal ?? 0}`);
        events.push({ type: 'text', delta: event.data.delta });
        return;
      case 'session.text.ended':
        // Providers that don't stream send only the finished text.
        if (event.data.sessionID === root && !streamed.has(`${event.data.assistantMessageID}:${event.data.ordinal ?? 0}`)) {
          events.push({ type: 'text', delta: event.data.text });
        }
        return;
      case 'session.reasoning.delta':
        if (event.data.sessionID === root) events.push({ type: 'thinking', delta: event.data.delta });
        return;
      case 'session.tool.input.started':
        toolNames.set(event.data.id, event.data.name);
        return;
      case 'session.tool.called': {
        const name = toolNames.get(event.data.id) ?? guessToolName(event.data.input);
        const title = toolTitle(name, event.data.input);
        toolNames.set(event.data.id, name);
        toolTitles.set(event.data.id, title);
        events.push({ type: 'tool', id: event.data.id, name, kind: kindOf(name), title, status: 'running', subagent: subagent(event.data.sessionID) });
        return;
      }
      case 'session.tool.success':
      case 'session.tool.failed': {
        const name = toolNames.get(event.data.id) ?? 'tool';
        const declined = event.type === 'session.tool.failed' && (declinedTools.has(event.data.id) || event.data.error.type === 'permission.rejected');
        const status = event.type === 'session.tool.success' ? 'done' : declined ? 'declined' : 'failed';
        events.push({ type: 'tool', id: event.data.id, name, kind: kindOf(name), title: toolTitles.get(event.data.id) ?? name, status, subagent: subagent(event.data.sessionID) });
        return;
      }
      case 'permission.asked': {
        const { id, sessionID, action, resources, metadata, source } = event.data;
        const toolCallId = source?.id ?? null;
        pending.set(id, { kind: 'permission', sessionId: sessionID, toolCallId, fields: [] });
        const verb = PERMISSION_VERBS[action];
        const callName = toolCallId ? toolNames.get(toolCallId) : undefined;
        events.push({
          type: 'permission',
          requestId: id,
          // The call's own name is more exact than a built-in action (`write` asks as `edit`). But Code Mode's
          // `execute` runs MCP tools inside one call, and each asks with its own id as the action (`server_tool`).
          toolName: callName && callName !== CODE_MODE_TOOL ? callName : action,
          kind: action === 'external_directory' ? 'other' : kindOf(action),
          title: verb ? `${verb} ${resources.join(', ')}` : `${action}: ${resources.join(', ')}`,
          detail: action === 'shell' ? resources.join('\n') : action === 'edit' ? editSummary(metadata) : null,
          paths: PATH_ACTIONS.has(action) ? resources.map((item) => (isAbsolute(item) ? item : resolve(cwd, item))) : [],
          // Work outside the folder stays `other` (never an edit's paths), and says what the call there does.
          ...(action === 'external_directory' && callName && kindOf(callName) !== 'other' ? { callKind: kindOf(callName) } : {}),
          subagent: subagent(sessionID),
        });
        return;
      }
      case 'permission.replied': {
        if (event.data.reply === 'reject') {
          const toolCallId = pending.get(event.data.requestID)?.toolCallId;
          if (toolCallId) declinedTools.add(toolCallId);
        }
        // Answered somewhere other than our `answer` (for example by OpenCode itself).
        if (pending.delete(event.data.requestID)) events.push({ type: 'requestCancelled', requestId: event.data.requestID });
        return;
      }
      case 'form.created': {
        const { form } = event.data;
        pending.set(form.id, { kind: 'question', sessionId: form.sessionID, toolCallId: null, fields: form.fields });
        events.push({ type: 'question', requestId: form.id, questions: formQuestions(form.fields), subagent: subagent(form.sessionID) });
        return;
      }
      case 'form.replied':
      case 'form.cancelled':
        if (pending.delete(event.data.id)) events.push({ type: 'requestCancelled', requestId: event.data.id });
        return;
      case 'session.step.started':
        if (event.data.sessionID === root && event.data.model) provider = event.data.model.providerID;
        return;
      case 'session.step.ended': {
        const tokens = event.data.tokens;
        usage.steps += 1;
        usage.cost += event.data.cost;
        usage.input += (tokens?.input ?? 0) + (tokens?.cache?.read ?? 0) + (tokens?.cache?.write ?? 0);
        usage.output += (tokens?.output ?? 0) + (tokens?.reasoning ?? 0);
        return;
      }
      case 'session.execution.started':
        return;
      // Only the root session's executions end a turn; a subagent's are part of it.
      case 'session.execution.succeeded':
        if (event.data.sessionID === root) endTurn(events, 'completed', null);
        return;
      case 'session.execution.interrupted':
        if (event.data.sessionID === root) endTurn(events, 'interrupted', null);
        return;
      case 'session.execution.failed':
        if (event.data.sessionID === root) failed(event.data, events);
        return;
    }
  }

  function inTree(event: Exclude<ReturnType<typeof parseEvent>, { type: 'ignored' | 'malformed' }>): boolean {
    if (event.type === 'session.created') return event.data.parentID !== undefined && tree.has(event.data.parentID);
    const sessionId = event.type === 'form.created' ? event.data.form.sessionID : event.data.sessionID;
    return tree.has(sessionId);
  }

  return {
    /** The root session and the provider of its model; events before this are the caller's to hold. */
    setRoot(sessionId: string, providerId: string | null): void {
      root = sessionId;
      provider = providerId;
      tree.add(sessionId);
    },

    push(raw: unknown): TranslateStep {
      const step: TranslateStep = { events: [] };
      const event = parseEvent(raw);
      if (event.type === 'ignored') return step;
      if (event.type === 'malformed') {
        step.events.push({ type: 'error', message: `The model engine sent ${event.eventType ? `a "${event.eventType}" event` : 'an event'} the app couldn't read.` });
        return step;
      }
      if (inTree(event)) handle(event, step);
      return step;
    },

    pending: (requestId: string) => pending.get(requestId) ?? null,
    /**
     * Marks a request answered, before the reply is sent, so the server's own `permission.replied`
     * isn't read as a cancel. A rejected permission marks its tool call as declined.
     */
    settle(requestId: string, rejected = false): void {
      const request = pending.get(requestId);
      if (rejected && request?.toolCallId) declinedTools.add(request.toolCallId);
      pending.delete(requestId);
    },
    /** When the server is gone: cancels open requests and, if a turn was running, fails it. */
    abort(turnError: string | null): AgentEvent[] {
      const events: AgentEvent[] = [];
      if (turnError === null) cancelPending(events);
      else endTurn(events, 'failed', turnError);
      return events;
    },
  };
}

export type Translator = ReturnType<typeof createTranslator>;
