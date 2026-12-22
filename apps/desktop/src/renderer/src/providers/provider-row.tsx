import { insteadText, type ProviderInfo, type ProviderInstead, type ProvidersState } from '@halfdesk/types';
import { ArrowUpRight, Ellipsis, KeyRound, Pencil, SlidersHorizontal, Trash2, Unplug } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useRef, useState } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Badge,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  LoadingButton,
  Notice,
  plural,
  Popover,
  PopoverContent,
  StatusDot,
  useInstant,
} from '@halfdesk/ui';
import { modelFacts } from '@/agents/models';
import { call, errorMessage } from '@/lib/data';
import { ConnectProvider } from './connect-provider';
import { describeProvider, providerActionLabel, shortUrl, strengthOptions } from './describe';

type Panel = 'connect' | 'models';

/**
 * One model provider (M6f): who it is, its state, and the one action that moves it forward: Connect a preset with a
 * key, Set up a local server, Edit an endpoint. Disconnect and Remove sit in its menu; Remove asks first.
 */
export function ProviderRow({
  provider,
  engineReady,
  disabled,
  inUse,
  instead,
  primaryUse,
  onState,
  onEdit,
  onUse,
}: {
  provider: ProviderInfo;
  /** The engine is installed: the first connect downloads it otherwise. */
  engineReady: boolean;
  /** The engine is downloading: nothing can connect until it's in place. */
  disabled: boolean;
  onState: (state: ProvidersState) => void;
  /** Opens the endpoint form for a local server or a custom endpoint, from this trigger. */
  onEdit: (trigger: HTMLElement | null, instant: boolean) => void;
  /** Its models run by default now. */
  inUse: boolean;
  /** What takes over once the provider in use is gone; null: nothing can. */
  instead: ProviderInstead | null;
  /** Nothing else on the page moves the person forward: this row's Use is the screen's primary. */
  primaryUse: boolean;
  /** Opens its Use dialog, from this trigger. */
  onUse: (trigger: HTMLElement | null, instant: boolean) => void;
}) {
  const display = describeProvider(provider);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState<'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const pendingPanel = useRef<Panel | 'edit' | 'remove' | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const menu = useInstant();
  const confirm = useInstant();
  const preset = provider.kind === 'preset';
  const custom = provider.kind === 'custom';
  const meta = preset ? provider.description : shortUrl(provider.baseUrl);
  // Use needs models to choose from, and a provider that works.
  const canUse = provider.connected && provider.models.length > 0 && !display.problem;

  const runAction = (instant: boolean) => {
    if (!display.action) return;
    if (display.action === 'connect' || display.action === 'changeKey') {
      menu.setInstant(instant);
      setPanel('connect');
    } else onEdit(actionButton.current, instant);
  };

  const remove = async () => {
    setBusy('remove');
    setError(null);
    try {
      onState(await call('providers.remove', { providerId: provider.id }));
      setConfirming(false);
    } catch (cause) {
      setError(`Couldn’t ${custom ? 'remove' : 'disconnect'} ${provider.name}: ${errorMessage(cause)}`);
    } finally {
      setBusy(null);
    }
  };

  const fromMenu = (next: Panel | 'edit' | 'remove') => {
    pendingPanel.current = next;
  };

  return (
    <li className="col-span-3 grid grid-cols-subgrid border-b border-border py-3">
      <div className="min-w-0 self-center">
        <p className="flex min-w-0 items-center gap-2 text-body font-medium text-fg">
          <span className="truncate" title={provider.name.length > 40 ? provider.name : undefined}>
            {provider.name}
          </span>
          {inUse && <Badge className="shrink-0">In use</Badge>}
        </p>
        {/* A preset's description wraps at words (up to three lines at the narrowest window, the whole text on hover); an address can't, so it truncates. */}
        {meta && (
          <p
            className={cn('text-caption text-fg-tertiary', preset ? 'line-clamp-3 text-pretty' : 'truncate font-mono')}
            title={preset ? meta : (provider.baseUrl ?? undefined)}
          >
            {meta}
          </p>
        )}
      </div>

      <div className="min-w-0 self-center">
        <p className="flex min-w-0 items-center gap-2 text-body text-fg-secondary">
          <StatusDot tone={display.tone} />
          <span className="truncate">{display.label}</span>
        </p>
        {display.detail && (
          <p className={cn('truncate pl-4 text-caption text-fg-tertiary', display.detail === provider.keyName && 'font-mono')} title={display.detail}>
            {display.detail}
          </p>
        )}
      </div>

      <div className="flex items-center justify-end gap-1 self-center">
        <Popover open={panel !== null} onOpenChange={(open) => !open && setPanel(null)}>
          <PopoverPrimitive.Anchor asChild>
            <span className="inline-flex items-center gap-1">
              {canUse && (
                <Button
                  variant={inUse ? 'ghost' : primaryUse ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={disabled || busy !== null}
                  aria-label={inUse ? `Change the models ${provider.name} is used for` : `Use ${provider.name}`}
                  onClick={(event) => onUse(event.currentTarget, event.detail === 0)}
                >
                  {inUse ? 'Change' : 'Use'}
                </Button>
              )}
              {display.action && (
                <Button
                  ref={actionButton}
                  variant={display.quiet ? 'ghost' : 'secondary'}
                  size="sm"
                  disabled={disabled || busy !== null}
                  aria-expanded={display.action === 'connect' || display.action === 'changeKey' ? panel === 'connect' : undefined}
                  className="aria-expanded:bg-bg-emphasis"
                  onClick={(event) => runAction(event.detail === 0)}
                >
                  {providerActionLabel[display.action]}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={menuTrigger}
                    variant="ghost"
                    size="sm"
                    className="w-7 px-0 aria-expanded:bg-bg-emphasis aria-expanded:text-fg"
                    aria-label={`More actions for ${provider.name}`}
                    {...menu.trigger}
                  >
                    <Ellipsis strokeWidth={1.75} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  instant={menu.instant}
                  {...menu.content}
                  onCloseAutoFocus={(event) => {
                    const next = pendingPanel.current;
                    if (!next) return;
                    pendingPanel.current = null;
                    event.preventDefault();
                    menuTrigger.current?.focus();
                    if (next === 'edit') onEdit(menuTrigger.current, menu.instant);
                    else if (next === 'remove') {
                      confirm.setInstant(menu.instant);
                      setConfirming(true);
                    } else setPanel(next);
                  }}
                >
                  <DropdownMenuItem disabled={provider.models.length === 0} onSelect={() => fromMenu('models')}>
                    <SlidersHorizontal strokeWidth={1.75} />
                    Models…
                  </DropdownMenuItem>
                  {preset && provider.connected && (
                    <DropdownMenuItem disabled={disabled} onSelect={() => fromMenu('connect')}>
                      <KeyRound strokeWidth={1.75} />
                      Change key…
                    </DropdownMenuItem>
                  )}
                  {!preset && display.action !== 'edit' && (provider.connected || custom) && (
                    <DropdownMenuItem disabled={disabled} onSelect={() => fromMenu('edit')}>
                      <Pencil strokeWidth={1.75} />
                      Edit…
                    </DropdownMenuItem>
                  )}
                  {preset && provider.keyUrl && /^https:\/\//.test(provider.keyUrl) && (
                    <DropdownMenuItem asChild>
                      <a href={provider.keyUrl} target="_blank" rel="noreferrer noopener">
                        <ArrowUpRight strokeWidth={1.75} />
                        Get a key
                      </a>
                    </DropdownMenuItem>
                  )}
                  {(custom || provider.connected) && (
                    <>
                      <DropdownMenuSeparator />
                      {custom ? (
                        <DropdownMenuItem onSelect={() => fromMenu('remove')}>
                          <Trash2 strokeWidth={1.75} />
                          Remove…
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem disabled={busy !== null} onSelect={() => (inUse ? fromMenu('remove') : void remove())}>
                          <Unplug strokeWidth={1.75} />
                          {inUse ? 'Disconnect…' : 'Disconnect'}
                        </DropdownMenuItem>
                      )}
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </PopoverPrimitive.Anchor>
          <PopoverContent
            align="end"
            instant={menu.instant}
            className={cn(panel === 'models' ? 'w-[min(440px,calc(100vw-32px))]' : 'w-[min(380px,calc(100vw-32px))]', 'p-4')}
            onEscapeKeyDown={() => menu.setInstant(true)}
          >
            {panel === 'connect' && <ConnectProvider provider={provider} engineReady={engineReady} onState={onState} onDone={() => setPanel(null)} />}
            {panel === 'models' && <ProviderModels provider={provider} onDone={() => setPanel(null)} />}
          </PopoverContent>
        </Popover>
      </div>

      {(display.problem || error) && (
        <div className="col-span-3 mt-3 flex min-w-0 flex-col gap-2">
          {/* The status dot already carries the red (the One Red Thing Rule): the reason reads in grey. */}
          {display.problem && <Notice>{display.problem}</Notice>}
          {error && <Notice tone="failed">{error}</Notice>}
        </div>
      )}

      {(custom || provider.connected) && (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent instant={confirm.instant} onEscapeKeyDown={() => confirm.setInstant(true)}>
            <AlertDialogTitle>
              {custom ? 'Remove' : 'Disconnect'} {provider.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {inUse && `${insteadText(instead)} `}
              {provider.models.length === 1 ? `${provider.name}’s model leaves` : `${provider.name}’s ${plural(provider.models.length, 'model', 'models')} leave`} your pickers.
              {provider.keyName ? ` Its key, ${provider.keyName}, stays in Environment → Keys.` : inUse ? '' : ' Nothing else changes.'}
            </AlertDialogDescription>
            {error && (
              <Notice tone="failed" className="mt-3">
                {error}
              </Notice>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialogCancel asChild>
                <Button>Cancel</Button>
              </AlertDialogCancel>
              <LoadingButton className="text-status-failed" loading={busy === 'remove'} onClick={() => void remove()}>
                {custom ? 'Remove' : 'Disconnect'}
              </LoadingButton>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </li>
  );
}

/** A provider's models as routing sees them, with the strength a local or custom one was given. */
function ProviderModels({ provider, onDone }: { provider: ProviderInfo; onDone: () => void }) {
  const strengthOf = (id: string) => {
    const strength = provider.endpointModels.find((model) => model.id === id)?.strength;
    return strength ? (strengthOptions.find((option) => option.value === strength)?.label ?? null) : null;
  };
  return (
    <div className="flex max-h-[min(520px,calc(100vh-120px))] min-h-0 flex-col">
      <h2 className="text-body font-medium text-fg [overflow-wrap:anywhere]">{provider.name}’s models</h2>
      <p className="text-caption text-fg-secondary">
        {provider.kind === 'preset'
          ? 'Halfdesk picks among these for each kind of work. To pin one, use Settings → Models.'
          : 'Those with a strength are picked automatically; the rest run only where you pick them.'}
      </p>
      <ul aria-label={`${provider.name}’s models`} className="mt-3 min-h-0 overflow-y-auto border-t border-border">
        {provider.models.map((model) => {
          const facts = modelFacts(model);
          const strength = strengthOf(model.id);
          return (
            <li key={model.id} className="flex min-w-0 items-start gap-3 border-b border-border py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body text-fg" title={model.label === model.id ? model.id : `${model.label} (${model.id})`}>
                  {model.label}
                </p>
                {facts && <p className="truncate text-caption text-fg-tertiary tabular-nums">{facts}</p>}
              </div>
              {strength && <Badge className="mt-0.5">{strength}</Badge>}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-caption text-fg-tertiary tabular-nums">{plural(provider.models.length, 'model', 'models')}</span>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Close
        </Button>
      </div>
    </div>
  );
}
