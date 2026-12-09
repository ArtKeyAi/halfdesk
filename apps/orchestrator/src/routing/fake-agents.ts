import { usageLimitError, type AgentAdapter, type AgentSession, type McpLaunch } from '@halfdesk/agents';
import { AGENT_NAMES, type AgentEvent, type AgentId, type ModelInfo, type Tiers, type UsageLimits } from '@halfdesk/types';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/**
 * Test agents for routing (M6b): real-looking model lists and plan readings. M6d: as an orchestrator, a fake messages
 * each subagent its prompt lists, in order, skipping those an earlier part of the run already did; as a subagent (or a
 * solo run, `task`), it answers at once.
 */

export interface FakeTurn {
  agentId: AgentId;
  model: string | null;
  /** M6f: the thinking level the session was started at. */
  effort: string | null;
  stepId: string;
}

export interface FakeAgent {
  id: AgentId;
  name: string;
  models: ModelInfo[];
  tiers?: Tiers | null;
  /** What a check and a usage read report; tests change it between reads. */
  usage?: UsageLimits | null;
  signedIn?: boolean;
  /** Every turn, in order. */
  seen: FakeTurn[];
  /** Steps whose next turn on this agent ends on the usage limit. */
  limitOn?: Set<string>;
  /** What each turn reports it spent. */
  spend?: { inputTokens: number; outputTokens: number; costUsd: number | null };
}

/** The subagents an orchestrator prompt lists, minus those "Earlier in this run" says are done. */
export function toMessage(text: string): string[] {
  const listed = [.../## Subagents\n\n([\s\S]*?)(?:\n\n|$)/.exec(text)?.[1]?.matchAll(/^- ([^:]+):/gm) ?? []].map((match) => match[1]!);
  const done = new Set([.../### Subagent turns so far\n\n([\s\S]*?)(?:\n\n|$)/.exec(text)?.[1]?.matchAll(/^- ([^:]+?)(?:-\d+)?: ok/gm) ?? []].map((match) => match[1]!));
  return listed.filter((name) => !done.has(name));
}

/** Of those, the subagents the suite rules or the task name, in the order they're first named. */
export function namedInOrder(text: string): string[] {
  const head = text.split('\n## Subagents')[0] ?? text;
  const at = (agent: string) => head.search(new RegExp(`\\b${agent}\\b`));
  return toMessage(text)
    .filter((agent) => at(agent) >= 0)
    .sort((a, b) => at(a) - at(b));
}

/** Messages each subagent through the run's bridge, as an orchestrator agent would; stops when the run holds or stops. */
export async function orchestrate(bridge: McpLaunch | undefined, agents: string[]): Promise<void> {
  if (!bridge || bridge.type !== 'http') return;
  const client = new Client({ name: 'fake-orchestrator', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url), { requestInit: { headers: bridge.headers } }));
  try {
    for (const agent of agents) {
      const result = (await client.callTool({ name: 'message_agent', arguments: { agent, message: `Your part, ${agent}.` } })) as { content: Array<{ text: string }> };
      if (/"status":"(stopped|refused|limit)"/.test(result.content[0]?.text ?? '')) break;
    }
  } finally {
    await client.close().catch(() => {});
  }
}

/** A model as an adapter lists it, on a plan unless told otherwise. */
export function model(id: string, strength: 1 | 2 | 3, more: Partial<ModelInfo> = {}): ModelInfo {
  return { id, label: id.toUpperCase(), description: null, family: id.replace(/-\w+$/, ''), strength, price: { inputPerM: strength, outputPerM: strength * 5 }, free: false, billing: 'plan', ...more };
}

export function fakeAgent(agent: FakeAgent): AgentAdapter {
  return {
    id: agent.id,
    name: agent.name,
    detect: async () => ({ installed: true, path: agent.id, version: '1', source: 'user' as const }),
    inspect: async () => ({
      auth: { state: agent.signedIn === false ? 'signedOut' : 'signedIn', method: null, plan: null },
      providers: [],
      usage: agent.usage ?? null,
      models: agent.models,
    }),
    readUsage: async () => (agent.usage ? { ...agent.usage, checkedAt: Date.now() } : null),
    defaultTiers: () => agent.tiers ?? null,
    installScript: () => null,
    signInScript: () => null,
    async start(_detection, options): Promise<AgentSession> {
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      let closed = false;
      return {
        agentId: agent.id,
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt(text) {
          const orchestrator = text.startsWith('You are the orchestrator');
          const stepId = orchestrator ? 'orchestrator' : (/You are the subagent "([^"]+)"/.exec(text)?.[1] ?? (text.includes('You are doing a one-off task') ? 'task' : '?'));
          agent.seen.push({ agentId: agent.id, model: options.model, effort: options.effort ?? null, stepId });
          emit({ type: 'started', sessionId: null, model: options.model });
          if (agent.limitOn?.delete(stepId)) {
            emit({ type: 'turnEnd', status: 'failed', error: usageLimitError("You've hit your limit.", Date.now() + 3_600_000) });
            return;
          }
          if (orchestrator) await orchestrate(options.mcpServers?.find((server) => server.name === 'halfdesk'), toMessage(text));
          if (closed) return;
          emit({ type: 'text', delta: `Done.\nRESULT: ok - ${stepId} did its part` });
          const spend = agent.spend ?? { inputTokens: 100, outputTokens: 10, costUsd: null };
          emit({ type: 'usage', ...spend });
          emit({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async () => {},
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => {
          if (closed) return;
          closed = true;
          emit({ type: 'exit', code: 0 });
        },
      };
    },
  };
}

/** Claude Code and Codex on plans, each with a strong, a standard and a fast model. */
export function twoAgents(seen: FakeTurn[]) {
  const claude: FakeAgent = {
    id: 'claude',
    name: AGENT_NAMES.claude,
    models: [model('opus', 3, { family: 'claude-opus' }), model('sonnet', 2, { family: 'claude-sonnet' }), model('haiku', 1, { family: 'claude-haiku' })],
    tiers: { strong: 'opus', standard: 'sonnet', fast: 'haiku' },
    seen,
  };
  const codex: FakeAgent = {
    id: 'codex',
    name: AGENT_NAMES.codex,
    models: [model('gpt-big', 3, { family: 'gpt-astra' }), model('gpt-mid', 2, { family: 'gpt-sol' }), model('gpt-small', 1, { family: 'gpt-luna' })],
    tiers: { strong: 'gpt-big', standard: 'gpt-mid', fast: 'gpt-small' },
    seen,
  };
  return { claude, codex };
}
