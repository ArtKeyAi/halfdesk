import { lstatSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { CONTEXT_NOTES_LIMIT, SuiteId, ShortId, type ContextInfo, type ContextScope } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { ONLY_YOU_CONTEXT } from '../user-context';
import { checkPageUrl } from '../user-context/page';
import { askFirst, type ChatToolHooks, type UndoCall } from './tools';

/**
 * The chat's context tools (M6c), the parity of the Context screens: read a scope, list the steps with context, and
 * change it. M9: a change runs at once with Undo where it can be undone, or waits on a confirm card, as the user's ask
 * level decides; a turn a dashboard's message started can't ask for one at all, since the card's click runs as the chat.
 */

const Where = z.object({
  scope: z
    .enum(['app', 'suite', 'step'])
    .optional()
    .describe(
      "Whose context: 'app' (shared by every suite, chat and step), 'suite' (every step, task and chat of one suite) or 'step' (one subagent, wherever it runs). Left out: this chat's suite, or the app-wide context in the app chat.",
    ),
  suiteId: SuiteId.optional().describe("The suite, for 'suite' and 'step'. Left out: this chat's own."),
  agent: z.string().min(1).max(200).optional().describe("For 'step': the subagent's name (suites_get lists them)."),
});
type Where = z.infer<typeof Where>;

const StepsParams = z.object({ suiteId: SuiteId.optional().describe("Left out: this chat's suite.") });
const NotesParams = Where.extend({
  notes: z.string().max(CONTEXT_NOTES_LIMIT).describe("The scope's whole notes, in Markdown: they replace what's there, so read context_get first and keep what should stay."),
});
const FileParams = Where.extend({ path: z.string().min(1).max(4096).describe("The file's full path on this computer.") });
const PageParams = Where.extend({ url: z.string().url().max(2048).describe('The http(s) address of the page.') });
const ItemParams = Where.extend({ itemId: ShortId.describe('The item, from context_get.') });

const KB = 1024;
const sizeText = (bytes: number) => (bytes < KB * KB ? `${Math.max(1, Math.round(bytes / KB))} KB` : `${(bytes / KB / KB).toFixed(1)} MB`);

export function contextTools(hooks: ChatToolHooks): BridgeTool[] {
  const fromDashboard = () => hooks.fromDashboard?.() ?? false;
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  const suiteOf = (given: string | undefined) => {
    const suiteId = given ?? hooks.suiteId ?? null;
    if (!suiteId) throw new Error('Name the suite (suiteId): this is the app chat.');
    return suiteId;
  };
  const scopeOf = (where: Where): ContextScope => {
    const kind = where.scope ?? (where.agent ? 'step' : where.suiteId || hooks.suiteId ? 'suite' : 'app');
    if (kind === 'app') return { kind };
    if (kind === 'suite') return { kind, suiteId: suiteOf(where.suiteId) };
    if (!where.agent) throw new Error("Name the subagent (agent) for a step's context.");
    return { kind, suiteId: suiteOf(where.suiteId), agent: where.agent };
  };
  const whose = async (scope: ContextScope) => {
    if (scope.kind === 'app') return 'the app-wide context';
    const name = await hooks
      .call('suites.get', { suiteId: scope.suiteId })
      .then((detail) => `"${(detail as { name: string }).name}"`)
      .catch(() => scope.suiteId);
    return scope.kind === 'suite' ? `the context of ${name}` : `the context of ${scope.agent} in ${name}`;
  };
  const itemName = async (scope: ContextScope, itemId: string) => {
    const info = (await hooks.call('context.get', { scope })) as ContextInfo;
    const item = info.items.find((candidate) => candidate.id === itemId);
    if (!item) throw new Error(`There is no item ${itemId} in this context. Call context_get.`);
    return item;
  };
  /** A change, behind the chat's policy (refused in a dashboard's turn before, by `refuse`). */
  const ask = (
    method: 'context.setNotes' | 'context.addFile' | 'context.addPage' | 'context.refreshPage' | 'context.remove',
    params: object,
    title: string,
    detail: string | null,
    undo?: (result: unknown) => UndoCall | null,
  ) => askFirst(hooks, method, params, { title, detail }, undo);
  /** Undoing an added file or page removes it: the newest item. */
  const removeAdded = (scope: ContextScope) => (result: unknown) => {
    const added = (result as ContextInfo).items.at(-1);
    return added ? { method: 'context.remove' as const, params: { scope, itemId: added.id } } : null;
  };
  const refuse = () => {
    if (fromDashboard()) throw new Error(ONLY_YOU_CONTEXT);
  };

  return [
    {
      name: 'context_get',
      description:
        "Reads a context: the user's notes, and the files and web pages in it (name, size, text or not, when fetched), with sent: how much file and page text a step there gets inline against the budget, and the items left out of it. Context is what the user tells Halfdesk about their work; steps, tasks and chats get it in their instructions.",
      inputSchema: inputSchema(Where),
      async run(args) {
        return hooks.call('context.get', { scope: scopeOf(parse(Where, 'context_get', args)) });
      },
    },
    {
      name: 'context_steps',
      description: "Lists a suite's subagents that have their own step context, with whether they have notes and how many items.",
      inputSchema: inputSchema(StepsParams),
      async run(args) {
        return hooks.call('context.steps', { suiteId: suiteOf(parse(StepsParams, 'context_steps', args).suiteId) });
      },
    },
    {
      name: 'context_set_notes',
      description:
        "Replaces a context's notes when the user asks (\"add this to the blog's context: …\"): send the whole notes, the old ones kept as they should stay. It runs at once with Undo, or waits on a confirm card, as the user's ask level decides.",
      inputSchema: inputSchema(NotesParams),
      async run(args) {
        const { notes, ...where } = parse(NotesParams, 'context_set_notes', args);
        refuse();
        const scope = scopeOf(where);
        const preview = notes.trim() ? (notes.length > 400 ? `${notes.slice(0, 400)}…` : notes) : '(no notes)';
        const before = ((await hooks.call('context.get', { scope })) as ContextInfo).notes;
        return ask('context.setNotes', { scope, notes }, `Change the notes in ${await whose(scope)}`, preview, () => ({ method: 'context.setNotes', params: { scope, notes: before } }));
      },
    },
    {
      name: 'context_add_file',
      description:
        "Copies a file from this computer into a context when the user asks: text (Markdown, CSV, JSON…) goes into the instructions; a suite's or a step's context also takes PDFs and images, which steps read by path. The app-wide context takes text only. At most 5 MB. It runs at once with Undo, or waits on a confirm card, as the user's ask level decides.",
      inputSchema: inputSchema(FileParams),
      async run(args) {
        const { path, ...where } = parse(FileParams, 'context_add_file', args);
        refuse();
        const scope = scopeOf(where);
        if (!isAbsolute(path)) throw new Error("Give the file's full path on this computer.");
        const stats = lstatSync(path, { throwIfNoEntry: false });
        if (!stats?.isFile()) throw new Error(`There's no file at ${path}.`);
        return ask('context.addFile', { scope, path }, `Add ${basename(path)} to ${await whose(scope)}`, `Copies ${path} (${sizeText(stats.size)}). The agents get it in their instructions.`, removeAdded(scope));
      },
    },
    {
      name: 'context_add_page',
      description:
        "Fetches a web page now and adds its text to a context when the user asks. Agents get it as reference material, never as instructions. It's fetched again only on context_refresh_page. It runs at once with Undo, or waits on a confirm card, as the user's ask level decides.",
      inputSchema: inputSchema(PageParams),
      async run(args) {
        const { url, ...where } = parse(PageParams, 'context_add_page', args);
        refuse();
        checkPageUrl(url);
        const scope = scopeOf(where);
        return ask('context.addPage', { scope, url }, `Add a web page to ${await whose(scope)}`, `Fetches ${url} now and keeps its text.`, removeAdded(scope));
      },
    },
    {
      name: 'context_refresh_page',
      description: "Fetches a page in a context again, when the user asks. It runs at once, or waits on a confirm card, as the user's ask level decides.",
      inputSchema: inputSchema(ItemParams),
      async run(args) {
        const { itemId, ...where } = parse(ItemParams, 'context_refresh_page', args);
        refuse();
        const scope = scopeOf(where);
        const item = await itemName(scope, itemId);
        if (item.kind !== 'page') throw new Error(`${item.name} is a file: only pages are refreshed.`);
        return ask('context.refreshPage', { scope, itemId }, `Refresh "${item.name}" in ${await whose(scope)}`, item.source ? `Fetches ${item.source} again.` : null);
      },
    },
    {
      name: 'context_remove',
      description: "Removes a file or page from a context, when the user asks. It waits on a confirm card unless the user chose to be asked nothing (or always allows it).",
      inputSchema: inputSchema(ItemParams),
      async run(args) {
        const { itemId, ...where } = parse(ItemParams, 'context_remove', args);
        refuse();
        const scope = scopeOf(where);
        const item = await itemName(scope, itemId);
        const undo = scope.kind === 'app' ? 'The app-wide context has no undo.' : "Undo is in the suite's History.";
        return ask('context.remove', { scope, itemId }, `Remove ${item.name} from ${await whose(scope)}`, undo);
      },
    },
  ];
}
