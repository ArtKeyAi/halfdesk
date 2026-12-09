import type { GateState, OutputFile, RunInfo, RunStep } from '@halfdesk/types';
import { writeFile, writeNextPart } from './bundles';
import type { createFakeHost } from './fake-host';
import { demoAgents, worstAgents } from './records';
import { run, step, usage } from './scenarios';

/**
 * M6d's run panel scenario (`runs.html`), played the way the orchestrator runs a free workflow: subagent turns appear
 * as it starts them (`writer`, `editor`, under their descriptions), and an action the run calls waits at its own gate
 * (`action:publish#1`). "demo" plays two Write a post runs from two posts: one stops at the publish gate for the app's
 * sheet, the other finishes writing its post folder, so its row links to the post. "worst" holds break-ui runs.
 */

type Host = ReturnType<typeof createFakeHost>;

const minute = 60_000;
const description = (agent: string) => [...demoAgents, ...worstAgents].find((item) => item.name === agent)?.description ?? agent;

/** A subagent's turn as the run shows it: its id is the agent's name, then `<agent>-2`… */
const turnStep = (agent: string, partial: Partial<RunStep> = {}): RunStep => step({ id: partial.id ?? agent, title: description(agent) }, { agent, ...partial });

const written = (paths: string[]): OutputFile[] => paths.map((path) => ({ path, change: 'added', declared: false, exists: true }));

/** Plays one Write a post run from a post: a turn per agent, each writing the post folder's next part. */
function writePost(host: Host, key: string, at: number, agents: string[], end: (runId: string, paths: string[]) => void) {
  host.later(at, () => {
    const created = host.put(
      run({
        number: host.nextNumber(),
        workflow: 'write-post',
        status: 'running',
        startedAt: Date.now(),
        startedBy: 'dashboard',
        record: { collection: 'posts', id: key },
        inputs: { slug: key },
        turns: { used: 0, limit: 20 },
      }),
    );
    const paths: string[] = [];
    host.tool(created.id, 'orchestrator', 'Reading AGENTS.md');
    agents.forEach((agent, index) => {
      const start = 500 + index * 2600;
      host.later(start, () => {
        const current = host.find(created.id);
        host.put({ ...current, steps: [...current.steps, turnStep(agent, { status: 'running', startedAt: Date.now() })], turns: { used: index + 1, limit: 20 } });
        host.later(500, () => host.tool(created.id, agent, `Writing posts/${key}`));
      });
      host.later(start + 2200, () => {
        // Each turn writes the post folder's next part; the folder watcher tells the frame.
        for (const _part of [0, 1]) {
          const path = writeNextPart(host.bundles, 'posts', key);
          if (path) {
            paths.push(path);
            host.emit({ type: 'files', paths: [path] });
          }
        }
        host.turnEnd(created.id, agent);
        const now = Date.now();
        host.put({ ...host.setStep(host.find(created.id), agent, { status: 'done', endedAt: now, summary: 'Done.', usage: usage(2200, 0.011, 3000) }), outputs: written(paths) });
        host.tool(created.id, 'orchestrator', 'Deciding what to do next');
      });
    });
    host.later(500 + agents.length * 2600, () => end(created.id, paths));
  });
}

const publishGate = (): GateState => ({
  stepId: 'action:publish#1',
  spec: { kind: 'publish', label: 'Publish the post to the blog', cost: null },
  state: 'pending',
  comment: null,
  decidedAt: null,
  byDashboard: false,
  estimate: null,
});

/** The demo story: two runs going, one waiting at a gate and one finishing with a bundle item. */
export function playStory(host: Host) {
  writeFile(host.bundles, 'posts/marathon-taper/meta.json', JSON.stringify({ title: 'Marathon taper: the last three weeks' }));
  // Waits at the publish action's gate; once approved in the sheet, the action runs and the run completes.
  writePost(host, 'marathon-taper', 0, ['writer', 'editor'], (runId) => {
    host.put({ ...host.find(runId), status: 'waiting', gates: [publishGate()] });
    host.onApprove(runId, (approved) => {
      host.put({ ...approved, actions: [{ gateId: 'action:publish#1', target: 'action:publish', kind: 'publish', label: 'Publish the post to the blog', approvedBy: 'host', at: Date.now() }] });
      host.later(1500, () => host.put({ ...host.find(runId), status: 'completed', endedAt: Date.now(), canUndo: true }));
    });
  });
  // Writes its post to the end, then completes: its row links to the post.
  writePost(host, 'trail-shoes-for-beginners', 300, ['writer', 'editor'], (runId) => {
    host.put({ ...host.find(runId), status: 'completed', endedAt: Date.now(), canUndo: true });
  });
}

// ---- Worst case (break-ui) -------------------------------------------------------------------------

