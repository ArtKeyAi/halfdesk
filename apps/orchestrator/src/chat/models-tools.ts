import { agentWords, presetOf } from '@halfdesk/agents';
import {
  AGENT_NAMES,
  AgentId,
  Effort,
  ModelPick,
  ModelTarget,
  SuiteId,
  Role,
  type AgentInfo,
  type ModelPreviewItem,
  type ModelsState,
  type RouteInfo,
  type SuiteDetail,
} from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { timeText } from '../usage/text';
import { askFirst, type ChatToolHooks } from './tools';

/**
 * The chat's tools for smart model choosing (M6b), the parity of Settings → Models, a suite's Models and the editor's
 * picker: read the picks, set a global, suite or subagent pick (M6f: with its thinking level), preview where each part
 * runs, and answer an 80% suggestion (Move, with Undo or behind a confirm card). A turn a dashboard's message started changes none.
 */

export const ONLY_YOU_MODELS = "Only you choose models and move work between agents: a dashboard's message can't. Ask in your own words, or use Settings → Models.";

const Pick = ModelPick.pick({ agentId: true, model: true })
  .nullable()
  .describe('An agent and one of its model ids (from agents_list or models_get), or null for Automatic.');
const Thinking = Effort.nullable()
  .optional()
  .describe(
    "The pick's thinking level: one of that model's levels in models_get (such as low, medium, high, xhigh, max). Absent or null: Automatic, which thinks less for quick work and more for hard work.",
  );
const SetParams = z.object({ role: Role.describe('The kind of work: code (UI code), writing, extraction, summary or general.'), pick: Pick, thinking: Thinking });
const SuiteSetParams = z.object({
  suiteId: SuiteId,
  role: z.enum([...Role.options, 'all']).describe('A kind of work, or all of the suite\'s work.'),
  pick: Pick,
  thinking: Thinking,
});
const PinParams = z.object({
  suiteId: SuiteId,
  target: ModelTarget.describe('A subagent wherever it runs ({ kind: "agent", agent }) or the orchestrator that runs the suite ({ kind: "orchestrator" }).'),
  pick: Pick,
  thinking: Thinking,
});

/** The pick as the app saves it: the model and its thinking level (none: Automatic). */
function pickOf(pick: z.infer<typeof Pick>, thinking: string | null | undefined): ModelPick | null {
  if (!pick && thinking) throw new Error('Thinking goes with a model: pick one, or leave both on Automatic.');
  return pick ? { ...pick, ...(thinking ? { effort: thinking } : {}) } : null;
}

/**
 * Where a route runs, by name: the agent, or for the model providers the provider (its id leads the model's, as in
 * "openrouter/glm-5"; a custom one's id is "custom-" and its name in words).
 */
