import { AGENT_PROGRAMS, type AgentServerMatch, type RequirementFix, type RequirementItem } from '@halfdesk/types';
import { Check } from 'lucide-react';
import { Checkbox } from 'radix-ui';
import { useEffect, useRef, type ReactNode } from 'react';
import { Button, cn, Notice } from '@halfdesk/ui';

/**
 * Connect everything (Connect round 2, decision 12): one confirm that names every step, then the steps in the plan's
 * order. Each open row takes one step, its first fix that can run without the user: link from Halfdesk, import from
 * the source project, import from an agent's config (only when a server found there fills every key), Find it for me, install
 * dependencies, or sign in.
 */

export type StepKind = 'shared' | 'source' | 'agents' | 'find' | 'deps' | 'signIn';

export interface ConnectPlan {
  shared: RequirementItem[];
  source: RequirementItem[];
  /** The agent servers it imports, and the rows they meet. */
  agents: Array<{ item: RequirementItem; match: AgentServerMatch }>;
  finds: RequirementItem[];
  deps: RequirementItem[];
  signIns: Array<{ item: RequirementItem; serverId: string }>;
  /** Why the agents' config couldn't be read, when it couldn't. */
  agentsError: string | null;
}

/** An agent server that meets the row and fills every key it needs: one that leaves a key empty would import again and again. */
const meets = (match: AgentServerMatch, item: RequirementItem) => match.need === item.name && match.complete !== false;

/** The step a row takes, from its fixes in the orchestrator's order; null when it needs the user. */
export function stepFor(item: RequirementItem, fixes: RequirementFix[], matches: AgentServerMatch[] | null): { kind: StepKind; fix: RequirementFix } | null {
  for (const fix of fixes) {
    if (fix.action === 'useShared') return { kind: 'shared', fix };
    if (fix.action === 'importSource') return { kind: 'source', fix };
    if (fix.action === 'importAgent' && (matches === null || matches.some((match) => meets(match, item)))) return { kind: 'agents', fix };
    if (fix.action === 'find' && item.kind === 'mcp') return { kind: 'find', fix };
    if (fix.action === 'signIn' && fix.target) return { kind: 'signIn', fix };
    if (fix.action === 'install' && item.kind === 'deps') return { kind: 'deps', fix };
  }
  return null;
}

/**
 * The plan, made once at the confirm from the rows as they are and the agent servers just read. A row whose agent
 * server wasn't found, or can't fill its keys, falls through to its next fix.
 */
export function planConnect(
  items: RequirementItem[],
  fixesOf: (item: RequirementItem) => RequirementFix[],
  matches: AgentServerMatch[],
  agentsError: string | null,
): ConnectPlan {
  const plan: ConnectPlan = { shared: [], source: [], agents: [], finds: [], deps: [], signIns: [], agentsError };
  for (const item of items) {
    if (item.state !== 'missing' && item.state !== 'warning') continue;
    const step = stepFor(item, fixesOf(item), matches);
    if (!step) continue;
    if (step.kind === 'shared') plan.shared.push(item);
    else if (step.kind === 'source') plan.source.push(item);
    else if (step.kind === 'agents') plan.agents.push({ item, match: matches.find((match) => meets(match, item))! });
    else if (step.kind === 'find') plan.finds.push(item);
    else if (step.kind === 'deps') plan.deps.push(item);
    else plan.signIns.push({ item, serverId: step.fix.target! });
  }
  return plan;
}

/** The rows a plan acts on. */
export function plannedRows(plan: ConnectPlan): RequirementItem[] {
  return [...plan.shared, ...plan.source, ...plan.agents.map((each) => each.item), ...plan.finds, ...plan.deps, ...plan.signIns.map((each) => each.item)];
}

/** "3 connected, 2 need you". */
export function summaryLine(connected: number, needYou: number, stopped: boolean): string {
  const line = `${connected} connected, ${needYou} ${needYou === 1 ? 'needs' : 'need'} you`;
  return stopped ? `Stopped. ${line}.` : `${line}.`;
}

