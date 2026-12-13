import type { ChatId, PermissionMode } from '@halfdesk/types';
import { createContext, useContext } from 'react';
import type { PermissionState } from '@halfdesk/ui';
import type { QuestionState } from '@halfdesk/ui';

/**
 * What the transcript doesn't record: answers on their way, answers given in this session, and why one failed.
 * Keyed by request id. The transcript wins when it says a request was withdrawn.
 */
export type Answer =
  | { type: 'permission'; state: PermissionState; note?: string; error?: string | null }
  | { type: 'question'; state: QuestionState; answers?: Record<string, string>; error?: string | null }
  | { type: 'confirm'; sending: 'confirm' | 'cancel' | null; error: string | null }
  /** M9: a plan card's Approve all or Cancel on its way. */
  | { type: 'plan'; sending: 'approve' | 'cancel' | null; error: string | null }
  /** M9: Undo on a "Done" line on its way. */
  | { type: 'undo'; sending: boolean; error: string | null }
  /** M9: an offered button's click on its way (its id). */
  | { type: 'button'; sending: string | null; error: string | null };

export interface ChatActions {
  chatId: ChatId;
  /** The chat's agent, for example "Claude Code". */
  agentName: string;
  /** Items newer than this arrived while the chat was open, so they animate in; saved history appears at once. */
  openedAt: number;
  answers: ReadonlyMap<string, Answer>;
  /** The transcript records answers (`answer` items), so nothing about an answer is guessed. */
  recordsAnswers: boolean;
  /** M9: `always` with allow: "Always allow this" (the tool, and a command's first words). */
  answerPermission: (requestId: string, decision: 'allow' | 'deny', note?: string, always?: boolean) => void;
  answerQuestion: (requestId: string, answers: Record<string, string>) => void;
  /** M9: `always` with ok: "Always allow this" (this kind of action). `mode`: the mode chooser's pick (a suite being added). */
  answerConfirm: (requestId: string, ok: boolean, always?: boolean, mode?: PermissionMode) => void;
  /** M9: a plan card's Approve all (ok) or Cancel. */
  answerPlan: (requestId: string, ok: boolean) => void;
  /** M9: Undo on a "Done" line. */
  undo: (requestId: string) => void;
  /** M9: a button the agent offered after an answer. */
  pressButton: (requestId: string, buttonId: string) => void;
}

export const ChatActionsContext = createContext<ChatActions | null>(null);

export function useChatActions(): ChatActions {
  const actions = useContext(ChatActionsContext);
  if (!actions) throw new Error('useChatActions needs a ChatThread.');
  return actions;
}
