import type { AgentEvent, AgentInfo, PermissionMode } from '@halfdesk/types';
import { X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, LoadingButton, Notice, PermissionCard, QuestionCard, Segmented, Spinner } from '@halfdesk/ui';
import { TranscriptItem, TurnEnd } from '@/components/transcript';
import { call, errorMessage, listen } from '@/lib/data';
import { applyEvent, emptyLog, hasPendingRequest, markRequest, type LogItem, type SessionLog } from './session-log';

const modes: Array<{ value: PermissionMode; label: string; hint: string }> = [
  { value: 'manual', label: 'Manual', hint: 'Asks before every change or command.' },
  { value: 'acceptEdits', label: 'Accept edits', hint: 'Changes files without asking; asks before commands.' },
  { value: 'auto', label: 'Auto', hint: 'Runs without asking.' },
];

type Phase = 'idle' | 'starting' | 'running' | 'stopping';

/**
 * Runs the fixed test prompt on one agent and streams what it does: text, tools, the permission and question cards,
 * and how the turn ended. Closing the panel, or leaving the page, stops a session that's still running.
 */
export function TestPanel({ agent, onClose }: { agent: AgentInfo; onClose: () => void }) {
  const [mode, setMode] = useState<PermissionMode>('manual');
  const [phase, setPhase] = useState<Phase>('idle');
  const [log, setLog] = useState<SessionLog>(emptyLog);
  const [startError, setStartError] = useState<string | null>(null);
  /** The name of the model the test runs on, once it has started. */
  const [model, setModel] = useState<string | null>(null);
  const session = useRef<string | null>(null);
  // Events can arrive before `session.start` answers with the id; keep them until it does.
  const early = useRef<Map<string, AgentEvent[]> | null>(null);
  const exited = useRef(true);
  const unmounted = useRef(false);

  useEffect(
    () =>
      listen((event) => {
        if (event.name !== 'session.event' || event.payload.agentId !== agent.id) return;
        const { sessionId, event: agentEvent } = event.payload;
        if (sessionId === session.current) {
          if (agentEvent.type === 'exit') exited.current = true;
          setLog((current) => applyEvent(current, agentEvent));
        } else if (early.current) {
          early.current.set(sessionId, [...(early.current.get(sessionId) ?? []), agentEvent]);
        }
      }),
    [agent.id],
  );

  // Leaving the page or closing the panel must not leave an agent waiting on a card nobody can see.
  useEffect(
    () => {
      unmounted.current = false;
      return () => {
        unmounted.current = true;
        if (session.current && !exited.current) void call('session.stop', { sessionId: session.current }).catch(() => {});
      };
    },
    [],
  );

  const finished = log.exited || log.end !== null;
  const active = (phase === 'running' || phase === 'stopping') && !finished;
  const busy = phase === 'starting' || active;

  const run = async () => {
    setLog(emptyLog);
    setStartError(null);
    setPhase('starting');
    session.current = null;
    early.current = new Map();
    try {
      const { sessionId, model: started } = await call('session.start', { agentId: agent.id, mode });
      const buffered = early.current.get(sessionId) ?? [];
      // Closed while it was starting: nobody is left to answer its cards, so end it.
      if (unmounted.current) {
        if (!buffered.some((event) => event.type === 'exit')) void call('session.stop', { sessionId }).catch(() => {});
        return;
      }
      session.current = sessionId;
      setModel(started);
      exited.current = buffered.some((event) => event.type === 'exit');
      setLog(buffered.reduce(applyEvent, emptyLog));
      setPhase('running');
    } catch (error) {
      setStartError(errorMessage(error));
      setPhase('idle');
    } finally {
      early.current = null;
    }
  };

  const stop = async () => {
    const sessionId = session.current;
    if (!sessionId) return;
    setPhase('stopping');
    // The session may have ended on its own meanwhile; that's fine.
    await call('session.stop', { sessionId }).catch(() => {});
    setLog((current) =>
      current.exited ? current : { ...current, end: current.end ?? { status: 'interrupted', error: null } },
    );
  };

  const close = () => {
    onClose();
  };

  const answerPermission = async (requestId: string, decision: 'allow' | 'deny', note?: string) => {
    const sessionId = session.current;
    if (!sessionId) return;
    const sending = decision === 'allow' ? 'allowing' : 'denying';
    setLog((current) => markRequest(current, requestId, { state: sending, error: null }));
    try {
      await call('session.answer', {
        sessionId,
        requestId,
        answer: { type: 'permission', decision, ...(note ? { message: note } : {}) },
      });
      setLog((current) =>
        markRequest(current, requestId, { state: decision === 'allow' ? 'allowed' : 'denied', note }, sending),
      );
    } catch (error) {
      setLog((current) => markRequest(current, requestId, { state: 'pending', error: errorMessage(error) }, sending));
    }
  };

  const answerQuestion = async (requestId: string, answers: Record<string, string>) => {
    const sessionId = session.current;
    if (!sessionId) return;
    setLog((current) => markRequest(current, requestId, { state: 'sending', error: null }));
    try {
      await call('session.answer', { sessionId, requestId, answer: { type: 'question', answers } });
      setLog((current) => markRequest(current, requestId, { state: 'answered', answers }, 'sending'));
    } catch (error) {
      setLog((current) => markRequest(current, requestId, { state: 'pending', error: errorMessage(error) }, 'sending'));
    }
  };

  const hint = modes.find((m) => m.value === mode)?.hint;
  const started = phase !== 'idle' || log.items.length > 0;

  return (
    <section
      aria-label={`Test ${agent.name}`}
      className="appear col-span-3 -mx-6 mt-3 border-t border-border bg-bg-subtle px-6 pt-4 pb-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-body font-medium text-fg">Test {agent.name}</h3>
          <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
            Asks it to create hello.txt in a scratch folder, on {model ? <><span className="text-fg">{model}</span>, </> : null}
            its model for quick summaries. Even this short test reads thousands of input tokens, mostly cached: the agent
            sends its own instructions with every step.
          </p>
        </div>
        <Button variant="ghost" size="sm" className="w-7 px-0" aria-label="Close test" onClick={close}>
          <X strokeWidth={1.75} />
        </Button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented aria-label="Permission mode" value={mode} onValueChange={setMode} options={modes} disabled={busy} />
        <p className="min-w-0 flex-1 text-caption text-fg-tertiary">{hint}</p>
        {active ? (
          <LoadingButton size="sm" onClick={stop} loading={phase === 'stopping'}>
            Stop
          </LoadingButton>
        ) : (
          <LoadingButton variant="primary" size="sm" onClick={run} loading={phase === 'starting'}>
            {finished ? 'Run again' : 'Run test'}
          </LoadingButton>
        )}
      </div>

      {startError && (
        <Notice tone="failed" className="mt-3">
          Couldn't start the test: {startError}
        </Notice>
      )}

      {started && !startError && (
        <Transcript
          agent={agent}
          log={log}
          phase={phase}
          onAllow={(id) => answerPermission(id, 'allow')}
          onDeny={(id, note) => answerPermission(id, 'deny', note || undefined)}
          onAnswer={answerQuestion}
        />
      )}
    </section>
  );
}

