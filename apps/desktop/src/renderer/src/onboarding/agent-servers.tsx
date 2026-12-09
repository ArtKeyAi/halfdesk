import { AGENT_PROGRAMS, type AgentServerMatch, type ConfigAgent, type RequirementItem } from '@halfdesk/types';
import { Check } from 'lucide-react';
import { Checkbox } from 'radix-ui';
import { useEffect, useMemo, useState } from 'react';
import { Button, cn, LoadingButton, Notice, plural, Skeleton } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { agentConfigWords, sentence } from './describe';

/** One entry: the same server can sit in two scopes of one agent's config (user and project), so the file counts too. */
export const matchKey = (match: Pick<AgentServerMatch, 'agent' | 'name' | 'need' | 'file'>) => `${match.agent}\n${match.file}\n${match.name}\n${match.need}`;

export interface AgentImport {
  imported: string[];
  missing: string[];
  chosen: AgentServerMatch[];
}

/**
 * "Look in Claude Code" (Connect round 2): step one reads the names in the agents' own MCP config for the needs in
 * view, and lists them (server, file, the need it meets, its URL or command, the key names it would keep). Step two,
 * Import N, adds the ticked ones with their values straight to the keychain. Sign-in and token files are never read.
 * One server per need: ticking another for the same need unticks the first.
 */
