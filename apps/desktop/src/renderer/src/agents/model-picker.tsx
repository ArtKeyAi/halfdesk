import { AGENT_NAMES, type AgentId, type AgentInfo, type ModelPick } from '@halfdesk/types';
import { Check, ChevronDown, Pin, Search } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cn, formatCount, plural, Spinner, useInstant } from '@halfdesk/ui';
import { providerName, providerOfInfo } from '@/providers/names';
import { canPickOn, encodePick, modelFacts, pickName, placeName } from './models';

const AUTO = 'auto';
// Short lists open as a plain list; longer ones get a filter field, as the kit's Combobox does.
const SEARCH_FROM = 9;

interface Row {
  value: string;
  label: string;
  description: string | null;
  agent: AgentId | null;
  model: string | null;
  /** A saved pick the agent no longer lists. */
  stale?: boolean;
  search: string;
}

/** An agent's models, or one provider's for the model providers (they read "GLM-5 on OpenRouter"). */
interface Group {
  key: string;
  label: string;
  rows: Row[];
}

/**
 * Picks a model for some work (M6b): "Automatic (…)" first, then each signed-in agent's models by name, with the price
 * or "Plan" and the context; the model providers' models come grouped by provider (M6f). Type to filter in long lists;
 * arrows and Enter pick. A pick pins the work it covers, so the trigger carries a pin. A saved pick the agent no longer
 * lists still shows, by its id, marked as not listed. A new pick keeps the thinking level when its model offers it.
 *
 * `field` looks like a select; `ghost` is the compact trigger for rows (the editor's steps).
 */
