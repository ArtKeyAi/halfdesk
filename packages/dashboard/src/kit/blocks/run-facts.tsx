import type { RunId, RunInfo } from '@halfdesk/types';
import { formatAgo, formatCount, Skeleton } from '@halfdesk/ui';
import { useSuite, useRun } from '../../react/hooks';
import { stepTitle } from '../../react/live';
import { gateKindLabel, heldReason, heldUntil, isHeld, startedByLabels, usageParts } from '../format';

const approvedIn = {
  host: 'approved in the app',
  chat: 'approved in the chat',
  dashboard: 'approved from the dashboard',
  preapproved: 'pre-approved by you',
  auto: 'approved automatically (your setting)',
  agent: 'approved by another agent',
} as const;

/** What a gate held, from its id: a subagent's name, "the <name> action", an MCP tool or a step's title. */
function gateTarget(run: RunInfo, gateId: string): string {
  const [kind, ...rest] = gateId.replace(/#\d+$/, '').split(':');
  const name = rest.join(':');
  if (kind === 'agent' && name) return name;
  if (kind === 'action' && name) return `the ${name} action`;
  if (kind === 'mcp' && name) return `the tool ${name}`;
  return stepTitle(run, gateId);
}

/**
 * What a run was and what it did, in a few lines (M5b): its workflow or task, who started it, why it's held (M6), the
 * subagents it used and its turns, its cost (a task's includes its orchestrator), the gated actions that ran and the gates rejected.
 */
export function RunFacts({ runId }: { runId: RunId }) {
  const run = useRun(runId).data;
  const workflows = useSuite().data?.workflows ?? [];
  if (!run) return <Skeleton aria-hidden className="h-16 w-full" />;
  const workflow = run.workflow ? (workflows.find((w) => w.id === run.workflow)?.title ?? run.workflow) : null;
  const what = run.task ? `Task: ${run.task.title}` : workflow ? `Workflow: ${workflow}` : null;
  const cost = usageParts(run.usage).join(' · ');
  const rows: Array<[string, string]> = [];
  if (what) rows.push(['What', what]);
  rows.push(['Started', [run.startedBy ? startedByLabels[run.startedBy] : null, formatAgo(run.startedAt)].filter(Boolean).join(', ')]);
  if (isHeld(run)) rows.push(['Held', `${heldUntil(run.held).replace(/^Held u/, 'U')}. ${heldReason(run.held)}`]);
  if (run.agentsUsed && run.agentsUsed.length > 0) rows.push(['Subagents', run.agentsUsed.join(', ')]);
  if (run.turns) rows.push(['Turns', `${formatCount(run.turns.used)} of ${formatCount(run.turns.limit)}`]);
  if (cost) rows.push(['Cost', run.kind === 'task' ? `${cost}, the orchestrator’s included` : cost]);
  if (run.preApproved) rows.push(['Approvals', `Pre-approved by you ${run.preApproved.by === 'chat' ? 'in the chat' : 'in the app'}`]);
  for (const action of run.actions ?? []) {
    rows.push(['Ran', `${gateKindLabel(action.kind)}: ${action.label ?? action.target}${action.approvedBy ? `, ${approvedIn[action.approvedBy]}` : ''}`]);
  }
  for (const gate of run.gates) {
    if (gate.state !== 'rejected') continue;
    const what = [gate.spec.kind === 'approval' ? null : gateKindLabel(gate.spec.kind), gate.spec.label ?? gateTarget(run, gate.stepId)].filter(Boolean).join(': ');
    rows.push(['Rejected', `${what}${gate.byDashboard ? ', from the dashboard' : ''}${gate.comment ? ` · “${gate.comment}”` : ''}`]);
  }
  return (
    <dl aria-label="About this run" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption select-text">
      {rows.map(([term, value], index) => (
        <div key={index} className="contents">
          <dt className="text-fg-tertiary">{term}</dt>
          <dd className="text-fg tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
