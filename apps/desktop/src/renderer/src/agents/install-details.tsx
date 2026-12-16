import { AGENT_PROGRAMS, type AgentInstall } from '@halfdesk/types';
import { Check } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, LoadingButton, Meter, Notice } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';

/** Lines of output a failure shows before Show details. */
const FAILURE_LINES = 3;

/**
 * An agent's in-app install under its row. Running: a progress bar, Show details and Stop. Failed: why, with the
 * output's last lines (the row's action is Run it in Terminal). Done (shown once the agent is found): a quiet line
 * until the person signs in. Show details opens the script itself and everything it printed, so nothing it does is
 * hidden.
 */
export function InstallDetails({
  install,
  version,
  signInNext,
  onError,
}: {
  install: AgentInstall;
  version: string | null;
  /** The row offers Sign in, so the done line can say that's next. */
  signInNext: boolean;
  onError: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const logId = useId();
  const program = AGENT_PROGRAMS[install.agentId];

  useEffect(() => {
    if (install.state !== 'running') setStopping(false);
  }, [install.state]);

  const stop = async () => {
    setStopping(true);
    try {
      await call('agents.installStop', { agentId: install.agentId });
    } catch (error) {
      setStopping(false);
      onError(`Couldn't stop the install: ${errorMessage(error)}`);
    }
  };

  const toggle = (
    <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={logId} onClick={() => setOpen((value) => !value)} className="shrink-0">
      {open ? 'Hide details' : 'Show details'}
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {install.state === 'running' && (
        <div className="appear flex max-w-[560px] items-center gap-3">
          <Meter value={null} label={`Installing ${program}`} className="flex-1" />
          <div className="-my-1 flex shrink-0 items-center gap-1">
            {toggle}
            <LoadingButton variant="ghost" size="sm" aria-label="Stop the install" loading={stopping} onClick={() => void stop()}>
              Stop
            </LoadingButton>
          </div>
        </div>
      )}
      {install.state === 'failed' && install.reason !== 'stopped' && (
        <Notice tone="failed" action={toggle}>
          Couldn't install {program}. {install.error}
          {!open && lastLines(install.output, FAILURE_LINES) && (
            <span className="mt-1 block font-mono text-fg-tertiary">{lastLines(install.output, FAILURE_LINES)}</span>
          )}
        </Notice>
      )}
      {install.state === 'failed' && install.reason === 'stopped' && <Notice action={toggle}>You stopped the install. Install starts it again.</Notice>}
      {install.state === 'done' && (
        <Notice icon={Check} action={toggle}>
          Installed {program}
          {version ? ` ${version}` : ''}.{signInNext && ' Sign in to finish setting it up.'}
          {/* Installers end with "add ~/.local/bin to your PATH": Halfdesk looks there itself (login-path.ts). */}
          {/\bPATH\b/.test(install.output) && (
            <span className="mt-0.5 block text-fg-tertiary">The installer's PATH step is only for your own terminal: Halfdesk already finds {program}.</span>
          )}
        </Notice>
      )}
      {open && <InstallLog id={logId} install={install} />}
    </div>
  );
}

/** The script and its output, following new output while the reader stays at the bottom. Also a CLI's install or sign-in. */
export function InstallLog({ id, install, label = 'Installer output' }: { id: string; install: Pick<AgentInstall, 'script' | 'output' | 'state'>; label?: string }) {
  const box = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);

  useLayoutEffect(() => {
    const element = box.current;
    if (element && atBottom.current) element.scrollTop = element.scrollHeight;
  }, [install.output]);

  return (
    <div id={id} className="appear flex min-w-0 flex-col gap-1.5">
      <p className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">
        {install.state === 'running' ? 'Running' : 'Ran'} <span className="font-mono text-fg-secondary select-text">{install.script}</span>
      </p>
      <pre
        ref={box}
        tabIndex={0}
        aria-label={label}
        onScroll={(event) => {
          const element = event.currentTarget;
          atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 8;
        }}
        className="max-h-64 overflow-auto rounded-sm border border-border bg-bg-subtle px-2.5 py-2 font-mono text-caption whitespace-pre-wrap text-fg-secondary select-text [overflow-wrap:anywhere]"
      >
        {install.output.trimEnd() || (install.state === 'running' ? 'Nothing printed yet.' : 'It printed nothing.')}
      </pre>
    </div>
  );
}

/** The last lines that say something: not blank, and not PowerShell's position and category lines under an error. */
const NOISE = /^\s*(?:\+|~|At line:\d|At [A-Za-z]:\\)/;

export function lastLines(output: string, count: number): string {
  return output
    .split('\n')
    .filter((line) => line.trim() !== '' && !NOISE.test(line))
    .slice(-count)
    .join('\n');
}
