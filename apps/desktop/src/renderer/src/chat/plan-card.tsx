import { Check, Minus } from 'lucide-react';
import { useId, useState } from 'react';
import { LoadingButton, plural, StatusDot } from '@halfdesk/ui';
import { Answered, FailedLine, panel } from './action-cards';
import { useChatActions } from './chat-context';
import type { ChatPart } from './chat-log';

/** Longer plans fold to this many steps, with "Show N more". */
const STEPS_SHOWN = 6;

/**
 * M9: several things the chat wants to do that would each ask, on one card. Approve all runs exactly these, in order,
 * as the user's own click, and stops at the first that fails; nothing else is approved by it. The card stays busy until
 * the service sends it again as approved or cancelled, then folds to one line.
 */
export function PlanCard({ part }: { part: Extract<ChatPart, { type: 'plan' }> }) {
  const { answers, answerPlan } = useChatActions();
  const titleId = useId();
  const [showAll, setShowAll] = useState(false);
  const answer = answers.get(part.requestId);
  const local = answer?.type === 'plan' ? answer : null;
  const count = plural(part.steps.length, 'step', 'steps');

  if (part.state === 'approved') {
    return (
      <Answered icon={Check} verb="Approved">
        {part.title} · {count}
      </Answered>
    );
  }
  if (part.state === 'cancelled') return <Answered icon={Minus} verb="Cancelled">{part.title}</Answered>;

  const sending = local?.sending ?? null;
  const steps = showAll ? part.steps : part.steps.slice(0, STEPS_SHOWN);
  const hidden = part.steps.length - steps.length;

  return (
    <section role="group" aria-labelledby={titleId} className={panel}>
      <p className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusDot tone="waiting" />
        Waiting for you
      </p>
      <h3 id={titleId} className="mt-2 text-body font-medium text-fg [overflow-wrap:anywhere]" dir="auto">
        {part.title}
      </h3>
      <p className="text-body text-fg-secondary">
        Approve all runs these {count} in order, as your click, and stops if one fails. Nothing else is approved.
      </p>

      <ol aria-label="Steps" className="mt-3 flex flex-col gap-2">
        {steps.map((step, index) => (
          <li key={index} className="flex min-w-0 gap-2.5">
            {/* The order is what the plan runs in, so the numbers carry it. */}
            <span aria-hidden className="w-4 shrink-0 text-right text-caption leading-5 text-fg-tertiary tabular-nums">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-body text-fg [overflow-wrap:anywhere]" dir="auto">
                {step.title}
              </p>
              {step.detail && (
                <p className="line-clamp-3 text-caption text-fg-secondary [overflow-wrap:anywhere]" title={step.detail.length > 160 ? step.detail : undefined} dir="auto">
                  {step.detail}
                </p>
              )}
            </div>
          </li>
        ))}
        {hidden > 0 && (
          <li className="pl-[26px]">
            <button type="button" onClick={() => setShowAll(true)} className="text-caption text-fg underline underline-offset-2">
              Show {plural(hidden, 'more step', 'more steps')}
            </button>
          </li>
        )}
      </ol>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {local?.error && <FailedLine>{local.error}</FailedLine>}
        <LoadingButton loading={sending === 'cancel'} disabled={sending === 'approve'} onClick={() => answerPlan(part.requestId, false)}>
          Cancel
        </LoadingButton>
        <LoadingButton variant="primary" loading={sending === 'approve'} disabled={sending === 'cancel'} onClick={() => answerPlan(part.requestId, true)}>
          Approve all
        </LoadingButton>
      </div>
    </section>
  );
}
