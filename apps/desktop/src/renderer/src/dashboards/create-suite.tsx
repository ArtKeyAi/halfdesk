import { AGENT_NAMES, type AgentId, type AgentInfo, type EditJob, type SuiteDetail, type SuiteSettings, type Tier } from '@halfdesk/types';
import { ChevronDown, LayoutDashboard } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  Button,
  cn,
  LoadingButton,
  Notice,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  StatusDot,
  useInstant,
} from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { formatDuration } from '@/lib/format';
import { EffortPicker } from '@/agents/effort-picker';
import { ModelPicker } from '@/agents/model-picker';
import { modelOf, modelOn, pickName, placeName } from '@/agents/models';
import { useAgentList, useModels } from '@/agents/use-models';
import { useNow } from '@/suites/use-runs';

/**
 * The agent and model a Create runs on. Null is the default: the suite's own agent when its settings name one, else
 * the app's default agent, and the model Automatic picks (M6b). `tier` stays for callers that still send one; this
 * chooser never sets it.
 */
export interface CreateChoice {
  agentId: AgentId | null;
  tier: Tier | null;
  /** One of the agent's models, which pins this job to it. */
  model?: string | null;
  /** M6f: the model's thinking level; null or absent: Automatic. */
  effort?: string | null;
}

/** The agent a choice runs on: the one picked, else the suite's, else the app's default. */
const agentOfChoice = (choice: CreateChoice, agents: AgentInfo[] | null, suiteAgent: AgentId | null): AgentId | null =>
  choice.agentId ?? suiteAgent ?? agents?.find((agent) => agent.isDefault)?.id ?? null;

/** What `suites.create` and `dashboards.change` take for a choice. A picked model names its agent too. */
export function choiceParams(choice: CreateChoice, agents: AgentInfo[] | null, suiteAgent: AgentId | null) {
  const model = choice.model ?? null;
  return {
    agentId: choice.agentId ?? (model ? agentOfChoice(choice, agents, suiteAgent) : null),
    ...(model ? { model } : {}),
    ...(model && choice.effort ? { effort: choice.effort } : {}),
    ...(choice.tier ? { tier: choice.tier } : {}),
  };
}

const DEFAULT = 'default';
const LINES_SHOWN = 4;

/**
 * "Create dashboard" at the foot of the action panel, on every tab. It's secondary: Run stays the panel's primary
 * action. One click starts it on the default agent and model; the chooser beside it picks others. While the agent works,
 * its latest progress lines show here with Stop, and when it's done the page turns into the dashboard.
 */
export function CreateSuite({ suite, job }: { suite: SuiteDetail; job: EditJob | null }) {
  const [choice, setChoice] = useState<CreateChoice>({ agentId: null, tier: null });
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const agents = useAgents();
  const broken = suite.problems.length > 0;
  const create = job?.kind === 'create' && job.id !== dismissed ? job : null;
  // Another kind of edit (a chat-started change) still blocks a Create, since one job runs per suite.
  const busy = job?.status === 'working' && job.kind !== 'create';

  const start = async () => {
    setStarting(true);
    setStartError(null);
    try {
      setDismissed(null);
      await call('suites.create', { suiteId: suite.id, ...choiceParams(choice, agents, suite.settings.agentId) });
    } catch (cause) {
      setStartError(errorMessage(cause));
    } finally {
      setStarting(false);
    }
  };

  if (create?.status === 'working') return <Working job={create} suiteId={suite.id} />;

  const failed = create?.status === 'failed' ? create : null;
  const stopped = create?.status === 'stopped' ? create : null;

  return (
    <section aria-label="Create dashboard" className="shrink-0 border-t border-border px-4 pt-3 pb-4">
      {failed ? (
        <Notice tone="failed" className="mb-3">
          Couldn’t create it: {failed.error ?? 'the agent stopped without saying why.'}
        </Notice>
      ) : stopped ? (
        <p className="appear mb-3 text-caption text-fg-secondary">Stopped. Nothing was changed.</p>
      ) : (
        <p className="mb-3 text-caption text-fg-secondary">
          {broken
            ? 'Once its folder loads again, an agent can build this suite a dashboard.'
            : 'An agent builds this suite a dashboard to run and track it from. You can undo it.'}
        </p>
      )}
      {startError && (
        <Notice tone="failed" className="mb-3">
          {startError}
        </Notice>
      )}
      <div className="flex items-center justify-between gap-2">
        <LoadingButton loading={starting} disabled={broken || busy} onClick={() => void start()} title={busy ? 'Another edit is running on this suite.' : undefined}>
          <LayoutDashboard strokeWidth={1.75} aria-hidden />
          {failed || stopped ? 'Try again' : 'Create dashboard'}
        </LoadingButton>
        <CreateOptions choice={choice} onChoice={setChoice} agents={agents} suiteAgent={suite.settings.agentId} suiteModels={suite.settings.models} disabled={broken || starting} />
      </div>
      {(failed || stopped) && (
        <button type="button" className="mt-2 text-caption text-fg-tertiary underline underline-offset-2" onClick={() => setDismissed(create!.id)}>
          Dismiss
        </button>
      )}
    </section>
  );
}

