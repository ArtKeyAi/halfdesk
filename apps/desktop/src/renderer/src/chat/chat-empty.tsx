import { useAui } from '@assistant-ui/react';
import type { ChatId, SuiteDetail, SuiteSummary } from '@halfdesk/types';
import { MessageSquare } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { cn, Kbd } from '@halfdesk/ui';
import { call } from '@/lib/data';
import { ChatActionsContext } from './chat-context';

/** Always three, so the list holds its height while the state that picks them loads. */
const COUNT = 3;

const ready = 'Which of my agents are ready to run suites?';
const convertOne = 'Turn a skill from GitHub into a suite';

/** The app chat's prompts: getting started with no suites, then running and following the ones there are. */
function appPrompts(suites: SuiteSummary[]): string[] {
  const runnable = suites.filter((suite) => suite.problems.length === 0);
  if (runnable.length === 0) return [convertOne, ready, 'Add my OpenAI key'];
  // The suite run most recently, else the first one.
  const recent = [...runnable].sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0))[0]!;
  if (recent.lastRunAt === null) return [`Run ${recent.name} now`, ready, convertOne];
  return ['What’s waiting for my approval?', `Run ${recent.name} now`, `Schedule ${recent.name} every weekday at 09:00`];
}

/**
 * A change to a suite's dashboard, asked as a question: the app can't see what the dashboard already has, so a named
 * filter or chart could be one it shows already (QA).
 */
const dashboardPrompt = 'What could the dashboard show that it doesn’t yet?';

/**
 * A suite chat's prompts, by where the suite is: no runs yet (run it, understand it), runs to look back on, and a
 * dashboard to change (Created) or to make (not yet).
 */
function suitePrompts(suite: SuiteDetail): string[] {
  const ran = suite.lastRunAt !== null;
  if (suite.declares.hasDashboard) {
    return ran ? ['What did the last run change?', dashboardPrompt, 'Run it now'] : ['Run it now', 'Explain what each page of the dashboard shows', dashboardPrompt];
  }
  return ran ? ['Run it now', 'What did the last run change?', 'Create a dashboard for this suite'] : ['Run it now', 'Explain what this suite does, step by step', 'Create a dashboard for this suite'];
}

/** The prompts when the suites can't be read in time. */
const APP_FALLBACK = [ready, convertOne, 'Add my OpenAI key'];
const SUITE_FALLBACK = ['Run it now', 'Explain what this suite does, step by step', 'What did the last run change?'];
/** How long the chips wait for the suites before the general ones show, so they never stay hidden (QA). */
const PROMPTS_WAIT_MS = 1000;

/** What the chat suggests, from the suites as they are now. Null while it reads them, for a second at most. */
function usePrompts(chatId: ChatId | null): string[] | null {
  const [prompts, setPrompts] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    setPrompts(null);
    const app = chatId === null || chatId === 'app';
    const fallback = app ? APP_FALLBACK : SUITE_FALLBACK;
    const done = (next: string[]) => live && setPrompts(next.slice(0, COUNT));
    // The general ones first if the read is slow; the read's own then replace them only if they came first.
    const timer = window.setTimeout(() => live && setPrompts((current) => current ?? fallback), PROMPTS_WAIT_MS);
    const read = app ? call('suites.list', {}).then(appPrompts) : call('suites.get', { suiteId: chatId }).then(suitePrompts);
    read.then(
      (next) => {
        window.clearTimeout(timer);
        live && setPrompts((current) => current ?? next.slice(0, COUNT));
      },
      () => done(fallback),
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [chatId]);
  return prompts;
}

/**
 * A chat with nothing in it yet: what it can do, and a few prompts that fit the suites as they are (none yet, no runs
 * yet, a dashboard to change). They fill the message box without sending, so the user can edit them first.
 */
export function ChatEmpty({ suite, disabled }: { suite: boolean; disabled: boolean }) {
  const aui = useAui();
  const chatId = useContext(ChatActionsContext)?.chatId ?? null;
  const prompts = usePrompts(chatId);

  const fill = (text: string) => {
    aui.composer.setText(text);
    const input = document.querySelector<HTMLTextAreaElement>('[data-chat-composer] textarea');
    input?.focus();
    input?.setSelectionRange(text.length, text.length);
  };

  return (
    <div className="my-auto flex flex-col items-center py-10 text-center">
      <MessageSquare className="size-5 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      <h2 className="mt-4 text-title-sm text-balance text-fg">{suite ? 'Chat with this suite' : 'Ask for anything the app can do'}</h2>
      <p className="mt-1 max-w-[400px] text-body text-balance text-fg-secondary">
        {suite
          ? 'Run it, change its workflows, or ask about its outputs. Its runs show in History, and in the Agents panel while they work or wait for you.'
          : 'Your agent can import, run and change suites, set up agents, and manage keys and MCP servers. It asks before anything that deletes.'}
      </p>
      <ul aria-label="Example prompts" aria-busy={prompts === null || undefined} className="mt-6 flex w-full max-w-[400px] flex-col gap-1.5">
        {(prompts ?? Array.from({ length: COUNT }, () => null)).map((prompt, index) => (
          <li key={prompt ?? index} className={cn(prompt === null ? 'invisible' : 'appear')}>
            <button
              type="button"
              disabled={disabled || prompt === null}
              onClick={() => prompt && fill(prompt)}
              title={prompt ?? undefined}
              className="pressable flex h-9 w-full min-w-0 items-center rounded-sm border border-border px-3 text-left text-body text-fg-secondary transition-colors duration-120 ease-out enabled:hover:bg-bg-muted enabled:hover:text-fg disabled:text-fg-disabled"
            >
              <span className="truncate">{prompt}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-3 flex items-center gap-1.5 text-caption text-fg-tertiary">
        Pick one to edit it, or type your own. <Kbd>Enter</Kbd> sends.
      </p>
    </div>
  );
}
