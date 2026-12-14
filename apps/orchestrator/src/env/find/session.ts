import type { AgentSession, Detection } from '@halfdesk/agents';
import type { AgentEvent, AgentId, McpNeed, McpProposal, RegistryEntry, RequestAnswer } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, isBridgeTool, type BridgeTool } from '../../bridge';
import type { ServiceContext } from '../../context';
import { ProposalInput, type CheckResult } from './check';
import type { FetchedPage } from './fetch';

/**
 * The agent search's session (Connect round 2, "Find it for me"): a quick model in an empty folder, in Manual mode,
 * with no history, shell, hooks, keys or MCP servers but the bridge. Its tools are `registry_search`, `web_fetch` and
 * `propose_server`; code denies every other tool. Copied from the learning session (`learning/session.ts`).
 */

export const MAX_TRIES = 3;
/** After a proposal is accepted, how long the agent may take to end its turn before its session is closed. */
const ACCEPTED_GRACE_MS = 20_000;
const NUDGE = "You haven't proposed a server that was accepted. Call propose_server now with your best proposal. When it answers Accepted, reply DONE.";
const DENIED = 'This search only uses registry_search, web_fetch and propose_server: no files, commands or other tools.';
const MAX_ENTRIES = 10;

export class FindStopped extends Error {}

export interface FindSessionOptions {
  context: Pick<ServiceContext, 'registry' | 'bridge' | 'activity'>;
  label: string;
  suiteId: string;
  agentId: AgentId;
  detection: Detection;
  model: string | null;
  /** M6f: the route's thinking level; null runs the model's default. */
  effort?: string | null;
  modelLabel: string | null;
  /** The empty folder the agent runs in. */
  cwd: string;
  prompt: string;
  searchRegistry(query: string): Promise<RegistryEntry[]>;
  fetchPage(url: string, signal: AbortSignal): Promise<FetchedPage>;
  check(given: unknown): Promise<CheckResult>;
  signal: AbortSignal;
  timeoutMs: number;
  say(line: string): void;
}

const clip = (text: string | null, max: number) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A registry entry as the agent reads it: short descriptions, every way to run it. */
const entryForAgent = (entry: RegistryEntry) => ({
  name: entry.name,
  title: entry.title,
  description: clip(entry.description, 300),
  websiteUrl: entry.websiteUrl,
  repositoryUrl: entry.repositoryUrl,
  options: entry.options.map((option) => ({
    kind: option.kind,
    label: option.label,
    transport: option.transport,
    variables: option.variables.map(({ name, description, required, secret }) => ({ name, description: clip(description, 160), required, secret })),
  })),
});

const SearchArgs = z.object({ query: z.string().min(3).max(100).describe('Words in the server name, for example the vendor name (at least 3 characters).') });
const FetchArgs = z.object({ url: z.string().min(1).max(2000).describe('An https:// page.') });

/** The search prompt: the need, how to search, and what a proposal holds. */
export function findPrompt(need: McpNeed, taken: string[]): string {
  return [
    "You find an MCP server for a suite's need and propose exactly one with propose_server. Your only tools are registry_search, web_fetch and propose_server; every other tool is denied.",
    '',
    '## The need',
    `- Name: ${need.name} (the agents call its tools as mcp__${need.name}__<tool>)`,
    `- Title: ${need.title ?? 'none given'}`,
    `- Why the suite needs it: ${need.why ?? 'not given'}`,
    `- Tools the suite names: ${Object.keys(need.tools).length > 0 ? Object.keys(need.tools).join(', ') : 'not listed'}`,
    '',
    '## How to search',
    '1. Search the official MCP Registry with registry_search, by the vendor or product name and other words from the need.',
    "2. Prefer the vendor's own server: a registry entry whose namespace is the vendor's domain reversed (ai.example/… for example.ai) or its GitHub org (io.github.<org>/…). Avoid third-party copies.",
    '3. Prefer a remote server (an https URL, streamable HTTP) over a local command. Propose a package (npx, uvx or docker) only when there is no remote.',
    "4. Use web_fetch (https pages only) to read the vendor's docs when you need to: to confirm the server and its tools, and to find the page where a user creates an API key.",
    '5. Check that its tools cover the ones the suite names, when they are listed.',
    '',
    '## The proposal',
    `- name: "${need.name}"${taken.includes(need.name) ? ' is taken, so choose another short lowercase name' : ''}. Names already taken: ${taken.length > 0 ? taken.join(', ') : 'none'}.`,
    '- source: { "kind": "registry", "registryName": the entry\'s exact name, "url": the vendor\'s page or null }. Only when the registry has no fitting entry: { "kind": "web", "registryName": null, "url": the vendor\'s page you read }.',
    "- transport: one of the entry's options, with each of its {placeholders} replaced:",
    '  - a key or token becomes a slot: { "key": "SLOT_NAME" } in env or headers (with "template": "Bearer {key}" when text goes around it), {{key:SLOT_NAME}} in the URL or args;',
    '  - a setting that is not secret gets its plain value; an optional one is left out.',
    "- slots: one per key, named in capitals (for example EXA_API_KEY), with a description, required, and howToGet: the vendor's https page where the user creates the key when you found it, else null.",
    '- Never put a real key, a token, an example key or any made-up value in the proposal. The user adds the keys afterwards.',
    '- why: one or two sentences: what it is and why it fits the need.',
    '',
    `propose_server answers with problems to fix (then call it again; ${MAX_TRIES} tries in all) or Accepted. When it is accepted, reply DONE. If you find no server that fits, say why in one sentence and stop.`,
  ].join('\n');
}