/** The job at work: its latest lines, the time so far, and Stop. */
function Working({ job, suiteId }: { job: EditJob; suiteId: SuiteDetail['id'] }) {
  const now = useNow(true);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lines = job.progress.slice(-LINES_SHOWN);
  const first = job.progress.length - lines.length;

  const stop = async () => {
    setStopping(true);
    setError(null);
    try {
      await call('dashboards.stop', { suiteId });
    } catch (cause) {
      setError(errorMessage(cause));
      setStopping(false);
    }
  };

  return (
    <section aria-label="Creating the suite" className="shrink-0 border-t border-border px-4 pt-3 pb-4">
      <div className="flex items-center gap-2">
        <StatusDot tone="running" pulse />
        <h3 className="flex-1 text-body font-medium text-fg">Creating the dashboard</h3>
        <span className="text-caption text-fg-tertiary tabular-nums">{formatDuration(now - job.startedAt)}</span>
      </div>
      {/* The last few lines, newest at the bottom; the box keeps its height so the panel doesn't jump. */}
      <ol aria-label="Progress" aria-live="polite" className="mt-1.5 flex h-[72px] flex-col overflow-hidden pl-4">
        {lines.length === 0 && <li className="text-caption text-fg-tertiary">Starting {job.route ? placeName(job.route.agentId, { id: job.route.model, label: job.route.modelLabel }) : AGENT_NAMES[job.agentId]}.</li>}
        {lines.map((line, index) => (
          <li
            key={first + index}
            className={cn(
              'truncate text-caption transition-opacity duration-180 ease-out starting:opacity-0',
              index === lines.length - 1 ? 'text-fg' : 'text-fg-tertiary',
            )}
            title={line}
          >
            {line}
          </li>
        ))}
      </ol>
      {error && (
        <Notice tone="failed" className="mt-2">
          Couldn’t stop it: {error}
        </Notice>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-caption text-fg-tertiary">
          {job.route ? modelOn(job.route) : AGENT_NAMES[job.agentId]}
        </span>
        <LoadingButton size="sm" loading={stopping} onClick={() => void stop()}>
          Stop
        </LoadingButton>
      </div>
    </section>
  );
}

/** Every agent the app knows, kept current. */
export const useAgents = useAgentList;

/**
 * What the chooser's button says: the agent the job will run on (the one picked, else the suite's own, else the app's
 * default), and the model when one is picked.
 */
function describeChoice(choice: CreateChoice, agents: AgentInfo[] | null, suiteAgent: AgentId | null): { agent: string; model: string | null; full: string } {
  const agentId = agentOfChoice(choice, agents, suiteAgent);
  if (!agentId) return { agent: 'Default agent', model: null, full: 'Default agent' };
  if (!choice.model) return { agent: AGENT_NAMES[agentId], model: null, full: AGENT_NAMES[agentId] };
  // A model of the model providers reads by its provider ("OpenRouter · GLM-5"); the thinking level is in the title.
  const name = pickName({ agentId, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) }, agents);
  return { agent: name.agent, model: name.model, full: name.text };
}

/** The agent's name gives way first in a narrow panel; the model, the part just chosen, always shows whole. */
function ChoiceLabel({ choice, agents, suiteAgent }: { choice: CreateChoice; agents: AgentInfo[] | null; suiteAgent: AgentId | null }) {
  const { agent, model, full } = describeChoice(choice, agents, suiteAgent);
  return (
    <span className="flex min-w-0 items-baseline" title={full}>
      <span className="truncate">{agent}</span>
      {model && <span className="max-w-[60%] shrink-0 truncate whitespace-pre"> · {model}</span>}
    </span>
  );
}

/** The agent and model for a Create, in a popover. */
export function CreateOptions({
  choice,
  onChoice,
  agents,
  suiteAgent,
  suiteModels,
  disabled,
  trigger,
  footer,
}: {
  choice: CreateChoice;
  onChoice: (choice: CreateChoice) => void;
  agents: AgentInfo[] | null;
  /** The agent the suite's settings name (null: the app's default): what the job runs on when none is picked. */
  suiteAgent: AgentId | null;
  /** The suite's own model picks: one for UI code (or all work) pins the job. */
  suiteModels?: SuiteSettings['models'];
  disabled?: boolean;
  /** Replaces the default "Agent · model" button. */
  trigger?: ReactNode;
  /** An action under the choices, such as "Create again". */
  footer?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const instant = useInstant();
  const select = useInstant();
  const installed = (agents ?? []).filter((agent) => agent.installed);
  const fallback = agents?.find((agent) => agent.isDefault);
  const { models } = useModels();
  const agentId = agentOfChoice(choice, agents, suiteAgent);
  // Create and dashboard changes are UI code (M6b): Automatic names its pick when it runs on this agent.
  const auto = models?.roles.find((row) => row.role === 'code')?.auto ?? null;
  const autoHere = auto && agentId && (auto.movedFrom ?? auto.agentId) === agentId ? auto : null;
  // A pick of yours for UI code (this suite's, else Settings') pins Create and dashboard changes whatever Automatic
  // would choose, so the chooser names it rather than the automatic model.
  const ownPin = suiteModels?.code ?? suiteModels?.all ?? null;
  const pin = ownPin ?? models?.roles.find((row) => row.role === 'code')?.pick ?? null;
  const pinName = pin ? pickName(pin, agents) : null;
  const picked = choice.model && agentId ? { agentId, model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) } : null;
  const pickedModel = modelOf(picked, agents);
  const autoLabel = pinName ? `Your pick (${pinName.model})` : autoHere ? `Automatic (${autoHere.modelLabel})` : 'Automatic';
  const autoHint = pinName
    ? `${pinName.text}: your pick for ${ownPin ? 'this suite' : 'UI code'}`
    : autoHere
      ? `${modelOn(autoHere)}: ${autoHere.reason}`
      : 'The model this agent fits to UI code';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger ?? (
          <Button variant="ghost" size="sm" className="min-w-0 shrink" {...instant.trigger}>
            <ChoiceLabel choice={choice} agents={agents} suiteAgent={suiteAgent} />
            <ChevronDown strokeWidth={1.75} aria-hidden />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent instant={instant.instant} align="end" className="w-80 p-4" {...instant.content}>
        <p className="text-body font-medium text-fg">Who builds it</p>
        <p className="mt-0.5 text-caption text-fg-secondary">The agent and model that write the dashboard. A more capable model tailors it more, and costs more.</p>
        <label htmlFor="create-agent" className="mt-4 mb-1.5 block text-label text-fg">
          Agent
        </label>
        <Select
          value={choice.agentId ?? DEFAULT}
          onValueChange={(next) => onChoice({ ...choice, agentId: next === DEFAULT ? null : (next as AgentId), model: null, effort: null })}
          disabled={!agents}
        >
          <SelectTrigger id="create-agent" {...select.trigger}>
            <SelectValue placeholder={agents ? 'Choose an agent' : 'Checking your agents'} />
          </SelectTrigger>
          <SelectContent instant={select.instant} {...select.content}>
            {suiteAgent ? (
              <SelectItem value={DEFAULT} description="The agent set in this suite’s Settings.">
                This suite’s agent ({AGENT_NAMES[suiteAgent]})
              </SelectItem>
            ) : (
              <SelectItem value={DEFAULT} description="Follows the default you set on the Agents page.">
                Default agent{fallback ? ` (${AGENT_NAMES[fallback.id]})` : ''}
              </SelectItem>
            )}
            {installed.length > 0 && <SelectSeparator />}
            {installed.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {AGENT_NAMES[agent.id]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label htmlFor="create-model" className="mt-4 mb-1.5 block text-label text-fg">
          Model
        </label>
        <ModelPicker
          id="create-model"
          value={picked}
          onChange={(pick) => onChoice({ ...choice, model: pick?.model ?? null, effort: pick?.effort ?? null })}
          agents={agents}
          only={agentId}
          autoLabel={autoLabel}
          autoHint={autoHint}
          disabled={!agents || !agentId}
        />
        {pickedModel?.efforts?.length ? (
          <div className="appear">
            <label htmlFor="create-effort" className="mt-4 mb-1.5 block text-label text-fg">
              Thinking
            </label>
            <EffortPicker id="create-effort" variant="field" model={pickedModel} value={choice.effort} onChange={(effort) => onChoice({ ...choice, effort })} />
          </div>
        ) : null}
        {footer && <div className="mt-4 flex justify-end">{footer(() => setOpen(false))}</div>}
      </PopoverContent>
    </Popover>
  );
}
