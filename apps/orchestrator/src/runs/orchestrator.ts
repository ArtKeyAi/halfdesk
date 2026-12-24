import { scrub } from '@halfdesk/host';
import {
  defaultTurns,
  orchestratorPrompt,
  parseResultLine,
  readAppFiles,
  runItem,
  SOP_INSTRUCTION,
  subagentPrompt,
  type GateRecord,
  type Suite,
  type RunRecord,
  type StepResult,
  type Workflow,
} from '@halfdesk/suite';
import type { InputField, Tier } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { skippedNames } from '../suites/requirements';
import { effectiveForRun } from './approve-all';
import { readSetup } from '../suites/setup';
import type { SuiteEntry } from '../suites/store';
import { orchestratorWork, subagentWork } from '../routing/work';
import { promptContextFor } from '../user-context';
import { askApprovalTool, nextStepId } from './approval';
import { oneStepVersion, saveResult } from './files';
import { noteAction, passGate, preApprove, waitForGate } from './gates';
import { guarded, holdIfLimited } from './hold';
import { detectionOf, ORCHESTRATOR_ID, settleCalls, trackCall, type Live, type RunKit } from './kit';
import type { RunOutcome } from './loop';
import { otherRunsOf } from './others';
import { actionTools } from '../actions/tools';
import { scheduleProposeTool } from './propose';
import { createReentry } from './reentry';
import { ownerRefusal, runSession, runStep, turnError, turnSpec, type Turn } from './step';

/**
 * The orchestrator, the only runner (M5b D2–D5, M6d): it runs a workflow (the SOP by default, or a saved task) or a task
 * with subagents. One agent session runs the instruction;
 * subagents work only through its `message_agent` tool. Each message is a fresh, tracked turn of that subagent (a step
 * of the run, `persist: false`) whose prompt carries its own thread in this run. Turns may run side by side, the gate
 * of a gated subagent holds before its first turn, and the turn limit is enforced here, in code.
 */

export interface OrchestratorSpec {
  title: string;
  instruction: string;
  agents: string[];
  tier: Tier;
  /** M6b: the declared tier only (a task's or a workflow's), the strength floor; null when none is declared. */
  floor: Tier | null;
  maxTurns: number;
  /** The fields the inputs fill, for labels. */
  fields: InputField[];
}

/**
 * What a run asks of the orchestrator (M6d dispatch): a task with subagents, or a workflow with subagents (the default
 * one runs the SOP). Null for a run that has none: a solo run (`driveSolo`) or an action.
 */
export function orchestratorSpec(record: RunRecord, workflow: Workflow | null): OrchestratorSpec | null {
  const task = record.task;
  if (record.kind === 'task' && task?.agents?.length) {
    return { title: task.title, instruction: task.prompt, agents: task.agents, tier: task.tier, floor: task.tier, maxTurns: task.maxTurns ?? defaultTurns(task.agents.length), fields: [] };
  }
  if (record.kind === 'suite' && workflow && workflow.agents.length > 0) {
    return {
      title: workflow.title,
      instruction: workflow.instructions ?? SOP_INSTRUCTION,
      agents: workflow.agents,
      tier: workflow.tier ?? 'standard',
      floor: workflow.tier,
      maxTurns: workflow.maxTurns,
      fields: workflow.inputs,
    };
  }
  return null;
}

/** How a subagent's turn went, as `message_agent` returns it. */
export type TurnReport =
  | { status: 'ok' | 'failed'; agent: string; stepId: string; reply: string; error: string | null }
  | { status: 'rejected' | 'stopped' | 'limit' | 'refused'; agent: string; message: string };

export const TURN_LIMIT = 'turn limit reached; finish, or ask the user';
/** The most of a reply the orchestrator gets back and the thread keeps. */
const REPLY_LIMIT = 8_000;
const clip = (text: string) => (text.length > REPLY_LIMIT ? `${text.slice(0, REPLY_LIMIT)}\n[Cut here.]` : text);

const MessageAgentArgs = z.object({
  agent: z.string().min(1).max(64).describe("The subagent's name."),
  message: z.string().min(1).max(20_000).describe('What you want from it. It sees its own earlier messages in this run.'),
});

