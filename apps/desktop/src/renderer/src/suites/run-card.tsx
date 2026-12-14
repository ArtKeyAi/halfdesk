import { AGENT_NAMES, connectNames, isDeclined, runElapsedMs, type RequestAnswer, type RunId, type RunInfo, type RunRequest, type RunStep, type WorkflowInfo } from '@halfdesk/types';
import { AppWindow, ArrowRightLeft, CircleAlert, CircleMinus, Hourglass, KeyRound, Play, Square } from 'lucide-react';
import { useRef, useState } from 'react';
import { PermissionCard, type PermissionState } from '@halfdesk/ui';
import { QuestionCard, type QuestionState } from '@halfdesk/ui';
import { Skeleton } from '@halfdesk/ui';
import { Button } from '@halfdesk/ui';
import { Badge, Notice } from '@halfdesk/ui';
import { LoadingButton, Spinner } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { pricedUsd, useCostRule } from '@/lib/cost';
import { openAppPage } from '@/lib/navigate';
import { formatDuration } from '@/lib/format';
import { formatAgo, formatCount } from '@halfdesk/ui';
import { cn } from '@halfdesk/ui';
import { KeyNeedFix, keyNeedTitle } from './key-need';
import { BrowserSetupDialog } from '@/browser/browser-card';
import { showConnect } from '@/connect/popup-state';
import { mentionsBrowser } from '@/browser/use-browser';
import { actionTarget, groupLabels, heldUntil, isActive, isHeld, modeLabel, needsSetup, runMarkOf, runTitle, startedByLabel, stepMark, stepNeedsYou, usageParts, type Mark } from './describe';

/** The step a failed run stopped on, by its title (M6b). */
const failedStepTitle = (run: RunInfo) => (run.status === 'failed' ? (run.steps.find((step) => step.status === 'failed')?.title ?? null) : null);
import { DecidedGate, GateCard } from './gate-card';
import { GatedActions, OverlapNotice, TaskFacts } from './run-details';
import { MessageThread } from './run-thread';
import { StatusMark } from './status-mark';
import { useNow, useRun } from './use-runs';
import { useWorkflows } from './use-workflows';
import { modelOn, roleInfo } from '@/agents/models';
import { alwaysFor } from '@/settings/ask';
import { SaveTaskAsWorkflow } from './save-task';
import { RunCost } from './run-cost';

type Variant = 'panel' | 'chat';

/**
 * One run, live: status, steps, gates with cost, and the running step's permission and question cards (M3 task 6).
 * The action panel shows it in full; a chat shows it inline (`variant="chat"`), where the user can answer it too.
 * It loads and follows the run by itself; `initial` (a snapshot the caller already holds) skips the loading state.
 */
export function RunCard({
  runId,
  variant,
  initial,
  workflows,
}: {
  runId: RunId;
  variant: Variant;
  initial?: RunInfo;
  /** The suite's workflows, to name the run's; fetched once when the caller doesn't hold them (the chat). */
  workflows?: WorkflowInfo[] | null;
}) {
  return <LiveRunCard key={runId} runId={runId} variant={variant} initial={initial} workflows={workflows} />;
}

function LiveRunCard({ runId, variant, initial, workflows }: { runId: RunId; variant: Variant; initial?: RunInfo; workflows?: WorkflowInfo[] | null }) {
  const { run, error, activity, retry, setRun } = useRun(runId, initial);
  const chat = variant === 'chat';
  const frame = chat ? 'rounded-md border border-border bg-bg p-4' : '';

  if (!run) {
    return (
      <section aria-label="Run" aria-busy={!error} className={cn('min-w-0', frame)}>
        {error ? (
          <Notice tone="failed" action={<Button size="sm" onClick={retry}>Try again</Button>}>
            Couldn't load this run: {error}
          </Notice>
        ) : (
          <RunSkeleton compact={chat} />
        )}
      </section>
    );
  }
  return <RunView run={run} variant={variant} activity={activity} onRun={setRun} className={frame} workflows={workflows} />;
}

