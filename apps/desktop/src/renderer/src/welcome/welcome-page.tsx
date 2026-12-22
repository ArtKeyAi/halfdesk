import type { MarketSuiteDetail } from '@halfdesk/types';
import { ArrowRight, Check, Download, Import, Keyboard, ServerOff, SquareTerminal, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, cn, formatAgo, Kbd, LoadingButton, Notice } from '@halfdesk/ui';
import { shortcutKey } from '@/components/sidebar';
import { openShortcuts } from '@/components/shortcuts-dialog';
import { Term } from '@/components/term';
import { trayName } from '@/lib/api';
import { call, errorMessage, useServiceRunning } from '@/lib/data';
import { DataScope } from '@/lib/data-scope';
import { glossary } from '@/lib/glossary';
import { openAppPage, openSuite } from '@/lib/navigate';
import { requestImport } from '@/lib/rail';
import { useHotkey } from '@/lib/use-hotkey';
import { requestMarketSuite } from '@/market/store';
import { StatusMark } from '@/suites/status-mark';
import { isSetUp, type Setup } from './use-setup';
import { forgetWaiting, useWaitingSuite } from './waiting';

interface Step {
  title: string;
  done: boolean;
  text: ReactNode;
  /** What moves the step forward, with its key. Kept while the step is done, so it can fade out in place. */
  action: { label: string; icon: LucideIcon; key: string; run: (instant: boolean) => void } | null;
}

/**
 * The Welcome page (first run, and later while setup isn't finished): what Halfdesk does, three steps to a first run
 * with their live state, and the words the app uses. The first step not done carries the screen's one primary button.
 */
export function WelcomePage({ setup, onNavigate }: { setup: Setup | null; onNavigate: (page: 'agents' | 'suites') => void }) {
  return (
    <DataScope>
      <Welcome setup={setup} onNavigate={onNavigate} />
    </DataScope>
  );
}