export interface MessageAgentDeps {
  agents: string[];
  /** Starts a turn, after the subagent's gate. Called synchronously when no turn of that agent is going. */
  start(agent: string, message: string): Promise<TurnReport>;
  waitMs: number;
}

/** `message_agent(agent, message)`: answers within `waitMs`, then "still working, call again with the same agent". */
export function messageAgentTool(deps: MessageAgentDeps): BridgeTool {
  const reentry = createReentry<TurnReport>();
  return {
    name: 'message_agent',
    description:
      "Sends one message to one of your subagents and returns its reply. Arguments: `agent` (the subagent's name) and `message`. If it answers that the subagent is still working, call it again with the same agent.",
    inputSchema: inputSchema(MessageAgentArgs),
    async run(raw, signal) {
      const parsed = MessageAgentArgs.safeParse(raw);
      if (!parsed.success) throw new Error(`message_agent takes \`agent\` (one of: ${deps.agents.join(', ')}) and \`message\` (text).`);
      const { agent, message } = parsed.data;
      if (!deps.agents.includes(agent)) throw new Error(`There is no subagent "${agent}" here. Use one of: ${deps.agents.join(', ')}.`);
      const outcome = await reentry.call(agent, () => deps.start(agent, message), deps.waitMs, signal);
      if (!outcome.done) {
        return {
          status: 'working',
          agent,
          message: `${agent} is still working on your message, or waiting for the user's approval. Call message_agent again with agent "${agent}" to get its reply.`,
        };
      }
      // A reply that landed while nobody waited is the answer to the earlier message, not this one.
      return outcome.late ? { ...outcome.value, note: 'This answers your earlier message to this subagent; send your new message again if you still need it.' } : outcome.value;
    },
  };
}

/** The prefix of the action tools' names (`action_<name>`). */
const ACTION_TOOL = 'action_';

/**
 * The orchestrator's tools besides `message_agent` (M6d): `ask_approval`, the records, the actions and
 * `schedule_propose`. A solo run (a workflow or task with no subagents) is the orchestrator alone and gets the same.
 */
export function orchestratorTools(kit: RunKit, record: RunRecord, state: Live, suite: Suite, writer: { kind: 'orchestrator' | 'step'; stepId: string }): BridgeTool[] {
  return [
    askApprovalTool({
      record,
      waitForGate: (gateId) => waitForGate(kit, record, state, gateId),
      addGate(gate: GateRecord) {
        record.gates.push(gate);
        preApprove(kit, record, gate);
        kit.changed(record);
      },
      waitMs: kit.toolWaitMs,
    }),
    ...(suite.collections.length > 0 ? kit.records.tools(record.suiteId, { ...writer, runId: record.id }, { id: record.id, number: record.number }) : []),
    ...actionTools(suite, kit.context, { kit, record }),
    scheduleProposeTool(kit, record),
  ];
}

/** Whether a session's tools include the suite's actions. */
export const hasActions = (tools: BridgeTool[]) => tools.some((tool) => tool.name.startsWith(ACTION_TOOL));

