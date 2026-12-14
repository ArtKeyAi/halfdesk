import { SLOT_ORDER, type AgentInfo, type ModelPick, type ModelSlot, type ProviderInfo, type ProvidersState, type SlotModels } from '@halfdesk/types';
import { useMemo, useState, type KeyboardEvent } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Kbd, LoadingButton, Notice, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
import { ModelPicker } from '@/agents/model-picker';
import { platform } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';

const saveKeys = platform === 'darwin' ? ['⌘', 'Enter'] : ['Ctrl', 'Enter'];

/** Each slot in the person's words: what it's called, and the work it runs. */
export const slotInfo: Record<ModelSlot, { label: string; hint: string }> = {
  chat: { label: 'Chats', hint: 'The app chat and each suite’s chat' },
  standard: { label: 'Most work', hint: 'Suite runs, dashboards and Create' },
  strong: { label: 'Hardest work', hint: 'Writing, reviews and imports' },
  fast: { label: 'Quick work', hint: 'Summaries, extraction and learning rules' },
};

/**
 * "Use <provider> for…": a model for each slot, its default already chosen, so Use works with no other click. The
 * same model may fill several slots. A slot left on Default follows the recommended model, which can improve without
 * a release; Cancel changes nothing.
 */
export function UseDialog({
  open,
  onOpenChange,
  instant,
  provider,
  inUse,
  onState,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instant: boolean;
  provider: ProviderInfo;
  /** It's the provider in use already: the dialog changes its models. */
  inUse: boolean;
  onState: (state: ProvidersState) => void;
  returnFocus: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        instant={instant}
        className="max-w-[540px]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <UseForm provider={provider} inUse={inUse} onState={onState} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

/** The person's own choice per slot: null follows the default. */
type Choices = Record<ModelSlot, string | null>;

function UseForm({ provider, inUse, onState, onClose }: { provider: ProviderInfo; inUse: boolean; onState: (state: ProvidersState) => void; onClose: () => void }) {
  const [choices, setChoices] = useState<Choices>(() => {
    const own = (slot: ModelSlot) => (provider.slots[slot] && provider.slots[slot] !== provider.defaults[slot] ? provider.slots[slot] : null);
    return { chat: own('chat'), standard: own('standard'), strong: own('strong'), fast: own('fast') };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The picker lists one agent's models: here, this provider's alone.
  const agents = useMemo<AgentInfo[]>(
    () => [
      {
        id: 'opencode',
        name: provider.name,
        installed: true,
        version: null,
        path: null,
        source: 'private',
        auth: { state: 'signedIn', method: null, plan: null },
        providers: [provider.id],
        connections: [],
        usage: null,
        models: provider.models,
        tiers: null,
        isDefault: false,
        error: null,
        checkedAt: 0,
        checkingSince: null,
      },
    ],
    [provider],
  );
  const labelOf = (id: string | undefined) => provider.models.find((model) => model.id === id)?.label ?? id ?? 'its first model';

  const save = async () => {
    setSaving(true);
    setError(null);
    // Every slot goes: one on Default is sent as its default, which the app keeps following.
    const models: SlotModels = {};
    for (const slot of SLOT_ORDER) {
      const id = choices[slot] ?? provider.defaults[slot];
      if (id) models[slot] = id;
    }
    try {
      onState(await call('providers.use', { providerId: provider.id, models }));
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void save();
    }
  };

  const action = inUse ? 'Save' : `Use ${provider.name}`;

  return (
    <form
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="px-6 pt-6">
        <DialogTitle className="[overflow-wrap:anywhere]">Use {provider.name} for…</DialogTitle>
        <DialogDescription className="mt-1">
          Each kind of work runs on the model chosen here. One model can do several. Suites set to another agent keep it.
        </DialogDescription>
      </div>

      <ul aria-label="Models for each kind of work" className="mt-4 flex min-h-0 flex-1 flex-col overflow-y-auto border-t border-border px-6 py-2">
        {SLOT_ORDER.map((slot) => {
          const id = `use-${provider.id}-${slot}`;
          const value: ModelPick | null = choices[slot] ? { agentId: 'opencode', model: choices[slot] } : null;
          return (
            <li key={slot} className="grid grid-cols-1 items-center gap-x-4 gap-y-1.5 border-b border-border py-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]">
              <div className="min-w-0">
                <label htmlFor={id} className="text-body font-medium text-fg">
                  {slotInfo[slot].label}
                </label>
                <p className="text-caption text-fg-tertiary">{slotInfo[slot].hint}</p>
              </div>
              <ModelPicker
                id={id}
                value={value}
                agents={agents}
                only="opencode"
                label={slotInfo[slot].label}
                autoLabel={`Default (${labelOf(provider.defaults[slot])})`}
                autoHint="Recommended for this work; it follows newer recommendations"
                onChange={(pick) =>
                  setChoices((current) => ({ ...current, [slot]: pick && pick.model !== provider.defaults[slot] ? pick.model : null }))
                }
              />
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-6 py-4">
        {error && (
          <Notice tone="failed" className="mr-auto min-w-0 flex-1">
            Couldn’t use {provider.name}: {error}
          </Notice>
        )}
        <Button onClick={onClose}>Cancel</Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <LoadingButton type="submit" variant="primary" loading={saving} aria-label={action}>
              {action}
            </LoadingButton>
          </TooltipTrigger>
          <TooltipContent side="top" align="end" className="flex items-center gap-1">
            {saveKeys.map((part) => (
              <Kbd key={part} variant="inverse">
                {part}
              </Kbd>
            ))}
          </TooltipContent>
        </Tooltip>
      </div>
    </form>
  );
}