function Transcript({
  agent,
  log,
  phase,
  onAllow,
  onDeny,
  onAnswer,
}: {
  agent: AgentInfo;
  log: SessionLog;
  phase: Phase;
  onAllow: (requestId: string) => void;
  onDeny: (requestId: string, note: string) => void;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Follow the stream while the reader is at the bottom; leave them be once they scroll up.
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && stick.current) node.scrollTop = node.scrollHeight;
  }, [log]);

  const finished = log.exited || log.end !== null;
  const working = !finished && !hasPendingRequest(log);

  return (
    <div
      ref={scroller}
      onScroll={(event) => {
        const node = event.currentTarget;
        stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
      }}
      className="mt-4 max-h-[min(520px,60vh)] overflow-x-hidden overflow-y-auto border-t border-border pt-4 select-text"
    >
      <div className="flex max-w-[720px] flex-col gap-3">
        {log.items.map((item) => (
          <Item key={item.key} item={item} agentName={agent.name} onAllow={onAllow} onDeny={onDeny} onAnswer={onAnswer} />
        ))}
        {working && (
          <p className="flex items-center gap-2 text-caption text-fg-tertiary">
            <Spinner />
            {phase === 'starting' ? `Starting ${agent.name}` : phase === 'stopping' ? 'Stopping' : 'Working'}
          </p>
        )}
        {log.end && <TurnEnd end={log.end} usage={log.usage} agentId={agent.id} />}
      </div>
    </div>
  );
}

function Item({
  item,
  agentName,
  onAllow,
  onDeny,
  onAnswer,
}: {
  item: LogItem;
  agentName: string;
  onAllow: (requestId: string) => void;
  onDeny: (requestId: string, note: string) => void;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
}) {
  return (
    <TranscriptItem
      item={item}
      renderRequest={(request) =>
        request.kind === 'permission' ? (
          <PermissionCard
            request={request.request}
            agentName={agentName}
            state={request.state}
            note={request.note}
            error={request.error}
            onAllow={() => onAllow(request.requestId)}
            onDeny={(note) => onDeny(request.requestId, note)}
          />
        ) : (
          <QuestionCard
            questions={request.questions}
            agentName={agentName}
            state={request.state}
            answers={request.answers}
            error={request.error}
            onSubmit={(answers) => onAnswer(request.requestId, answers)}
          />
        )
      }
    />
  );
}
