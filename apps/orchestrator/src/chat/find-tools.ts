import { orchestratorApi, type McpFind, type McpProposal } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { ONLY_YOU_FIND } from '../env/find';
import { askFirst, type ChatToolHooks } from './tools';

/**
 * The chat's tools for "Find it for me" (Connect round 2), the parity of Connect's button: start an agent search for a
 * suite's missing MCP server and wait for its proposal, add it behind a confirm card, or throw it away. A turn a
 * dashboard's message started does none of them.
 */

/** How long mcp_find waits for a proposal before answering "still searching" (the bridge's 120 s rule). */
export const FIND_WAIT_MS = 100_000;

const FindParams = orchestratorApi['mcp.find'].params;
const FindIdParams = z.object({ findId: z.string().min(1).describe('The findId mcp_find answered with.') });

/** A search as the chat's agent gets it: its last progress lines and the proposal. */
const findForChat = (find: McpFind) => ({
  findId: find.id,
  suiteId: find.suiteId,
  need: find.need,
  status: find.status,
  model: find.modelLabel,
  progress: find.progress.slice(-5),
  proposal: find.proposal,
  error: find.error,
});

/** What adding the server does, in words for the confirm card. */
export function proposalDetail(proposal: McpProposal): string {
  const { transport, source } = proposal;
  const lines = [
    transport.type === 'http' ? `Connects to ${transport.url}` : `Runs on this computer: ${[transport.command, ...transport.args].join(' ')}`,
    source.kind === 'registry' ? `From the MCP Registry: ${source.registryName}${proposal.official ? " (the vendor's own)" : ' (not the vendor\'s own)'}` : `From the web: ${source.url}`,
  ];
  if (proposal.signIn) lines.push('You sign in to it in your browser after it is added.');
  else if (proposal.slots.length > 0) {
    lines.push(`Keys to add afterwards: ${proposal.slots.map((slot) => (slot.howToGet ? `${slot.name} (get one at ${slot.howToGet})` : slot.name)).join(', ')}`);
  }
  return lines.join('\n');
}

export function findTools(hooks: ChatToolHooks, waitMs = FIND_WAIT_MS): BridgeTool[] {
  const yours = () => {
    if (hooks.fromDashboard?.()) throw new Error(ONLY_YOU_FIND);
  };
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  return [
    {
      name: 'mcp_find',
      description:
        "Finds an MCP server for a suite's missing MCP need (\"Find it for me\"): a quick model searches the MCP Registry and the vendor's pages and proposes one server, which code checks. Waits up to 100 s for the proposal; call it again with the same suiteId and need to keep waiting. Nothing is added until the user agrees (mcp_find_accept).",
      inputSchema: inputSchema(FindParams),
      async run(args) {
        const params = parse(FindParams, 'mcp_find', args);
        yours();
        let find = (await hooks.call('mcp.find', params)) as McpFind;
        const deadline = Date.now() + waitMs;
        while (find.status === 'searching' && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(0, deadline - Date.now()))));
          find = (await hooks.call('mcp.findGet', { findId: find.id })) as McpFind;
        }
        const view = findForChat(find);
        if (find.status === 'searching') return { ...view, message: 'Still searching. Call mcp_find again with the same suiteId and need to keep waiting.' };
        if (find.status === 'proposed') {
          return { ...view, message: 'Tell the user what it is, where it comes from and which keys it needs. To add it, call mcp_find_accept with this findId (it may wait on a confirm card); to drop it, mcp_find_discard.' };
        }
        return view;
      },
    },
    {
      name: 'mcp_find_accept',
      description:
        "Adds a found server (mcp_find's proposal) to the app and links it to the suite's need, when the user asks. It waits on a confirm card unless the user chose to be asked nothing (or always allows it). A server that offers sign-in is added for the browser sign-in; its keys are stored with keys_set.",
      inputSchema: inputSchema(FindIdParams),
      async run(args) {
        const { findId } = parse(FindIdParams, 'mcp_find_accept', args);
        yours();
        const find = (await hooks.call('mcp.findGet', { findId })) as McpFind;
        if (find.status !== 'proposed' || !find.proposal) throw new Error(find.status === 'accepted' ? 'That server was already added.' : 'That search has no proposal to add.');
        return askFirst(hooks, 'mcp.findAccept', { findId }, { title: `Add the MCP server ${find.proposal.name} for ${find.need}`, detail: proposalDetail(find.proposal) });
      },
    },
    {
      name: 'mcp_find_discard',
      description: 'Throws away a found server ("Not this one"), or stops a search that is still running.',
      inputSchema: inputSchema(FindIdParams),
      async run(args) {
        const { findId } = parse(FindIdParams, 'mcp_find_discard', args);
        yours();
        await hooks.call('mcp.findDiscard', { findId });
        return 'Discarded.';
      },
    },
  ];
}