export function ModelPicker({
  id,
  value,
  onChange,
  agents,
  autoLabel,
  autoHint,
  only,
  variant = 'field',
  disabled,
  busy,
  label,
  short,
  className,
}: {
  id?: string;
  value: ModelPick | null;
  onChange: (pick: ModelPick | null) => void;
  agents: AgentInfo[] | null;
  /** What Automatic runs now: "Automatic (Sonnet 5.5 on Claude Code)". */
  autoLabel: string;
  /** Why, under the Automatic option. */
  autoHint?: string | null;
  /** Only this agent's models (the Create and import choosers pick the agent first). */
  only?: AgentId | null;
  variant?: 'field' | 'ghost';
  disabled?: boolean;
  busy?: boolean;
  /** The trigger's name for screen readers when no visible label points at it. */
  label?: string;
  /** In a narrow `@container` (a step's row at the window's minimum width): the model's name alone. */
  short?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const instant = useInstant();
  const selected = value ? encodePick(value) : AUTO;

  const groups = useMemo(() => {
    // The agent CLIs first, then the model providers, one group each.
    const pickable = (agents ?? [])
      .filter((agent) => canPickOn(agent) && (!only || agent.id === only))
      .sort((a, b) => Number(a.id === 'opencode') - Number(b.id === 'opencode'));
    const result: Group[] = [];
    for (const agent of pickable) {
      for (const model of agent.models) {
        // The engine's models group by provider, in the order the providers come; every other agent's by agent.
        const provider = agent.id === 'opencode' ? (providerOfInfo(model) ?? '') : '';
        const key = provider ? `${agent.id}:${provider}` : agent.id;
        let group = result.find((g) => g.key === key);
        if (!group) {
          group = { key, label: provider ? providerName(provider) : AGENT_NAMES[agent.id], rows: [] };
          result.push(group);
        }
        group.rows.push({
          value: encodePick({ agentId: agent.id, model: model.id }),
          label: model.label,
          description: modelFacts(model) || null,
          agent: agent.id,
          model: model.id,
          search: `${model.label} ${model.id} ${model.family ?? ''} ${group.label}`.toLowerCase(),
        });
      }
    }
    // A saved pick that isn't listed (the agent dropped the model, or signed out) stays visible and chosen.
    if (value && agents !== null && !result.some((group) => group.rows.some((row) => row.value === selected))) {
      const place = placeName(value.agentId, { id: value.model });
      const stale: Row = {
        value: selected,
        label: value.model,
        description: `${place} doesn’t list it now`,
        agent: value.agentId,
        model: value.model,
        stale: true,
        search: `${value.model} ${place}`.toLowerCase(),
      };
      const group = result.find((g) => g.label === place);
      if (group) group.rows.unshift(stale);
      else result.unshift({ key: `stale:${selected}`, label: place, rows: [stale] });
    }
    return result;
  }, [agents, only, value, selected]);

  const total = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const searchable = total >= SEARCH_FROM;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = groups
    .map((group) => ({ ...group, rows: group.rows.filter((row) => words.every((word) => row.search.includes(word))) }))
    .filter((group) => group.rows.length > 0);
  const auto: Row = { value: AUTO, label: autoLabel, description: autoHint ?? null, agent: null, model: null, search: `automatic ${autoLabel}`.toLowerCase() };
  const showAuto = words.every((word) => auto.search.includes(word));
  const flat = [...(showAuto ? [auto] : []), ...shown.flatMap((group) => group.rows)];

  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setQuery('');
      const all = [auto, ...groups.flatMap((group) => group.rows)];
      setActive(Math.max(0, all.findIndex((row) => row.value === selected)));
    }
  };
  const choose = (row: Row) => {
    setOpen(false);
    if (row.value === selected) return;
    if (row.value === AUTO || !row.agent || !row.model) return onChange(null);
    // The thinking level carries over when the new model offers it, else it goes back to Automatic.
    const offered = agents?.find((agent) => agent.id === row.agent)?.models.find((model) => model.id === row.model)?.efforts ?? [];
    const effort = value?.effort && offered.includes(value.effort) ? value.effort : null;
    onChange({ agentId: row.agent, model: row.model, ...(effort ? { effort } : {}) });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    instant.setInstant(true);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((current) => Math.min(Math.max(current + step, 0), Math.max(flat.length - 1, 0)));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const row = flat[active];
      if (row) choose(row);
    }
  };

  const name = value ? pickName(value, agents) : null;
  // Until the agents' lists arrive, a pick can't be judged: no error outline on mount.
  const missing = Boolean(name && agents !== null && !name.listed);
  const text = name ? (variant === 'ghost' ? name.model : `${name.model} on ${name.agent}`) : autoLabel;
  const full = name ? `${name.model} on ${name.agent}${missing ? ' (not listed now)' : ''}` : autoLabel;
  let index = showAuto ? 1 : 0;

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild disabled={disabled}>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listId : undefined}
          aria-label={label ? `${label}: ${full}` : undefined}
          aria-invalid={missing || undefined}
          title={full}
          className={cn(
            'flex min-w-0 items-center gap-1.5 text-left text-body transition-colors duration-120 ease-out disabled:text-fg-disabled',
            variant === 'field'
              ? 'h-8 w-full justify-between rounded-sm border border-border-strong bg-bg pr-2 pl-2.5 text-fg enabled:hover:bg-bg-muted aria-invalid:border-status-failed'
              : 'pressable h-7 max-w-full rounded-sm px-2 text-fg-secondary enabled:hover:bg-bg-muted enabled:hover:text-fg aria-expanded:bg-bg-emphasis aria-expanded:text-fg',
            className,
          )}
          {...instant.trigger}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {value && <Pin className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />}
            <span className={cn('truncate', short && '@max-[30rem]:hidden')}>{text}</span>
            {short && <span className="hidden truncate @max-[30rem]:inline">{name ? name.model : short}</span>}
          </span>
          {busy ? <Spinner /> : <ChevronDown className="size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />}
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align={variant === 'ghost' ? 'end' : 'start'}
          sideOffset={4}
          collisionPadding={8}
          data-instant={instant.instant || undefined}
          onEscapeKeyDown={() => instant.setInstant(true)}
          onPointerDownOutside={() => instant.setInstant(false)}
          onKeyDown={searchable ? undefined : onKeyDown}
          className="layer no-drag z-50 flex max-h-(--radix-popover-content-available-height) w-[max(var(--radix-popover-trigger-width),20rem)] max-w-[min(440px,calc(100vw-16px))] origin-(--radix-popover-content-transform-origin) flex-col overflow-hidden rounded-md border border-border bg-bg text-fg shadow-layer outline-none"
        >
          {searchable && (
            <div className="relative shrink-0 border-b border-border">
              <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
              <input
                autoFocus
                role="combobox"
                aria-label="Filter models"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={flat[active] ? `${listId}-${active}` : undefined}
                value={query}
                spellCheck={false}
                placeholder="Filter models…"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onKeyDown={onKeyDown}
                className="h-9 w-full bg-transparent pr-3 pl-9 text-body text-fg outline-none placeholder:text-fg-tertiary"
              />
            </div>
          )}
          <div ref={list} id={listId} role="listbox" aria-label="Models" className="max-h-80 min-h-0 overflow-y-auto p-1">
            {showAuto && <Option row={auto} index={0} id={`${listId}-0`} selected={selected === AUTO} active={active === 0} onHover={setActive} onChoose={choose} />}
            {shown.map((group) => (
              <div key={group.key} role="group" aria-label={group.label}>
                <p className="mt-1 truncate border-t border-border px-2 pt-2 pb-1 text-caption text-fg-tertiary">{group.label}</p>
                {group.rows.map((row) => {
                  const at = index++;
                  return <Option key={row.value} row={row} index={at} id={`${listId}-${at}`} selected={row.value === selected} active={active === at} onHover={setActive} onChoose={choose} />;
                })}
              </div>
            ))}
            {flat.length === 0 && <p className="px-2 py-6 text-center text-caption text-fg-tertiary [overflow-wrap:anywhere]">Nothing matches “{query.trim()}”.</p>}
            {groups.length === 0 && !query && (
              <p className="px-2 pt-2 pb-1.5 text-caption text-fg-tertiary">
                {agents === null
                  ? 'Checking your agents…'
                  : only === 'opencode'
                    ? 'No model provider is connected yet. Connect one on the Agents page.'
                    : only
                      ? `${AGENT_NAMES[only]} lists no models to pick now.`
                      : 'No signed-in agent lists models yet. Sign in on the Agents page to pick one.'}
              </p>
            )}
          </div>
          {searchable && (
            <p className="shrink-0 border-t border-border px-3 py-1.5 text-caption text-fg-tertiary tabular-nums" aria-live="polite">
              {words.length === 0 ? plural(total, 'model', 'models') : `${formatCount(flat.length - (showAuto ? 1 : 0))} of ${formatCount(total)}`}
            </p>
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

function Option({
  row,
  index,
  id,
  selected,
  active,
  onHover,
  onChoose,
}: {
  row: Row;
  index: number;
  id: string;
  selected: boolean;
  active: boolean;
  onHover: (index: number) => void;
  onChoose: (row: Row) => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      data-index={index}
      data-active={active || undefined}
      onPointerMove={() => !active && onHover(index)}
      onClick={() => onChoose(row)}
      className="relative flex min-h-8 items-center rounded-sm py-1.5 pr-8 pl-2 text-body text-fg select-none data-active:bg-bg-muted"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className={cn('line-clamp-3', row.stale && 'font-mono text-mono')} title={row.label.length > 60 ? row.label : undefined}>
          {row.label}
        </span>
        {row.description && <span className="block text-caption text-fg-tertiary">{row.description}</span>}
      </span>
      {selected && <Check className="absolute top-1/2 right-2 size-4 -translate-y-1/2" strokeWidth={1.75} aria-hidden />}
    </div>
  );
}
