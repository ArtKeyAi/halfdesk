import { z } from 'zod';
import { ConnectNeed, SuiteId, RunId, ShortId } from './suites';
import type { Contract } from './rpc';

/**
 * What waits for you, across every suite (M6): for the tray menu, the top bar's count, OS notifications and the
 * suite list.
 * - `gate`: a gate waiting for approval;
 * - `request`: a step's permission or question card;
 * - `safety`: "Safety settings changed";
 * - `proposal`: a dashboard's or an agent's schedule, waiting for Turn on or Decline;
 * - `fireFailed`: a schedule that couldn't start its run;
 * - `review`: a chat edit waiting for Keep or Discard;
 * - `agentAsk`: another agent's request that waits for your click (deleting a record);
 * - `connect` (M11): a run waiting for you to connect what it needs (a key, an MCP sign-in): the app's popup shows the
 *   connect card, and the run goes on by itself once it's connected.
 */
export const AttentionKind = z.enum(['gate', 'request', 'safety', 'proposal', 'fireFailed', 'review', 'agentAsk', 'connect']);
export type AttentionKind = z.infer<typeof AttentionKind>;

export const AttentionItem = z.object({
  /** Stable while the item waits, so notifications fire once per item. */
  id: z.string(),
  kind: AttentionKind,
  suiteId: SuiteId,
  suiteName: z.string(),
  /** One line, for example "Publish a post · Run 12". */
  title: z.string(),
  runId: RunId.nullable(),
  scheduleId: ShortId.nullable(),
  /** True when it came from a scheduled run or a schedule. */
  scheduled: z.boolean(),
  since: z.number(),
  /** A `review`'s id, and whether it changes the dashboard (then it can be previewed). */
  review: z.object({ id: ShortId, dashboard: z.boolean() }).nullable().optional(),
  /** An `agentAsk`'s id and its approve button's word ("Delete"), decided in place. */
  ask: z.object({ id: ShortId, verb: z.string() }).nullable().optional(),
  /** A `connect`'s needs, when the run started waiting (the popup reads what's still missing live). */
  connect: z.array(ConnectNeed).nullable().optional(),
});
export type AttentionItem = z.infer<typeof AttentionItem>;

export const attentionApi = {
  /** Oldest first. */
  'attention.list': { params: z.object({}), result: z.array(AttentionItem) },
} satisfies Contract;
export type AttentionApi = typeof attentionApi;
