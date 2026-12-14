import { Ban, Check, Minus } from 'lucide-react';
import { useId, useState } from 'react';
import { StatusDot } from '../components/status-dot';
import { Input } from '../components/input';
import { LoadingButton } from '../components/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/tooltip';
import { cn } from '../lib/utils';

/** What the tool does; the app's own tool kinds are assignable to it. */
export type ToolKind = 'read' | 'edit' | 'execute' | 'fetch' | 'search' | 'question' | 'other';

/** The lifecycle of a permission or question card. `allowing`/`denying`/`sending` while the answer is on its way. */
export type PermissionState = 'pending' | 'allowing' | 'denying' | 'allowed' | 'denied' | 'cancelled';

export interface PermissionRequest {
  title: string;
  toolName: string;
  kind: ToolKind;
  /** The command, or a short description of the change. */
  detail: string | null;
  paths: string[];
  /** For an ask about where a call works (kind `other`), what the call does: the sentence says that instead of its name. */
  callKind?: ToolKind;
}

const asks: Record<ToolKind, string> = {
  edit: 'wants to change files',
  execute: 'wants to run a command',
  read: 'wants to read files',
  fetch: 'wants to fetch from the web',
  search: 'wants to search',
  question: 'has a question',
  other: 'wants to use a tool',
};

const PATHS_SHOWN = 3;

type PermissionCardProps = {
  request: PermissionRequest;
  /** Who is asking, for example "Claude Code". */
  agentName?: string;
  state: PermissionState;
  /** The note sent with a deny, shown once it's answered. */
  note?: string;
  /** Why the last answer didn't reach the agent. */
  error?: string | null;
  onAllow: () => void;
  onDeny: (note: string) => void;
  /**
   * M9: "Always allow" beside Allow, so the same is allowed without asking from now on. Absent: not offered (a script
   * card, a chained command, or a host without rules).
   */
  onAlways?: () => void;
  /** What Always allow remembers, in its tooltip ("Commands that start with npm test"). Needs a TooltipProvider. */
  alwaysHint?: string;
  /** The allow on its way, or given, was Always allow: its button spins, and the answered line says so. */
  always?: boolean;
  className?: string;
};

/**
 * An agent asking before it acts: what it wants to do, Allow or Deny, and an optional note for the agent sent with
 * Deny (not on a script card: no agent reads it). Standalone, so the chat (M3) shows the same card. Once answered it
 * folds to one line.
 */
export function PermissionCard({ request, agentName, state, note, error, onAllow, onDeny, onAlways, alwaysHint, always = false, className }: PermissionCardProps) {
  const titleId = useId();
  const noteId = useId();
  const [draft, setDraft] = useState('');
  const [showAllPaths, setShowAllPaths] = useState(false);

  if (state === 'allowed' || state === 'denied' || state === 'cancelled') {
    const Icon = state === 'allowed' ? Check : state === 'denied' ? Ban : Minus;
    const verb = state === 'allowed' ? (always ? 'Always allowed' : 'Allowed') : state === 'denied' ? 'Denied' : 'Withdrawn';
    return (
      <div className={cn('flex min-w-0 items-start gap-2 py-0.5 text-caption text-fg-secondary', className)}>
        <Icon className="mt-px size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        <p className="min-w-0 [overflow-wrap:anywhere]">
          <span className="text-fg">{verb}</span> · {request.title}
          {state === 'denied' && note && <span className="text-fg-tertiary"> · “{note}”</span>}
        </p>
      </div>
    );
  }

  const busy = state !== 'pending';
  const paths = showAllPaths ? request.paths : request.paths.slice(0, PATHS_SHOWN);
  const hidden = request.paths.length - paths.length;
  // A script card (M5b) comes from the app, not from an agent: the suite asks before running one of its own scripts.
  const script = request.toolName === 'script';
  const sentence = script
    ? 'The suite wants to run one of its scripts.'
    : request.kind === 'other' && request.callKind && request.callKind !== 'other'
      ? `${agentName ?? 'The agent'} ${asks[request.callKind]}.`
      : `${agentName ?? 'The agent'} ${asks[request.kind]}${request.kind === 'other' ? `: ${request.toolName}` : ''}.`;

  return (
    <section
      role="group"
      aria-labelledby={titleId}
      className={cn('appear min-w-0 rounded-md border border-border bg-bg p-4 select-text', className)}
    >
      <p className="flex items-center gap-2 text-caption text-fg-secondary">
        <StatusDot tone="waiting" />
        Waiting for you
      </p>
      <h3 id={titleId} className="mt-2 text-body font-medium text-fg [overflow-wrap:anywhere]">
        {request.title}
      </h3>
      <p className="text-body text-fg-secondary [overflow-wrap:anywhere]">{sentence}</p>

      {request.detail &&
        (request.kind === 'execute' ? (
          <pre className="mt-3 max-h-40 overflow-auto rounded-sm bg-bg-subtle px-3 py-2 font-mono text-mono whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
            {request.detail}
          </pre>
        ) : (
          <p className="mt-2 text-body text-fg [overflow-wrap:anywhere]">{request.detail}</p>
        ))}

      {request.paths.length > 0 && (
        <ul aria-label="Files" className="mt-2 flex flex-col gap-0.5">
          {paths.map((path) => (
            <li key={path} className="font-mono text-caption text-fg-secondary [overflow-wrap:anywhere]">
              {path}
            </li>
          ))}
          {hidden > 0 && (
            <li>
              <button
                type="button"
                onClick={() => setShowAllPaths(true)}
                className="text-caption text-fg underline underline-offset-2"
              >
                Show {hidden} more
              </button>
            </li>
          )}
        </ul>
      )}

      {!script && (
        <div className="mt-4">
          <label htmlFor={noteId} className="sr-only">
            Note for the agent, sent with Deny
          </label>
          <Input
            id={noteId}
            value={draft}
            disabled={busy}
            maxLength={2000}
            placeholder="Add a note for the agent (sent if you deny)"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && draft.trim()) onDeny(draft.trim());
            }}
          />
        </div>
      )}
      <div className={cn('flex flex-wrap items-center justify-end gap-2', script ? 'mt-4' : 'mt-3')}>
        {error && (
          <p role="alert" className="mr-auto min-w-0 flex-1 text-caption text-fg-secondary [overflow-wrap:anywhere]">
            <StatusDot tone="failed" className="mr-2 inline-block align-middle" />
            {error}
          </p>
        )}
        <LoadingButton loading={state === 'denying'} disabled={state === 'allowing'} onClick={() => onDeny(script ? '' : draft.trim())}>
          Deny
        </LoadingButton>
        {onAlways && <AlwaysButton hint={alwaysHint} loading={state === 'allowing' && always} disabled={state === 'denying' || (state === 'allowing' && !always)} onClick={onAlways} />}
        <LoadingButton variant="primary" loading={state === 'allowing' && !always} disabled={state === 'denying' || (state === 'allowing' && always)} onClick={onAllow}>
          Allow
        </LoadingButton>
      </div>
    </section>
  );
}

/** Always allow, with what it remembers in a tooltip when the caller knows it. */
function AlwaysButton({ hint, loading, disabled, onClick }: { hint?: string; loading: boolean; disabled: boolean; onClick: () => void }) {
  const button = (
    <LoadingButton loading={loading} disabled={disabled} onClick={onClick}>
      Always allow
    </LoadingButton>
  );
  if (!hint) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent className="max-w-[280px]">Won’t ask again for: {hint}</TooltipContent>
    </Tooltip>
  );
}
