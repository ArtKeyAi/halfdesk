import { ASK_QUESTION, type AskLevel } from '@halfdesk/types';
import { TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, Notice, Skeleton } from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { AllowedList, askOptions, FullAutoBadge, useAsk } from './ask';
import { OptionList } from './option-list';

/**
 * Settings → "How much should it check with you?" (M9, in M11's words): the app-wide level, which a suite can override in its own settings,
 * and the app chat's "Allowed without asking", what Always allow remembered there. Your own click here never asks;
 * the chat's agent asking less shows a card. Kept current by `ask.changed` (the chat's `/ask` changes it too).
 */
export function AskSection() {
  const id = useId();
  const { ask, setAsk, error: loadError, retry } = useAsk();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (level: AskLevel) => {
    if (!ask) return;
    setSaving(true);
    setError(null);
    // The choice moves at once; a refusal puts it back.
    const before = ask;
    setAsk({ ...ask, level });
    try {
      setAsk(await call('ask.set', { level }));
    } catch (cause) {
      setAsk(before);
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const forget = async (ruleId: string) => {
    setAsk(await call('ask.forget', { suiteId: null, ruleId }));
  };

  return (
    <section aria-labelledby={`${id}-ask`}>
      <div className="flex min-w-0 items-center gap-2">
        <h2 id={`${id}-ask`} className="text-title-sm text-fg">
          {ASK_QUESTION}
        </h2>
        {ask?.level === 'nothing' && <FullAutoBadge className="appear" />}
      </div>
      <p className="mt-0.5 text-body text-fg-secondary">Before it acts for you, in the chat and in runs. Each suite can have its own answer in its settings.</p>

      <div className="mt-4">
        {ask ? (
          <OptionList label={ASK_QUESTION} value={ask.level} options={askOptions} disabled={saving} onChange={(level) => void choose(level)} />
        ) : loadError ? null : (
          <div aria-hidden className="flex flex-col gap-1.5">
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} className="h-[54px] w-full rounded-sm" />
            ))}
          </div>
        )}
      </div>
      {ask?.level === 'nothing' && (
        <Notice icon={TriangleAlert} className="appear mt-3">
          It never checks with you: every card and gate approves itself, paying, publishing, sending and deleting included, and runs go in Auto. A dashboard or another
          agent still can’t approve anything, and keys still go in only through the secure key card.
        </Notice>
      )}
      {loadError && (
        <Notice tone="failed" className="mt-3" action={<Button size="sm" onClick={retry}>Try again</Button>}>
          Couldn’t read how much Halfdesk checks with you: {loadError}
        </Notice>
      )}
      {error && (
        <Notice tone="failed" className="mt-3">
          Couldn’t change it: {error}
        </Notice>
      )}

      <div className="mt-6 border-t border-border pt-4">
        <h3 className="text-body font-medium text-fg">Allowed without asking in the app chat</h3>
        <p className="mt-0.5 mb-3 text-caption text-fg-secondary">What you chose Always allow for. Remove one and Halfdesk asks again. Each suite keeps its own list in its settings.</p>
        {ask ? (
          <AllowedList
            label="Allowed without asking in the app chat"
            rules={ask.allowed}
            empty="Nothing yet. When a card in the app chat offers Always allow and you choose it, it shows here, and you can take it back."
            onForget={forget}
          />
        ) : (
          !loadError && <Skeleton className="h-4 w-64" />
        )}
      </div>
    </section>
  );
}