function runsOnName(route: RouteInfo): string {
  const provider = route.agentId === 'opencode' && route.model?.includes('/') ? route.model.slice(0, route.model.indexOf('/')) : null;
  if (!provider) return AGENT_NAMES[route.agentId];
  const words = provider.replace(/^custom-/, '').replace(/-+/g, ' ');
  return presetOf(provider)?.name ?? words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Sonnet 5.5 on Claude Code, medium thinking"; "GLM-5 on OpenRouter". */
const routeWords = (route: RouteInfo) => `${route.modelLabel} on ${runsOnName(route)}${route.effort ? `, ${route.effort} thinking` : ''}`;

/** The levels each signed-in agent's models offer: agent, then model id, then its levels, weakest first. */
function thinkingLevels(agents: AgentInfo[]) {
  return Object.fromEntries(
    agents
      .filter((agent) => agent.installed && agent.auth.state !== 'signedOut')
      .map((agent) => [agent.id, Object.fromEntries(agent.models.filter((model) => model.efforts?.length).map((model) => [model.id, model.efforts]))]),
  );
}
const PreviewParams = z.object({ suiteId: SuiteId, workflow: z.string().min(1).max(40).optional() });
const MoveParams = z.object({
  agentId: AgentId.describe('The agent near its limit, from models_get\'s nudges.'),
  accept: z.boolean().describe('true moves movable work until the window resets; false is "Not now" for that window.'),
});

/** The routing state as the chat's agent gets it: picks, suggestions, Moves and limits, without the agents' model lists. */
function modelsForChat(state: ModelsState) {
  return {
    roles: state.roles.map(({ role, auto, pick }) => ({
      role,
      automatic: auto ? routeWords(auto) : null,
      pick,
    })),
    paidFallback: state.paidFallback,
    nearLimit: state.nudges.map((nudge) => ({
      agentId: nudge.agentId,
      window: nudge.windowLabel,
      usedPercent: Math.round(nudge.usedPercent),
      resetsAt: nudge.resetsAt,
      moveTo: nudge.to,
    })),
    moves: state.moves,
    limited: state.limited,
  };
}

const previewForChat = (items: ModelPreviewItem[]) =>
  items.map(({ target, title, route, pick }) => ({
    target,
    title,
    runsOn: route ? `${routeWords(route)} · ${route.role} · ${route.reason}` : null,
    pick,
  }));

export function modelTools(hooks: ChatToolHooks): BridgeTool[] {
  const fromDashboard = () => hooks.fromDashboard?.() ?? false;
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  const yours = () => {
    if (fromDashboard()) throw new Error(ONLY_YOU_MODELS);
  };
  return [
    {
      name: 'models_get',
      description:
        "Reads how work is routed to models: each kind of work's automatic model and thinking level and the user's global pick, paid fallback (on, cap, spent this month), agents near a plan limit (80% of a 5-hour or weekly window) with where work could move, accepted Moves, limited agents, and the thinking levels each model offers (thinking: agent, then model id, then its levels).",
      inputSchema: inputSchema(z.object({})),
      async run() {
        const state = (await hooks.call('models.get', {})) as ModelsState;
        const agents = (await hooks.call('agents.list', {})) as AgentInfo[];
        return { ...modelsForChat(state), thinking: thinkingLevels(agents) };
      },
    },
    {
      name: 'models_set',
      description:
        'Sets the user\'s global model for a kind of work (code, writing, extraction, summary, general) with its thinking level (absent: Automatic), or clears it with pick null (Automatic). A pick pins that work to the model: it never moves, even near a limit.',
      inputSchema: inputSchema(SetParams),
      async run(args) {
        const { role, pick, thinking } = parse(SetParams, 'models_set', args);
        yours();
        return modelsForChat((await hooks.call('models.set', { role, pick: pickOf(pick, thinking) })) as ModelsState);
      },
    },
    {
      name: 'models_suite_set',
      description:
        "Sets a suite's own model for a kind of work, or for all its work (role \"all\"), with its thinking level (absent: Automatic), or clears it with pick null. It wins over the global pick for that suite; a subagent's or the orchestrator's own pick wins over it.",
      inputSchema: inputSchema(SuiteSetParams),
      async run(args) {
        const { suiteId, role, pick: given, thinking } = parse(SuiteSetParams, 'models_suite_set', args);
        yours();
        const pick = pickOf(given, thinking);
        const detail = (await hooks.call('suites.get', { suiteId })) as SuiteDetail;
        const models = { ...detail.settings.models };
        if (pick) models[role] = pick;
        else delete models[role];
        const updated = (await hooks.call('suites.update', { suiteId, models })) as SuiteDetail;
        return { suiteId, models: updated.settings.models ?? {} };
      },
    },
    {
      name: 'models_pin',
      description:
        "Pins a suite's orchestrator, or one subagent wherever it runs, to a model with its thinking level (absent: Automatic), or unpins it with pick null. The most specific pick: it wins over the suite's and the global ones. Answers with where each now runs.",
      inputSchema: inputSchema(PinParams),
      async run(args) {
        const { suiteId, target, pick, thinking } = parse(PinParams, 'models_pin', args);
        yours();
        return previewForChat((await hooks.call('suites.setModelPin', { suiteId, target, pick: pickOf(pick, thinking) })) as ModelPreviewItem[]);
      },
    },
    {
      name: 'models_preview',
      description:
        "Shows where a suite's orchestrator and each subagent would run now: the model, the agent, the thinking level, the kind of work and why, and the user's own pick if any.",
      inputSchema: inputSchema(PreviewParams),
      async run(args) {
        const params = parse(PreviewParams, 'models_preview', args);
        return previewForChat((await hooks.call('models.preview', params)) as ModelPreviewItem[]);
      },
    },
    {
      name: 'models_move',
      description:
        "Answers an agent's near-limit suggestion (models_get's nearLimit) when the user asks: accept true moves movable work to the other agent until the window resets (at once with Undo, or on a confirm card, as the user's ask level decides); accept false is Not now, quiet until that window resets.",
      inputSchema: inputSchema(MoveParams),
      async run(args) {
        const params = parse(MoveParams, 'models_move', args);
        yours();
        if (!params.accept) return modelsForChat((await hooks.call('models.move', params)) as ModelsState);
        const state = (await hooks.call('models.get', {})) as ModelsState;
        const nudge = state.nudges.find((item) => item.agentId === params.agentId);
        const from = AGENT_NAMES[params.agentId];
        const words = agentWords(from);
        if (!nudge) throw new Error(`${from} ${words.isnt} near a limit now, so there's nothing to move.`);
        if (!nudge.to) throw new Error(`No other signed-in agent can take ${from}${words.s} work now.`);
        const to = AGENT_NAMES[nudge.to];
        const until = nudge.resetsAt ? ` until ${timeText(nudge.resetsAt)}` : ` until ${words.its} window resets`;
        const ask = {
          title: `Move work from ${from} to ${to}${until}`,
          detail: `${from} ${words.is} at ${Math.round(nudge.usedPercent)}% of ${words.its} ${nudge.windowLabel}. Steps, tasks, dashboard edits, suggestions, learning and scheduled runs start on ${to} instead; chats, imports and work pinned to a model stay.`,
        };
        // Not now on an active Move ends it.
        return askFirst(hooks, 'models.move', params, ask, () => ({ method: 'models.move', params: { agentId: params.agentId, accept: false } }));
      },
    },
  ];
}