export async function driveOrchestrator(
  kit: RunKit,
  record: RunRecord,
  state: Live,
  suite: Suite,
  item: SuiteEntry,
  spec: OrchestratorSpec,
): Promise<RunOutcome> {
  const { registry, routing } = kit.context;
  const { signal } = state.abort;
  if (signal.aborted) return 'stopped';
  await detectionOf(registry, record.agentId);
  const setup = readSetup(kit.dataDir, record.suiteId);
  const appFiles = readAppFiles(item.folder);
  const promptContext = promptContextFor(kit.dataDir, item.folder);
  const profile = kit.context.settings.get().company;
  const row = record.record ? { ...record.record, fields: await kit.records.rowOf(record.suiteId, record.record) } : null;
  record.turns ??= { used: 0, limit: spec.maxTurns };
  const turns = record.turns;
  const history = kit.history;

  const threadOf = (agent: string) =>
    history
      .messagesOf(record)
      .filter((message) => message.to === agent || message.from === agent)
      .map(({ from, to, text }) => ({ from, to, text }));

  async function subagentTurn(agent: string, sent: string): Promise<TurnReport> {
    // M6: a scheduled run holds before the turn counts or its gate asks; the orchestrator resends after the reset. M6b: on
    // the agent this subagent's turn routes to (each turn routes on its own).
    const routed = guarded(record) ? await routing.pick(subagentWork({ suite, suiteId: record.suiteId, agentId: item.settings.agentId, mode: record.mode, agent })).catch(() => null) : null;
    if (holdIfLimited(kit, record, state, routed?.agentId ?? record.agentId)) return { status: 'stopped', agent, message: 'The run is held until the plan limit resets.' };
    // What the orchestrator sends is saved and passed on without stored key values, like every agent's text.
    const message = scrub(sent, await kit.secrets.forSuite(record.suiteId));
    const target = `agent:${agent}`;
    const effective = await effectiveForRun(kit, record, suite);
    const refusal = ownerRefusal(effective, agent);
    if (refusal) return { status: 'refused', agent, message: refusal };
    const gate = effective.gate(target);
    // A gated subagent asks once per run, before its first turn, whoever messages it and in whatever order.
    const pass = await passGate(kit, record, state, target, gate);
    if (pass === 'rejected' || pass === 'stopped') {
      return pass === 'rejected'
        ? { status: 'rejected', agent, message: `The user rejected ${agent} for this run. Don't use it, and don't do its work another way.` }
        : { status: 'stopped', agent, message: 'The run was stopped.' };
    }
    const file = suite.agents.find((candidate) => candidate.name === agent);
    if (!file) return { status: 'failed', agent, stepId: '', reply: '', error: `There is no agents/${agent}.md.` };
    // A turn counts when it starts, not while its call waits at a gate. No await from the check to the count, so turns
    // starting side by side can't go past the limit.
    if (turns.used >= turns.limit) return { status: 'limit', agent, message: TURN_LIMIT };
    turns.used += 1;
    noteAction(kit, record, { gateId: target, target, spec: gate, pass });

    const stepId = nextStepId(record, agent);
    const thread = threadOf(agent);
    record.plan.push({ id: stepId, agent });
    if (!record.agentsUsed?.includes(agent)) record.agentsUsed = [...(record.agentsUsed ?? []), agent];
    history.addMessage(record, { from: ORCHESTRATOR_ID, to: agent, text: clip(message), at: kit.now(), stepId });
    kit.changed(record);

    const prompt = subagentPrompt({
      suite,
      agent: file,
      inputs: record.inputs,
      fields: spec.fields,
      row,
      thread,
      message,
      // The same tools its session gets (`step.ts`): records and the actions.
      tools: { records: suite.collections.length > 0, actions: hasActions(actionTools(suite, kit.context)) },
      item: await runItem(suite, { inputs: record.inputs, row }),
      setup: setup.values,
      skipped: skippedNames(suite.declares, setup),
      appFiles,
      context: promptContext,
      profile,
      otherRuns: otherRunsOf(kit, record, suite),
    });
    const run = runStep(kit, { record, state, suite, item, step: turnSpec(suite, agent, stepId), turn: { pass, prompt } });
    state.steps.set(stepId, run);
    try {
      const outcome = await run;
      if (outcome === 'stopped' || outcome === 'rejected') return { status: 'stopped', agent, message: 'The run was stopped.' };
      const reply = clip((outcome.text ?? '').trim());
      history.addMessage(record, { from: agent, to: ORCHESTRATOR_ID, text: reply, at: kit.now(), stepId });
      kit.emitRun(record);
      return { status: outcome.result.ok ? 'ok' : 'failed', agent, stepId, reply, error: outcome.result.error };
    } finally {
      state.steps.delete(stepId);
    }
  }

  const tools: BridgeTool[] = [
    messageAgentTool({
      agents: spec.agents,
      start(agent, message) {
        // Checked again when the turn starts (`subagentTurn`), which is when it counts.
        if (turns.used >= turns.limit) return Promise.resolve({ status: 'limit', agent, message: TURN_LIMIT });
        const turn = subagentTurn(agent, message).catch((error: unknown): TurnReport => ({ status: 'failed', agent, stepId: '', reply: '', error: (error as Error).message }));
        return trackCall(state, turn);
      },
      waitMs: kit.toolWaitMs,
    }),
    ...orchestratorTools(kit, record, state, suite, { kind: 'orchestrator', stepId: ORCHESTRATOR_ID }),
  ];
  const actions = hasActions(tools);
  // The run's bundle item, for "Done: …; first missing: …".
  const bundled = await runItem(suite, { inputs: record.inputs, row });

  const effective = await effectiveForRun(kit, record, suite);
  const gateText = (key: string) => {
    const gate = effective.gate(key);
    return gate ? `${gate.kind}${gate.label ? `, ${gate.label}` : ''}` : null;
  };
  const results = history.resultsOf(record);
  // The orchestrator keeps the run's agent; its subagents' turns route one by one.
  const work = orchestratorWork({
    suite,
    suiteId: record.suiteId,
    agentId: item.settings.agentId,
    mode: record.mode,
    workflow: record.kind === 'suite' ? (suite.workflows.find((candidate) => candidate.id === record.workflow) ?? null) : null,
    title: spec.title,
    instruction: spec.instruction,
    tier: spec.floor,
  });
  const route = routing.on(record.agentId, work);
  const startedAt = kit.now();
  const turn = await runSession(kit, {
    record,
    state,
    stepId: ORCHESTRATOR_ID,
    work,
    route,
    item,
    suite,
    setup,
    holder: { kind: 'orchestrator' },
    cleared: false,
    tools,
    noSubagents: true,
    prompt: orchestratorPrompt({
      suite,
      title: spec.title,
      instruction: spec.instruction,
      agents: spec.agents.map((name) => ({
        name,
        description: suite.agents.find((candidate) => candidate.name === name)?.description ?? null,
        gate: gateText(`agent:${name}`),
      })),
      inputs: record.inputs,
      fields: spec.fields,
      row,
      turns,
      resume: {
        messages: history.messagesOf(record).map(({ from, to, text }) => ({ from, to, text })),
        done: record.plan.flatMap((planned) => {
          const result = results.get(planned.id);
          return result ? [{ id: planned.id, ok: result.ok, summary: result.summary, outputs: result.outputs }] : [];
        }),
      },
      setup: setup.values,
      skipped: skippedNames(suite.declares, setup),
      appFiles,
      context: promptContext,
      profile,
      otherRuns: otherRunsOf(kit, record, suite),
      actions,
      item: bundled,
    }),
    label: `${suite.name} · ${spec.title}`,
    kind: 'coordinator',
  });
  // The orchestrator may have stopped waiting on a turn or a gate; the run ends when they do.
  await settleCalls(state);
  saveOrchestratorUsage(kit, record, turn, startedAt);
  if (signal.aborted) return 'stopped';
  return { ok: turnError(turn) === null, error: turnError(turn) };
}

