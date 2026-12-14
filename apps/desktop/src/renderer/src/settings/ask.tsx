import { ASK_LEVELS, toolRule, type AllowRule, type AskLevel, type AskState, type ToolKind } from '@halfdesk/types';
import { useEffect, useState, type ReactNode } from 'react';
import { Badge, cn, formatAgo, LoadingButton, StatusDot } from '@halfdesk/ui';
import { call, errorMessage, listen, useDataMode } from '@/lib/data';

/**
 * M9: how much Halfdesk asks, as Settings, a suite's settings and the top bar show it. The app-wide level and the app
 * chat's "Allowed without asking" (`ask.get`), kept current by `ask.changed`. It follows the development data switch
 * itself, since the top bar lives outside a page's data scope.
 */
export function useAsk() {
  const mode = useDataMode();
  const [ask, setAsk] = useState<AskState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let fresh = false;
    setError(null);
    const stop = listen((event) => {
      if (event.name !== 'ask.changed') return;
      fresh = true;
      setAsk(event.payload);
      setError(null);
    });
    call('ask.get', {}).then(
      (state) => live && !fresh && setAsk(state),
      (cause: unknown) => live && !fresh && setError(errorMessage(cause)),
    );
    return () => {
      live = false;
      stop();
    };
  }, [mode, attempt]);

  return { ask, setAsk, error, retry: () => setAttempt((n) => n + 1) };
}

/** The three levels as option rows, in the app's words. */
export const askOptions: ReadonlyArray<{ value: AskLevel; label: string; hint: string }> = ASK_LEVELS.map((item) => ({
  value: item.level,
  label: item.title,
  hint: item.description,
}));

/** Shown wherever the level is Never: neutral, with the waiting dot, since nothing will wait for you. */
export function FullAutoBadge({ className }: { className?: string }) {
  return (
    <Badge className={cn('gap-1.5', className)}>
      <StatusDot tone="waiting" />
      Never asks
    </Badge>
  );
}

/**
 * What "Always allow" would remember for an agent's permission prompt, in words, or null when it isn't offered: a
 * suite's own script card, or a chained command (never remembered). A command keeps its first words.
 */
export function alwaysFor(request: { toolName: string; kind: ToolKind; detail: string | null; callKind?: ToolKind }): string | null {
  if (request.toolName === 'script') return null;
  return toolRule(request.toolName, request.kind === 'execute' ? request.detail : null, request.callKind ?? request.kind)?.label ?? null;
}

/**
 * "Allowed without asking": each rule "Always allow" saved, with Remove. Removing waits for the answer, so a row
 * leaves only once Halfdesk will ask again.
 */
export function AllowedList({ label, rules, empty, onForget }: { label: string; rules: readonly AllowRule[]; empty: ReactNode; onForget: (ruleId: string) => Promise<void> }) {
  if (rules.length === 0) return <p className="text-caption text-fg-tertiary">{empty}</p>;
  const sorted = [...rules].sort((a, b) => b.at - a.at);
  return (
    <ul aria-label={label} className="flex flex-col">
      {sorted.map((rule) => (
        <AllowedRow key={rule.id} rule={rule} onForget={() => onForget(rule.id)} />
      ))}
    </ul>
  );
}

function AllowedRow({ rule, onForget }: { rule: AllowRule; onForget: () => Promise<void> }) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setRemoving(true);
    setError(null);
    try {
      await onForget();
    } catch (cause) {
      setError(`Couldn’t remove it: ${errorMessage(cause)}`);
      setRemoving(false);
    }
  };
  const what = rule.kind === 'tool' ? 'An agent’s permission prompt' : 'A card in the chat';
  return (
    <li className="flex min-w-0 flex-col gap-1 border-t border-border py-2.5 first:border-t-0 first:pt-0">
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-body text-fg [overflow-wrap:anywhere]" dir="auto">
            {rule.label || rule.name}
          </p>
          <p className="text-caption text-fg-tertiary">
            {what} · Added {formatAgo(rule.at)}
          </p>
        </div>
        <LoadingButton size="sm" variant="ghost" loading={removing} onClick={() => void remove()} aria-label={`Remove: ${rule.label || rule.name}`}>
          Remove
        </LoadingButton>
      </div>
      {error && (
        <p role="alert" className="text-caption text-fg-secondary [overflow-wrap:anywhere]">
          <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
          {error}
        </p>
      )}
    </li>
  );
}
