import type { Suite } from '@halfdesk/suite';
import type { AgentId, ModelTarget, PermissionMode, Role, Tier } from '@halfdesk/types';

export type WorkKind =
  | 'step'
  | 'subagent'
  | 'orchestrator'
  | 'coordinator'
  | 'task'
  | 'create'
  | 'dashboard'
  | 'parameters'
  | 'suggestion'
  | 'rule'
  | 'consolidate'
  | 'import'
  | 'chat'
  | 'test';

/** A piece of work to route. */
export interface Work {
  kind: WorkKind;
  /** The tier it asks for: the strength floor (fast 1, standard 2, strong 3). Null: none declared, no floor. */
  tier: Tier | null;
  /** Declared or inferred; `DEFAULT_ROLE` by kind otherwise. */
  role?: Role | null;
  /** The suite's `model:` hint. */
  modelHint?: string | null;
  suiteId?: string | null;
  /** The agent asked for: the request's, or the suite's agent setting. */
  wanted?: AgentId | null;
  /** Who asked for `wanted`; the request when unset. */
  wantedBy?: 'request' | 'suite';
  /** A model the user picked for this job: used as is. */
  model?: string | null;
  /** M6f: the thinking level picked with `model` (one of its levels); null or absent: Automatic. */
  effort?: string | null;
  /** The step or subagent, for its own pin. */
  target?: ModelTarget;
  /** M6b: what role inference reads when nothing declares a role (a task's title and instruction, a free workflow's). */
  about?: { name?: string | null; description?: string | null; instruction?: string | null };
  /** M6b: the suite, when the caller has it loaded (runs): the target's declared role and hint, and its hooks. */
  suite?: Suite;
  /** M6b: the session's permission mode. Claude Code's Auto runs only on the models that support it. */
  mode?: PermissionMode;
}

export const DEFAULT_ROLE: Record<WorkKind, Role> = {
  step: 'general',
  subagent: 'general',
  orchestrator: 'general',
  coordinator: 'general',
  task: 'general',
  create: 'code',
  dashboard: 'code',
  // Rewording the few lines that still state an old value: the fast tier it asks for (the trace ran it on Opus).
  parameters: 'extraction',
  suggestion: 'code',
  rule: 'extraction',
  consolidate: 'writing',
  import: 'writing',
  chat: 'general',
  test: 'general',
};

/** Work that may leave its agent near a limit. A chat stays on its agent, an import on the one you chose, a test on the one tested. */
export const MOVABLE: Record<WorkKind, boolean> = {
  step: true,
  subagent: true,
  orchestrator: true,
  coordinator: true,
  task: true,
  create: true,
  dashboard: true,
  parameters: true,
  suggestion: true,
  rule: true,
  consolidate: true,
  import: false,
  chat: false,
  test: false,
};

/** Kinds whose sessions run the suite's hooks (steps and the agents of a run). */
export const RUN_KINDS = new Set<WorkKind>(['step', 'subagent', 'orchestrator', 'coordinator', 'task']);
