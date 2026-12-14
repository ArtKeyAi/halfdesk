import { join, sep } from 'node:path';
import type { AllowRule, AskLevel } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { actionRule } from './policy';
import { methodOf, PLAN_REPLY, planTools } from './plan-tools';
import { cardFor, type Call, type ChatToolHooks } from './tools';

const review = (scripts: object[]) => ({ name: 'Blog', scripts, mcpServers: [], keys: [], outside: [], domains: [], mcpNeeds: [] });
const answers: Record<string, unknown> = {
  'keys.list': [],
  'runs.list': [{ id: 'run00002', number: 2, status: 'completed', canUndo: true, overlapped: false, actions: [] }],
  'runs.get': { id: 'run00002', number: 2, requests: [{ type: 'permission', requestId: 'r1', title: 'Run publish.mjs', detail: 'node publish.mjs' }] },
  'suites.get': { id: 'pipe0001', name: 'SEO', settings: { mode: 'manual', autoApprove: false, agentId: null } },
  'imports.get': { id: 'imp00001', status: 'ready', market: null, updateOf: null, review: review([{ kind: 'hook', path: 'hooks/hooks.json', runs: 'node hello.mjs', when: 'SessionStart' }]) },
  'ask.get': { level: 'risky', allowed: [] },
};

function caller() {
  const calls: string[] = [];
  const call: Call = async (method) => (calls.push(method), answers[method] ?? {});
  return { calls, call };
}

const rule = (name: string): AllowRule => ({ ...actionRule(name as never), id: 'rule0001', at: 1 });
const policy = (level: AskLevel, allowed: AllowRule[] = [], fromDashboard = false) => ({ level, allowed, fromDashboard });

const keysDelete = ['keys.delete', { name: 'OLD_KEY' }] as const;
const runsUndo = ['runs.undo', { suiteId: 'pipe0001' }] as const;
const importAuto = ['imports.accept', { importId: 'imp00001', mode: 'auto' }] as const;
const importScripts = ['imports.accept', { importId: 'imp00001', mode: 'manual' }] as const;
const approveAll = ['suites.update', { suiteId: 'pipe0001', autoApprove: true }] as const;

describe("the chat's buttons and plans", () => {
  it('take a call by its method, its tool name, or the name the agent sees (mcp__<server>__<tool>)', () => {
    expect(methodOf('keys.delete')).toBe('keys.delete');
    expect(methodOf('keys_delete')).toBe('keys.delete');
    expect(methodOf('mcp__halfdesk__schedules_set_on')).toBe('schedules.setOn');
    expect(() => methodOf('mcp__halfdesk__app_quit')).toThrow("isn't one of the chat's calls");
  });
});

