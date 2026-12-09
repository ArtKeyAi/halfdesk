import { AGENT_NAMES, type AgentInfo, type LimitedAgent, type ModelPick, type ModelsState, type Role, type RouteMove } from '@halfdesk/types';
import { ArrowRightLeft, Hourglass } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button, formatAgo, formatUsd, Input, LoadingButton, Meter, Notice, Skeleton, Switch } from '@halfdesk/ui';
import { EffortPicker } from '@/agents/effort-picker';
import { ModelPicker } from '@/agents/model-picker';
import { canPickOn, modelOf, modelOn, pickName, placeName, roleInfo, roleOrder, withEffort } from '@/agents/models';
import { useAgentList, useModels } from '@/agents/use-models';
import { call, errorMessage } from '@/lib/data';
import { formatUntil } from '@/schedules/describe';

/**
 * Settings → Models (M6b): each kind of work with what Automatic picks now and why, or your pick, which pins it; then
 * what happens when a plan runs out: active moves and limits, and the pay-per-token fallback with its monthly cap.
 */
export function ModelsSettings() {
  const { models, error, retry, setModels } = useModels();
  const agents = useAgentList();
  const headingId = useId();

  return (
    <>
      <section aria-labelledby={`${headingId}-models`}>
        <h2 id={`${headingId}-models`} className="text-title-sm text-fg">
          Models
        </h2>
        <p className="mt-0.5 text-body text-fg-secondary">
          Each kind of work runs on the model that fits it, across your signed-in agents. Pick a model to pin that work to it.
        </p>
        {error && !models ? (
          <Notice tone="failed" className="mt-4" action={<Button size="sm" onClick={retry}>Try again</Button>}>
            Couldn’t read the model settings: {error}
          </Notice>
        ) : !models ? (
          <RolesSkeleton />
        ) : (
          <Roles models={models} agents={agents} onModels={setModels} />
        )}
      </section>

      <section aria-labelledby={`${headingId}-limits`}>
        <h2 id={`${headingId}-limits`} className="text-title-sm text-fg">
          Near a plan’s limit
        </h2>
        <p className="mt-0.5 text-body text-fg-secondary">
          At 80% of a 5-hour or weekly window, Halfdesk asks in the waiting list before it moves work. At 100%, work that isn’t pinned moves by itself.
        </p>
        {models ? (
          <>
            <MovesAndLimits moves={models.moves} limited={models.limited} onModels={setModels} />
            <PaidFallback models={models} onModels={setModels} />
          </>
        ) : (
          !error && <Skeleton className="mt-5 h-16 w-full" />
        )}
      </section>
    </>
  );
}

function RolesSkeleton() {
  return (
    <ul aria-busy aria-label="Reading the model settings" className="mt-4">
      {roleOrder.map((role) => (
        <li key={role} className="grid grid-cols-[minmax(0,1fr)_minmax(0,280px)] items-center gap-6 border-t border-border py-3.5">
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-56" />
          </div>
          <Skeleton className="h-8 w-full" />
        </li>
      ))}
    </ul>
  );
}

