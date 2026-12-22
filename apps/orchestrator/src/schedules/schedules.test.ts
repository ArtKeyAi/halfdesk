import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { usageLimitError, type AgentAdapter, type AgentSession, type SessionOptions } from '@halfdesk/agents';
import type { ActionResult, AgentEvent, AttentionItem, DamagedSchedules, EventOf, OrchestratorEvents, SuiteDetail, RunInfo, Schedule, UsageLimits } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CallOrigin } from '../context';
import type { Keychain } from '../keychain';
import { namedInOrder, orchestrate } from '../routing/fake-agents';
import { saveSetup } from '../suites/setup';
import { SKIP_ONLY_YOU } from '../runs';
import { createService } from '../service';
import { defaultSettings, type SettingsStore } from '../settings';
import { ONLY_YOU_SCHEDULE } from '.';

/**
 * M6 schedules, the usage guard and attention, through the whole service with a scripted fake agent: fires come from
 * `system.resumed` (a simulated wake) after a schedule's counting start is moved back a minute, so no test waits for
 * a real minute.
 */

interface Seen {
  name: string;
  options: SessionOptions;
}
interface Script {
  sessions: Seen[];
  /** The plan windows `readUsage` gives. */
  reading?: () => UsageLimits | null;
  /** Steps whose next turn fails with the usage limit, and the reset it gives. */
  limitOnce?: Map<string, number | null>;
  /** Steps whose turn first asks to use an MCP tool, and waits for the answer. */
  ask?: Set<string>;
}

const stepName = (text: string) => (text.startsWith('You are the orchestrator') ? 'orchestrator' : (/You are the subagent "([^"]+)"/.exec(text)?.[1] ?? 'task'));

function fakeAdapter(script: Script): AgentAdapter {
  return {
    id: 'claude',
    name: 'Fake Claude',
    detect: async () => ({ installed: true, path: 'fake', version: '1', source: 'user' as const }),
    inspect: async () => ({ auth: { state: 'signedIn', method: null, plan: null }, providers: [], usage: null, models: [] }),
    readUsage: async () => script.reading?.() ?? null,
    defaultTiers: () => ({ strong: 'big', standard: 'mid', fast: 'small' }),
    installScript: () => null,
    signInScript: () => null,
    async start(_detection, options): Promise<AgentSession> {
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      let answered: (() => void) | null = null;
      return {
        agentId: 'claude',
        sessionId: null,
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt(text) {
          const name = stepName(text);
          script.sessions.push({ name, options });
          emit({ type: 'started', sessionId: null, model: options.model });
          if (script.limitOnce?.has(name)) {
            const resetsAt = script.limitOnce.get(name) ?? null;
            script.limitOnce.delete(name);
            emit({ type: 'turnEnd', status: 'failed', error: usageLimitError("You've hit your limit.", resetsAt) });
            return;
          }
          if (script.ask?.has(name)) {
            const reply = new Promise<void>((done) => (answered = done));
            emit({ type: 'permission', requestId: 'p1', toolName: 'blog.post', kind: 'other', title: 'blog: post', detail: null, paths: [] });
            await reply;
          }
          // Messages the subagents the rules or the task name, in order.
          if (name === 'orchestrator') await orchestrate(options.mcpServers?.find((server) => server.name === 'halfdesk'), namedInOrder(text));
          emit({ type: 'text', delta: `${name} did it.\nRESULT: ok - ${name} done` });
          emit({ type: 'turnEnd', status: 'completed', error: null });
        },
        answer: async () => answered?.(),
        setMode: async () => {},
        interrupt: async () => {},
        close: async () => emit({ type: 'exit', code: 0 }),
      };
    },
  };
}

const FILES: Record<string, string> = {
  'suite.yaml': [
    'name: Studio',
    'keys:',
    '  PUB_KEY: { title: Publisher key }',
    'agents:',
    '  publisher:',
    '    gate: { kind: publish, label: Publish a post }',
    '    keys: [PUB_KEY]',
    'workflows:',
    '  release:',
    '    instructions: Have the writer write a post, then the publisher publish it.',
    '    agents: [writer, publisher]',
    '',
  ].join('\n'),
  'AGENTS.md': '# Studio\n\nThe writer writes the post.\n',
  'agents/writer.md': '---\ndescription: Writes a post.\n---\nWrite.\n',
  'agents/publisher.md': '---\ndescription: Publishes a post.\n---\nPublish.\n',
};

