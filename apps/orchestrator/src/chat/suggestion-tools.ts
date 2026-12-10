import { SuiteId, ShortId, type FileDiff, type Suggestion } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { ONLY_YOU_SUGGESTION } from '../suggestions';
import { askFirst, EDIT_WAIT_MS, type ChatToolHooks } from './tools';

/**
 * The chat's tools for suggested dashboard updates (M6b), the parity of the bar on the dashboard: list, accept (behind
 * a confirm card), discard, and revise for "About the suggestion …" requests. A turn a dashboard's message started
 * can do none of the three decisions: they are refused before any card, since the card's click runs as the chat.
 */

const Chosen = z.object({ suiteId: SuiteId, suggestionId: ShortId.describe('The suggestion, from suggestions_list.') });
const ListParams = z.object({ suiteId: SuiteId });
const ReviseParams = Chosen.extend({ request: z.string().min(1).max(4000).describe("What the user wants changed in the draft, in their words.") });

/** A suggestion as the chat's agent gets it: what it is and where it stands, without its files' bytes. */
export function suggestionForChat(suggestion: Suggestion) {
  return {
    suggestionId: suggestion.id,
    title: suggestion.title,
    why: suggestion.why,
    saves: suggestion.saves,
    state: suggestion.state,
    revision: suggestion.revision,
    revising: suggestion.revising,
    files: suggestion.files.map((file) => `${file.path} (${file.change})`),
    signals: suggestion.signals.map((signal) => signal.summary),
    ...(suggestion.error ? { error: suggestion.error } : {}),
  };
}

async function suggestionOf(hooks: ChatToolHooks, suiteId: string, suggestionId: string): Promise<Suggestion> {
  const found = ((await hooks.call('suggestions.list', { suiteId })) as Suggestion[]).find((item) => item.id === suggestionId);
  if (!found) throw new Error(`There is no suggestion ${suggestionId} in this suite. Call suggestions_list.`);
  return found;
}

/** Waits for an adjustment to end, up to `waitMs`, and answers with the suggestion. */
async function waitForRevision(hooks: ChatToolHooks, suiteId: string, suggestion: Suggestion, waitMs: number) {
  const deadline = Date.now() + waitMs;
  let current = suggestion;
  while (current.revising && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(0, deadline - Date.now()))));
    current = await suggestionOf(hooks, suiteId, suggestion.id);
  }
  const view = suggestionForChat(current);
  if (current.revising) return { ...view, message: 'Still adjusting. Call suggestions_list with this suiteId to follow it.' };
  if (current.error) return { ...view, message: current.error };
  return { ...view, message: `Revision ${current.revision} is ready: the dashboard shows it, and the user decides on the bar or the card.` };
}

export function suggestionTools(hooks: ChatToolHooks): BridgeTool[] {
  const fromDashboard = () => hooks.fromDashboard?.() ?? false;
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  return [
    {
      name: 'suggestions_list',
      description:
        "Lists a suite's suggested dashboard updates: those waiting for the user first (the dashboard runs their drafts, marked), then the latest decided. Each has a title, why it helps, what it saves, its files and the signals behind it.",
      inputSchema: inputSchema(ListParams),
      async run(args) {
        const { suiteId } = parse(ListParams, 'suggestions_list', args);
        return ((await hooks.call('suggestions.list', { suiteId })) as Suggestion[]).map(suggestionForChat);
      },
    },
    {
      name: 'suggestions_accept',
      description:
        "Keeps a waiting suggested update when the user asks: its draft becomes one change to the dashboard, with undo in History. It runs at once with Undo, or waits on a confirm card, as the user's ask level decides; they can also click Accept on the dashboard's bar.",
      inputSchema: inputSchema(Chosen),
      async run(args) {
        const { suiteId, suggestionId } = parse(Chosen, 'suggestions_accept', args);
        if (fromDashboard()) throw new Error(ONLY_YOU_SUGGESTION);
        const suggestion = await suggestionOf(hooks, suiteId, suggestionId);
        if (suggestion.state !== 'pending') throw new Error(`This suggestion is ${suggestion.state} already.`);
        const files = (await hooks.call('suggestions.diff', { suggestionId }).catch(() => [])) as FileDiff[];
        const lines = files.slice(0, 10).map((file) => `${file.path} (${file.change})`);
        if (files.length > lines.length) lines.push(`…and ${files.length - lines.length} more.`);
        const ask = {
          title: `Accept the suggestion "${suggestion.title}"`,
          detail: [suggestion.why, ...lines, 'Applied to the dashboard as one change you can undo.'].filter(Boolean).join('\n'),
        };
        return askFirst(hooks, 'suggestions.accept', { suggestionId }, ask, (result) => {
          const { changeId } = result as Suggestion;
          return changeId ? { method: 'suites.undoChange', params: { suiteId, changeId } } : null;
        });
      },
    },
    {
      name: 'suggestions_discard',
      description: "Discards a waiting suggested update when the user asks: the dashboard goes back to its own version, and these signals stay quiet.",
      inputSchema: inputSchema(Chosen),
      async run(args) {
        const { suggestionId } = parse(Chosen, 'suggestions_discard', args);
        if (fromDashboard()) throw new Error(ONLY_YOU_SUGGESTION);
        return suggestionForChat((await hooks.call('suggestions.discard', { suggestionId })) as Suggestion);
      },
    },
    {
      name: 'suggestions_revise',
      description:
        'Adjusts a waiting suggested update as the user asks ("About the suggestion …: make it a chart instead"). An agent changes the draft; the new revision replaces it on the dashboard and its card. Use it for any request about a suggestion, never dashboards_change. Answers when the revision is ready, or after about 100 s with "still adjusting".',
      inputSchema: inputSchema(ReviseParams),
      async run(args) {
        const { suiteId, suggestionId, request } = parse(ReviseParams, 'suggestions_revise', args);
        if (fromDashboard()) throw new Error(ONLY_YOU_SUGGESTION);
        const started = (await hooks.call('suggestions.revise', { suggestionId, request })) as Suggestion;
        return waitForRevision(hooks, suiteId, started, hooks.editWaitMs ?? EDIT_WAIT_MS);
      },
    },
  ];
}