/** Runs the agent until a proposal passes the checks. Throws with a reason otherwise (none found, no tries left, a stop, a timeout). */
export async function runFindSession(options: FindSessionOptions): Promise<McpProposal> {
  const { context, agentId, say } = options;
  let accepted: McpProposal | null = null;
  let tries = 0;
  let problems: string[] = [];
  let said = '';
  let submitting: Promise<unknown> = Promise.resolve();
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const outcome = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  outcome.catch(() => {});

  const registrySearch: BridgeTool = {
    name: 'registry_search',
    description: 'Searches the official MCP Registry by server name (substring match). Answers with up to 10 entries and every way to run each: remotes and packages, with the variables they ask for.',
    inputSchema: inputSchema(SearchArgs),
    async run(args) {
      const parsed = SearchArgs.safeParse(args);
      if (!parsed.success) throw new Error(`Invalid arguments for registry_search:\n${z.prettifyError(parsed.error)}`);
      const entries = await options.searchRegistry(parsed.data.query);
      say(`Searched the MCP Registry for "${clip(parsed.data.query, 60)}" (${entries.length} found).`);
      return { entries: entries.slice(0, MAX_ENTRIES).map(entryForAgent), more: entries.length > MAX_ENTRIES };
    },
  };
  const webFetch: BridgeTool = {
    name: 'web_fetch',
    description: 'Reads a public https page as text (HTML is reduced to text, with each link as "label (url)"). It reads the first 300 KB of a longer page (truncated says so) and waits at most 15 seconds; no cookies.',
    inputSchema: inputSchema(FetchArgs),
    async run(args, signal) {
      const parsed = FetchArgs.safeParse(args);
      if (!parsed.success) throw new Error(`Invalid arguments for web_fetch:\n${z.prettifyError(parsed.error)}`);
      try {
        const { url, text, truncated } = await options.fetchPage(parsed.data.url, signal);
        say(`Read ${clip(url, 120)}.`);
        // The text only: the page's own HTML (kept for the setup chat's head read) would be up to 300 KB more for the model.
        return truncated ? { url, text, truncated, note: 'The text was cut short.' } : { url, text, truncated };
      } catch (error) {
        say(`Couldn't read ${clip(parsed.data.url, 120)}.`);
        throw error;
      }
    },
  };
  const proposeServer: BridgeTool = {
    name: 'propose_server',
    description: 'Proposes the one MCP server for the need. It answers with problems to fix (then call it again) or Accepted. Nothing is added until the user agrees.',
    inputSchema: inputSchema(ProposalInput),
    run(args) {
      // One proposal at a time: the check is async, and parallel calls would race on the tries.
      const run = submitting.then(() => submit(args));
      submitting = run.catch(() => {});
      return run;
    },
  };
  const tools = [registrySearch, webFetch, proposeServer];

  async function submit(args: Record<string, unknown>): Promise<string> {
    if (accepted) return 'The proposal was already accepted. Reply DONE.';
    if (tries >= MAX_TRIES) return 'No tries are left. Reply DONE.';
    const checked = await options.check(args);
    if (checked.ok) {
      accepted = checked.proposal;
      say(`Proposed ${checked.proposal.name}.`);
      settle.resolve();
      return 'Accepted: the user will see it and decide. Reply DONE.';
    }
    // A proposal that doesn't fit the schema costs no try, as in the rules job.
    if (checked.schema) return `${checked.problems.join('\n')}\nFix it and call propose_server again.`;
    tries += 1;
    problems = checked.problems;
    say(`The proposal had ${problems.length} problem${problems.length === 1 ? '' : 's'} to fix.`);
    if (tries >= MAX_TRIES) {
      settle.resolve();
      return 'No tries are left. Reply DONE.';
    }
    const left = MAX_TRIES - tries;
    return `The proposal has problems. Fix them and call propose_server again (${left} ${left === 1 ? 'try' : 'tries'} left):\n${problems.map((problem) => `- ${problem}`).join('\n')}`;
  }

  const access = (await context.bridge()).open({ label: `find:${options.label}`, tools });
  let session: AgentSession | null = null;
  let working = () => {};
  const timer = setTimeout(() => settle.reject(new Error(`The search took longer than ${Math.round(options.timeoutMs / 60_000)} minutes.`)), options.timeoutMs);
  const onAbort = () => settle.reject(new FindStopped('The search was stopped.'));
  options.signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (options.signal.aborted) throw new FindStopped('The search was stopped.');
    session = await context.registry.adapter(agentId).start(options.detection, {
      cwd: options.cwd,
      mode: 'manual',
      model: options.model,
      effort: options.effort ?? null,
      persist: false,
      shell: false,
      noSubagents: true,
      mcpServers: [access.launch],
    });
    const live = session;
    working = context.activity.start({ kind: 'import', agentId, suiteId: options.suiteId, label: options.label, modelLabel: options.modelLabel, model: options.model });
    let exited!: () => void;
    const exit = new Promise<void>((resolve) => (exited = resolve));
    // Ours first: the first listener gets the events the session queued at start.
    live.onEvent((event) => {
      const answer = findPolicy(agentId, event, tools);
      if (answer) {
        if (event.type === 'permission' && answer.type === 'permission' && answer.decision === 'deny') say(`Denied: ${event.title}.`);
        live.answer((event as { requestId: string }).requestId, answer).catch(() => {});
      }
      if (event.type === 'text') said += event.delta;
      if (event.type === 'exit') exited();
    });

    const turn = async (text: string) => {
      said = '';
      const prompted = live.prompt(text).then(
        () => null,
        (error: unknown) => error as Error,
      );
      const first = await Promise.race([prompted, exit.then(() => null), outcome.then(() => 'settled' as const)]);
      if (first === 'settled') {
        // Let the agent finish its turn, but not for long.
        await Promise.race([prompted, exit, new Promise((resolve) => setTimeout(resolve, ACCEPTED_GRACE_MS).unref())]);
      } else if (first instanceof Error) {
        throw new Error(`The agent stopped: ${first.message}`);
      }
    };
    const settled = () => accepted !== null || tries >= MAX_TRIES;
    say('The agent is searching.');
    // A turn ends early when a stop or the timeout rejects `outcome`.
    await turn(options.prompt);
    if (!settled()) await turn(NUDGE);
    if (options.signal.aborted) throw new FindStopped('The search was stopped.');
    if (accepted) return accepted;
    if (tries >= MAX_TRIES) throw new Error(`The agent's proposal didn't pass the checks: ${problems.join(' ')}`);
    const words = clip(said.trim().replace(/\s+/g, ' '), 300);
    throw new Error(words && words !== 'DONE' ? `The agent found no server it could propose: ${words}` : 'The agent found no server it could propose.');
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener('abort', onAbort);
    access.close();
    await session?.close().catch(() => {});
    working();
  }
}

/** The bridge's tools are allowed; every other tool is denied. Questions get a stock answer. */
export function findPolicy(agentId: AgentId, event: AgentEvent, tools: readonly { name: string }[]): RequestAnswer | null {
  if (event.type === 'permission') {
    return isBridgeTool(agentId, event.toolName, tools) ? { type: 'permission', decision: 'allow' } : { type: 'permission', decision: 'deny', message: DENIED };
  }
  if (event.type === 'question') {
    const answers = Object.fromEntries(event.questions.map((question) => [question.question, question.options[0]?.label ?? 'Decide yourself.']));
    return { type: 'question', answers };
  }
  return null;
}
