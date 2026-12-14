import { gatePayload, type GateKind, type GateState, type RunInfo, type SuiteDetail } from '@halfdesk/types';
import { Ban, Check } from 'lucide-react';
import { useId, useState } from 'react';
import { cn, formatAgo, Input, LoadingButton, StatusDot } from '@halfdesk/ui';
import { Term } from '@/components/term';
import { RunCost } from './run-cost';
import { call, errorMessage } from '@/lib/data';
import { pricedUsd, useCostRule } from '@/lib/cost';
import { describeEstimate, formatPrice, gateKindLabel } from './describe';

/** A per-tool gate (M6d's MCP proxy): `mcp:<server>/<tool>` once per run, or with `#<n>` on every call. */
export interface ToolGate {
  server: string;
  tool: string;
  per: 'run' | 'call';
  /** The manifest's label in the field's words, when it gives one. */
  label: string | null;
  /** The call's arguments, as the proxy shows them (`name: value`). */
  args: Array<[string, string]>;
}

/**
 * Reads a per-tool gate from its id and its label, which the proxy writes as "<label or server: tool> · a: 1; b: 2".
 * Null for any other gate (a subagent's or an action's).
 */
export function toolGate(gate: Pick<GateState, 'stepId' | 'spec'>): ToolGate | null {
  const match = /^mcp:([^/]+)\/([^#]+)(#.*)?$/.exec(gate.stepId);
  if (!match) return null;
  const [, server, tool, call] = match as unknown as [string, string, string, string | undefined];
  const text = gate.spec.label ?? '';
  const cut = text.indexOf(' · ');
  const head = cut < 0 ? text : text.slice(0, cut);
  const rest = cut < 0 ? '' : text.slice(cut + 3);
  const args = rest
    ? // A value may hold "; " itself (an email body): a new argument starts only where a name and ": " follow.
      rest.split(/; (?=[A-Za-z_$][\w$.-]{0,99}: )/).map((pair): [string, string] => {
        const colon = pair.indexOf(': ');
        return colon < 0 ? ['', pair] : [pair.slice(0, colon), pair.slice(colon + 2)];
      })
    : [];
  return { server, tool, per: call ? 'call' : 'run', label: head && head !== `${server}: ${tool}` ? head : null, args };
}

const asksWords: Record<GateKind, string> = {
  approval: 'Asks every time it runs',
  money: 'Asks every time it spends money',
  publish: 'Asks every time it publishes',
  send: 'Asks every time it sends',
  delete: 'Asks every time it deletes',
};

/** "Approve all future runs": the suite it turns on for, and what to do with the suite once it's on. */
export interface ApproveAll {
  suite: Pick<SuiteDetail, 'id' | 'name'>;
  onSuite: (suite: SuiteDetail) => void;
}

const ARGS_SHOWN = 6;

/**
 * A gate waiting for approval before it runs: a subagent's or an action's (what it does, the declared price and the
 * agent usage to expect), or a per-tool gate of the MCP proxy (what the tool will do, its arguments and how often it
 * asks). Approve lets it run; Reject ends it, with the comment as the reason. `approveAll` adds "Approve all future
 * runs": it approves this one, then turns on the suite's setting.
 */
export function GateCard({
  run,
  gate,
  stepTitle,
  flat = false,
  approveAll,
  onDecided,
}: {
  run: RunInfo;
  gate: GateState;
  stepTitle: string;
  /** Inside another card (the chat's run card): no border of its own, because cards never nest. */
  flat?: boolean;
  approveAll?: ApproveAll;
  onDecided?: (run: RunInfo) => void;
}) {
  const costShown = useCostRule();
  const titleId = useId();
  const commentId = useId();
  const consequenceId = useId();
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState<'approve' | 'reject' | 'all' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tool = toolGate(gate);
  const [allArgs, setAllArgs] = useState(false);

  const decide = async (decision: 'approve' | 'reject' | 'all') => {
    setSending(decision);
    setError(null);
    let decided: RunInfo | null = null;
    try {
      const text = comment.trim();
      decided = await call('runs.decide', { runId: run.id, stepId: gate.stepId, decision: decision === 'reject' ? 'reject' : 'approve', ...(text ? { comment: text } : {}) });
      // The setting is read when a run starts, so this gate is approved first, then the next runs approve themselves.
      if (decision === 'all' && approveAll) approveAll.onSuite(await call('suites.update', { suiteId: approveAll.suite.id, autoApprove: true }));
      onDecided?.(decided);
    } catch (cause) {
      setError(decided ? `Approved, but the setting didn’t change: ${errorMessage(cause)}` : errorMessage(cause));
      if (decided) onDecided?.(decided);
      setSending(null);
    }
  };

  const title = tool ? tool.label : (gate.spec.label ?? `Run “${stepTitle}”`);
  // What the step will send, change or delete: its arguments for a tool, the action's or the run's inputs otherwise.
  const args: Array<[string, string]> = tool ? tool.args : gatePayload(gate, run).map((row) => [row.label, row.value]);
  const shownArgs = !allArgs && args.length > ARGS_SHOWN + 1 ? args.slice(0, ARGS_SHOWN) : args;

  return (
    <section
      role="group"
      aria-labelledby={titleId}
      className={cn('appear min-w-0 select-text', flat ? 'border-t border-border pt-3' : 'rounded-md border border-border bg-bg p-4')}
    >
      <p className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusDot tone="waiting" />
        Waiting for your approval
      </p>
      {tool ? (
        <>
          <h3 id={titleId} className="mt-2 min-w-0 text-body font-medium text-fg [overflow-wrap:anywhere]">
            {title ?? (
              <span className="font-mono text-[13px]">
                {tool.tool} <span className="text-fg-tertiary">·</span> {tool.server}
              </span>
            )}
          </h3>
          {title && (
            <p className="truncate font-mono text-caption text-fg-tertiary" title={`${tool.tool} · ${tool.server}`}>
              {tool.tool} · {tool.server}
            </p>
          )}
          <GateArgs label="Arguments" args={args} shown={shownArgs} onShowAll={() => setAllArgs(true)} />
          <p className="mt-2 text-caption text-fg-tertiary">
            {tool.per === 'call' ? asksWords[gate.spec.kind] : 'Approving covers this tool for the rest of the run.'}
            {gate.spec.cost && ` · ${formatPrice(gate.spec.cost)}`}
          </p>
        </>
      ) : (
        <>
          <h3 id={titleId} className="mt-2 text-body font-medium text-fg [overflow-wrap:anywhere]">
            {title}
          </h3>
          <p className="text-body text-fg-secondary [overflow-wrap:anywhere]">
            {gateKindLabel(gate.spec.kind)}.{' '}
            {!gate.spec.label ? 'It starts once you approve.' : run.steps.some((step) => step.id === gate.stepId) ? `“${stepTitle}” starts once you approve.` : 'It runs once you approve.'}
          </p>
          <GateArgs label="What it acts on" args={args} shown={shownArgs} onShowAll={() => setAllArgs(true)} />
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
            {/* Only a money gate is a paid action; the others' price, if they declare one, isn't a charge. */}
            {gate.spec.kind === 'money' && (
              <>
                <dt className="text-fg-tertiary">Paid action</dt>
                <dd className="text-fg tabular-nums [overflow-wrap:anywhere]">{gate.spec.cost ? formatPrice(gate.spec.cost) : 'No price declared'}</dd>
              </>
            )}
            {/* A script action's own run uses no agent: nothing to estimate. */}
            {run.kind !== 'action' && (
              <>
                <dt className="text-fg-tertiary">Agent usage</dt>
                <dd className="text-fg tabular-nums [overflow-wrap:anywhere]">
                  {pricedUsd(gate.estimate?.costUsd) && costShown([run.agentId]) ? <RunCost agentIds={run.agentId ? [run.agentId] : null}>{describeEstimate(gate.estimate)}</RunCost> : describeEstimate(gate.estimate, costShown([run.agentId]))}
                </dd>
              </>
            )}
          </dl>
        </>
      )}

      <div className="mt-3">
        <label htmlFor={commentId} className="sr-only">
          Comment, sent with your decision
        </label>
        <Input
          id={commentId}
          value={comment}
          disabled={sending !== null}
          maxLength={4000}
          placeholder="Add a comment (optional)"
          onChange={(event) => setComment(event.target.value)}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {error && (
          <p role="alert" className="mr-auto min-w-0 flex-1 basis-full text-caption text-fg-secondary [overflow-wrap:anywhere]">
            <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
            {error}
          </p>
        )}
        {approveAll && (
          <LoadingButton
            size="sm"
            className="mr-auto"
            aria-describedby={consequenceId}
            loading={sending === 'all'}
            disabled={sending !== null && sending !== 'all'}
            onClick={() => void decide('all')}
          >
            Approve all future runs
          </LoadingButton>
        )}
        {/* Reject and Approve stay together: in a narrow sheet they move under "Approve all future runs" as a pair. */}
        <span className="ml-auto flex gap-2">
          <LoadingButton size={approveAll ? 'sm' : undefined} loading={sending === 'reject'} disabled={sending !== null && sending !== 'reject'} onClick={() => void decide('reject')}>
            Reject
          </LoadingButton>
          <LoadingButton
            size={approveAll ? 'sm' : undefined}
            variant="primary"
            loading={sending === 'approve'}
            disabled={sending !== null && sending !== 'approve'}
            onClick={() => void decide('approve')}
          >
            Approve
          </LoadingButton>
        </span>
      </div>
      {approveAll && (
        <p id={consequenceId} className="mt-2 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
          Every <Term word="gate">gate</Term> of {approveAll.suite.name} approves itself from now on, paying included, and scripts or tools
          changed since you reviewed them run too.
        </p>
      )}
    </section>
  );
}

/** The quiet key-value list of what a gate's step acts on, folded after six rows. */
function GateArgs({ label, args, shown, onShowAll }: { label: string; args: Array<[string, string]>; shown: Array<[string, string]>; onShowAll: () => void }) {
  if (args.length === 0) return null;
  return (
    <>
      <dl aria-label={label} className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
        {shown.map(([name, value], index) => (
          <div key={`${name}-${index}`} className="contents">
            <dt className="max-w-40 truncate text-fg-tertiary" title={name}>
              {name || '–'}
            </dt>
            <dd className="line-clamp-3 min-w-0 text-fg [overflow-wrap:anywhere]" title={value}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {shown.length < args.length && (
        <button type="button" onClick={onShowAll} className="mt-1 text-caption text-fg underline underline-offset-2 tabular-nums">
          Show all {args.length}
        </button>
      )}
    </>
  );
}

/**
 * A gate already answered, folded to one line under its step: approved or rejected (and by whom), its kind and label,
 * price, when, and the comment. `target` names what it held when no step row does. `all`: the run was started with
 * "Approve everything".
 */
export function DecidedGate({ gate, now, target, all = false }: { gate: GateState; now: number; target?: string; all?: boolean }) {
  const approved = gate.state === 'approved';
  const Icon = approved ? Check : Ban;
  const tool = toolGate(gate);
  const label = tool ? (tool.label ?? `${tool.tool} · ${tool.server}`) : gate.spec.label;
  const what = [gate.spec.kind === 'approval' ? null : gateKindLabel(gate.spec.kind), label ?? target].filter(Boolean).join(': ');
  const who = !approved
    ? gate.decidedBy === 'host' || gate.decidedBy === 'chat'
      ? 'Declined by you'
      : 'Declined'
    : gate.decidedBy === 'auto'
      ? 'Approved automatically (your setting)'
      : gate.decidedBy === 'preapproved'
        ? all
          ? 'Approved everything, by you'
          : 'Pre-approved by you'
        : gate.decidedBy === 'host' || gate.decidedBy === 'chat'
          ? 'Approved by you'
          : 'Approved';
  return (
    <p className="flex min-w-0 items-start gap-1.5 text-caption text-fg-secondary">
      <Icon className="mt-px size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="text-fg">
          {who}
          {gate.byDashboard && ' by the dashboard'}
        </span>
        {what && ` · ${what}`}
        {gate.spec.cost && ` · ${formatPrice(gate.spec.cost)}`}
        {gate.decidedAt !== null && ` · ${formatAgo(Math.min(gate.decidedAt, now), now)}`}
        {gate.comment && <span className="text-fg-tertiary"> · “{gate.comment}”</span>}
      </span>
    </p>
  );
}