function Welcome({ setup, onNavigate }: { setup: Setup | null; onNavigate: (page: 'agents' | 'suites') => void }) {
  const id = useId();
  const service = useServiceRunning();
  const waiting = useWaitingSuite(setup?.suites.length);
  const [installError, setInstallError] = useState<string | null>(null);
  const installing = useRef(false);
  const install = (suite: MarketSuiteDetail) => {
    if (installing.current) return;
    installing.current = true;
    setInstallError(null);
    call('market.install', { slug: suite.slug }).then(
      () => {
        forgetWaiting();
        // Its tile there shows it downloading, checking and setting up.
        openAppPage('suites');
      },
      (cause: unknown) => {
        installing.current = false;
        setInstallError(errorMessage(cause));
      },
    );
  };
  const steps = describeSteps(setup, onNavigate);
  if (waiting) steps[1] = waitingStep(waiting, install, installError);
  const known = setup !== null;
  const next = known ? steps.findIndex((step) => !step.done) : -1;
  const complete = setup !== null && isSetUp(setup);
  const login = useStartAtLogin();

  const active = (index: number) => known && !steps[index]!.done && steps[index]!.action !== null;
  useHotkey('a', () => steps[0]!.action?.run(true), { enabled: active(0) });
  useHotkey('i', () => steps[1]!.action?.run(true), { enabled: active(1) });
  useHotkey('r', () => steps[2]!.action?.run(true), { enabled: active(2) });

  return (
    <div className="px-6 pt-10 pb-16">
      <div className="max-w-[640px]">
        <h1 className="text-display text-balance text-fg">Welcome to Halfdesk</h1>
        <p className="mt-3 text-body text-pretty text-fg-secondary">
          Halfdesk brings agent workflows in as{' '}
          <Term word="suite">AI Suites</Term>, from a GitHub repo, a folder, a Claude Code, Codex or Cowork plugin, or a .dsuite file. It
          runs them on the agents already on this computer, with your own sign-in.
        </p>
        {login.on && (
          <p className="mt-3 text-body text-pretty text-fg-secondary">
            {login.tray
              ? `Halfdesk starts with your computer and waits in the ${trayName}, with no window, so your schedules run on time.`
              : 'Halfdesk starts with your computer, so your schedules run on time.'}{' '}
            You can turn this off in Settings.
          </p>
        )}

        <section aria-labelledby={`${id}-steps`} className="mt-10">
          <h2 id={`${id}-steps`} className="text-title-sm text-fg">
            Three steps to a first run
          </h2>
          {!service.running && (
            <Notice
              icon={ServerOff}
              className="mt-3"
              action={
                <LoadingButton size="sm" onClick={service.restart} loading={service.restarting}>
                  Restart service
                </LoadingButton>
              }
            >
              The background service isn’t running, so your setup can’t be checked.
            </Notice>
          )}
          <ol className="mt-3 border-t border-border">
            {steps.map((step, index) => {
              const shown = active(index);
              const Icon = step.action?.icon;
              return (
                <li key={step.title} className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-start gap-x-3 border-b border-border py-4">
                  <StatusMark mark={{ tone: 'idle', done: step.done, label: '' }} className="mt-[3px]" />
                  <div className="min-w-0">
                    <h3 className="text-body font-medium text-fg">
                      {step.done && <span className="sr-only">Done: </span>}
                      {step.title}
                    </h3>
                    <p className="mt-0.5 text-body text-fg-secondary [overflow-wrap:anywhere]">{step.text}</p>
                  </div>
                  {/* A done step's button fades out in place, so its text never reflows. */}
                  <div
                    inert={!shown}
                    className={cn('transition-opacity duration-180 ease-out motion-reduce:duration-120', !shown && 'pointer-events-none opacity-0')}
                  >
                    {step.action && Icon && (
                      <Button
                        variant={index === next ? 'primary' : 'secondary'}
                        className="max-w-56"
                        onClick={(event) => step.action?.run(event.detail === 0)}
                      >
                        <Icon strokeWidth={1.75} aria-hidden />
                        <span className="truncate">{step.action.label}</span>
                        <Kbd variant="inherit" className="ml-1">
                          {step.action.key}
                        </Kbd>
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {complete && (
            <p className="appear mt-3 grid grid-cols-[14px_minmax(0,1fr)] items-center gap-x-3 text-body text-fg-secondary">
              <Check className="size-3.5 text-status-running" strokeWidth={2} aria-hidden />
              You’re set up. Settings → Help opens this page again.
            </p>
          )}
          <div className="mt-4 flex items-center justify-between gap-4">
            {complete ? (
              <Button variant="primary" onClick={() => onNavigate('suites')}>
                Go to AI Suites
                <Kbd variant="inherit" className="ml-1">
                  {shortcutKey}1
                </Kbd>
              </Button>
            ) : (
              <Button variant="ghost" className="-ml-2" onClick={() => onNavigate('suites')}>
                Skip for now
                <ArrowRight strokeWidth={1.75} aria-hidden />
              </Button>
            )}
            <Button variant="ghost" className="-mr-2" onClick={(event) => openShortcuts(event.detail === 0)}>
              <Keyboard strokeWidth={1.75} aria-hidden />
              Keyboard shortcuts
              <Kbd className="ml-1">?</Kbd>
            </Button>
          </div>
        </section>

        <section aria-labelledby={`${id}-words`} className="mt-12">
          <h2 id={`${id}-words`} className="text-title-sm text-fg">
            Words you’ll see
          </h2>
          <dl className="mt-3 border-t border-border">
            {Object.entries(glossary).map(([word, entry]) => (
              <div key={word} className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-x-6 border-b border-border py-2.5">
                <dt className="text-body font-medium text-fg">{entry.term}</dt>
                <dd className="text-body text-fg-secondary">{entry.definition}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}

/**
 * Start at login, from main's settings (2026-12-04: on unless the user turned it off). Until they answer it reads as
 * the default, so the line doesn't push the page down as it loads; it goes only when the user turned it off.
 */
function useStartAtLogin(): { on: boolean; tray: boolean } {
  const [login, setLogin] = useState({ on: true, tray: true });
  useEffect(() => {
    call('app.settings', {}).then(
      (settings) => setLogin({ on: settings.startAtLogin, tray: settings.tray }),
      () => {},
    );
  }, []);
  return login;
}

/** The second step while a suite waits: the one the person came for, in place of the general Import. */
function waitingStep(suite: MarketSuiteDetail, install: (suite: MarketSuiteDetail) => void, error: string | null): Step {
  const link = 'rounded-xs text-fg underline underline-offset-2 hover:text-fg-secondary';
  return {
    title: `${suite.name} is waiting`,
    done: false,
    text: (
      <>
        {suite.tagline}
        <span className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          <button
            type="button"
            className={link}
            onClick={() => {
              requestMarketSuite(suite.slug);
              openAppPage('market');
            }}
          >
            See its page
          </button>
          <button type="button" className={link} onClick={forgetWaiting}>
            Not now
          </button>
        </span>
        {error && (
          <span role="alert" className="mt-1.5 block text-fg">
            {error}
          </span>
        )}
      </>
    ),
    action: { label: 'Install', icon: Download, key: 'I', run: () => install(suite) },
  };
}

/** The three steps, from what the app knows; before it knows (null), each reads as not done, without its button. */
function describeSteps(setup: Setup | null, onNavigate: (page: 'agents' | 'suites') => void): Step[] {
  const suites = setup?.suites ?? [];
  const only = suites.length === 1 ? suites[0]! : null;
  return [
    {
      title: 'Choose an agent',
      done: Boolean(setup?.agent),
      text: setup?.agent
        ? setup.agentId === 'opencode'
          ? 'Your suites run on your model providers by default.'
          : `${setup.agent} is your default agent.`
        : 'Pick what your suites run on: your Claude, OpenAI or Google AI subscription, or models from a provider such as OpenRouter or Ollama.',
      action: { label: 'Open Agents', icon: SquareTerminal, key: 'A', run: () => onNavigate('agents') },
    },
    {
      title: 'Import an AI Suite',
      done: suites.length > 0,
      text: only
        ? `${only.name} is in your AI Suites.`
        : suites.length > 1
          ? `You have ${suites.length} AI Suites.`
          : 'Add one that’s ready, or turn a skill, plugin or project into one. You review it before it’s added.',
      action: {
        label: 'Import',
        icon: Import,
        key: 'I',
        // The Suites page opens the import dialog as it mounts.
        run: (instant) => {
          requestImport(instant);
          onNavigate('suites');
        },
      },
    },
    {
      title: 'Run it',
      done: Boolean(setup?.ran),
      text: setup?.ran ? (
        `${setup.ran.name} ran ${formatAgo(setup.ran.lastRunAt ?? 0)}.`
      ) : (
        <>
          Open a suite and press Run. At each <Term word="gate">gate</Term>, it waits for your approval.
        </>
      ),
      action:
        suites.length === 0
          ? null
          : {
              label: only ? `Open ${only.name}` : 'Open AI Suites',
              icon: ArrowRight,
              key: 'R',
              run: () => (only ? openSuite(only.id) : onNavigate('suites')),
            },
    },
  ];
}