export function AgentServers({
  suiteId,
  agent,
  needs,
  primary,
  intro = true,
  onLoaded,
  onImported,
  onCancel,
}: {
  suiteId: string;
  /** The agent to read, or null for all four. */
  agent: ConfigAgent | null;
  /** The open MCP rows it looks for. */
  needs: RequirementItem[];
  primary: boolean;
  /** The sentence that says what's read; the banner says it in its offer already. */
  intro?: boolean;
  /** The matches it found, so Connect can stop offering "Look in…" for needs that aren't there. */
  onLoaded?: (matches: AgentServerMatch[]) => void;
  onImported: (result: AgentImport) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [matches, setMatches] = useState<AgentServerMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const wanted = useMemo(() => new Set(needs.map((item) => item.name)), [needs]);
  const titleOf = (need: string) => needs.find((item) => item.name === need)?.title ?? need;

  const load = () => {
    setError(null);
    setMatches(null);
    call('env.agentServers', { suiteId, agent: agent ?? undefined }).then(
      (found) => {
        const relevant = found.filter((match) => wanted.has(match.need));
        setMatches(relevant);
        // The first server for each need starts ticked.
        const first = new Map<string, string>();
        for (const match of relevant) if (!first.has(match.need)) first.set(match.need, matchKey(match));
        setChosen(new Set(first.values()));
        onLoaded?.(relevant);
      },
      (cause: unknown) => setError(errorMessage(cause)),
    );
  };
  useEffect(load, [suiteId, agent]);

  const toggle = (match: AgentServerMatch, on: boolean) =>
    setChosen((current) => {
      const next = new Set([...current].filter((key) => !on || matches?.find((each) => matchKey(each) === key)?.need !== match.need));
      if (on) next.add(matchKey(match));
      else next.delete(matchKey(match));
      return next;
    });

  const picked = (matches ?? []).filter((match) => chosen.has(matchKey(match)));
  const signIns = picked.filter((match) => match.signIn).length;
  const absent = needs.filter((item) => !(matches ?? []).some((match) => match.need === item.name));
  const where = agent ? `${AGENT_PROGRAMS[agent]}’s config` : 'your agents’ config';

  const importChosen = async () => {
    if (importing || picked.length === 0) return;
    setImporting(true);
    setImportError(null);
    try {
      const result = await call('env.importFromAgents', { suiteId, items: picked.map(({ agent: from, name, need }) => ({ agent: from, name, need })) });
      await onImported({ imported: result.imported, missing: result.missing, chosen: picked });
    } catch (cause) {
      setImportError(`Couldn’t import: ${errorMessage(cause)}`);
      setImporting(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {intro && (
        <p className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
          Halfdesk read only the server names in {agentConfigWords(agent)}, never sign-in or token files. Importing reads the values once and keeps them in
          your keychain.
        </p>
      )}

      {error ? (
        <Notice tone="failed" action={<Button size="sm" className="-my-1" onClick={load}>Try again</Button>}>
          Couldn’t read {where}: {error}
        </Notice>
      ) : matches === null ? (
        <div aria-busy aria-label={`Reading ${where}`} className="flex flex-col gap-2 rounded-sm border border-border bg-bg px-3 py-2.5">
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-3 w-full max-w-[360px]" />
        </div>
      ) : matches.length === 0 ? (
        <p className="rounded-sm border border-border bg-bg px-3 py-2.5 text-caption text-fg-secondary [overflow-wrap:anywhere]">
          {where.charAt(0).toUpperCase() + where.slice(1)} has no server for {sentence(needs.map((item) => item.title))}.
        </p>
      ) : (
        <ul aria-label={`Servers in ${where}`} className="max-h-80 min-w-0 overflow-y-auto rounded-sm border border-border bg-bg">
          {matches.map((match) => {
            const on = chosen.has(matchKey(match));
            return (
              <li key={matchKey(match)} className="border-b border-border last:border-b-0">
                <Checkbox.Root
                  checked={on}
                  disabled={importing}
                  onCheckedChange={(next) => toggle(match, next === true)}
                  className="flex w-full min-w-0 items-start gap-3 px-3 py-2 text-left transition-colors duration-120 ease-out hover:bg-bg-muted disabled:text-fg-disabled"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className={cn('min-w-0 text-body font-medium [overflow-wrap:anywhere]', on ? 'text-fg' : 'text-fg-secondary')}>{match.name}</span>
                      <span className="min-w-0 text-caption text-fg-tertiary [overflow-wrap:anywhere]">for {titleOf(match.need)}</span>
                    </span>
                    <span className="block truncate font-mono text-caption text-fg-secondary" title={match.target}>
                      {match.target}
                    </span>
                    <span className="flex min-w-0 gap-1.5 text-caption text-fg-tertiary" title={`${AGENT_PROGRAMS[match.agent]}: ${match.file}`}>
                      {!agent && <span className="shrink-0">{AGENT_PROGRAMS[match.agent]}</span>}
                      <span className="min-w-0 truncate font-mono">{match.file}</span>
                    </span>
                    <span className="block text-caption text-fg-tertiary [overflow-wrap:anywhere]" title={match.slots.join(', ') || undefined}>
                      {match.signIn ? (
                        `Signs in with Halfdesk’s own sign-in; nothing is read from ${AGENT_PROGRAMS[match.agent]}`
                      ) : match.slots.length > 0 ? (
                        <>
                          Keeps{' '}
                          <span className="font-mono">
                            {match.slots.length > 3 ? `${match.slots.slice(0, 2).join(', ')} and ${match.slots.length - 2} more` : match.slots.join(', ')}
                          </span>{' '}
                          in your keychain
                        </>
                      ) : (
                        'No keys'
                      )}
                    </span>
                  </span>
                  <Check className={cn('mt-0.5 size-4 shrink-0 text-fg transition-opacity duration-120 ease-out', !on && 'opacity-0')} strokeWidth={1.75} aria-hidden />
                </Checkbox.Root>
              </li>
            );
          })}
        </ul>
      )}

      {matches !== null && matches.length > 0 && absent.length > 0 && (
        <p className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">
          Not in {where}: {sentence(absent.map((item) => item.title), 4)}.
        </p>
      )}
      {importError && <Notice tone="failed">{importError}</Notice>}

      <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {matches !== null && matches.length === 0 ? 'Close' : 'Cancel'}
        </Button>
        {matches !== null && matches.length > 0 && (
          <LoadingButton size="sm" variant={primary ? 'primary' : 'secondary'} loading={importing} disabled={picked.length === 0} onClick={() => void importChosen()}>
            {signIns > 0 ? `Import ${picked.length} and sign in` : `Import ${picked.length}`}
          </LoadingButton>
        )}
      </div>
      {signIns > 0 && !importing && (
        <p className="-mt-1 text-right text-caption text-fg-tertiary">
          {plural(signIns, 'sign-in opens', 'sign-ins open')} in your browser{signIns > 1 ? ', one after another' : ''}.
        </p>
      )}
    </div>
  );
}