/**
 * The orchestrator's own usage, as a result under `orchestrator`, so the run's usage counts it
 * (M5b; the M4 gap). A resumed run adds to it. It isn't in the plan, so it isn't shown as a step.
 */
export function saveOrchestratorUsage(kit: RunKit, record: RunRecord, turn: Turn, startedAt: number): void {
  const results = kit.history.resultsOf(record);
  const previous = results.get(ORCHESTRATOR_ID);
  const add = (total: number | null | undefined, value: number | null) => (value === null ? (total ?? null) : (total ?? 0) + value);
  const endedAt = kit.now();
  const error = turnError(turn);
  const result: StepResult = {
    version: 1,
    stepId: ORCHESTRATOR_ID,
    agent: ORCHESTRATOR_ID,
    ok: error === null,
    summary: parseResultLine(turn.text)?.summary || null,
    error,
    outputs: [],
    usage: {
      inputTokens: add(previous?.usage.inputTokens, turn.usage.inputTokens),
      outputTokens: add(previous?.usage.outputTokens, turn.usage.outputTokens),
      costUsd: add(previous?.usage.costUsd, turn.usage.costUsd),
      durationMs: (previous?.usage.durationMs ?? 0) + (endedAt - startedAt),
    },
    agentId: turn.route.agentId,
    model: turn.route.model ?? turn.reportedModel,
    stepVersion: oneStepVersion('orchestrator'),
    startedAt: previous?.startedAt ?? startedAt,
    endedAt,
  };
  saveResult(kit.dataDir, record.suiteId, record.id, result);
  results.set(ORCHESTRATOR_ID, result);
}