describe('the chat card policy (M9)', () => {
  it('shows only risky cards under "Only for risky things", every card under "Everything" and none under "Nothing"', async () => {
    const { call } = caller();
    const card = (args: readonly [string, object], level: AskLevel, allowed: AllowRule[] = []) => cardFor(args[0] as never, args[1], call, policy(level, allowed));

    expect(await card(keysDelete, 'risky')).toMatchObject({ title: 'Delete the key OLD_KEY', always: true });
    expect(await card(runsUndo, 'risky')).toBeNull();
    // Scripts alone run inside runs, behind the mode and the pins; a mode other than Manual is a safety change.
    expect(await card(importScripts, 'risky')).toBeNull();
    expect(await card(importAuto, 'risky')).toMatchObject({ title: 'Accept the import "Blog"', detail: expect.stringContaining('Mode: Auto'), always: false });

    expect(await card(runsUndo, 'everything')).toMatchObject({ title: 'Undo run 2 of "SEO"', always: true });
    expect(await card(importScripts, 'everything')).toMatchObject({ detail: expect.stringContaining('Runs (hook, SessionStart): node hello.mjs') });

    for (const args of [keysDelete, runsUndo, importAuto, approveAll]) expect(await card(args, 'nothing')).toBeNull();
  });

  it('shows the folder add card at every level, with the mode chooser on Auto unless the user asked for another', async () => {
    const { call } = caller();
    // The system's own path form: on Linux and macOS a Windows path has no folder name to take.
    const add = { path: join(process.platform === 'win32' ? 'C:\\Users\\me' : '/home/me', 'suites', 'blog') + sep };
    for (const level of ['everything', 'risky', 'nothing'] as const) {
      expect(await cardFor('suites.add', add, call, policy(level, [rule('suites.add')]))).toMatchObject({ title: 'Add blog to your AI Suites', mode: 'auto', always: false });
    }
    expect(await cardFor('suites.add', { ...add, mode: 'manual' }, call, policy('risky'))).toMatchObject({ mode: 'manual' });
  });

  it('skips a card that "Always allow this" covers, but never a safety card, and a dashboard\'s turn always asks for those', async () => {
    const { call } = caller();
    const allowed = [rule('keys.delete'), rule('imports.accept'), rule('suites.update')];
    expect(await cardFor('keys.delete', keysDelete[1], call, policy('everything', allowed))).toBeNull();
    expect(await cardFor('imports.accept', importAuto[1], call, policy('everything', allowed))).toMatchObject({ always: false });
    expect(await cardFor('suites.update', approveAll[1], call, policy('risky', allowed))).toMatchObject({ detail: 'Approve all future runs: off → on', always: false });
    expect(rule('keys.delete')).toMatchObject({ kind: 'action', name: 'keys.delete', prefix: null, label: 'Deleting keys' });

    // Under "Nothing", a turn a dashboard's message started still asks before a safety change and a run's prompt.
    expect(await cardFor('suites.update', approveAll[1], call, policy('nothing', [], true))).toMatchObject({ always: false });
    const answer = { runId: 'run00002', requestId: 'r1', answer: { type: 'permission', decision: 'allow', always: true } };
    expect(await cardFor('runs.answer', answer, call, policy('nothing', [rule('runs.answer')], true))).toMatchObject({ title: 'Always allow a request in run 2', always: false });
    expect(await cardFor('runs.answer', answer, call, policy('everything'))).toBeNull();
  });

  it('plans exactly the calls listed, checked as their tools check them, and refuses one that is not a chat call', async () => {
    const { calls, call } = caller();
    const planned: unknown[] = [];
    let dashboardTurn = false;
    const hooks = { call, fromDashboard: () => dashboardTurn, plan: async (title: string, steps: unknown[]) => void planned.push({ title, steps }) } as unknown as ChatToolHooks;
    const propose = planTools(hooks).find((tool) => tool.name === 'plan_propose')!;
    const signal = new AbortController().signal;
    const steps = [
      { title: 'Delete the old key', method: 'keys_delete', params: { name: 'OLD_KEY' } },
      { title: 'Undo the last run', method: 'runs.undo', params: { suiteId: 'pipe0001' } },
    ];

    expect(await propose.run({ title: 'Clean up', steps }, signal)).toBe(PLAN_REPLY);
    expect(planned).toEqual([
      {
        title: 'Clean up',
        steps: [
          { title: 'Delete the old key', detail: 'Delete the key OLD_KEY\nSuites and MCP servers that use it stop working until it is added again.', method: 'keys.delete', params: { name: 'OLD_KEY' } },
          { title: 'Undo the last run', detail: expect.stringContaining('Undo run 2 of "SEO"'), method: 'runs.undo', params: { suiteId: 'pipe0001' } },
        ],
      },
    ]);
    // Nothing ran: the plan only read what its cards say.
    expect(calls.filter((method) => method === 'keys.delete' || method === 'runs.undo')).toEqual([]);

    const again = (changed: object) => propose.run({ title: 'Clean up', steps: [steps[0], { ...steps[1], ...changed }] }, signal);
    await expect(again({ method: 'suites_confirm_safety' })).rejects.toThrow("suites_confirm_safety isn't one of the chat's calls");
    await expect(again({ method: 'app.quit' })).rejects.toThrow("isn't one of the chat's calls");
    await expect(again({ params: {} })).rejects.toThrow('Invalid arguments for runs_undo');
    await expect(propose.run({ title: 'One', steps: [steps[0]] }, signal)).rejects.toThrow('Invalid arguments for plan_propose');
    dashboardTurn = true;
    await expect(again({ method: 'settings_set', params: { theme: 'dark' } })).rejects.toThrow("Only you change Halfdesk's settings");
    expect(planned).toHaveLength(1);
  });
});