function Roles({ models, agents, onModels }: { models: ModelsState; agents: AgentInfo[] | null; onModels: (state: ModelsState) => void }) {
  const [saving, setSaving] = useState<Role | null>(null);
  const [error, setError] = useState<{ role: Role; message: string } | null>(null);
  const noAgent = agents !== null && !agents.some(canPickOn) && models.roles.every((row) => row.auto === null);

  const set = async (role: Role, pick: ModelPick | null) => {
    setSaving(role);
    setError(null);
    try {
      onModels(await call('models.set', { role, pick }));
    } catch (cause) {
      setError({ role, message: errorMessage(cause) });
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      {noAgent && (
        <Notice className="mt-4">No agent is signed in yet, so there’s no model to run work on. Sign in to one on the Agents page.</Notice>
      )}
      <ul aria-label="Models for each kind of work" className="mt-4">
        {roleOrder.map((role) => {
          const row = models.roles.find((r) => r.role === role) ?? { role, auto: null, pick: null };
          const auto = row.auto;
          const name = row.pick ? pickName(row.pick, agents) : null;
          const stale = Boolean(name && agents && !name.listed);
          const pickerId = `role-${role}`;
          const status = stale
            ? `${name!.agent} doesn’t list ${name!.model} now. Pick another model, or go back to Automatic.`
            : row.pick
              ? 'Your pick. Nothing moves this work, even near a limit.'
              : auto
                ? `Now ${modelOn(auto)}, ${auto.reason}.`
                : 'Automatic, once an agent is signed in.';
          return (
            <li key={role} className="grid grid-cols-[minmax(0,1fr)_minmax(0,280px)] items-start gap-x-6 gap-y-2 border-t border-border py-3.5">
              <div className="min-w-0">
                <label htmlFor={pickerId} className="text-body font-medium text-fg">
                  {roleInfo[role].label}
                </label>
                <p className="mt-0.5 text-caption text-fg-secondary">{roleInfo[role].hint}</p>
                <p id={`${pickerId}-status`} aria-live="polite" title={status.length > 90 ? status : undefined} className="mt-1 line-clamp-2 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
                  {stale && <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-status-failed align-middle" />}
                  {status}
                </p>
                {error?.role === role && (
                  <Notice tone="failed" className="mt-2">
                    Couldn’t change it: {error.message}
                  </Notice>
                )}
              </div>
              <div className="mt-0.5 flex min-w-0 flex-col items-start gap-1">
                <ModelPicker
                  id={pickerId}
                  value={row.pick}
                  onChange={(pick) => void set(role, pick)}
                  agents={agents}
                  autoLabel={auto ? `Automatic (${auto.modelLabel})` : 'Automatic'}
                  autoHint={auto ? `${capitalized(auto.reason)} · ${placeName(auto.agentId, { id: auto.model, label: auto.modelLabel })}` : 'Picks once an agent is signed in'}
                  busy={saving === role}
                  disabled={saving !== null}
                />
                {row.pick && (
                  <EffortPicker
                    model={modelOf(row.pick, agents)}
                    value={row.pick.effort}
                    onChange={(effort) => void set(role, withEffort(row.pick!, effort))}
                    label={`Thinking for ${roleInfo[role].label}`}
                    disabled={saving !== null}
                    className="appear pl-[11px]"
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function MovesAndLimits({ moves, limited, onModels }: { moves: RouteMove[]; limited: LimitedAgent[]; onModels: (state: ModelsState) => void }) {
  const [stopping, setStopping] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = Date.now();

  const stop = async (move: RouteMove) => {
    setStopping(move.from);
    setError(null);
    try {
      onModels(await call('models.move', { agentId: move.from, accept: false }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setStopping(null);
    }
  };

  if (moves.length === 0 && limited.length === 0) {
    return <p className="mt-4 border-t border-border pt-3.5 text-caption text-fg-tertiary">Nothing is moved or limited now.</p>;
  }
  return (
    <>
      <ul aria-label="Moves and limits" className="mt-4">
        {moves.map((move) => (
          <li key={`move-${move.from}`} className="appear flex items-start gap-3 border-t border-border py-3">
            <ArrowRightLeft className="mt-0.5 size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-body text-fg [overflow-wrap:anywhere]">
                Movable work goes to {AGENT_NAMES[move.to]} until {move.until === null ? `${AGENT_NAMES[move.from]}’s window resets` : formatUntil(move.until, now)}
              </p>
              <p className="text-caption text-fg-tertiary">
                Away from {AGENT_NAMES[move.from]}, since you chose Move {formatAgo(Math.min(move.acceptedAt, now), now)}. Pinned work stays.
              </p>
            </div>
            <LoadingButton variant="ghost" size="sm" loading={stopping === move.from} disabled={stopping !== null} onClick={() => void stop(move)}>
              Stop
            </LoadingButton>
          </li>
        ))}
        {limited.map((limit) => (
          <li key={`limit-${limit.agentId}`} className="appear flex items-start gap-3 border-t border-border py-3">
            {/* Idle grey, as held runs are: nothing waits for you, it ends by itself at the reset. */}
            <Hourglass className="mt-0.5 size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-body text-fg [overflow-wrap:anywhere]">
                {AGENT_NAMES[limit.agentId]} is at its limit until {limit.until === null ? 'its window resets' : formatUntil(limit.until, now)}
              </p>
              <p className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">
                {capitalized(limit.reason.replace(/\.$/, ''))}. Movable work falls back to another agent; pinned work waits.
              </p>
            </div>
          </li>
        ))}
      </ul>
      {error && (
        <Notice tone="failed" className="mt-2">
          Couldn’t stop the move: {error}
        </Notice>
      )}
    </>
  );
}

function PaidFallback({ models, onModels }: { models: ModelsState; onModels: (state: ModelsState) => void }) {
  const id = useId();
  const paid = models.paidFallback;
  const [on, setOn] = useState(paid.on);
  const [cap, setCap] = useState(String(paid.capUsd));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Follow changes made elsewhere (the chat), unless an edit is under way.
  useEffect(() => {
    if (saving) return;
    setOn(paid.on);
    setCap(String(paid.capUsd));
  }, [paid.on, paid.capUsd]);

  const capValue = Number(cap.replace(/[$,\s]/g, ''));
  const capProblem = cap.trim() === '' || !Number.isFinite(capValue) || capValue < 0 || capValue > 10000 ? 'Enter an amount from $0 to $10,000.' : null;

  const save = async (next: { on: boolean; capUsd: number }) => {
    setSaving(true);
    setError(null);
    try {
      onModels(await call('models.setPaidFallback', next));
    } catch (cause) {
      setOn(paid.on);
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const saveCap = () => {
    if (capProblem || capValue === paid.capUsd) return;
    void save({ on, capUsd: capValue });
  };

  const over = paid.spentUsd >= paid.capUsd && paid.capUsd > 0;
  return (
    <div className="mt-4 border-t border-border pt-4">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <label htmlFor={`${id}-on`} className="text-body font-medium text-fg">
            Pay-per-token fallback
          </label>
          <p id={`${id}-hint`} className="mt-0.5 text-caption text-fg-secondary">
            When your plans are at their limit, movable work may use pay-per-token keys, such as OpenRouter, up to a monthly cap. Moving between your plans, and to free models, is always allowed.
          </p>
        </div>
        <Switch
          id={`${id}-on`}
          aria-describedby={`${id}-hint`}
          className="mt-1"
          checked={on}
          disabled={saving}
          onCheckedChange={(next) => {
            setOn(next);
            void save({ on: next, capUsd: capProblem ? paid.capUsd : capValue });
          }}
        />
      </div>
      {on && (
        <div className="appear mt-4 grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-6 gap-y-1.5">
          <label htmlFor={`${id}-cap`} className="pt-1.5 text-label text-fg">
            Monthly cap
          </label>
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <span className="text-body text-fg-secondary" aria-hidden>
                $
              </span>
              <Input
                id={`${id}-cap`}
                inputMode="decimal"
                className="w-28 tabular-nums"
                value={cap}
                invalid={Boolean(capProblem)}
                aria-describedby={`${id}-cap-caption`}
                disabled={saving}
                onChange={(event) => setCap(event.target.value)}
                onBlur={saveCap}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') saveCap();
                }}
              />
              <span className="text-caption text-fg-tertiary">a month</span>
            </div>
            <Meter value={paid.capUsd > 0 ? paid.spentUsd / paid.capUsd : paid.spentUsd > 0 ? 1 : 0} failed={over} label={`Spent ${formatUsd(paid.spentUsd)} of ${formatUsd(paid.capUsd)} this month`} className="mt-1 max-w-[240px]" />
            <p id={`${id}-cap-caption`} className="text-caption text-fg-tertiary tabular-nums [overflow-wrap:anywhere]">
              {capProblem ? (
                <span className="text-fg">
                  <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-status-failed align-middle" />
                  {capProblem}
                </span>
              ) : over ? (
                `Spent ${formatUsd(paid.spentUsd)} of ${formatUsd(paid.capUsd)} this month, so pay-per-token models are off until the month ends.`
              ) : (
                `Spent ${formatUsd(paid.spentUsd)} of ${formatUsd(paid.capUsd)} this month.`
              )}
            </p>
          </div>
        </div>
      )}
      {error && (
        <Notice tone="failed" className="mt-3">
          Couldn’t change the fallback: {error}
        </Notice>
      )}
    </div>
  );
}
