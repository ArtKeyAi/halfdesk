import {
  AGENT_NAMES,
  askTitle,
  effectiveAsk,
  type AgentId,
  type AgentInfo,
  type AskLevel,
  type ModelPick,
  type ModelsState,
  type SuiteDetail,
  type SuiteSettings as Settings,
  type Role,
} from '@halfdesk/types';
import { AppWindow, FileArchive, FolderOpen, ListTree, MonitorUp, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@halfdesk/ui';
import { AlertDialogTrigger } from '@halfdesk/ui';
import { Label } from '@halfdesk/ui';
import { Notice } from '@halfdesk/ui';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@halfdesk/ui';
import { LoadingButton } from '@halfdesk/ui';
import { Switch } from '@halfdesk/ui';
import { Term } from '@/components/term';
import { platform } from '@/lib/api';
import { call, errorMessage, listen } from '@/lib/data';
import { useInstant } from '@halfdesk/ui';
import { AllowedList, askOptions, FullAutoBadge, useAsk } from '@/settings/ask';
import { OptionList } from '@/settings/option-list';
import { modes } from './describe';
import { RemoveSuiteDialog } from './remove-suite';
import { SourceSection } from './source-section';
import { ExportDialog } from '@/dashboards/export-dialog';
import { RulesSection } from './learning';
import { useDesktopActions } from './desktop-actions';
import { EffortPicker } from '@/agents/effort-picker';
import { ModelPicker } from '@/agents/model-picker';
import { modelOf, pickName, roleInfo, roleModelText, roleOrder, withEffort } from '@/agents/models';
import { useModels } from '@/agents/use-models';

type Change = { mode?: SuiteDetail['settings']['mode']; autoApprove?: boolean; agentId?: AgentId | null; models?: Settings['models']; ask?: AskLevel | null };

/** The suite's ask level option that follows the app's. */
const APP_ASK = 'app';

const DEFAULT_AGENT = 'default';

/** How the suite runs: mode, how much it asks, agent, models and approvals. Every change saves at once. */
export function SuiteSettings({
  suite,
  running,
  onSuite,
  onRemoved,
}: {
  suite: SuiteDetail;
  running: boolean;
  onSuite: (suite: SuiteDetail) => void;
  onRemoved: () => void;
}) {
  const [saving, setSaving] = useState<keyof Change | null>(null);
  const [error, setError] = useState<string | null>(null);
  // M6d: Export suite, from the Folder section (a Created suite also has More → Export suite).
  const [exporting, setExporting] = useState<{ instant: boolean } | null>(null);
  // M6e: the suite as its own app (a Created suite also has them under More).
  const desktop = useDesktopActions(suite);
  const [optimizing, setOptimizing] = useState<'sending' | 'sent' | null>(null);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  // M9: the app's level, for "Same as the app (…)" and the badge.
  const { ask: appAsk } = useAsk();
  const settings = suite.settings;
  const askLevel = appAsk ? effectiveAsk(appAsk.level, settings.ask) : (settings.ask ?? null);

  useEffect(() => {
    const stop = listen((event) => {
      if (event.name === 'agents.changed') setAgents(event.payload);
    });
    call('agents.list', {}).then(setAgents, () => setAgents([]));
    return stop;
  }, []);

  const save = async (change: Change) => {
    const key = Object.keys(change)[0] as keyof Change;
    setSaving(key);
    setError(null);
    try {
      onSuite(await call('suites.update', { suiteId: suite.id, ...change }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(null);
    }
  };

  const optimize = async () => {
    setOptimizing('sending');
    setError(null);
    try {
      await call('suites.optimize', { suiteId: suite.id });
      setOptimizing('sent');
    } catch (cause) {
      setError(`Couldn't start: ${errorMessage(cause)}`);
      setOptimizing(null);
    }
  };

  // M9: removing a rule changes the suite's settings; the detail is read again so the list follows.
  const forget = async (ruleId: string) => {
    await call('ask.forget', { suiteId: suite.id, ruleId });
    onSuite(await call('suites.get', { suiteId: suite.id }));
  };

  const defaultAgent = agents?.find((agent) => agent.isDefault);
  const installed = (agents ?? []).filter((agent) => agent.installed);

  return (
    <div className="flex flex-col gap-6 px-4 pt-4 pb-8">
      {running && <p className="text-caption text-fg-tertiary">A run is going. Changes apply from the next run.</p>}
      {error && <Notice tone="failed">{error}</Notice>}

      <Setting title="Mode" busy={saving === 'mode'}>
        <OptionList
          label="Mode"
          value={settings.mode}
          options={modes}
          disabled={saving !== null}
          onChange={(mode) => void save({ mode })}
        />
      </Setting>

      <Setting title="How much to ask" busy={saving === 'ask'} aside={askLevel === 'nothing' && <FullAutoBadge className="appear" />}>
        <OptionList
          label="How much to ask"
          value={settings.ask ?? APP_ASK}
          options={[
            {
              value: APP_ASK,
              label: appAsk ? `Same as the app (${askTitle(appAsk.level)})` : 'Same as the app',
              hint: 'Follows Settings → How much should Halfdesk ask?',
            },
            ...askOptions,
          ]}
          disabled={saving !== null}
          onChange={(level) => void save({ ask: level === APP_ASK ? null : level })}
        />
        {askLevel === 'nothing' && (
          <Notice icon={TriangleAlert} className="appear mt-2">
            {suite.name} doesn’t ask before anything: its chat’s cards and its gates approve themselves, paying, publishing, sending and deleting included, and its
            runs go in Auto, whatever Mode and Approve all future runs say.
          </Notice>
        )}
      </Setting>

      <Setting title="Allowed without asking">
        <p className="mb-2.5 text-caption text-fg-tertiary">What you chose Always allow for, in this suite’s chat and runs. Remove one and it asks again.</p>
        <AllowedList
          label={`Allowed without asking in ${suite.name}`}
          rules={settings.allowed ?? []}
          empty="Nothing yet. When you choose Always allow on a card or an agent’s prompt in this suite, it shows here."
          onForget={forget}
        />
      </Setting>

      <Setting title="Agent" busy={saving === 'agentId'} htmlFor="suite-agent">
        <AgentPicker
          value={settings.agentId}
          defaultName={defaultAgent ? AGENT_NAMES[defaultAgent.id] : null}
          agents={installed}
          loading={agents === null}
          disabled={saving !== null}
          onChange={(agentId) => void save({ agentId })}
        />
        <p className="mt-1.5 text-caption text-fg-tertiary">Automatic picks run on this agent. A model pick below, or in Settings → Models, wins over it.</p>
      </Setting>

      <Setting title="Models" busy={saving === 'models'}>
        <SuiteModels
          settings={settings}
          agents={agents}
          disabled={saving !== null}
          onChange={(models) => void save({ models })}
        />
      </Setting>

      {!suite.hasManifest && (
        <Setting title="suite.yaml">
          <div className="flex flex-col items-start gap-2">
            <LoadingButton size="sm" loading={optimizing === 'sending'} disabled={optimizing === 'sent'} onClick={() => void optimize()}>
              <ListTree strokeWidth={1.75} aria-hidden />
              Write suite.yaml
            </LoadingButton>
            <p className="text-caption text-fg-tertiary" aria-live="polite">
              {optimizing === 'sent'
                ? 'The agent is writing suite.yaml in the chat. Its workflows appear once it loads.'
                : (
                  <>
                    This suite has no suite.yaml. Asks the agent to write one, so its inputs, <Term word="workflow">workflows</Term> and
                    gates are declared.
                  </>
                )}
            </p>
          </div>
        </Setting>
      )}

      <Setting title="Approve all future runs" busy={saving === 'autoApprove'}>
        <div className="flex items-start justify-between gap-4">
          <label htmlFor="suite-auto-approve" className="text-body text-fg-secondary">
            Approve this suite’s gates as they come, without asking you. Off by default.
          </label>
          <span className="flex shrink-0 items-center gap-2">
            <span className="w-6 text-right text-caption text-fg-secondary" aria-hidden>
              {settings.autoApprove ? 'On' : 'Off'}
            </span>
            <Switch
              id="suite-auto-approve"
              className="mt-0.5"
              checked={settings.autoApprove}
              disabled={saving !== null}
              onCheckedChange={(autoApprove) => void save({ autoApprove })}
            />
          </span>
        </div>
        <p className="mt-1.5 text-caption text-fg-tertiary [overflow-wrap:anywhere]">
          {settings.autoApprove ? 'Every' : 'When it’s on, every'} <Term word="gate">gate</Term> of {suite.name} approves itself: paying,
          publishing, sending and deleting included. Scripts or tools changed since you reviewed them run too, and History lists each.
        </p>
        {settings.autoApprove && (
          <Notice icon={TriangleAlert} className="mt-2">
            Runs spend money, publish, send and delete without asking you first. History shows each as approved automatically.
          </Notice>
        )}
      </Setting>

      <Setting title="Rules">
        <RulesSection suiteId={suite.id} />
      </Setting>

      {suite.source && <SourceSection suite={suite} source={suite.source} running={running} onSuite={onSuite} />}

      <Setting title="On your desktop">
        <p className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">Open {suite.name} like an app of its own, in a window without the Halfdesk sidebar.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={desktop.createShortcut}>
            <MonitorUp strokeWidth={1.75} aria-hidden />
            Create desktop shortcut
          </Button>
          <Button size="sm" onClick={desktop.openWindow}>
            <AppWindow strokeWidth={1.75} aria-hidden />
            {desktop.openWindowLabel}
          </Button>
        </div>
        {desktop.notice}
      </Setting>

      <Setting title="Folder">
        <p className="font-mono text-caption text-fg-secondary [overflow-wrap:anywhere] select-text">{suite.folder}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void call('files.reveal', { path: suite.folder }).catch((cause: unknown) => setError(errorMessage(cause)))}>
            <FolderOpen strokeWidth={1.75} aria-hidden />
            {platform === 'darwin' ? 'Show in Finder' : platform === 'win32' ? 'Show in Explorer' : 'Show folder'}
          </Button>
          <Button size="sm" onClick={(event) => setExporting({ instant: event.detail === 0 })}>
            <FileArchive strokeWidth={1.75} aria-hidden />
            Export suite
          </Button>
          <RemoveSuite suite={suite} onRemoved={onRemoved} />
        </div>
        <ExportDialog suite={suite} open={exporting !== null} instant={exporting?.instant} onOpenChange={(open) => !open && setExporting(null)} />
      </Setting>
    </div>
  );
}

function Setting({ title, busy, htmlFor, aside, children }: { title: string; busy?: boolean; htmlFor?: string; aside?: ReactNode; children: ReactNode }) {
  const heading = htmlFor ? (
    <Label htmlFor={htmlFor} className="mb-2 block">
      {title}
    </Label>
  ) : (
    <h3 className="mb-2 text-label text-fg">{title}</h3>
  );
  return (
    <section className="min-w-0" aria-busy={busy || undefined}>
      {aside !== undefined ? (
        // The aside (a badge) sits on the heading's line, so it comes and goes without moving the setting below it.
        <div className="mb-2 flex h-5 items-center gap-2 [&>*:first-child]:mb-0">
          {heading}
          {aside}
        </div>
      ) : (
        heading
      )}
      {children}
    </section>
  );
}

function AgentPicker({
  value,
  defaultName,
  agents,
  loading,
  disabled,
  onChange,
}: {
  value: AgentId | null;
  defaultName: string | null;
  agents: AgentInfo[];
  loading: boolean;
  disabled: boolean;
  onChange: (agentId: AgentId | null) => void;
}) {
  const instant = useInstant();
  // A suite set to an agent that's no longer installed still shows it, so the setting never looks blank.
  const listed = agents.map((agent) => ({ id: agent.id, label: AGENT_NAMES[agent.id] }));
  if (value && !agents.some((agent) => agent.id === value)) listed.push({ id: value, label: `${AGENT_NAMES[value]} (not installed)` });
  return (
    <Select
      value={value ?? DEFAULT_AGENT}
      disabled={disabled || loading}
      onValueChange={(next) => onChange(next === DEFAULT_AGENT ? null : (next as AgentId))}
    >
      <SelectTrigger id="suite-agent" {...instant.trigger}>
        <SelectValue placeholder={loading ? 'Checking your agents' : 'Choose an agent'} />
      </SelectTrigger>
      <SelectContent instant={instant.instant} {...instant.content}>
        <SelectItem value={DEFAULT_AGENT} description="Follows the default you set on the Agents page.">
          Default agent{defaultName ? ` (${defaultName})` : ''}
        </SelectItem>
        {listed.length > 0 && <SelectSeparator />}
        {listed.map((agent) => (
          <SelectItem key={agent.id} value={agent.id}>
            {agent.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const suiteRows: Array<{ key: Role | 'all'; label: string }> = [
  { key: 'all', label: 'All work' },
  ...roleOrder.map((role) => ({ key: role, label: roleInfo[role].short })),
];

/**
 * This suite's model picks (M6b): one for all its work, or one per kind of work. A pick pins that work here, before
 * your picks in Settings → Models. Without one, each row says what it follows. Kept in app data, not in the folder.
 */
function SuiteModels({
  settings,
  agents,
  disabled,
  onChange,
}: {
  settings: Settings;
  agents: AgentInfo[] | null;
  disabled: boolean;
  onChange: (models: Settings['models']) => void;
}) {
  const { models } = useModels();
  const picks = settings.models ?? {};
  const set = (key: Role | 'all', pick: ModelPick | null) => {
    const next = { ...picks };
    if (pick) next[key] = pick;
    else delete next[key];
    onChange(next);
  };
  return (
    <>
      <p className="mb-2.5 text-caption text-fg-tertiary">A pick pins this suite’s work of that kind to one model, even near a limit.</p>
      <ul aria-label="Models for this suite" className="flex flex-col gap-1.5">
        {suiteRows.map(({ key, label }) => {
          const pick = picks[key] ?? null;
          const name = pick && agents ? pickName(pick, agents) : null;
          return (
          <li key={key} className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
            <label htmlFor={`suite-model-${key}`} className="truncate text-body text-fg-secondary">
              {label}
            </label>
            <ModelPicker
              id={`suite-model-${key}`}
              value={picks[key] ?? null}
              onChange={(pick) => set(key, pick)}
              agents={agents}
              autoLabel={inheritedLabel(key, picks, models, agents, settings.agentId)}
              autoHint={key === 'all' ? 'Each kind of work follows its own row' : 'No pick of this suite’s own'}
              disabled={disabled || agents === null}
            />
            {pick && (
              <EffortPicker
                model={modelOf(pick, agents)}
                value={pick.effort}
                onChange={(effort) => set(key, withEffort(pick, effort))}
                label={`Thinking for ${label}`}
                disabled={disabled}
                className="appear col-start-2 justify-self-start pl-[11px]"
              />
            )}
            {name && !name.listed && (
              <p className="col-start-2 text-caption text-fg [overflow-wrap:anywhere]">
                <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-status-failed align-middle" />
                {name.agent} doesn’t list it now. Pick another model, or go back to Automatic.
              </p>
            )}
          </li>
          );
        })}
      </ul>
    </>
  );
}

/** What a row without a pick follows: all work's pick, your pick in Settings, or Automatic. Short: the panel is narrow. */
function inheritedLabel(key: Role | 'all', picks: NonNullable<Settings['models']>, models: ModelsState | null, agents: AgentInfo[] | null, agentId: AgentId | null): string {
  if (key === 'all') return 'Automatic, by kind of work';
  if (picks.all) return `As all work (${pickName(picks.all, agents).model})`;
  const { short, pinned } = roleModelText(key, models, agents, { agentId });
  if (pinned) return `As in Settings (${short})`;
  return short ? `Automatic (${short})` : 'Automatic';
}

function RemoveSuite({ suite, onRemoved }: { suite: SuiteDetail; onRemoved: () => void }) {
  const [open, setOpen] = useState(false);
  const instant = useInstant();
  return (
    <RemoveSuiteDialog suite={suite} open={open} instant={instant.instant} onOpenChange={setOpen} onEscape={() => instant.setInstant(true)} onRemoved={onRemoved}>
      <AlertDialogTrigger asChild>
        <Button size="sm" className="text-status-failed" {...instant.trigger}>
          <Trash2 strokeWidth={1.75} aria-hidden />
          Remove from Halfdesk
        </Button>
      </AlertDialogTrigger>
    </RemoveSuiteDialog>
  );
}
