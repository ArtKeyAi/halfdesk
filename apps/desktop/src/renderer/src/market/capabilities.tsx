import type { GateKind, MarketPermissions, Tier } from '@halfdesk/types';
import { AppWindow, Cpu, Globe, Hand, KeyRound, MousePointerClick, Server, Wrench, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { formatCount } from '@halfdesk/ui';

const gateWords: Record<GateKind, string> = {
  money: 'Spends money',
  publish: 'Publishes',
  send: 'Sends',
  delete: 'Deletes',
  approval: 'Needs your approval',
};

const tierWords: Record<Tier, string> = {
  strong: 'Needs your agent’s most capable model.',
  standard: 'Needs at least a mid-range model; the fastest, cheapest ones aren’t enough.',
  fast: 'Runs on any model, the fastest included.',
};

/** Lists longer than this fold, with "Show all". */
const FOLD = 6;

/**
 * "What it can do": everything the suite can reach or change, read by the server from its files when it was
 * published, never from the publisher's words. The trust section, so each group says in plain words what it means,
 * and nothing is coloured: nothing waits for the user yet.
 */
export function Capabilities({ permissions }: { permissions: MarketPermissions }) {
  const { gates, keys, domains, mcpServers, actions, requirements, minTier, browser } = permissions;
  const nothing = !gates.length && !keys.length && !domains.length && !mcpServers.length && !actions.length && !requirements.length && !minTier && !browser;
  return (
    <section aria-labelledby="suite-can-do">
      <h3 id="suite-can-do" className="text-title-sm text-fg">
        What it can do
      </h3>
      <p className="mt-0.5 max-w-[640px] text-body text-fg-secondary">{summary(permissions)}</p>
      <p className="mt-1 text-caption text-fg-tertiary">Read from the suite’s own files when it was published, not from the publisher’s description.</p>

      {nothing ? null : (
        <dl className="mt-4 border-t border-border">
          {gates.length > 0 && (
            <Group icon={Hand} title="Asks you first" note="Each of these waits for your approval before it happens, in every mode, unless you choose to approve everything.">
              <Folded
                items={gates}
                render={(gate, i) => (
                  <li key={i} className="flex min-w-0 gap-2">
                    <span className="w-36 shrink-0 text-fg-secondary">{gateWords[gate.kind]}</span>
                    <span dir="auto" className="min-w-0 text-fg [overflow-wrap:anywhere]">
                      {gate.what}
                    </span>
                  </li>
                )}
              />
            </Group>
          )}
          {browser && (
            <Group icon={AppWindow} title="Uses your browser, with your logins" note="Works in your own browser (Chrome, Edge or Brave), in its own tab group. You connect the browser once after installing.">
              <p dir="auto" className="text-fg [overflow-wrap:anywhere]">
                {browser.why ?? 'The publisher didn’t say what it does there.'}
              </p>
              {browser.vision && <p className="mt-0.5 text-caption text-fg-secondary">It can also click at a position on the page.</p>}
            </Group>
          )}
          {keys.length > 0 && (
            <Group icon={KeyRound} title={keys.length === 1 ? 'Uses one of your keys' : `Uses ${formatCount(keys.length)} of your keys`} note="Kept in your system’s keychain and given only to this suite. You add them after installing.">
              <Folded
                items={keys}
                render={(key) => (
                  <li key={key.name} className="min-w-0">
                    <span className="font-mono text-[13px] text-fg [overflow-wrap:anywhere]">{key.name}</span>
                    <span dir="auto" className="block text-caption text-fg-secondary">
                      {key.purpose ?? 'The publisher didn’t say what it’s for.'}
                    </span>
                  </li>
                )}
              />
            </Group>
          )}
          {domains.length > 0 && (
            <Group icon={Globe} title={domains.length === 1 ? 'Reaches one site' : `Reaches ${formatCount(domains.length)} sites`} note="The addresses its keys are sent to.">
              <Folded items={domains} render={(domain) => <li key={domain} className="min-w-0 text-fg [overflow-wrap:anywhere]">{domain}</li>} />
            </Group>
          )}
          {mcpServers.length > 0 && (
            <Group icon={Server} title="Connects to MCP servers" note="Tools it calls through Halfdesk, which can ask you before each call.">
              <Folded items={mcpServers} render={(server) => <li key={server} className="min-w-0 text-fg [overflow-wrap:anywhere]">{server}</li>} />
            </Group>
          )}
          {actions.length > 0 && (
            <Group icon={MousePointerClick} title="Actions" note="Buttons on its dashboard and things you can ask its chat for.">
              <Folded items={actions} render={(action) => <li key={action} dir="auto" className="min-w-0 text-fg [overflow-wrap:anywhere]">{action}</li>} />
            </Group>
          )}
          {requirements.length > 0 && (
            <Group icon={Wrench} title="Needs on your computer" note="Installed before its first run. Connect lists what’s missing.">
              <Folded items={requirements} render={(requirement) => <li key={requirement} className="min-w-0 text-fg [overflow-wrap:anywhere]">{requirement}</li>} />
            </Group>
          )}
          {minTier && (
            <Group icon={Cpu} title="Model">
              <p className="text-fg">{tierWords[minTier]}</p>
            </Group>
          )}
        </dl>
      )}
    </section>
  );
}

function summary({ gates, keys, domains, browser }: MarketPermissions): string {
  const kinds = [...new Set(gates.map((gate) => gate.kind))];
  const asks = kinds.length
    ? `It asks before it ${list(kinds.map((kind) => ({ money: 'spends money', publish: 'publishes', send: 'sends anything', delete: 'deletes anything', approval: 'takes the steps listed below' })[kind]))}.`
    : 'Nothing in it is set to ask you first.';
  const keyWords = keys.length === 1 ? 'one of your keys' : `${formatCount(keys.length)} of your keys`;
  const siteWords = domains.length === 1 ? 'one site' : `${formatCount(domains.length)} sites`;
  const uses =
    keys.length && domains.length
      ? ` It uses ${keyWords} and reaches ${siteWords}.`
      : keys.length
        ? ` It uses ${keyWords}.`
        : domains.length
          ? ` It reaches ${siteWords} and uses none of your keys.`
          : ' It uses none of your keys.';
  const browses = browser ? ' It works in your own browser, signed in as you.' : '';
  return `${asks}${uses}${browses} Once added, it checks with you before it sends, publishes, spends money or deletes.`;
}

function list(words: string[]): string {
  return words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
}

function Group({ icon: Icon, title, note, children }: { icon: LucideIcon; title: string; note?: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-2 border-b border-border py-3.5 @min-[560px]:grid-cols-[200px_minmax(0,1fr)]">
      <dt className="flex min-w-0 items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <span className="min-w-0">
          <span className="block text-body font-medium text-fg">{title}</span>
          {note && <span className="mt-0.5 block text-caption text-fg-tertiary">{note}</span>}
        </span>
      </dt>
      <dd className="min-w-0 pl-6 text-body @min-[560px]:pl-0">{children}</dd>
    </div>
  );
}

function Folded<T>({ items, render }: { items: T[]; render: (item: T, index: number) => ReactNode }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FOLD);
  return (
    <>
      <ul className="flex flex-col gap-1.5">{shown.map(render)}</ul>
      {items.length > FOLD && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 rounded-xs text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {all ? 'Show fewer' : `Show all ${formatCount(items.length)}`}
        </button>
      )}
    </>
  );
}
