import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { AgentSession } from '@halfdesk/agents';
import { scrub } from '@halfdesk/host';
import { parseResultLine, stepVersion, withheldFor, type EffectiveSafety, type Holder, type Suite, type RunRecord, type StepResult } from '@halfdesk/suite';
import type { AgentEvent, RouteInfo } from '@halfdesk/types';
import { scrubEvents } from '../agents/scrub-events';
import { allowBridgeTools, allowTools, isBridgeTool, type BridgeTool } from '../bridge';
import { openProxy } from '../mcp-proxy';
import type { Work } from '../routing';
import { subagentWork } from '../routing/work';
import { suiteLaunch } from '../suites/launch';
import { effectiveForRun } from './approve-all';
import { readSetup, type SetupFile } from '../suites/setup';
import type { SuiteEntry } from '../suites/store';
import { removeResult, saveResult } from './files';
import { openTranscript } from './transcript';
import { allowedCard, allowedRule, approvesAll, bindKit, cleared, noteAllowed, type GatePass } from './gates';
import { afterLimit, holdIfLimited } from './hold';
import { dashboardStarted, detectionOf, type Live, type RunKit, type StepOutcome } from './kit';
import { noteEdits } from './others';
import { actionTools } from '../actions/tools';
import { scheduleProposeTool } from './propose';
import { watchWrites } from './writes';

/** A subagent's turn as a step of its run (its locks, a fresh agent and its result file), and one turn of a fresh agent. */

/** A subagent's turn in a run (M6d: the run's steps are its subagents' turns). */
export interface TurnSpec {
  /** Its id in the run: `<agent>`, then `<agent>-2`… (`nextStepId`). */
  id: string;
  agent: string;
  /** The locks its `agents:` policy holds. */
  locks: string[];
}

/** A turn of a subagent, with the locks its policy holds. */
export function turnSpec(suite: Suite, agent: string, id: string): TurnSpec {
  return { id, agent, locks: suite.agentPolicies.find((item) => item.agent === agent)?.locks ?? [] };
}

export interface Turn {
  /** M6b: where the turn ran: the route `routing.session` handed it (the fallback's, after a retry). */
  route: RouteInfo;
  text: string;
  reportedModel: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
  turnEnd: Extract<AgentEvent, { type: 'turnEnd' }> | null;
  failure: string | null;
}

const add = (total: number | null, value: number | null) => (value === null ? total : (total ?? 0) + value);

/** Antigravity's own subagent tools (M5b spike): it has no switch, so a turn that starts one is stopped. */
const NATIVE_SUBAGENT_TOOLS = new Set(['invoke_subagent', 'run_workflow', 'swarm', 'define_subagent', 'manage_subagents']);
export const NATIVE_SUBAGENT_FAILURE = 'Antigravity started its own subagent; use message_agent instead.';

/** A gated subagent's agent file changed since its pin (D10): it doesn't run until the user confirms in the app. */
export const AGENT_CHANGED = "This subagent's instructions changed since you reviewed them; confirm the change in the app first.";
export const serverChanged = (name: string) => `The MCP server ${name} changed since you reviewed it; confirm the change in the app first.`;

/**
 * Why a subagent must not run now, or null: its pinned instructions changed, or a reserved MCP server it owns changed
 * (D10). It isn't started without the server either: the user confirms in the app first.
 */
export function ownerRefusal(effective: EffectiveSafety, agent: string): string | null {
  if (effective.changedAgents.has(agent)) return AGENT_CHANGED;
  const server = [...effective.changedServers].find((name) => effective.reservedServers.get(name) === `agent:${agent}`);
  return server ? serverChanged(server) : null;
}

/** Why a turn didn't succeed, or null when it ended with `RESULT: ok`. */
export function turnError(turn: Turn): string | null {
  if (turn.failure) return turn.failure;
  if (turn.turnEnd?.status !== 'completed') return turn.turnEnd?.error ?? 'The agent stopped before it finished.';
  const parsed = parseResultLine(turn.text);
  if (!parsed) return "The agent stopped without reporting a result, so Halfdesk can't tell whether it finished. Try again, or pick another model.";
  return parsed.ok ? null : parsed.summary || 'The agent reported that it failed.';
}