function RunSkeleton({ compact }: { compact: boolean }) {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      <Skeleton className="h-5 w-20" />
      <Skeleton className="h-3.5 w-40" />
      <div className={cn('flex flex-col gap-3', compact ? 'mt-2' : 'mt-5')}>
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex items-center gap-2.5">
            <Skeleton className="size-3.5" />
            <Skeleton className="h-3.5 w-36" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** `always`: the allow on its way, or given, was Always allow (M9). */
type RequestUi = { state: PermissionState | QuestionState; error?: string | null; note?: string; answers?: Record<string, string>; always?: boolean };

function RunView({
  run,
  variant,
  activity,
  onRun,
  className,
  workflows,
}: {
  run: RunInfo;
  variant: Variant;
  activity: Record<string, string>;
  onRun: (run: RunInfo) => void;
  className?: string;
  workflows?: WorkflowInfo[] | null;
}) {
  const costShown = useCostRule();
  const chat = variant === 'chat';
  const active = isActive(run);
  const now = useNow(active);
  const [busy, setBusy] = useState<'stop' | 'resume' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // M10: a run that failed because its browser stopped connecting offers the setup's steps in place. Since M12 such a
  // run waits for the browser instead (the waiting line below), so this is for runs that failed before.
  const [browserSetup, setBrowserSetup] = useState(false);
  const [requests, setRequests] = useState<Record<string, RequestUi>>({});
  const cards = useRef<HTMLDivElement>(null);
  const agentName = AGENT_NAMES[run.agentId];
  // M6b: each step picks its own agent, so the run names every agent its steps ran on.
  const ranOnIds = [...new Set([run.agentId, ...run.steps.flatMap((step) => (step.route ? [step.route.agentId] : []))])];
  const ranOn = ranOnIds.map((id) => AGENT_NAMES[id]);
  const mark = runMarkOf(run);
  const title = runTitle(run, useWorkflows(run.suiteId, workflows));
  const starter = startedByLabel(run.startedBy);
  const messages = run.messages ?? [];

  const act = async (action: 'stop' | 'resume') => {
    setBusy(action);
    setActionError(null);
    try {
      onRun(await call(action === 'stop' ? 'runs.stop' : 'runs.resume', { runId: run.id }));
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const answer = async (request: RunRequest, reply: RequestAnswer, sending: RequestUi, done: RequestUi) => {
    setRequests((current) => ({ ...current, [request.requestId]: sending }));
    try {
      await call('runs.answer', { runId: run.id, requestId: request.requestId, answer: reply });
      setRequests((current) => ({ ...current, [request.requestId]: done }));
    } catch (cause) {
      setRequests((current) => ({ ...current, [request.requestId]: { state: 'pending', error: errorMessage(cause) } }));
    }
  };

  const elapsed = runElapsedMs(run, now);
  const cost = usageParts(run.usage, costShown(ranOnIds))[1];
  const pendingGates = run.status === 'waiting' ? run.gates.filter((gate) => gate.state === 'pending') : [];
  const titleOf = (stepId: string) => run.steps.find((step) => step.id === stepId)?.title ?? stepId;
  // Who asks: "Codex (researcher)", named by the subagent (a step's title is its description), or the orchestrator.
  const askerOf = (stepId: string) =>
    stepId === 'orchestrator' ? `${agentName} (the orchestrator)` : run.kind === 'action' ? `${agentName}, in “${titleOf(stepId)}”,` : `${agentName} (${stepId})`;
  // A step's "Waiting for your approval" brings its card into view (an action's gate isn't under its step's id: the first card).
  const showCard = (stepId: string) => {
    const children = [...(cards.current?.children ?? [])] as HTMLElement[];
    const card = children.find((child) => child.dataset.step === stepId) ?? children[0];
    if (!card) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });
  };
  // Decided gates no listed step holds still show: a subagent's or an action's (rejected ones too), or the orchestrator's approval.
  const orphanGates = run.gates.filter((gate) => gate.state !== 'pending' && !run.steps.some((step) => step.id === gate.stepId));

  return (
    <section aria-label={`Run ${run.number}`} className={cn('min-w-0', className)}>
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={cn('text-fg tabular-nums', chat ? 'text-body font-medium' : 'text-title-sm')}>Run {run.number}</h2>
          <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-fg-secondary tabular-nums">
            <StatusMark mark={mark} className="mr-0.5" />
            <span className="text-fg">{mark.label}</span>
            <span aria-hidden>·</span>
            <span>{formatDuration(elapsed)}</span>
            {cost && (
              <>
                <span aria-hidden>·</span>
                {/* A dollar figure says what it means on the user's plan (M6e QA); a token count needs nothing. */}
                {pricedUsd(run.usage.costUsd) && costShown(ranOnIds) ? <RunCost agentIds={ranOnIds}>{cost}</RunCost> : <span>{cost}</span>}
              </>
            )}
          </p>
          {title && (
            <p
              className={cn('mt-1 line-clamp-2 min-w-0 text-fg [overflow-wrap:anywhere]', chat ? 'text-caption' : 'text-body')}
              title={title.text.length > 60 ? title.text : undefined}
            >
              <span className="text-fg-tertiary">{groupLabels[title.group]} · </span>
              <span className={title.code ? 'font-mono' : undefined}>{title.text}</span>
            </p>
          )}
          {!chat && (
            <p className="mt-0.5 text-caption text-fg-tertiary">
              {/* An action runs a script or an MCP tool: no agent, and the suite's mode doesn't apply. */}
              {run.kind !== 'action' && `${ranOn.join(', ')} · ${modeLabel(run.mode)} · `}
              Started {formatAgo(run.startedAt, now)}
              {starter && ` ${starter}`}
            </p>
          )}
          {/* Approving without asking shows plainly wherever the run does (the user's decision of 2026-11-30). */}
          {approvalBadge(run) && (
            <p className="mt-1.5">
              <Badge title={approvalHint(run)}>{approvalBadge(run)}</Badge>
            </p>
          )}
          {!chat && run.record && (
            <p className="mt-0.5 truncate text-caption text-fg-tertiary" title={run.record.id}>
              From the {run.record.collection} row {run.record.id}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!chat && !active && run.kind === 'task' && run.task && !run.workflow && <SaveTaskAsWorkflow run={{ ...run, task: run.task }} />}
          {active && (
            <LoadingButton size="sm" loading={busy === 'stop'} disabled={busy === 'resume'} onClick={() => void act('stop')}>
              <Square strokeWidth={1.75} aria-hidden />
              Stop
            </LoadingButton>
          )}
          {run.canResume && !active && (
            <LoadingButton size="sm" loading={busy === 'resume'} disabled={busy === 'stop'} onClick={() => void act('resume')}>
              <Play strokeWidth={1.75} aria-hidden />
              {run.status === 'failed' ? 'Try again' : 'Resume'}
            </LoadingButton>
          )}
        </div>
      </header>

      {actionError && (
        <Notice tone="failed" className="mt-3">
          {actionError}
        </Notice>
      )}
      {run.status === 'failed' && run.needsKey ? (
        // A key it failed for: named, with what it's for and its field right here, instead of a page to go find it on.
        <section aria-label={keyNeedTitle(run, run.needsKey)} className="mt-3 flex min-w-0 items-start gap-2">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-body text-fg [overflow-wrap:anywhere]">{keyNeedTitle(run, run.needsKey)}</p>
            <KeyNeedFix run={run} need={run.needsKey} />
          </div>
        </section>
      ) : run.error && (
        // Neutral even on a failed run: the run's dot and the failed step's dot already carry the red. M6b: it names the
        // step that didn't finish, and a missing tool, key or file points to Environment. A run you declined says so.
        <Notice
          icon={run.status === 'failed' && !isDeclined(run) ? CircleAlert : CircleMinus}
          className="mt-3"
          action={
            run.status === 'failed' && !isDeclined(run) && mentionsBrowser(run.error) ? (
              <Button size="sm" variant="ghost" onClick={() => setBrowserSetup(true)}>
                Set up browser
              </Button>
            ) : run.status === 'failed' && !isDeclined(run) && needsSetup(run.error) ? (
              <Button size="sm" variant="ghost" onClick={() => openAppPage('environment')}>
                Open Environment
              </Button>
            ) : undefined
          }
        >
          {isDeclined(run) ? `Declined: ${run.error}` : failedStepTitle(run) ? `${failedStepTitle(run)} didn’t finish: ${run.error}` : run.error}
        </Notice>
      )}
      {isHeld(run) && (
        // Idle grey, never amber: nothing waits for the user, and there's no "run anyway" (past the limit the agent would only fail).
        <Notice icon={Hourglass} className="mt-3">
          <span className="text-fg">
            {heldUntil(run.held)}: {run.held.reason.replace(/\.$/, '')}.
          </span>{' '}
          It continues by itself then. Stop ends it as usual.
        </Notice>
      )}
      {run.connect && isActive(run) && (
        // M11: the run waits for the person to connect what it needs; the popup has the connect card (M12: the browser's
        // stepper for "Waiting for your browser").
        <Notice
          icon={run.connect.needs.every((need) => need.kind === 'browser') ? AppWindow : KeyRound}
          className="mt-3"
          action={
            <Button size="sm" variant="ghost" onClick={() => showConnect(`connect:${run.id}`)}>
              Connect
            </Button>
          }
        >
          <span className="text-fg">Waiting for {connectNames(run.connect.needs)}</span>
          {run.connect.before ? ` before “${run.connect.before}”` : ''}. It goes on by itself once it’s connected.
        </Notice>
      )}
      <OverlapNotice run={run} className="mt-3" />
      {browserSetup && <BrowserSetupDialog open onOpenChange={setBrowserSetup} suiteId={run.suiteId} />}

      {(pendingGates.length > 0 || run.requests.length > 0) && (
        <div ref={cards} className={cn('flex flex-col', chat ? 'mt-3 gap-3' : 'mt-4 gap-3')}>
          {pendingGates.map((gate) => (
            <div key={gate.stepId} data-step={gate.stepId} tabIndex={-1} className="rounded-md">
              <GateCard run={run} gate={gate} stepTitle={titleOf(gate.stepId)} flat={chat} onDecided={onRun} />
            </div>
          ))}
          {run.requests.map((request) => {
            const ui = requests[request.requestId] ?? { state: 'pending' };
            const flat = chat ? 'rounded-none border-0 border-t p-0 pt-3' : undefined;
            if (request.type === 'permission') {
              // M9: Always allow remembers the tool (a command's first words) for this suite's chat and runs.
              const rule = alwaysFor(request);
              return (
                <div key={request.requestId} data-step={request.stepId} tabIndex={-1} className="rounded-md">
                  <PermissionCard
                    className={flat}
                    request={request}
                    agentName={askerOf(request.stepId)}
                    state={ui.state as PermissionState}
                    note={ui.note}
                    error={ui.error}
                    always={ui.always}
                    onAllow={() => void answer(request, { type: 'permission', decision: 'allow' }, { state: 'allowing' }, { state: 'allowed' })}
                    onDeny={(note) =>
                      void answer(request, { type: 'permission', decision: 'deny', ...(note ? { message: note } : {}) }, { state: 'denying' }, {
                        state: 'denied',
                        note: note || undefined,
                      })
                    }
                    {...(rule
                      ? {
                          alwaysHint: rule,
                          onAlways: () =>
                            void answer(request, { type: 'permission', decision: 'allow', always: true }, { state: 'allowing', always: true }, { state: 'allowed', always: true }),
                        }
                      : {})}
                  />
                </div>
              );
            }
            return (
              <div key={request.requestId} data-step={request.stepId} tabIndex={-1} className="rounded-md">
                <QuestionCard
                  className={flat}
                  questions={request.questions}
                  agentName={askerOf(request.stepId)}
                  state={ui.state as QuestionState}
                  answers={ui.answers}
                  error={ui.error}
                  onSubmit={(answers) => void answer(request, { type: 'question', answers }, { state: 'sending' }, { state: 'answered', answers })}
                />
              </div>
            );
          })}
        </div>
      )}

      <TaskFacts run={run} compact={chat} />

      {run.steps.length > 0 ? (
        <ol aria-label="Turns" className={cn('flex flex-col', chat ? 'mt-3 gap-1' : 'mt-4 gap-0.5')}>
          {run.steps.map((step) => (
            <StepRow key={step.id} step={step} run={run} compact={chat} activity={activity[step.id]} now={now} onShowCard={() => showCard(step.id)} />
          ))}
        </ol>
      ) : (
        <p className="mt-4 flex items-center gap-2 text-caption text-fg-tertiary">
          {active ? (
            <>
              <Spinner />
              {run.kind === 'task' || run.turns ? 'The orchestrator is reading the task' : 'Starting'}
            </>
          ) : (
            'Nothing ran.'
          )}
        </p>
      )}

      {orphanGates.length > 0 && (
        <div className="mt-2 flex flex-col gap-1">
          {orphanGates.map((gate) => (
            <DecidedGate key={gate.stepId} gate={gate} now={now} target={actionTarget(gate.stepId.replace(/#\d+$/, ''))} all={run.preApproved?.all === true} />
          ))}
        </div>
      )}

      <GatedActions actions={run.actions ?? []} now={now} compact={chat} />

      {messages.length > 0 && (
        <section aria-label="Messages" className={chat ? 'mt-3' : 'mt-5'}>
          <h3 className="flex items-baseline gap-2 text-label text-fg">
            Messages
            <span className="text-caption font-normal text-fg-tertiary tabular-nums">{formatCount(run.messageCount ?? messages.length)}</span>
          </h3>
          <div className="mt-2">
            <MessageThread messages={messages} count={run.messageCount ?? messages.length} fold={chat ? 3 : 6} now={now} compact={chat} />
          </div>
        </section>
      )}
    </section>
  );
}

/**
 * Where a step ran and why (M6b): "Sonnet 5.5 on Claude Code · UI code · your default agent". A step that left its agent
 * says so as its reason, with the move icon; it's grey, because nothing waits for you. The chat's compact card keeps
 * the model and agent only.
 */
function RouteLine({ route, compact }: { route: NonNullable<RunStep['route']>; compact: boolean }) {
  const line = compact ? modelOn(route) : `${modelOn(route)} · ${roleInfo[route.role].short} · ${route.reason}`;
  return (
    <p className="flex min-w-0 items-start gap-1 text-caption text-fg-tertiary" title={`${modelOn(route)} · ${roleInfo[route.role].short} · ${route.reason}`}>
      {route.movedFrom && <ArrowRightLeft className="mt-0.5 size-3 shrink-0" strokeWidth={1.75} aria-label="Moved" />}
      <span className={cn('min-w-0 [overflow-wrap:anywhere]', compact ? 'truncate' : 'line-clamp-2')}>{line}</span>
    </p>
  );
}

function StepRow({
  step,
  run,
  compact,
  activity,
  now,
  onShowCard,
}: {
  step: RunStep;
  run: RunInfo;
  compact: boolean;
  activity: string | undefined;
  now: number;
  onShowCard: () => void;
}) {
  const costShown = useCostRule();
  // An action's run has one step, which waits at the action's own gate (`action:<name>#<k>`, not the step's id).
  const atActionGate = run.kind === 'action' && step.status === 'waiting' && run.status === 'waiting' && run.gates.some((g) => g.state === 'pending');
  const mark: Mark = atActionGate ? { tone: 'waiting', label: 'Waiting for you' } : stepMark(step, run);
  const decided = run.gates.find((gate) => gate.stepId === step.id && gate.state !== 'pending');
  const parts =
    step.status === 'running' && step.startedAt !== null ? [formatDuration(now - step.startedAt)] : usageParts(step.usage, costShown([step.route?.agentId ?? run.agentId]));
  const detail = (() => {
    if (step.status === 'failed' && step.error) return { text: step.error, tone: 'text-fg-secondary' };
    if (step.status === 'waiting') {
      if (atActionGate || stepNeedsYou(step, run)) {
        const gate = atActionGate || run.gates.some((g) => g.stepId === step.id && g.state === 'pending');
        const request = run.requests.find((r) => r.stepId === step.id);
        const text = gate ? 'Waiting for your approval' : request?.type === 'permission' ? 'Waiting for your permission' : 'Waiting for your answer';
        return { text, tone: 'text-fg-secondary', card: true };
      }
      if (step.waitingFor) return { text: `Waiting for ${step.waitingFor}`, tone: 'text-fg-tertiary' };
      const gated = run.gates.some((g) => g.stepId === step.id && g.state === 'pending');
      return { text: gated ? 'Asks for your approval when the run resumes' : 'Waiting', tone: 'text-fg-tertiary' };
    }
    if (step.status === 'running') return { text: activity ?? 'Working', tone: 'text-fg-tertiary' };
    if (step.status === 'stopped') return { text: 'Stopped', tone: 'text-fg-tertiary' };
    if (step.status === 'done' && step.summary && !compact) return { text: step.summary, tone: 'text-fg-secondary' };
    return null;
  })();

  return (
    <li className={cn('flex min-w-0 gap-2.5', compact ? 'py-0.5' : 'py-1.5')}>
      <StatusMark mark={mark} className="mt-[3px]" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline justify-between gap-3">
          <span
            className={cn('min-w-0 text-body [overflow-wrap:anywhere]', step.status === 'pending' ? 'text-fg-secondary' : 'text-fg', compact ? 'truncate' : 'line-clamp-2')}
            title={step.title}
          >
            {step.title}
          </span>
          {parts.length > 0 && (
            <span className="shrink-0 text-caption whitespace-nowrap text-fg-tertiary tabular-nums">{parts.join(' · ')}</span>
          )}
        </div>
        {/* Said once: a stopped step's line already reads "Stopped". */}
        {detail?.text !== mark.label && <span className="sr-only">{mark.label}</span>}
        {detail && 'card' in detail ? (
          <button
            type="button"
            onClick={onShowCard}
            className="block min-w-0 text-left text-caption text-fg-secondary underline-offset-2 transition-colors duration-120 ease-out hover:text-fg hover:underline [overflow-wrap:anywhere]"
          >
            {detail.text}
          </button>
        ) : detail && (
          <p
            className={cn(
              'min-w-0 text-caption [overflow-wrap:anywhere]',
              detail.tone,
              compact || step.status === 'running' ? 'line-clamp-1' : 'line-clamp-3',
            )}
            title={detail.text.length > 80 ? detail.text : undefined}
          >
            {detail.text}
          </p>
        )}
        {step.route && <RouteLine route={step.route} compact={compact} />}
        {decided && !compact && (
          <div className="mt-0.5">
            <DecidedGate gate={decided} now={now} all={run.preApproved?.all === true} />
          </div>
        )}
      </div>
    </li>
  );
}

/** The badge's tooltip: Approve all also runs changed scripts and tools (the user's "Skip it too", 2026-11-30). */
function approvalHint(run: RunInfo): string {
  const gates = 'Gates approve themselves in this run, paying, publishing, sending and deleting included.';
  return run.preApproved?.all || run.autoApprove ? `${gates} Scripts or tools changed since you reviewed them run too; History lists each.` : `${gates} Changed scripts and tools still wait.`;
}

/** What the run approves without asking, when it does: "Approve everything", skipped approvals, or the suite's setting. */
function approvalBadge(run: RunInfo): string | null {
  if (run.preApproved?.all) return 'Approves everything';
  if (run.preApproved) return 'Approvals skipped';
  if (run.autoApprove) return 'Approves all gates';
  return null;
}