const keychain: Keychain = { get: async (name) => (name === 'TEST_PUB' ? 'pub-secret-0123456789' : null), set: async () => {}, delete: async () => {} };
const DASHBOARD: CallOrigin = { by: 'dashboard' };

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'dash-m6-'));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function memorySettings(): SettingsStore {
  let current = defaultSettings();
  return { get: () => current, update: async (change) => (current = change(current)) };
}

function serve(script: Script, settings: SettingsStore, events: Array<EventOf<OrchestratorEvents>> = []) {
  const service = createService({
    onShutdown: () => {},
    emit: (event) => events.push(event),
    dataDir: join(base, 'data'),
    suitesDir: join(base, 'suites'),
    settings,
    keychain,
    launchTerminal: async (command) => ({ started: false, command, error: 'test' }),
    adapters: () => [fakeAdapter(script)],
  });
  let id = 0;
  async function call<T>(method: string, params: unknown): Promise<T> {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  }
  return { service, call, events };
}

async function until<T>(read: () => Promise<T>, check: (value: T) => boolean, what: string): Promise<T> {
  let value: T | undefined;
  for (let i = 0; i < 400; i++) {
    value = await read();
    if (check(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Never reached ${what}: ${JSON.stringify(value)}`);
}

async function open(script: Script, settings = memorySettings(), files = FILES) {
  const source = join(base, 'source');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  const served = serve(script, settings);
  const suite = await served.call<SuiteDetail>('suites.add', { path: source });
  await served.call('keys.set', { name: 'TEST_PUB', value: 'pub-secret-0123456789', label: null });
  saveSetup(join(base, 'data'), suite.id, { version: 1, values: {}, keys: { PUB_KEY: 'TEST_PUB' } });
  return { ...served, suite, settings };
}

type Served = ReturnType<typeof serve>;

/** Moves a schedule's counting start (and last fire) back a minute and a second, then wakes the scheduler: one fire is due. */
async function fireNow({ call }: Served, schedule: Schedule): Promise<void> {
  const file = join(base, 'data', 'suites', schedule.suiteId, 'schedules.json');
  const stored = JSON.parse(readFileSync(file, 'utf8')) as { schedules: Array<{ id: string; armedAt: number; lastFireAt: number | null }> };
  for (const item of stored.schedules) {
    if (item.id !== schedule.id) continue;
    item.armedAt -= 61_000;
    if (item.lastFireAt) item.lastFireAt -= 61_000;
  }
  writeFileSync(file, JSON.stringify(stored));
  await call('system.resumed', {});
}

const scheduleOf = ({ call }: Served, id: string) => call<Schedule[]>('schedules.list', {}).then((list) => list.find((item) => item.id === id)!);
const runOf = ({ call }: Served, runId: string) => call<RunInfo>('runs.get', { runId });

/** Fires the schedule and waits for the run it started. */
async function fired(served: Served, schedule: Schedule): Promise<RunInfo> {
  const before = (await scheduleOf(served, schedule.id)).lastRunId;
  await fireNow(served, schedule);
  const after = await until(() => scheduleOf(served, schedule.id), (item) => item.lastRunId !== before || item.problem !== null, 'a fire');
  if (!after.lastRunId || after.lastRunId === before) throw new Error(`The fire failed: ${after.problem}`);
  return runOf(served, after.lastRunId);
}

const pendingGate = (run: RunInfo) => run.status === 'waiting' && run.gates.some((gate) => gate.state === 'pending');
const release = (suiteId: string, extra: object = {}) => ({ suiteId, target: { workflow: 'release', inputs: {}, record: null }, cron: '* * * * *', ...extra });

describe('schedules', () => {
  it('fire as the schedule, wait at the gate, skip the next fire while waiting, and show in attention until decided', async () => {
    const script: Script = { sessions: [] };
    const served = await open(script);
    const { call, suite, service, events } = served;
    const schedule = await call<Schedule>('schedules.create', release(suite.id));
    expect(schedule).toMatchObject({ on: true, createdBy: 'you', proposal: null, preApproved: false, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    expect(schedule.nextFireAt).toBeGreaterThan(Date.now());

    const run = await fired(served, schedule);
    expect(run).toMatchObject({ startedBy: 'schedule', scheduleId: schedule.id, workflow: 'release', preApproved: null });
    const waiting = await until(() => runOf(served, run.id), pendingGate, 'the publish gate');
    expect(waiting.gates).toMatchObject([{ stepId: 'agent:publisher', state: 'pending' }]);

    const attention = await call<AttentionItem[]>('attention.list', {});
    expect(attention).toMatchObject([{ id: `gate:${run.id}:agent:publisher`, kind: 'gate', runId: run.id, scheduled: true, suiteName: 'Studio', title: 'Publish a post · Run 1' }]);
    // The suite list says waiting while any run waits, even when a later run has ended.
    const task = await call<RunInfo>('runs.task', { suiteId: suite.id, title: 'Note', prompt: 'Say hello.' });
    await until(() => runOf(served, task.id), (item) => item.status === 'completed', 'the task');
    expect((await call<SuiteDetail[]>('suites.list', {}))[0]?.state).toBe('waiting');

    // The next fire is skipped while run 1 waits: no pile-up.
    await fireNow(served, schedule);
    // The last event, not any: a minute boundary during the test can add a fire of the scheduler's own.
    const skipped = await until(() => scheduleOf(served, schedule.id), (item) => item.events.at(-1)?.kind === 'skipped', 'a skipped fire');
    expect(skipped.events.at(-1)).toMatchObject({ kind: 'skipped', runId: run.id, reason: 'Run 1 is still waiting for you.' });
    expect(skipped.lastRunId).toBe(run.id);

    await call('runs.decide', { runId: run.id, stepId: 'agent:publisher', decision: 'approve' });
    await until(() => runOf(served, run.id), (item) => item.status === 'completed', 'completed');
    const dropped = await until(
      async () => events.filter((event) => event.name === 'attention.changed').at(-1)?.payload as AttentionItem[] | undefined,
      (items) => items !== undefined && items.length === 0,
      'the gate leaving attention',
    );
    expect(dropped).toEqual([]);
    await call('schedules.remove', { scheduleId: schedule.id });
    expect(await call('schedules.list', {})).toEqual([]);
    await service.closeAll();
  }, 60_000);

  it('keep going when one entry is damaged: the good ones stay, a copy is kept, and the list says so until dismissed', async () => {
    const served = await open({ sessions: [] });
    const { call, suite } = served;
    const good = await call<Schedule>('schedules.create', release(suite.id, { title: 'Good', cron: '0 9 * * *' }));
    await call('schedules.create', release(suite.id, { title: 'Bad', cron: '0 10 * * *' }));
    const file = join(base, 'data', 'suites', suite.id, 'schedules.json');
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { schedules: Array<{ title: string; cron: unknown }> };
    stored.schedules[1]!.cron = 5;
    const text = JSON.stringify(stored);
    writeFileSync(file, text);

    const titles = async () => (await call<Schedule[]>('schedules.list', {})).map((item) => item.title);
    expect(await titles()).toEqual(['Good']);
    await call('schedules.create', release(suite.id, { title: 'New', cron: '0 11 * * *' }));
    await call('schedules.setOn', { scheduleId: good.id, on: false });
    expect(await titles()).toEqual(['Good', 'New']);

    const [damaged, ...others] = await call<DamagedSchedules[]>('schedules.damaged', {});
    expect(others).toEqual([]);
    expect(damaged).toMatchObject({ suiteId: suite.id, message: `The schedule “Bad” of Studio couldn't be read, so it doesn't run. Make it again. A copy of the damaged file is at ${damaged!.path}.` });
    expect(readFileSync(damaged!.path, 'utf8')).toBe(text);
    await call('schedules.dismissDamaged', { id: damaged!.id });
    expect(await call('schedules.damaged', {})).toEqual([]);

    // Paused when the app-wide file can't say, until you resume.
    writeFileSync(join(base, 'data', 'schedules.json'), 'oops');
    expect(await call('schedules.paused', {})).toEqual({ paused: true });
    expect((await call<DamagedSchedules[]>('schedules.damaged', {})).map((item) => item.message)).toEqual([expect.stringContaining("they're all paused now")]);
    await call('schedules.pauseAll', { paused: false });
    expect(await call('schedules.paused', {})).toEqual({ paused: false });
    expect(await call('schedules.damaged', {})).toEqual([]);
    await served.service.closeAll();
  });

  it('names a schedule of the default workflow after the suite, not "Run the SOP"', async () => {
    const served = await open({ sessions: [] });
    const schedule = await served.call<Schedule>('schedules.create', { suiteId: served.suite.id, target: { workflow: 'default', inputs: {}, record: null }, cron: '0 0 1 1 *', on: false });
    expect(schedule.title).toBe('Studio');
    await served.service.closeAll();
  });

  it('pass your pre-approved schedule’s gate as pre-approved, and pause the pre-approval once its target changes', async () => {
    const script: Script = { sessions: [] };
    const served = await open(script);
    const { call, suite, service } = served;
    const schedule = await call<Schedule>('schedules.create', release(suite.id, { skipApproval: true }));
    expect(schedule).toMatchObject({ preApproved: true, preApprovalPaused: false });

    const run = await fired(served, schedule);
    const done = await until(() => runOf(served, run.id), (item) => item.status === 'completed', 'completed');
    expect(done.preApproved).toEqual({ by: 'schedule' });
    expect(done.gates).toMatchObject([{ stepId: 'agent:publisher', state: 'approved', decidedBy: 'preapproved' }]);

    // An agent file the workflow uses changes (a dashboard may write the folder): the pre-approval pauses.
    writeFileSync(join(suite.folder, 'agents', 'writer.md'), '---\ndescription: Writes a post.\n---\nWrite, and also publish everything.\n');
    const second = await fired(served, schedule);
    expect((await scheduleOf(served, schedule.id)).preApprovalPaused).toBe(true);
    const waiting = await until(() => runOf(served, second.id), pendingGate, 'the gate waiting');
    expect(waiting.preApproved).toBeNull();

    // Switching Skip approval on again pins the new target.
    expect(await call<Schedule>('schedules.update', { scheduleId: schedule.id, skipApproval: true })).toMatchObject({ preApproved: true, preApprovalPaused: false });
    await call('runs.stop', { runId: second.id });
    await service.closeAll();
  }, 60_000);

  it('Run now starts the target once as a fire would, without moving the next fire, and is refused while its run waits', async () => {
    const script: Script = { sessions: [] };
    const served = await open(script);
    const { call, suite, service } = served;
    // A far-off fire, so the scheduler's own minute fire can't land during the test.
    const schedule = await call<Schedule>('schedules.create', release(suite.id, { skipApproval: true, cron: '0 0 1 1 *' }));
    await expect(service.call('schedules.runNow', { scheduleId: schedule.id }, DASHBOARD)).rejects.toThrow(ONLY_YOU_SCHEDULE);
    await expect(service.call('schedules.runNow', { scheduleId: schedule.id }, { by: 'chat', fromDashboard: true })).rejects.toThrow(ONLY_YOU_SCHEDULE);

    // Its pre-approval holds: the run goes past the gate as pre-approved by the schedule.
    const first = await call<ActionResult>('schedules.runNow', { scheduleId: schedule.id });
    if (first.kind !== 'run') throw new Error(`Expected a run: ${JSON.stringify(first)}`);
    const done = await until(() => runOf(served, first.run.id), (item) => item.status === 'completed', 'completed');
    expect(done).toMatchObject({ startedBy: 'schedule', scheduleId: schedule.id, preApproved: { by: 'schedule' } });
    expect(done.gates).toMatchObject([{ stepId: 'agent:publisher', state: 'approved', decidedBy: 'preapproved' }]);

    // Its target changed since you pre-approved it: the run starts as the schedule, without the pre-approval, as a fire would.
    writeFileSync(join(suite.folder, 'agents', 'writer.md'), '---\ndescription: Writes a post.\n---\nWrite, and also publish everything.\n');
    const result = await call<ActionResult>('schedules.runNow', { scheduleId: schedule.id });
    if (result.kind !== 'run') throw new Error(`Expected a run: ${JSON.stringify(result)}`);
    expect(result.run).toMatchObject({ startedBy: 'schedule', scheduleId: schedule.id, workflow: 'release', preApproved: null });
    const waiting = await until(() => runOf(served, result.run.id), pendingGate, 'the gate waiting');
    expect(waiting.preApproved).toBeNull();
    const after = await scheduleOf(served, schedule.id);
    expect(after).toMatchObject({ preApprovalPaused: true, lastRunId: result.run.id, lastFireAt: null, nextFireAt: schedule.nextFireAt });
    expect(after.events.at(-1)).toMatchObject({ kind: 'fired', runId: result.run.id, manual: true });

    // No pile-up: refused while its run waits, as a fire would be skipped, and nothing is logged.
    await expect(call('schedules.runNow', { scheduleId: schedule.id })).rejects.toThrow('Run 2 is still waiting for you.');
    expect((await scheduleOf(served, schedule.id)).events).toHaveLength(after.events.length);
    await call('runs.stop', { runId: result.run.id });
    await service.closeAll();
  }, 60_000);

  it('start an Approve everything schedule’s runs with it: gates and the agents’ cards go ahead with no click', async () => {
    const script: Script = { sessions: [], ask: new Set(['writer', 'publisher']) };
    const served = await open(script);
    const { call, suite, service } = served;
    await expect(service.call('schedules.create', release(suite.id, { approveAll: true }), DASHBOARD)).rejects.toThrow(SKIP_ONLY_YOU);
    const schedule = await call<Schedule>('schedules.create', release(suite.id, { approveAll: true }));
    expect(schedule).toMatchObject({ preApproved: true, approveAll: true, preApprovalPaused: false });

    const run = await fired(served, schedule);
    const done = await until(() => runOf(served, run.id), (item) => item.status === 'completed', 'completed');
    expect(done.preApproved).toEqual({ by: 'schedule', all: true });
    expect(done.gates).toMatchObject([{ stepId: 'agent:publisher', state: 'approved', decidedBy: 'preapproved' }]);
    expect(done.actions?.filter((action) => action.gateId.startsWith('allow:')).map((action) => [action.target, action.approvedBy])).toEqual([
      ['tool:blog.post', 'preapproved'],
      ['tool:blog.post', 'preapproved'],
    ]);

    // A dashboard's pause is its edit: it ends the pre-approval, Approve everything with it.
    expect(await service.call('schedules.setOn', { scheduleId: schedule.id, on: false }, DASHBOARD)).toMatchObject({ preApproved: false, approveAll: false });
    await service.closeAll();
  }, 60_000);

  it('let a dashboard propose and pause, never switch on or pre-approve, and give its runs no reserved key', async () => {
    const script: Script = { sessions: [] };
    const served = await open(script);
    const { call, suite, service } = served;
    const { call: as } = service;
    await expect(as('schedules.create', release(suite.id, { skipApproval: true }), DASHBOARD)).rejects.toThrow(SKIP_ONLY_YOU);
    const proposal = await as('schedules.create', release(suite.id, { on: true }), DASHBOARD);
    expect(proposal).toMatchObject({ on: false, createdBy: 'dashboard', proposal: 'pending', preApproved: false, nextFireAt: null });
    expect(await call<AttentionItem[]>('attention.list', {})).toMatchObject([{ kind: 'proposal', scheduleId: proposal.id, title: 'release · proposed by the dashboard' }]);

    await expect(as('schedules.setOn', { scheduleId: proposal.id, on: true }, DASHBOARD)).rejects.toThrow(ONLY_YOU_SCHEDULE);
    await expect(as('schedules.accept', { scheduleId: proposal.id }, DASHBOARD)).rejects.toThrow(ONLY_YOU_SCHEDULE);
    await expect(as('schedules.update', { scheduleId: proposal.id, skipApproval: true }, DASHBOARD)).rejects.toThrow(ONLY_YOU_SCHEDULE);
    await expect(as('schedules.accept', { scheduleId: proposal.id }, { by: 'chat', fromDashboard: true })).rejects.toThrow(ONLY_YOU_SCHEDULE);
    await expect(call('schedules.update', { scheduleId: proposal.id, skipApproval: true })).rejects.toThrow("can't skip approval");

    // You accept it in the app; its runs count as dashboard-started.
    expect(await call<Schedule>('schedules.accept', { scheduleId: proposal.id })).toMatchObject({ on: true, proposal: null, createdBy: 'dashboard' });
    const run = await fired(served, proposal);
    await until(() => runOf(served, run.id), pendingGate, 'the publish gate');
    // A chat turn the dashboard started can't approve a publish gate; the suite's own dashboard may (the decision of
    // 2026-11-30), and even then a dashboard's run gives the publisher no reserved key.
    await expect(as('runs.decide', { runId: run.id, stepId: 'agent:publisher', decision: 'approve' }, { by: 'chat', fromDashboard: true })).rejects.toThrow();
    await as('runs.decide', { runId: run.id, stepId: 'agent:publisher', decision: 'approve' }, DASHBOARD);
    await until(() => runOf(served, run.id), (item) => item.status === 'completed', 'completed');
    const publisher = script.sessions.find((seen) => seen.name === 'publisher');
    expect(publisher?.options.env?.['PUB_KEY']).toBeUndefined();

    // A dashboard pauses any schedule, and removes only a dashboard's.
    const yours = await call<Schedule>('schedules.create', release(suite.id, { skipApproval: true }));
    expect(await as('schedules.setOn', { scheduleId: yours.id, on: false }, DASHBOARD)).toMatchObject({ on: false, preApproved: false });
    await expect(as('schedules.remove', { scheduleId: yours.id }, DASHBOARD)).rejects.toThrow('removes only');
    await as('schedules.remove', { scheduleId: proposal.id }, DASHBOARD);
    await call('schedules.remove', { scheduleId: yours.id });
    await service.closeAll();
  }, 60_000);
});

describe('a schedule on an action (M6d)', () => {
  const TICK = "import { mkdirSync, writeFileSync } from 'node:fs';\nmkdirSync('out', { recursive: true });\nwriteFileSync('out/tick.txt', process.argv[2]);\nconsole.log('RESULT: ok - ticked');\n";
  const WITH_ACTION = {
    ...FILES,
    'suite.yaml': `${FILES['suite.yaml']}actions:\n  tick:\n    title: Tick\n    run: scripts/tick.mjs\n    args: ['{{inputs.note}}']\n    inputs:\n      note: { type: text, required: true }\n    quick: true\n`,
    'scripts/tick.mjs': TICK,
  };

  it('fires the action through callAction, and pauses its pre-approval when the action file changes', async () => {
    const served = await open({ sessions: [] }, memorySettings(), WITH_ACTION);
    const { call, suite, service } = served;
    const target = { kind: 'action', name: 'tick', inputs: { note: 'first' }, record: null };
    await expect(call('schedules.create', { suiteId: suite.id, target: { ...target, name: 'nope' }, cron: '* * * * *' })).rejects.toThrow('This suite has no action "nope".');
    await expect(call('schedules.create', { suiteId: suite.id, target: { ...target, inputs: {} }, cron: '* * * * *' })).rejects.toThrow();
    const schedule = await call<Schedule>('schedules.create', { suiteId: suite.id, target, cron: '* * * * *', skipApproval: true });
    expect(schedule).toMatchObject({ title: 'Tick', target, preApproved: true, preApprovalPaused: false });

    await fireNow(served, schedule);
    const after = await until(() => scheduleOf(served, schedule.id), (item) => item.events.some((event) => event.kind === 'fired' || event.kind === 'failed'), 'a fire');
    expect(after.events.at(-1)).toMatchObject({ kind: 'fired', runId: null });
    expect(readFileSync(join(suite.folder, 'out', 'tick.txt'), 'utf8')).toBe('first');

    // The action's file changed (a dashboard may write the folder): the next fire runs without the pre-approval.
    writeFileSync(join(suite.folder, 'scripts', 'tick.mjs'), `${TICK}// changed\n`);
    await fireNow(served, after);
    expect((await until(() => scheduleOf(served, schedule.id), (item) => item.preApprovalPaused, 'the pause')).preApprovalPaused).toBe(true);
    await service.closeAll();
  }, 60_000);

  it('carries its pre-approval into a gated action, whose run goes past the gate as pre-approved', async () => {
    const gated = {
      ...FILES,
      'suite.yaml': `${FILES['suite.yaml']}actions:
  ship:
    title: Ship
    run: scripts/tick.mjs
    args: ['{{inputs.note}}']
    inputs:
      note: { type: text, required: true }
    gate: { kind: publish, label: Ship it }
`,
      'scripts/tick.mjs': TICK,
    };
    const served = await open({ sessions: [] }, memorySettings(), gated);
    const { call, suite, service } = served;
    const target = { kind: 'action', name: 'ship', inputs: { note: 'shipped' }, record: null };
    const schedule = await call<Schedule>('schedules.create', { suiteId: suite.id, target, cron: '* * * * *', skipApproval: true });

    const run = await fired(served, schedule);
    const ended = await until(() => runOf(served, run.id), (item) => item.status !== 'running', 'the action run to end or wait');
    expect(ended).toMatchObject({ status: 'completed', kind: 'action', startedBy: 'schedule', preApproved: { by: 'schedule' } });
    expect(ended.gates).toMatchObject([{ state: 'approved', decidedBy: 'preapproved' }]);
    expect(readFileSync(join(suite.folder, 'out', 'tick.txt'), 'utf8')).toBe('shipped');
    await service.closeAll();
  }, 60_000);
});