/**
 * The app's tools in a subagent's session (M5b): when the suite has collections, the `records_*` tools, which write to
 * this run's log as this step, and `schedule_propose`. M6d: tasks 2 and 3 add the `action_*` tools and the proxied MCP
 * servers.
 */
export function sessionTools(kit: RunKit, record: RunRecord, suite: Suite, stepId: string): BridgeTool[] {
  const records = suite.collections.length > 0 ? kit.records.tools(record.suiteId, { kind: 'step', runId: record.id, stepId }, { id: record.id, number: record.number }) : [];
  return [...records, ...actionTools(suite, kit.context, { kit, record, stepId }), scheduleProposeTool(kit, record)];
}

/** One subagent turn of an orchestrator run: its gate already passed (`pass`), and its own prompt. */
export async function runStep(
  kit: RunKit,
  options: {
    record: RunRecord;
    state: Live;
    suite: Suite;
    item: SuiteEntry;
    step: TurnSpec;
    turn: { pass: GatePass; prompt: string };
  },
): Promise<StepOutcome> {
  const { record, state, suite, item, step, turn: subagent } = options;
  const { dataDir, history, now } = kit;
  const { registry } = kit.context;
  const { signal } = state.abort;
  if (signal.aborted) return 'stopped';
  const pass = subagent.pass;

  let release = () => {};
  if (step.locks.length > 0) {
    state.active.set(step.id, { startedAt: null, waitingFor: null });
    try {
      release = await kit.locks.acquire(step.locks, suite.name, signal, (text) => {
        const active = state.active.get(step.id);
        if (active) active.waitingFor = text;
        kit.emitRun(record);
      });
    } catch (error) {
      state.active.delete(step.id);
      if (signal.aborted) return 'stopped';
      throw error;
    }
  }

  try {
    if (signal.aborted) return 'stopped';
    const agentFile = suite.agents.find((agent) => agent.name === step.agent);
    if (!agentFile) throw new Error(`There is no agents/${step.agent}.md.`);
    // M6b: each turn picks its agent and model at its own fresh session (checked before it clears its last result).
    const work = turnWork(record, item, suite, step.agent);
    const route = await kit.context.routing.pick(work);
    await detectionOf(registry, route.agentId);

    // A rerun starts clean: a killed step leaves no result, so "first missing" stays exact.
    removeResult(dataDir, record.suiteId, record.id, step.id);
    history.resultsOf(record).delete(step.id);
    const startedAt = now();
    state.active.set(step.id, { startedAt, waitingFor: null });
    kit.emitRun(record);

    const setup = readSetup(dataDir, record.suiteId);
    const turn = await runSession(kit, {
      record,
      state,
      stepId: step.id,
      work,
      route,
      item,
      suite,
      setup,
      holder: { kind: 'agent', name: step.agent },
      cleared: cleared(record, pass),
      tools: sessionTools(kit, record, suite, step.id),
      noSubagents: true,
      retry: true,
      prompt: subagent.prompt,
      label: `${suite.name} · ${step.id}`,
      kind: 'step',
    });
    if (signal.aborted) return 'stopped';

    const endedAt = now();
    const error = turnError(turn);
    const { agentId, model } = turn.route;
    const result: StepResult & { route: RouteInfo } = {
      version: 1,
      stepId: step.id,
      agent: step.agent,
      ok: error === null,
      summary: parseResultLine(turn.text)?.summary || null,
      error,
      outputs: [],
      usage: { ...turn.usage, durationMs: endedAt - startedAt },
      agentId,
      // The routed model, so estimates match it; what the agent reported when none is set.
      model: model ?? turn.reportedModel,
      stepVersion: stepVersion({ suite, agent: agentFile, agentId, model }),
      startedAt,
      endedAt,
      route: turn.route,
    };
    saveResult(dataDir, record.suiteId, record.id, result);
    history.resultsOf(record).set(step.id, result);
    return { result, text: turn.text };
  } finally {
    release();
    state.active.delete(step.id);
    kit.emitRun(record);
  }
}