/** Runs that push every part of a row: a long title, 15 stages, none, a failure, waits of each kind, many rows. */
export function worstRuns(): RunInfo[] {
  const now = Date.now();
  const done = (agent: string, index: number) => turnStep(agent, { id: `${agent}-${index}`, status: 'done', startedAt: now - 9 * minute + index * 1000, endedAt: now - 9 * minute + index * 1000 + 900 });
  const agents = worstAgents.map((agent) => agent.name);
  const base = { startedBy: 'dashboard' as const, turns: { used: 3, limit: 20 } };
  return [
    run({
      ...base,
      number: 40,
      kind: 'task',
      status: 'running',
      startedAt: now - 3 * minute,
      task: { title: 'Rewrite every post in the archive so it follows the new brand voice, keeps its internal links and gets a fresh meta description', instruction: '…', agents: ['writer'], tier: null, maxTurns: 20 },
      record: { collection: 'posts', id: 'the-absolutely-definitive-and-exhaustively-researched-guide-to-choosing-running-shoes-for-every-kind-of-runner-2027' },
      steps: [turnStep('a-subagent-with-an-extremely-long-name-that-does-not-fit-anywhere', { status: 'running', startedAt: now - minute })],
    }),
    run({
      ...base,
      number: 39,
      workflow: 'write-post',
      status: 'running',
      startedAt: now - 9 * minute,
      inputs: { slug: 'fifteen-stages' },
      steps: [...agents.slice(0, 14).map(done), turnStep('editor', { id: 'editor-9', status: 'running', startedAt: now - 20_000 })],
    }),
    run({ ...base, number: 38, workflow: 'write-post', status: 'running', startedAt: now - 4_000, inputs: { slug: 'no-stages-yet' }, steps: [] }),
    run({
      ...base,
      number: 37,
      workflow: 'write-post',
      status: 'failed',
      startedAt: now - 2 * minute,
      endedAt: now - 20_000,
      inputs: { slug: 'broken-links' },
      steps: [
        turnStep('writer', { status: 'done', startedAt: now - 2 * minute }),
        turnStep('editor', {
          status: 'failed',
          startedAt: now - minute,
          error: `The blog server answered 502 Bad Gateway while the editor was saving posts/broken-links/post.md. ${'It tried three times. '.repeat(6)}\nStack: Error: 502 at save (blog.ts:14)`,
        }),
      ],
      error: 'Turn “editor” failed.',
      outputs: written(['posts/broken-links/03-draft.md']),
    }),
    run({
      ...base,
      number: 36,
      kind: 'action',
      action: { name: 'send-newsletter' },
      status: 'waiting',
      startedAt: now - 40_000,
      steps: [step({ id: 'action', title: 'Send newsletter' })],
      gates: [{ ...publishGate(), stepId: 'mcp:crm/send_email#2', spec: { kind: 'send', label: null, cost: null } }],
    }),
    run({
      ...base,
      number: 35,
      workflow: 'write-post',
      status: 'waiting',
      startedAt: now - 70_000,
      inputs: { topic: '東京のカフェで一番おいしいコールドブリューの作り方と、夏に向けたメニューの考え方' },
      steps: [turnStep('writer', { status: 'waiting', startedAt: now - 30_000, waitingFor: 'your answer' })],
      requests: [{ type: 'permission', requestId: 'req1', stepId: 'writer', toolName: 'Bash', kind: 'execute', title: 'Run npm run build && npm run deploy -- --production --force in the blog folder', detail: null, paths: [] }],
    }),
    run({
      ...base,
      number: 34,
      workflow: 'write-post',
      status: 'running',
      startedAt: now - 30 * minute,
      startedBy: 'schedule',
      inputs: { slug: 'held-run' },
      held: { until: now + 2 * 60 * minute, agentId: 'claude', reason: 'Claude subscription’s 5-hour limit is used up' },
      steps: [turnStep('writer', { status: 'done', startedAt: now - 30 * minute }), turnStep('editor', { status: 'running', startedAt: now - 20 * minute })],
    }),
    run({ ...base, number: 33, workflow: 'write-post', status: 'completed', startedAt: now - 3 * minute, endedAt: now - 10_000, inputs: { slug: 'nothing-written' }, steps: [] }),
    ...Array.from({ length: 6 }, (_, index) =>
      run({
        ...base,
        number: 32 - index,
        workflow: 'write-post',
        status: 'running',
        startedAt: now - (index + 1) * 50_000,
        record: { collection: 'posts', id: `post-${index + 1}` },
        steps: [turnStep('writer', { status: 'done', startedAt: now - minute }), turnStep('editor', { status: 'running', startedAt: now - 10_000 })],
      }),
    ),
  ];
}
