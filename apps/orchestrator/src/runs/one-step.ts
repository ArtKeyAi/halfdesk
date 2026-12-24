import { ONE_STEP_ID, parseResultLine, readAppFiles, runItem, SOP_INSTRUCTION, taskPrompt, type Suite, type RunRecord, type StepResult, type Workflow } from '@halfdesk/suite';
import type { AgentId, InputField, RouteInfo, Tier, Usage } from '@halfdesk/types';
import { skippedNames } from '../suites/requirements';
import { readSetup } from '../suites/setup';
import type { SuiteEntry } from '../suites/store';
import type { Work } from '../routing';
import { taskWork } from '../routing/work';
import { promptContextFor } from '../user-context';
import { oneStepVersion, removeResult, saveResult } from './files';
import { detectionOf, settleCalls, type Live, type RunKit } from './kit';
import type { RunOutcome } from './loop';
import { hasActions, orchestratorTools } from './orchestrator';
import { otherRunsOf } from './others';
import { runSession, turnError } from './step';

/**
 * Solo runs: one agent session with the suite's whole context and one step, `task`. A one-off task with no subagents
 * (`runs.task`, M5), or M6d's workflow with no subagents (the orchestrator alone with its skills, the SOP by default).
 * History, cost, the checkpoint commit, undo and Stop work as for every run. Its session gets no reserved key or server.
 */

/** What a solo run does: its title, its instruction and the strength it asks for. */
export interface SoloSpec {
  title: string;
  instruction: string;
  tier: Tier | null;
  /** The fields the inputs fill, for labels. */
  fields: InputField[];
}

/** A solo run's spec: the task's, or a workflow's (the SOP's instruction for the default). */
export function soloSpec(record: RunRecord, workflow: Workflow | null): SoloSpec | null {
  if (record.kind === 'task' && record.task) return { title: record.task.title, instruction: record.task.prompt, tier: record.task.tier, fields: [] };
  if (record.kind === 'suite' && workflow) return { title: workflow.title, instruction: workflow.instructions ?? SOP_INSTRUCTION, tier: workflow.tier, fields: workflow.inputs };
  return null;
}

/** What a solo run asks of routing. */
export function soloWork(record: RunRecord, item: SuiteEntry, suite: Suite, spec: SoloSpec): Work {
  return taskWork({ suite, suiteId: record.suiteId, agentId: item.settings.agentId, mode: record.mode, title: spec.title, instruction: spec.instruction, tier: spec.tier });
}

export async function driveSolo(kit: RunKit, record: RunRecord, state: Live, suite: Suite, item: SuiteEntry, spec: SoloSpec): Promise<RunOutcome> {
  if (state.abort.signal.aborted) return 'stopped';
  const { registry, routing } = kit.context;
  // M6b: a solo run routes at its own fresh session (checked before it clears its last result).
  const work = soloWork(record, item, suite, spec);
  const route = await routing.pick(work);
  await detectionOf(registry, route.agentId);
  const stepId = ONE_STEP_ID.task;
  // A resumed run starts its step again.
  removeResult(kit.dataDir, record.suiteId, record.id, stepId);
  kit.history.resultsOf(record).delete(stepId);
  const startedAt = kit.now();
  state.active.set(stepId, { startedAt, waitingFor: null });
  kit.emitRun(record);
  try {
    const setup = readSetup(kit.dataDir, record.suiteId);
    const row = record.record ? { ...record.record, fields: await kit.records.rowOf(record.suiteId, record.record) } : null;
    // M6d: the orchestrator alone, with its tools but no `message_agent`.
    const tools = orchestratorTools(kit, record, state, suite, { kind: 'step', stepId });
    const turn = await runSession(kit, {
      record,
      state,
      stepId,
      work,
      route,
      item,
      suite,
      setup,
      // A solo run is nobody's owner: it gets no reserved key or server.
      holder: { kind: 'task' },
      cleared: false,
      tools,
      prompt: taskPrompt({
        suite,
        task: { title: spec.title, prompt: spec.instruction },
        setup: setup.values,
        skipped: skippedNames(suite.declares, setup),
        appFiles: readAppFiles(item.folder),
        context: promptContextFor(kit.dataDir, item.folder),
        profile: kit.context.settings.get().company,
        inputs: record.inputs,
        fields: spec.fields,
        row,
        otherRuns: otherRunsOf(kit, record, suite),
        tools: { records: suite.collections.length > 0, actions: hasActions(tools) },
        item: await runItem(suite, { inputs: record.inputs, row }),
      }),
      label: `${suite.name} · ${spec.title}`,
      kind: 'step',
      retry: true,
    });
    // An approval or an action it stopped waiting on ends with the run.
    await settleCalls(state);
    if (state.abort.signal.aborted) return 'stopped';
    const error = turnError(turn);
    saveStep(kit, record, stepId, startedAt, {
      ok: error === null,
      summary: parseResultLine(turn.text)?.summary || null,
      error,
      usage: turn.usage,
      agentId: turn.route.agentId,
      model: turn.route.model ?? turn.reportedModel,
      route: turn.route,
    });
    return { ok: error === null, error };
  } finally {
    state.active.delete(stepId);
    kit.emitRun(record);
  }
}

function saveStep(
  kit: RunKit,
  record: RunRecord,
  stepId: string,
  startedAt: number,
  result: { ok: boolean; summary: string | null; error: string | null; usage: Omit<Usage, 'durationMs'>; model: string | null; agentId: AgentId; route: RouteInfo },
): void {
  const endedAt = kit.now();
  const step: StepResult & { route: RouteInfo } = {
    version: 1,
    stepId,
    agent: stepId,
    ok: result.ok,
    summary: result.summary,
    error: result.error,
    outputs: [],
    usage: { ...result.usage, durationMs: endedAt - startedAt },
    agentId: result.agentId,
    model: result.model,
    stepVersion: oneStepVersion('task'),
    startedAt,
    endedAt,
    route: result.route,
  };
  saveResult(kit.dataDir, record.suiteId, record.id, step);
  kit.history.resultsOf(record).set(stepId, step);
}