/** What a subagent's turn in this run asks of routing. `models.preview` asks the same. */
export function turnWork(record: RunRecord, item: SuiteEntry, suite: Suite, agent: string): Work {
  return subagentWork({ suite, suiteId: record.suiteId, agentId: item.settings.agentId, mode: record.mode, agent });
}

interface SessionOptions {
  record: RunRecord;
  state: Live;
  stepId: string;
  /** What routing was asked, and its answer: the session runs on the route `routing.session` hands it. */
  work: Work;
  route: RouteInfo;
  item: SuiteEntry;
  suite: Suite;
  setup: SetupFile;
  prompt: string;
  label: string;
  kind: 'step' | 'coordinator';
  holder: Holder;
  /** The holder's gate is approved in this run (or none holds): it may have its own reservations. */
  cleared: boolean;
  /** The app's tools for this session, through the bridge. Their permission prompts are answered here, never shown. */
  tools?: BridgeTool[];
  /** The agent's own subagent tools off (orchestrator and subagent sessions). */
  noSubagents?: boolean;
  /** M6b: a turn that fails on the agent's usage limit runs once more on the fallback (subagent turns, solo runs). */
  retry?: boolean;
}

const newTurn = (route: RouteInfo): Turn => ({ route, text: '', reportedModel: null, usage: { inputTokens: null, outputTokens: null, costUsd: null }, turnEnd: null, failure: null });

/** Why a turn failed, as the agent said it (a usage limit keeps its `[usage_limit]` marker here). */
const failureOf = (turn: Turn) => (turn.turnEnd?.status === 'failed' ? turn.turnEnd.error : turn.failure);

/**
 * One turn of a fresh agent: streams its events (scrubbed of stored key values), turns its requests into the run's,
 * and closes it. The session gets what its holder may have (M5b D8): every reserved key and MCP server is left out
 * except the holder's own once `cleared`, and a dashboard-started run never puts a reserved key in an agent's env.
 * M6d: its MCP servers reach it only through the run's proxy (`openProxy`), which gates each tool call; the agent's own
 * permission requests for those tools are answered allow, as the bridge's are.
 */
export async function runSession(kit: RunKit, options: SessionOptions): Promise<Turn> {
  const { record, state } = options;
  // M6: a scheduled run holds before any agent turn while a plan window of its agent is used up (callers see the run stopped).
  if (holdIfLimited(kit, record, state, options.route.agentId)) return { ...newTurn(options.route), failure: record.held?.reason ?? 'The run is held.' };
  const turn = await kit.context.routing.session(options.work, options.route, (route) => runTurn(kit, options, route), options.retry ? failureOf : undefined);
  // M6: the agent's usage limit (after any retry on the fallback) holds a scheduled run (this turn runs again after the
  // reset) and words a run you started's error.
  if (turn.turnEnd?.status === 'failed') turn.turnEnd = { ...turn.turnEnd, error: afterLimit(kit, record, state, turn.turnEnd.error, turn.route.agentId) };
  return turn;
}

