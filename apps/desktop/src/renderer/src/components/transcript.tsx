import type { AgentId, ToolKind } from '@halfdesk/types';
import { Ban, Check, CircleCheck, CircleHelp, CircleMinus, FileText, Globe, Pencil, Search, SquareTerminal, Wrench, X, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn, formatCount, formatUsd, Notice, Spinner, StatusDot } from '@halfdesk/ui';
import type { LogItem, SessionLog } from '@/agents/session-log';
import { pricedUsd, useCostRule } from '@/lib/cost';

/**
 * What an agent said and did, item by item: its text, its thinking, its tools and its errors. Shared by an agent's
 * test (Agents page) and a run's agents (the Agents panel). Requests differ between the two (the test answers them
 * in place; a run answers them in its card), so the caller draws those.
 */

export type RequestItem = Extract<LogItem, { kind: 'permission' | 'question' }>;

/** A tool's status as shown: `ended` is one still marked running when its agent ended, with no result to show. */
export type ToolStatus = Extract<LogItem, { kind: 'tool' }>['status'] | 'ended';
type ShownItem = Exclude<LogItem, { kind: 'tool' }> | (Omit<Extract<LogItem, { kind: 'tool' }>, 'status'> & { status: ToolStatus });

export function TranscriptItem({ item, renderRequest }: { item: ShownItem; renderRequest: (item: RequestItem) => ReactNode }) {
  switch (item.kind) {
    case 'text':
      return <p className="text-body whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">{item.text.trimStart()}</p>;
    case 'thinking':
      return (
        <p className="line-clamp-3 text-caption whitespace-pre-wrap text-fg-tertiary [overflow-wrap:anywhere]" title={item.text}>
          {item.text}
        </p>
      );
    case 'tool':
      return <ToolRow title={item.title} kind={item.toolKind} status={item.status} />;
    case 'error':
      return <Notice tone="failed">{item.message}</Notice>;
    default:
      return renderRequest(item);
  }
}

const kindIcon: Record<ToolKind, LucideIcon> = {
  read: FileText,
  edit: Pencil,
  execute: SquareTerminal,
  fetch: Globe,
  search: Search,
  question: CircleHelp,
  other: Wrench,
};

/** One tool call: what it is, and its status at the end of the line. */
export function ToolRow({ title, kind, status }: { title: string; kind: ToolKind; status: ToolStatus }) {
  const Icon = kindIcon[kind];
  return (
    <div className="flex min-w-0 items-center gap-2 text-caption text-fg-secondary">
      <Icon className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 flex-1 truncate" title={title}>
        {title}
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        {status === 'running' && <Spinner label="Running" className="text-fg-tertiary" />}
        {status === 'done' && <Check className="size-3.5 text-status-running" strokeWidth={2} aria-label="Done" />}
        {status === 'failed' && (
          <>
            <X className="size-3.5 text-status-failed" strokeWidth={2} aria-hidden />
            Failed
          </>
        )}
        {status === 'declined' && (
          <>
            <Ban className="size-3.5 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            Declined
          </>
        )}
      </span>
    </div>
  );
}

/** How a turn ended, with its tokens and cost when the agent reported them. */
export function TurnEnd({ end, usage, agentId }: { end: NonNullable<SessionLog['end']>; usage: SessionLog['usage']; agentId?: AgentId }) {
  // A dollar figure only where it's charged (an API key); on a subscription it's an API-price equivalent.
  const costShown = useCostRule()(agentId ? [agentId] : null);
  const parts = usage
    ? [
        usage.inputTokens !== null && `${formatCount(usage.inputTokens)} input tokens`,
        usage.outputTokens !== null && `${formatCount(usage.outputTokens)} output`,
        costShown && pricedUsd(usage.costUsd) && formatUsd(usage.costUsd),
      ].filter(Boolean)
    : [];
  const label = end.status === 'completed' ? 'Completed' : end.status === 'interrupted' ? 'Stopped' : 'Failed';
  return (
    <div className="appear flex flex-col gap-2 border-t border-border pt-3">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-fg-secondary tabular-nums">
        {end.status === 'completed' && <CircleCheck className="size-3.5 text-status-running" strokeWidth={1.75} aria-hidden />}
        {end.status === 'interrupted' && <CircleMinus className="size-3.5 text-fg-tertiary" strokeWidth={1.75} aria-hidden />}
        {end.status === 'failed' && <StatusDot tone="failed" />}
        <span className={cn('text-fg')}>{label}</span>
        {parts.map((part) => (
          <span key={String(part)}>· {part}</span>
        ))}
      </p>
      {end.error && (
        <p className="max-h-32 overflow-y-auto text-caption whitespace-pre-line text-fg-secondary [overflow-wrap:anywhere]">{end.error}</p>
      )}
    </div>
  );
}
