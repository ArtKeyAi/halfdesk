import type { AgentInfo, ChatModelPick, ChatState, Effort, ModelInfo } from '@halfdesk/types';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useInstant,
} from '@halfdesk/ui';
import { effortName, placeName } from '@/agents/models';

/**
 * The chat's model and thinking level (M9), after Claude desktop's menu: the agent's main models (strongest first, a
 * check on the one in use, "Default" on the smart route's pick, 1–4 to pick while open), then Effort › and More
 * models ›. A pick is remembered for this chat (`chat.setModel`); Automatic (null) follows the route. `/model` and
 * `/effort` do the same from the chat.
 */

const TIER_RANK = { strong: 3, standard: 2, fast: 1 } as const;
const MAIN = 4;
/** More models gets a filter from this many. */
const FILTER_FROM = 13;

/** The strong, standard and fast models and the route's pick, strongest first; else the strongest models listed. */
function mainModels(agent: AgentInfo, routeModel: string | null): ModelInfo[] {
  const byId = (id: string | null) => (id ? agent.models.find((model) => model.id === id) : undefined);
  const tiers = agent.tiers ? (Object.keys(TIER_RANK) as Array<keyof typeof TIER_RANK>).map((tier) => ({ model: byId(agent.tiers![tier]), rank: TIER_RANK[tier] })) : [];
  const route = byId(routeModel);
  const ranked = [...tiers, { model: route, rank: route?.strength ?? 0 }].filter((entry): entry is { model: ModelInfo; rank: number } => Boolean(entry.model));
  const unique = ranked.filter((entry, index) => ranked.findIndex((other) => other.model.id === entry.model.id) === index);
  const list = unique.length ? unique : agent.models.map((model) => ({ model, rank: model.strength ?? 0 }));
  return list
    .map((entry, index) => ({ ...entry, rank: entry.model.strength ?? entry.rank, index }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .slice(0, MAIN)
    .map((entry) => entry.model);
}

/** "GLM-5 on OpenRouter" for a model providers' model; an agent's own model by its name. */
const modelName = (agent: AgentInfo, model: ModelInfo) => (agent.id === 'opencode' && model.provider ? `${model.label} on ${placeName('opencode', model)}` : model.label);

type Sub = 'effort' | 'more' | null;

export function ModelMenu({ agent, info, onPick }: { agent: AgentInfo | null; info: ChatState; onPick: (pick: ChatModelPick | null) => void }) {
  const { instant, setInstant, trigger, content } = useInstant();
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<Sub>(null);
  const effortTrigger = useRef<HTMLDivElement>(null);
  const moreTrigger = useRef<HTMLDivElement>(null);

  const models = agent?.models ?? [];
  const find = (id: string | null | undefined) => (id ? (models.find((model) => model.id === id) ?? null) : null);
  const pick = info.model;
  const routeModel = info.route?.model ?? null;
  const inUseId = pick?.model ?? routeModel;
  const inUse = find(inUseId);
  const nameOf = (id: string) => {
    const model = find(id);
    return model && agent ? modelName(agent, model) : id;
  };
  const main = agent ? mainModels(agent, routeModel) : [];
  const others = models.filter((model) => !main.includes(model));
  const efforts = inUse?.efforts ?? [];
  // On Automatic the button shows what the route picks; a pick shows its own level, if it has one.
  const effort = pick ? pick.effort : (info.route?.effort ?? null);
  const label = inUseId ? (find(inUseId)?.label ?? inUseId) : 'Automatic';
  const effortText = effort ? effortName(effort) : null;

  const chooseModel = (model: ModelInfo) => {
    if (pick?.model === model.id) return;
    // A level carries over when the new model offers it.
    const keep = pick?.effort && model.efforts?.includes(pick.effort) ? pick.effort : null;
    onPick({ model: model.id, effort: keep });
  };
  const chooseEffort = (next: Effort | null) => {
    if (!inUseId || (pick ? (pick.effort ?? null) === next : next === null)) return;
    onPick({ model: inUseId, effort: next });
  };

  const close = () => {
    setOpen(false);
    setSub(null);
  };

  // 1–4 pick a main model while the menu is open (not while typing in a submenu's filter).
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    setInstant(true);
    if (event.ctrlKey || event.metaKey || event.altKey || !/^[1-4]$/.test(event.key)) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    const model = main[Number(event.key) - 1];
    if (!model) return;
    event.preventDefault();
    chooseModel(model);
    close();
  };

  // A submenu's Escape closes only the submenu, back on its item.
  const closeSub = (back: RefObject<HTMLDivElement | null>) => (event: Event) => {
    event.preventDefault();
    setInstant(true);
    setSub(null);
    back.current?.focus();
  };
  const subOpen = (which: Exclude<Sub, null>) => (next: boolean) => setSub((current) => (next ? which : current === which ? null : current));

  const moreHint = pick === null ? 'Automatic' : others.some((model) => model.id === pick.model) ? nameOf(pick.model) : null;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSub(null);
      }}
    >
      <DropdownMenuTrigger asChild disabled={!agent || models.length === 0}>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 shrink gap-1"
          aria-label={`Model: ${label}${effortText ? `, ${effortText} thinking` : ''}. Change the model`}
          {...trigger}
        >
          <span className="truncate">{label}</span>
          {effortText && <span className="shrink-0 text-fg-tertiary">· {effortText}</span>}
          <ChevronDown className="size-3.5! text-fg-tertiary @max-[26rem]:hidden" strokeWidth={1.75} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        instant={instant}
        {...content}
        onKeyDown={onKeyDown}
        onPointerMove={() => setInstant(false)}
        className="w-64"
      >
        {agent &&
          main.map((model, index) => {
            const checked = model.id === inUseId;
            return (
              <DropdownMenuItem key={model.id} onSelect={() => chooseModel(model)} title={modelName(agent, model)}>
                <span className="min-w-0 truncate">{modelName(agent, model)}</span>
                {model.id === routeModel && <Badge className="h-[18px]">Default</Badge>}
                {checked ? (
                  <>
                    <Check className="ml-auto" strokeWidth={2} aria-hidden />
                    <span className="sr-only">In use</span>
                  </>
                ) : (
                  <DropdownMenuShortcut aria-hidden>{index + 1}</DropdownMenuShortcut>
                )}
              </DropdownMenuItem>
            );
          })}
        {main.length > 0 && <DropdownMenuSeparator />}
        {efforts.length > 0 && (
          <DropdownMenuSub open={sub === 'effort'} onOpenChange={subOpen('effort')}>
            <DropdownMenuSubTrigger ref={effortTrigger} hint={pick?.effort ? effortName(pick.effort) : 'Automatic'}>
              Effort
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent instant={instant} onEscapeKeyDown={closeSub(effortTrigger)} className="w-56">
              <Choice checked={pick?.effort == null} onSelect={() => chooseEffort(null)} hint={!pick && info.route?.effort ? effortName(info.route.effort) : undefined}>
                Automatic
              </Choice>
              <DropdownMenuSeparator />
              {efforts.map((level) => (
                <Choice key={level} checked={pick?.effort === level} onSelect={() => chooseEffort(level)} badge={level === inUse?.defaultEffort ? 'Default' : undefined}>
                  {effortName(level)}
                </Choice>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {efforts.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuSub open={sub === 'more'} onOpenChange={subOpen('more')}>
          <DropdownMenuSubTrigger ref={moreTrigger} hint={moreHint}>
            More models
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent instant={instant} onEscapeKeyDown={closeSub(moreTrigger)} className="flex w-72 flex-col p-0">
            {agent && (
              <MoreModels
                agent={agent}
                others={others}
                pick={pick?.model ?? null}
                routeName={routeModel ? nameOf(routeModel) : null}
                onAutomatic={() => pick !== null && onPick(null)}
                onModel={chooseModel}
              />
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Automatic first, then every other model of the agent, with a filter when there are many. */
function MoreModels({
  agent,
  others,
  pick,
  routeName,
  onAutomatic,
  onModel,
}: {
  agent: AgentInfo;
  others: ModelInfo[];
  pick: string | null;
  routeName: string | null;
  onAutomatic: () => void;
  onModel: (model: ModelInfo) => void;
}) {
  const [query, setQuery] = useState('');
  const filter = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const filtering = others.length >= FILTER_FROM;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = others.filter((model) => {
    const text = `${modelName(agent, model)} ${model.id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });

  // Typing goes straight into the filter once the submenu is open (after the menu has placed its own focus).
  useEffect(() => {
    if (!filtering) return;
    const frame = requestAnimationFrame(() => filter.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [filtering]);

  const onFilterKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      list.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])')?.focus();
      return;
    }
    // The menu's own keys (type-to-select, ← to close, 1–4) stay out of the field; Escape and Tab still reach it.
    if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
  };

  return (
    <>
      {filtering && (
        <div className="relative shrink-0 border-b border-border">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
          <input
            ref={filter}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onFilterKey}
            spellCheck={false}
            aria-label="Filter models"
            placeholder="Filter models…"
            className="h-9 w-full bg-transparent pr-3 pl-9 text-body text-fg outline-none placeholder:text-fg-tertiary"
          />
        </div>
      )}
      <div ref={list} className="max-h-[min(360px,calc(var(--radix-dropdown-menu-content-available-height)_-_40px))] min-h-0 overflow-y-auto overscroll-contain p-1">
        {words.length === 0 && (
          <>
            <Choice checked={pick === null} onSelect={onAutomatic} hint={routeName ?? undefined}>
              Automatic
            </Choice>
            {others.length > 0 && <DropdownMenuSeparator />}
          </>
        )}
        {shown.map((model) => (
          <Choice key={model.id} checked={pick === model.id} onSelect={() => onModel(model)} title={`${modelName(agent, model)} (${model.id})`}>
            {modelName(agent, model)}
          </Choice>
        ))}
        {words.length > 0 && shown.length === 0 && (
          <p className="px-2 py-4 text-center text-caption text-fg-tertiary [overflow-wrap:anywhere]">Nothing matches “{query.trim()}”.</p>
        )}
      </div>
    </>
  );
}

/** An option with a check at its end when it's the one in use (DESIGN.md: choices show a check, not a radio). */
function Choice({
  checked,
  onSelect,
  hint,
  badge,
  title,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  hint?: string | undefined;
  badge?: string | undefined;
  title?: string | undefined;
  children: string;
}) {
  return (
    <DropdownMenuItem onSelect={onSelect} title={title}>
      <span className="min-w-0 truncate">{children}</span>
      {badge && <Badge className="h-[18px]">{badge}</Badge>}
      {hint && <DropdownMenuShortcut className="min-w-0 truncate">{hint}</DropdownMenuShortcut>}
      {checked ? (
        <>
          <Check className={hint ? 'ml-1' : 'ml-auto'} strokeWidth={2} aria-hidden />
          <span className="sr-only">In use</span>
        </>
      ) : (
        // Rows line up whether or not they're checked.
        <span className={hint ? 'ml-1 size-4 shrink-0' : 'ml-auto size-4 shrink-0'} aria-hidden />
      )}
    </DropdownMenuItem>
  );
}
