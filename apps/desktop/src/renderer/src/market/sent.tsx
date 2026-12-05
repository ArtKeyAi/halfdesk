import type { SuiteId, SuiteSummary } from '@halfdesk/types';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, useInstant } from '@halfdesk/ui';
import { call } from '@/lib/data';
import { useSubmissions } from './store';
import { SubmissionStatus } from './submission-status';
import { SubmitDialog } from './submit-dialog';

/**
 * The Marketplace's way to send one of your suites for review: a menu of your suites, then the same dialog as a suite's
 * More menu.
 */
export function SendForReview() {
  const menu = useInstant();
  const [suites, setSuites] = useState<SuiteSummary[] | null>(null);
  const [picked, setPicked] = useState<{ suiteId: SuiteId; open: boolean; instant: boolean } | null>(null);
  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && void call('suites.list', {}).then(setSuites, () => setSuites([]))}>
        <DropdownMenuTrigger asChild>
          <Button {...menu.trigger}>
            <Send strokeWidth={1.75} aria-hidden />
            Send for review
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent instant={menu.instant} align="end" className="max-h-80 max-w-80 overflow-y-auto" {...menu.content}>
          {suites === null ? (
            <DropdownMenuItem disabled>Reading your suites…</DropdownMenuItem>
          ) : suites.length === 0 ? (
            <DropdownMenuItem disabled>You have no suites to send yet.</DropdownMenuItem>
          ) : (
            suites.map((suite) => (
              <DropdownMenuItem key={suite.id} onSelect={() => setPicked({ suiteId: suite.id, open: true, instant: menu.instant })}>
                <span dir="auto" className="min-w-0 truncate">
                  {suite.name}
                </span>
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {picked && <SubmitDialog suiteId={picked.suiteId} open={picked.open} instant={picked.instant} onOpenChange={(open) => setPicked((current) => current && { ...current, open })} />}
    </>
  );
}

/** "Sent for review": the suites sent from this computer, newest first, each with its status. Nothing when none were. */
export function SentForReview() {
  const sent = useSubmissions();
  if (sent.length === 0) return null;
  return (
    <section aria-labelledby="market-sent" className="mt-12">
      <h2 id="market-sent" className="text-title-sm text-fg">
        Sent for review
      </h2>
      <p className="text-caption text-fg-tertiary">From this computer. The Halfdesk team checks every suite before it’s listed.</p>
      <ul className="mt-3 border-t border-border">
        {sent.map((submission) => (
          <li key={submission.suiteId} className="flex flex-col gap-1 border-b border-border py-3 sm:flex-row sm:items-start sm:gap-6">
            <span dir="auto" className="min-w-0 text-left text-body font-medium text-fg [overflow-wrap:anywhere] sm:w-56 sm:shrink-0 sm:truncate">
              {submission.name}
            </span>
            <SubmissionStatus submission={submission} className="flex-1" />
          </li>
        ))}
      </ul>
    </section>
  );
}
