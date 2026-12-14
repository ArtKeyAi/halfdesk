import type { AgentEvent, Question, ToolKind } from '@halfdesk/types';
import { type PermissionRequest, type PermissionState, type QuestionState } from '@halfdesk/ui';

/** A test session's transcript, built from the agent's events in order. */

export type LogItem =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'thinking'; key: string; text: string }
  | { kind: 'tool'; key: string; id: string; name: string; toolKind: ToolKind; title: string; status: 'running' | 'done' | 'failed' | 'declined' }
  | { kind: 'permission'; key: string; requestId: string; request: PermissionRequest; state: PermissionState; note?: string; error?: string | null }
  | { kind: 'question'; key: string; requestId: string; questions: Question[]; state: QuestionState; answers?: Record<string, string>; error?: string | null }
  | { kind: 'error'; key: string; message: string };

export interface SessionLog {
  items: LogItem[];
  model: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null } | null;
  end: { status: 'completed' | 'interrupted' | 'failed'; error: string | null } | null;
  /** The agent process ended. Nothing follows. */
  exited: boolean;
  next: number;
}

export const emptyLog: SessionLog = { items: [], model: null, usage: null, end: null, exited: false, next: 0 };

const resolved = new Set(['allowed', 'denied', 'cancelled', 'answered']);

function setRequest(log: SessionLog, requestId: string, change: (item: LogItem) => LogItem): SessionLog {
  return {
    ...log,
    items: log.items.map((item) =>
      (item.kind === 'permission' || item.kind === 'question') && item.requestId === requestId ? change(item) : item,
    ),
  };
}

export function applyEvent(log: SessionLog, event: AgentEvent): SessionLog {
  const key = String(log.next);
  const withNext = { ...log, next: log.next + 1 };
  const last = log.items.at(-1);

  switch (event.type) {
    case 'started':
      return { ...log, model: event.model ?? log.model };
    case 'text':
    case 'thinking':
      if (last?.kind === event.type) {
        return { ...log, items: [...log.items.slice(0, -1), { ...last, text: last.text + event.delta }] };
      }
      return { ...withNext, items: [...log.items, { kind: event.type, key, text: event.delta }] };
    case 'tool': {
      const existing = log.items.findIndex((item) => item.kind === 'tool' && item.id === event.id);
      const tool: LogItem = { kind: 'tool', key, id: event.id, name: event.name, toolKind: event.kind, title: event.title, status: event.status };
      if (existing >= 0) {
        const items = [...log.items];
        items[existing] = { ...tool, key: items[existing]!.key };
        return { ...log, items };
      }
      return { ...withNext, items: [...log.items, tool] };
    }
    case 'permission':
      return {
        ...withNext,
        items: [
          ...log.items,
          {
            kind: 'permission',
            key,
            requestId: event.requestId,
            request: { title: event.title, toolName: event.toolName, kind: event.kind, detail: event.detail, paths: event.paths, ...(event.callKind ? { callKind: event.callKind } : {}) },
            state: 'pending',
          },
        ],
      };
    case 'question':
      return {
        ...withNext,
        items: [...log.items, { kind: 'question', key, requestId: event.requestId, questions: event.questions, state: 'pending' }],
      };
    case 'requestCancelled':
      return setRequest(log, event.requestId, (item) =>
        resolved.has((item as { state: string }).state) ? item : ({ ...item, state: 'cancelled' } as LogItem),
      );
    case 'usage':
      return { ...log, usage: { inputTokens: event.inputTokens, outputTokens: event.outputTokens, costUsd: event.costUsd } };
    case 'limits':
      // Plan limits refresh the agent row through `agents.changed`; the transcript doesn't repeat them.
      return log;
    case 'turnEnd':
      return { ...log, end: { status: event.status, error: event.error } };
    case 'error':
      return { ...withNext, items: [...log.items, { kind: 'error', key, message: event.message }] };
    case 'exit':
      // Requests still open when the process ends can no longer be answered.
      return {
        ...log,
        exited: true,
        items: log.items.map((item) =>
          (item.kind === 'permission' || item.kind === 'question') && !resolved.has(item.state)
            ? ({ ...item, state: 'cancelled' } as LogItem)
            : item,
        ),
      };
  }
}

type RequestChange =
  | Partial<Pick<Extract<LogItem, { kind: 'permission' }>, 'state' | 'note' | 'error'>>
  | Partial<Pick<Extract<LogItem, { kind: 'question' }>, 'state' | 'answers' | 'error'>>;

/**
 * Marks a request while its answer is sent, once it lands, or back to pending with the error if it failed.
 * With `onlyFrom`, the change applies only if the request is still in that state (a cancel may have won the race).
 */
export function markRequest(log: SessionLog, requestId: string, change: RequestChange, onlyFrom?: string): SessionLog {
  return setRequest(log, requestId, (item) =>
    onlyFrom && (item as { state: string }).state !== onlyFrom ? item : ({ ...item, ...change } as LogItem),
  );
}

export function hasPendingRequest(log: SessionLog): boolean {
  return log.items.some((item) => (item.kind === 'permission' || item.kind === 'question') && item.state === 'pending');
}