/** The one confirm: each step by name, in the order it runs. Names only, never values. */
export function ConnectConfirm({
  plan,
  sourceName,
  autoAccept,
  instant,
  onAutoAccept,
  onStart,
  onCancel,
}: {
  plan: ConnectPlan;
  /** The source project, as the import offer names it ("studio"). */
  sourceName: string;
  autoAccept: boolean;
  instant: boolean;
  onAutoAccept: (on: boolean) => void;
  onStart: () => void;
  onCancel: () => void;
}) {
  const start = useRef<HTMLButtonElement>(null);
  useEffect(() => start.current?.focus(), []);
  const agentSignIns = plan.agents.filter((each) => each.match.signIn).map((each) => each.item.title);
  const signIns = [...plan.signIns.map((each) => each.item.title), ...agentSignIns];
  const steps = plannedRows(plan).length;

  return (
    <section
      aria-labelledby="connect-all-title"
      className={cn('@container/confirm min-w-0 rounded-md border border-border bg-bg-subtle', !instant && 'appear')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="px-4 pt-3">
        <p id="connect-all-title" className="text-body font-medium text-fg">
          Connect everything
        </p>
        <p className="mt-0.5 text-caption text-fg-secondary">
          {steps === 1 ? 'One thing' : `${steps} things`}, in this order. Each row shows how it goes, and nothing here shows a value.
        </p>
      </div>
      <ol aria-label="What happens" className="mt-3 border-t border-border">
        {plan.shared.length > 0 && (
          <Step title="Link from Halfdesk" note="Nothing is copied: a new value on the Environment page reaches this suite too.">
            {plan.shared.map((item) => (
              <Name key={item.id} title={item.title} detail={item.kind === 'key' ? item.name : null} />
            ))}
          </Step>
        )}
        {plan.source.length > 0 && (
          <Step title={`Import from ${sourceName}`} note="Read once from the project’s .env and .mcp.json, and kept in your keychain.">
            {plan.source.map((item) => (
              <Name key={item.id} title={item.title} detail={item.name.toLowerCase() !== item.title.toLowerCase() ? item.name : null} aside={item.kind === 'mcp' ? 'Server entry and its keys' : 'Key'} />
            ))}
          </Step>
        )}
        {(plan.agents.length > 0 || plan.agentsError) && (
          <Step
            title="Import from your agents’ MCP config"
            note="Halfdesk read only the server names just now, never sign-in or token files. Values go straight to your keychain."
          >
            {plan.agents.map(({ item, match }) => (
              <Name key={item.id} title={match.name} detail={match.file} aside={`${AGENT_PROGRAMS[match.agent]}, for ${item.title}`} />
            ))}
            {plan.agentsError && (
              <li>
                <Notice tone="failed">Couldn’t read the agents’ config, so this step is skipped: {plan.agentsError}</Notice>
              </li>
            )}
          </Step>
        )}
        {plan.finds.length > 0 && (
          <Step
            title="Find it for me"
            note={
              autoAccept
                ? 'A fast model searches the MCP Registry and the vendor’s pages. What it finds is added as proposed; nothing runs until an agent uses it.'
                : 'A fast model searches the MCP Registry and the vendor’s pages. What it finds waits for you as a card.'
            }
            extra={
              <Checkbox.Root
                checked={autoAccept}
                onCheckedChange={(next) => onAutoAccept(next === true)}
                className="group mt-2 -ml-1.5 flex items-center gap-2 rounded-sm px-1.5 py-1 text-caption text-fg transition-colors duration-120 ease-out hover:bg-bg-muted"
              >
                <span className="flex size-4 shrink-0 items-center justify-center rounded-xs border border-border-strong bg-bg transition-colors duration-120 ease-out group-data-[state=checked]:border-inverse-bg group-data-[state=checked]:bg-inverse-bg">
                  <Check className="size-3 text-inverse-fg opacity-0 transition-opacity duration-120 ease-out group-data-[state=checked]:opacity-100" strokeWidth={2.25} aria-hidden />
                </span>
                Accept what the search finds
              </Checkbox.Root>
            }
          >
            {plan.finds.map((item) => (
              <Name key={item.id} title={item.title} detail={item.name.toLowerCase() !== item.title.toLowerCase() ? item.name : null} />
            ))}
          </Step>
        )}
        {plan.deps.length > 0 && (
          <Step title="Install dependencies" note="Each opens a terminal that runs npm install --ignore-scripts.">
            {plan.deps.map((item) => (
              <Name key={item.id} title={item.name} />
            ))}
          </Step>
        )}
        {(signIns.length > 0 || (plan.finds.length > 0 && autoAccept)) && (
          <Step
            title="Sign in"
            note={
              signIns.length > 0
                ? `Sign-in pages open in your browser one after another${plan.finds.length > 0 && autoAccept ? ', with any server the search finds that offers one' : ''}. Each waits for you.`
                : 'Any server the search finds that offers a sign-in opens it in your browser, one after another. Each waits for you.'
            }
          >
            {signIns.map((title) => (
              <Name key={title} title={title} />
            ))}
          </Step>
        )}
      </ol>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button ref={start} size="sm" variant="primary" onClick={onStart}>
          Start
        </Button>
      </div>
    </section>
  );
}

function Step({ title, note, extra, children }: { title: string; note: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <li className="border-b border-border px-4 py-2.5 last:border-b-0">
      <p className="text-label text-fg">{title}</p>
      <ul className="mt-1 flex max-h-40 min-w-0 flex-col gap-0.5 overflow-y-auto">{children}</ul>
      <p className="mt-1 text-caption text-fg-tertiary [overflow-wrap:anywhere]">{note}</p>
      {extra}
    </li>
  );
}

function Name({ title, detail = null, aside = null }: { title: string; detail?: string | null; aside?: string | null }) {
  return (
    <li className="flex min-w-0 items-baseline gap-2 text-caption">
      <span dir="auto" className="min-w-0 shrink truncate text-fg" title={title}>
        {title}
      </span>
      {detail && (
        <span className="min-w-0 shrink-[2] truncate font-mono text-fg-tertiary" title={detail}>
          {detail}
        </span>
      )}
      {aside && (
        <span className="ml-auto max-w-[45%] shrink-0 truncate text-fg-tertiary" title={aside}>
          {aside}
        </span>
      )}
    </li>
  );
}