/** The turn itself, on the route it was given: everything that depends on the agent reads it from `route`. */
async function runTurn(kit: RunKit, options: SessionOptions, route: RouteInfo): Promise<Turn> {
  const { record, state, stepId, item, suite, setup, prompt, label, kind, holder, tools, noSubagents } = options;
  const { agentId, model } = route;
  const { context } = kit;
  const { signal } = state.abort;
  const turn = newTurn(route);
  bindKit(kit);
  const detection = await detectionOf(context.registry, agentId);
  state.routes.set(stepId, route);
  kit.emitRun(record);

  const cwd = realpathSync.native(item.folder);
  const effective = await effectiveForRun(kit, record, suite);
  const reserved = { keys: effective.reservedKeys, servers: effective.reservedServers };
  const withheld = withheldFor(reserved, holder, options.cleared);
  const withhold = { keys: dashboardStarted(record) ? [...reserved.keys.keys()] : withheld.keys, servers: withheld.servers };
  // A session left holding any reserved key or server runs no hook: hooks are files anyone with write access can change.
  const holds = [...reserved.keys.keys()].some((key) => !withhold.keys.includes(key)) || [...reserved.servers.keys()].some((server) => !withhold.servers.includes(server));
  // Key values are read here and go only into the agent's environment and its MCP servers.
  const { launch, problems } = await suiteLaunch({
    folder: cwd,
    declares: suite.declares,
    setup,
    keychain: context.keychain,
    withhold,
    withHooks: !holds,
    sharedServers: context.settings.get().mcpServers,
    ...(kit.connect.authHeader ? { authHeader: kit.connect.authHeader } : {}),
  });
  if (problems.length > 0) {
    turn.failure = `${kind === 'step' ? 'The step' : 'The orchestrator'} can't start: ${problems.join(' ')}`;
    return turn;
  }
  const secrets = await kit.secrets.live(record.suiteId);
  const access = tools ? (await context.bridge()).open({ label: `run:${record.id}:${stepId}`, tools }) : null;
  // The suite's servers, resolved with their keys, stay in the orchestrator: the agent gets the proxy's endpoints.
  const proxy = await openProxy(context, {
    suiteId: record.suiteId,
    suite,
    folder: cwd,
    upstreams: launch.mcpServers,
    label: `run:${record.id}:${stepId}`,
    run: { kit, record, state },
    effective,
  }).catch((error: unknown) => {
    access?.close();
    throw error;
  });
  const mcpServers = [...(access ? [access.launch] : []), ...proxy.servers];
  const noteWrites = watchWrites(record.suiteId, cwd);
  let session: AgentSession;
  try {
    session = await context.registry.adapter(agentId).start(detection, {
      cwd,
      mode: record.mode,
      model,
      effort: route.effort ?? null,
      persist: false,
      ...(Object.keys(launch.env).length > 0 ? { env: launch.env } : {}),
      ...(mcpServers.length > 0 ? { mcpServers } : {}),
      ...(launch.hooks ? { hooks: launch.hooks } : {}),
      ...(noSubagents ? { noSubagents: true } : {}),
    });
  } catch (error) {
    access?.close();
    await proxy.close();
    throw error;
  }
  const working = context.activity.start({ kind, agentId, suiteId: record.suiteId, label, modelLabel: route.modelLabel, model: route.model, runId: record.id, stepId });
  // What this agent says and does, kept for the Agents panel (scrubbed as it's emitted).
  const transcript = openTranscript(kit.dataDir, record.suiteId, record.id, stepId);
  const closeOnStop = () => void session.close().catch(() => {});
  signal.addEventListener('abort', closeOnStop, { once: true });
  let exited!: () => void;
  const exit = new Promise<void>((resolve) => (exited = resolve));
  const dropRequest = (agentRequestId: string) => {
    state.requests = state.requests.filter((entry) => !(entry.session === session && entry.agentRequestId === agentRequestId));
  };
  const ownId = () => `${stepId}:${randomUUID().slice(0, 8)}`;
  const isOwnTool = (toolName: string) => (!!tools && isBridgeTool(agentId, toolName, tools)) || proxy.owns(agentId, toolName);
  const track = (request: Parameters<typeof state.requests.push>[0]['request'], agentRequestId: string) => {
    state.requests.push({ request, session, agentRequestId, answer: (reply) => session.answer(agentRequestId, reply) });
    kit.emitRun(record);
  };

  // The run's own id for each agent request, so its card, the live stream and the transcript name it alike.
  const runIds = new Map<string, string>();
  const runIdOf = (agentRequestId: string) => {
    const id = runIds.get(agentRequestId) ?? ownId();
    runIds.set(agentRequestId, id);
    return id;
  };

  const clean = scrubEvents(secrets);
  const show = (events: AgentEvent[]) => {
    for (const event of events) {
      transcript.add(event);
      context.emit({ name: 'runs.event', payload: { runId: record.id, suiteId: record.suiteId, event: { type: 'agent', stepId, event } } });
    }
  };
  const off = session.onEvent((event) => {
    if (event.type === 'permission' && isOwnTool(event.toolName)) return;
    noteEdits(state, event, cwd, record.suiteId);
    show(clean.push('requestId' in event ? { ...event, requestId: runIdOf(event.requestId) } : event));
    // Text after a tool call is a new message (Codex sends one per message, with no line break between them),
    // so it starts on a new line and the closing RESULT line stays at the start of one.
    if ((event.type === 'tool' || event.type === 'permission') && turn.text && !turn.text.endsWith('\n')) turn.text += '\n';
    switch (event.type) {
      case 'started':
        turn.reportedModel = event.model;
        break;
      case 'text':
        turn.text += event.delta;
        break;
      case 'tool':
        if (noSubagents && agentId === 'antigravity' && NATIVE_SUBAGENT_TOOLS.has(event.name) && !turn.failure) {
          turn.failure = NATIVE_SUBAGENT_FAILURE;
          void session.interrupt().catch(() => {});
        }
        break;
      case 'usage':
        turn.usage.inputTokens = add(turn.usage.inputTokens, event.inputTokens);
        turn.usage.outputTokens = add(turn.usage.outputTokens, event.outputTokens);
        turn.usage.costUsd = add(turn.usage.costUsd, event.costUsd);
        break;
      case 'permission': {
        const { requestId, toolName, kind: toolKind, title, detail, paths } = event;
        // M9: one the suite's "Allowed without asking" covers is answered the same way, with the rule's label.
        const rule = approvesAll(record) ? null : allowedRule(kit, record, { toolName, kind: toolKind, detail });
        if (approvesAll(record) || rule) {
          // "Approve everything": answered Allow at once, as the bridge tools are, and kept in the run's actions. No card.
          session.answer(requestId, { type: 'permission', decision: 'allow' }).catch(() => {
            // The request was withdrawn (the turn ended or was stopped): nothing to answer.
          });
          const allowed = rule ? allowedCard(runIdOf(requestId), { toolName, title, detail }, rule) : { requestId: runIdOf(requestId), target: `tool:${toolName}`, title, detail };
          noteAllowed(kit, record, allowed, secrets());
          break;
        }
        const callKind = event.callKind ? { callKind: event.callKind } : {};
        track({ type: 'permission', requestId: runIdOf(requestId), stepId, toolName, kind: toolKind, title, detail, paths, ...callKind }, requestId);
        break;
      }
      // A question always waits for the user, even with "Approve everything": its answer is the user's own words.
      case 'question':
        track({ type: 'question', requestId: runIdOf(event.requestId), stepId, questions: event.questions }, event.requestId);
        break;
      case 'requestCancelled':
        dropRequest(event.requestId);
        kit.emitRun(record);
        break;
      case 'turnEnd':
        turn.turnEnd = event;
        break;
      case 'exit':
        exited();
        break;
    }
  });
  // After our own listener: the first subscriber gets the events queued at start.
  const offTools = tools ? allowBridgeTools(session, tools) : () => {};
  const offProxied = allowTools(session, (toolName) => proxy.owns(agentId, toolName));

  try {
    if (!signal.aborted) await Promise.race([session.prompt(prompt), exit]);
  } catch (error) {
    turn.failure ??= (error as Error).message;
  } finally {
    signal.removeEventListener('abort', closeOnStop);
    await session.close().catch(() => {});
    noteWrites();
    off();
    offTools();
    offProxied();
    access?.close();
    await proxy.close();
    working();
    show(clean.rest());
    transcript.close();
    state.requests = state.requests.filter((entry) => entry.session !== session);
  }
  // What is saved, shown or passed on from here keeps no stored key value. (The registry notes its plan readings.)
  turn.text = scrub(turn.text, secrets());
  return turn;
}