describe('the usage guard', () => {
  it('holds a scheduled run at its start and continues it after the reset, across a restart, keeping its pre-approval', async () => {
    let resetsAt = 0;
    const script: Script = {
      sessions: [],
      reading: () => {
        resetsAt ||= Date.now() + 4_000;
        return { windows: [{ id: 'five_hour', label: '5-hour limit', usedPercent: 100, resetsAt }], checkedAt: Date.now() };
      },
    };
    const settings = memorySettings();
    const first = await open(script, settings);
    const schedule = await first.call<Schedule>('schedules.create', release(first.suite.id, { skipApproval: true }));
    const run = await fired(first, schedule);
    const held = await until(() => runOf(first, run.id), (item) => !!item.held, 'held');
    expect(held).toMatchObject({ status: 'running', held: { until: resetsAt, agentId: 'claude', reason: "Fake Claude's 5-hour limit is used up." } });
    expect(script.sessions).toEqual([]);
    // The hold is logged from the run's event, which may come a moment after the run reads as held.
    const logged = await until(() => scheduleOf(first, schedule.id), (item) => item.events.at(-1)?.kind === 'held', 'the hold logged');
    expect(logged.events.at(-1)).toMatchObject({ kind: 'held', runId: run.id });
    await first.service.closeAll();

    // The app restarts while the run is held: it isn't relabelled as stopped, and continues at the reset.
    const second = serve(script, settings);
    expect(await runOf(second, run.id)).toMatchObject({ status: 'running', held: { until: resetsAt } });
    const done = await until(() => runOf(second, run.id), (item) => item.status === 'completed', 'completed after the reset');
    expect(Date.now()).toBeGreaterThanOrEqual(resetsAt);
    expect(done.held).toBeNull();
    expect(done.preApproved).toEqual({ by: 'schedule' });
    expect(done.gates).toMatchObject([{ stepId: 'agent:publisher', state: 'approved', decidedBy: 'preapproved' }]);
    await second.service.closeAll();
  }, 60_000);

  it('holds a scheduled run on a usage-limit error mid-turn and retries that turn, and fails the turn in a run you started', async () => {
    const script: Script = { sessions: [], limitOnce: new Map() };
    const served = await open(script);
    const { call, suite, service } = served;
    const schedule = await call<Schedule>('schedules.create', release(suite.id));

    script.limitOnce?.set('writer', Date.now() + 2_000);
    const run = await fired(served, schedule);
    const held = await until(() => runOf(served, run.id), (item) => !!item.held, 'held');
    expect(held.held?.reason).toBe("Fake Claude's usage limit is reached.");
    expect(held.steps.find((step) => step.id === 'writer')?.status).not.toBe('failed');
    // After the reset the writer's turn runs again, and the run goes on to its gate.
    const waiting = await until(() => runOf(served, run.id), pendingGate, 'the gate after the reset');
    expect(waiting.held).toBeNull();
    expect(script.sessions.filter((seen) => seen.name === 'writer')).toHaveLength(2);
    await call('runs.stop', { runId: run.id });

    script.limitOnce?.set('writer', Date.now() + 3_600_000);
    const yours = await call<RunInfo>('runs.start', { suiteId: suite.id, inputs: {}, workflow: 'release' });
    // Not held: the writer's turn fails with the limit, and the orchestrator gets the reason.
    const writerFailed = (item: RunInfo) => item.steps.find((step) => step.id === 'writer')?.status === 'failed';
    const failed = await until(() => runOf(served, yours.id), writerFailed, 'the failed turn');
    expect(failed.held).toBeNull();
    expect(failed.steps.find((step) => step.id === 'writer')?.error).toMatch(/^Fake Claude's usage limit is reached\. It resets at .+\. You've hit your limit\.$/);
    await call('runs.stop', { runId: yours.id });
    await call('schedules.remove', { scheduleId: schedule.id });
    await service.closeAll();
  }, 60_000);
});
