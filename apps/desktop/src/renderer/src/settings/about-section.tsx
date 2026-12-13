import type { AgentInfo, AppAbout, OrchestratorStatus } from '@halfdesk/types';
import { Check, Copy } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, cn, Notice, Skeleton } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { diagnosticsText } from './diagnostics';

/**
 * Settings → About: the app's version, where suite folders live, and Copy diagnostics for a bug report. Main answers
 * all of it, so it works while the orchestrator is down; the diagnostics then say the agents are unknown.
 */
export function AboutSection() {
  const id = useId();
  const [about, setAbout] = useState<AppAbout | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = () => {
    setLoadError(null);
    call('app.about', {}).then(setAbout, (cause: unknown) => setLoadError(errorMessage(cause)));
  };
  useEffect(load, []);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  const copy = async () => {
    if (!about) return;
    setCopyError(null);
    try {
      // Read at the click, so they're current; either may fail while the orchestrator is down.
      const [status, agents] = await Promise.all([
        call('orchestrator.status', {}).catch((): OrchestratorStatus | null => null),
        call('agents.list', {}).catch((): AgentInfo[] | null => null),
      ]);
      await navigator.clipboard.writeText(diagnosticsText(about, status, agents));
      setCopied(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch (cause) {
      setCopyError(errorMessage(cause));
    }
  };

  return (
    <section aria-labelledby={`${id}-about`}>
      <h2 id={`${id}-about`} className="text-title-sm text-fg">
        About
      </h2>
      {about ? (
        <p className="mt-0.5 text-body text-fg-secondary tabular-nums">
          Halfdesk {about.version}
          {about.commit && (
            <span className="font-mono text-caption text-fg-tertiary select-text" title="The build’s commit, to tell builds apart">
              {' '}
              · {about.commit}
            </span>
          )}
        </p>
      ) : (
        !loadError && <Skeleton className="mt-1.5 h-3.5 w-28" />
      )}
      {loadError && (
        <Notice tone="failed" className="mt-3" action={<Button size="sm" onClick={load}>Try again</Button>}>
          Couldn’t read the app’s details: {loadError}
        </Notice>
      )}

      <div className="mt-5 border-t border-border pt-4">
        <p className="text-body font-medium text-fg">Suites folder</p>
        {about ? (
          <p className="mt-0.5 font-mono text-caption text-fg-secondary [overflow-wrap:anywhere]">{about.suitesFolder}</p>
        ) : (
          <Skeleton className="mt-1.5 h-3 w-48" />
        )}
      </div>

      <div className="mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <p className="text-body font-medium text-fg">Diagnostics</p>
          <p id={`${id}-diagnostics`} className="mt-0.5 text-caption text-fg-secondary">
            The versions, your system and which agents are installed, to paste into a bug report. No keys, paths or suite names.
          </p>
        </div>
        <Button className="shrink-0" aria-describedby={`${id}-diagnostics`} disabled={!about} onClick={() => void copy()}>
          {/* Both labels share one cell, so the button keeps its width when the label swaps. */}
          <span className="grid">
            <span className={cn('col-start-1 row-start-1 inline-flex items-center gap-1.5', copied && 'invisible')}>
              <Copy strokeWidth={1.75} aria-hidden />
              Copy diagnostics
            </span>
            <span className={cn('col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5', !copied && 'invisible')}>
              <Check strokeWidth={1.75} aria-hidden />
              Copied
            </span>
          </span>
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {copied ? 'Diagnostics copied' : ''}
      </p>
      {copyError && (
        <Notice tone="failed" className="mt-3">
          Couldn’t copy the diagnostics: {copyError}
        </Notice>
      )}
    </section>
  );
}
