import { fillTemplate, type KeyCheckResult, type SuiteService } from '@halfdesk/types';
import { Check, ExternalLink } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, cn, Input, LoadingButton, Notice } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { useMayFocus } from '@/lib/may-focus';
import { useOnWindowFocus } from '@/lib/use-hotkey';
import { KeychainNotice } from '@/environment/keychain-notice';
import { CliConnect } from './cli-connect';

/**
 * M11: the connect card, the same everywhere (the setup chat, the just-in-time popup, the checklist). One service:
 * its command-line tool first when the suite's agents run one (Install, then Sign in: `CliConnect`); else "Sign in
 * with <service>" when it has an official MCP server; otherwise (or "Use an API key instead") the key page's exact
 * button, short numbered steps, and the secure field, focused again when the person comes back from the page. A saved
 * key is checked at once ("Connected as …") and kept only when it works. Later is always there.
 *
 * `bare`: drawn without its own border, inside a surface that already is one (the popup). `primary`: its main button
 * is the surface's primary (the popup); in the setup chat several cards stand together, so none is. `autoFocus`: its
 * main button, or its field, takes the keyboard as it appears, where the surface allows it (`useMayFocus`).
 */
export function ConnectCard({
  suiteId,
  service,
  onSaved,
  onLater,
  bare = false,
  primary = true,
  autoFocus = false,
}: {
  suiteId: string;
  service: SuiteService;
  /** A newer state of the service after a save, to show at once. */
  onSaved?: (service: SuiteService) => void;
  /** Later; absent: no Later button (the card isn't asking now). */
  onLater?: () => void;
  bare?: boolean;
  primary?: boolean;
  autoFocus?: boolean;
}) {
  const connected = service.via !== null;
  const cli = service.cli;
  const mayFocus = useMayFocus();
  const [useKey, setUseKey] = useState(!service.signIn);
  // The tool's own way first; the sign-in or key the suite also takes stays one link away.
  const [useCli, setUseCli] = useState(cli !== null);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justConnected, setJustConnected] = useState(false);
  const was = useRef(connected);

  // The ✓ moment, once, when it becomes connected while the card is up.
  useEffect(() => {
    if (connected && !was.current) setJustConnected(true);
    if (connected) setSigning(false);
    was.current = connected;
  }, [connected]);

  const signIn = async () => {
    setSigning(true);
    setError(null);
    try {
      // The orchestrator opens the sign-in page in the browser; the card follows `mcp.changed`.
      await call('services.signIn', { suiteId, service: service.id });
    } catch (cause) {
      setSigning(false);
      setError(errorMessage(cause));
    }
  };
  const cancelSignIn = () => {
    setSigning(false);
    if (service.signIn?.serverId) void call('mcp.signInCancel', { id: service.signIn.serverId }).catch(() => {});
  };

  return (
    <section
      aria-label={service.title}
      className={cn('flex min-w-0 flex-col', !bare && 'rounded-md border border-border bg-bg p-4')}
    >
      <div className="flex min-w-0 items-start gap-3">
        <ServiceMark title={service.title} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-body font-medium text-fg">{service.title}</h3>
          {connected ? (
            <p role="status" className={cn('flex min-w-0 items-center gap-1.5 text-caption text-fg-secondary', justConnected && 'appear')}>
              <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
              <span className="truncate">
                {service.via === 'cli'
                  ? cli?.account
                    ? `Signed in to ${cli.title} as ${cli.account}`
                    : `Signed in to ${cli?.title ?? 'its CLI'}`
                  : service.account
                    ? `Connected as ${service.account}`
                    : service.via === 'mcp'
                      ? 'Signed in'
                      : 'Connected'}
              </span>
            </p>
          ) : (
            <p className="line-clamp-2 text-caption text-fg-secondary" dir="auto">
              {service.usedBy.length > 0 ? `For ${service.usedBy.join(', ')}` : (service.about ?? 'Connect it so the suite can use it.')}
              {service.free === true && <span className="text-fg-tertiary"> · Free plan works</span>}
            </p>
          )}
        </div>
        {onLater && !connected && (
          <Button variant="ghost" size="sm" className="-mt-1 -mr-2 shrink-0" onClick={onLater}>
            Later
          </Button>
        )}
      </div>

      {!connected && cli && useCli && (
        <div className="mt-3 flex min-w-0 flex-col gap-2.5">
          <CliConnect status={cli} primary={primary} autoFocus={autoFocus} />
          {(service.signIn || service.key) && (
            <button type="button" className="self-start text-caption text-fg-secondary underline underline-offset-2 hover:text-fg" onClick={() => setUseCli(false)}>
              {service.signIn ? `Sign in with ${service.title} instead` : 'Use an API key instead'}
            </button>
          )}
        </div>
      )}
      {!connected && !(cli && useCli) && (
        <div className="mt-3 flex min-w-0 flex-col gap-2.5">
          {cli && (
            <button type="button" className="self-start text-caption text-fg-secondary underline underline-offset-2 hover:text-fg" onClick={() => setUseCli(true)}>
              Use the {cli.title} instead
            </button>
          )}
          {service.signIn && !useKey && (
            <>
              {signing ? (
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <p role="status" className="min-w-0 text-caption text-fg-secondary">
                    Finish signing in in your browser. This card updates by itself.
                  </p>
                  <Button variant="ghost" size="sm" className="shrink-0" onClick={cancelSignIn}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <LoadingButton variant={primary ? 'primary' : 'secondary'} loading={false} className="self-start" autoFocus={autoFocus && mayFocus()} onClick={() => void signIn()}>
                  Sign in with {service.title}
                </LoadingButton>
              )}
              {service.key && (
                <button type="button" className="self-start text-caption text-fg-secondary underline underline-offset-2 hover:text-fg" onClick={() => setUseKey(true)}>
                  Use an API key instead
                </button>
              )}
            </>
          )}
          {service.key && useKey && (
            <KeyForm
              suiteId={suiteId}
              service={service}
              primary={primary}
              autoFocus={autoFocus}
              onSaved={(next) => {
                onSaved?.(next);
              }}
            />
          )}
          {service.signIn && useKey && (
            <button type="button" className="self-start text-caption text-fg-secondary underline underline-offset-2 hover:text-fg" onClick={() => setUseKey(false)}>
              Sign in with {service.title} instead
            </button>
          )}
          {!service.signIn && !service.key && !cli && (
            <p className="text-caption text-fg-secondary">It’s connected in Environment → MCP servers.</p>
          )}
          {error && <Notice tone="failed">{error}</Notice>}
        </div>
      )}
    </section>
  );
}

