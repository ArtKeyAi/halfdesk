import { cn, LoadingButton, Notice } from '@halfdesk/ui';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { call, listen } from '@/lib/data';
import { useOnWindowFocus } from '@/lib/use-hotkey';

/**
 * Where a key would be saved while the system keychain doesn't answer (Linux: no keyring, or a locked one): why, what to
 * do, and Try again, which needs no restart. Nothing while it answers. `error`: the form's own error, shown here when the
 * keychain isn't the reason, so a form never says the same thing twice; with `elsewhere`, the page shows the notice above
 * the form already. `detail` adds the system's own words, on the Keys page only. `children`: what stands here while the
 * keychain answers, a linked key's tick.
 */
export function KeychainNotice({
  error = null,
  detail = false,
  elsewhere = false,
  className,
  children,
}: {
  error?: string | null;
  detail?: boolean;
  elsewhere?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const [checked, setChecked] = useState(false);
  const [state, setState] = useState<{ problem: string | null; detail: string | null }>({ problem: null, detail: null });
  const [trying, setTrying] = useState(false);
  // Once Try again works, the save that failed on the keychain has nothing left to say.
  const [last, setLast] = useState<string | null>(null);
  if (state.problem && state.problem !== last) setLast(state.problem);

  const check = useCallback(async (tryAgain = false) => {
    setTrying(tryAgain);
    // The check itself failing (the background service restarts) says nothing about the keychain: keep what it said.
    await call('keys.keychain', tryAgain ? { tryAgain } : {}).then(setState, () => {});
    setTrying(false);
    setChecked(true);
  }, []);
  useEffect(() => {
    void check();
    // Try again on another card, or a key saved elsewhere.
    return listen((event) => {
      if (event.name === 'keys.changed') void check();
    });
  }, [check]);
  useOnWindowFocus(() => void check(), true);

  if (children && !state.problem) return <div className={cn(!checked && 'invisible')}>{children}</div>;
  if (!state.problem || elsewhere) {
    return error && !(last && error.includes(last)) ? (
      <Notice tone="failed" className={className}>
        {error}
      </Notice>
    ) : null;
  }
  // Linux says it in a sentence; elsewhere `problem` is the system's own error.
  const system = state.detail ?? state.problem;
  return (
    <Notice
      // A save that failed on it says so again: the notice fades in anew.
      key={error}
      tone="failed"
      className={className}
      action={
        <LoadingButton type="button" size="sm" loading={trying} onClick={() => void check(true)}>
          Try again
        </LoadingButton>
      }
    >
      {state.detail ? state.problem : 'Your system keychain isn’t answering, so keys can’t be saved, read or deleted, and suites that need one won’t run.'}
      {(detail || !state.detail) && <span className="mt-1 block font-mono text-fg-tertiary">{system}</span>}
    </Notice>
  );
}