/** The key page, the steps and the secure fields; non-secret fields (a site address) first, since the page may need them. */
function KeyForm({ suiteId, service, primary, autoFocus, onSaved }: { suiteId: string; service: SuiteService; primary: boolean; autoFocus: boolean; onSaved: (service: SuiteService) => void }) {
  const key = service.key!;
  const formId = useId();
  const mayFocus = useMayFocus();
  const fields = [...key.fields].sort((a, b) => Number(a.secret) - Number(b.secret));
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<KeyCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const refs = useRef(new Map<string, HTMLInputElement>());

  // The page's link, built as the site address is typed when it depends on one.
  const typed = Object.fromEntries(fields.filter((field) => !field.secret && values[field.env]?.trim()).map((field) => [field.env, values[field.env]!.trim()]));
  const link = key.link ?? (key.template && key.linkNeeds.every((name) => typed[name]) ? fillTemplate(key.template, typed) : null);
  const missing = fields.filter((field) => !field.stored && !values[field.env]?.trim());
  const ready = Object.values(values).some((value) => value.trim()) && missing.length === 0;

  const focusFirstEmpty = () => {
    if (!mayFocus()) return;
    const first = fields.find((field) => !field.stored && !values[field.env]?.trim());
    if (first) refs.current.get(first.env)?.focus();
  };
  // Back from the key page: the field the key goes in has the focus.
  useOnWindowFocus(() => {
    if (!opened) return;
    setOpened(false);
    focusFirstEmpty();
  }, opened);

  const open = () => {
    if (!link) return;
    window.open(link, '_blank');
    setOpened(true);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    setCheck(null);
    try {
      const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()).map(([name, value]) => [name, value.trim()]));
      const result = await call('services.saveKeys', { suiteId, service: service.id, values: filled });
      setCheck(result.check);
      if (result.check.ok === false) {
        // A refused key isn't kept: the secret goes, so the next paste starts clean.
        setValues((current) => Object.fromEntries(Object.entries(current).filter(([name]) => !fields.find((field) => field.env === name)?.secret)));
        focusFirstEmpty();
      } else {
        setValues({});
        onSaved(result.service);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form id={formId} onSubmit={(event) => void save(event)} className="flex min-w-0 flex-col gap-2.5">
      {(link || key.linkNeeds.length === 0) && (
        <Button variant="secondary" size="sm" className="self-start" disabled={!link} onClick={open}>
          Open {service.title} API keys
          <ExternalLink className="text-fg-tertiary" strokeWidth={1.75} aria-hidden />
        </Button>
      )}
      {key.steps.length > 0 && (
        <ol className="ml-4 flex list-decimal flex-col gap-0.5 text-caption text-fg-secondary marker:text-fg-tertiary" dir="auto">
          {key.steps.map((step, index) => (
            <li key={index} className="pl-1 [overflow-wrap:anywhere]">
              {step}
            </li>
          ))}
        </ol>
      )}
      {fields.map((field, index) => (
        <label key={field.env} className="flex min-w-0 flex-col gap-1">
          <span className="text-caption font-medium text-fg">
            {field.title}
            {field.stored && <span className="font-normal text-fg-tertiary"> · saved, paste to replace</span>}
          </span>
          <Input
            ref={(node) => {
              if (node) refs.current.set(field.env, node);
              else refs.current.delete(field.env);
            }}
            type={field.secret ? 'password' : 'text'}
            autoComplete="off"
            autoFocus={autoFocus && index === 0 && !service.signIn && mayFocus()}
            placeholder={field.placeholder ?? (field.secret ? 'Paste it here' : '')}
            value={values[field.env] ?? ''}
            invalid={check?.ok === false && field.secret}
            onChange={(event) => setValues((current) => ({ ...current, [field.env]: event.target.value }))}
          />
        </label>
      ))}
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <LoadingButton type="submit" variant={primary && ready ? 'primary' : 'secondary'} size="sm" loading={busy} disabled={!ready && !busy}>
          {key.checks ? 'Connect and check' : 'Connect'}
        </LoadingButton>
        <p className="min-w-0 text-caption text-fg-tertiary">Goes straight to your keychain. The chat and agents never see it.</p>
      </div>
      {check?.ok === false && check.error && <Notice tone="failed">{check.error}</Notice>}
      <KeychainNotice error={error} />
    </form>
  );
}

/** A service's mark: its initial on a quiet tile (logos come from the catalog's domain, which the window doesn't load). */
export function ServiceMark({ title, className }: { title: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('flex size-8 shrink-0 items-center justify-center rounded-sm border border-border bg-bg-subtle text-[15px] font-semibold text-fg-secondary', className)}
    >
      {title.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}
