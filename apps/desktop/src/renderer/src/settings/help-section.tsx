import { BookOpen, Bug, Keyboard, ListChecks } from 'lucide-react';
import { useId } from 'react';
import { Button, Kbd } from '@halfdesk/ui';
import { openShortcuts } from '@/components/shortcuts-dialog';
import { shortcutKey } from '@/components/sidebar';
import { openAppPage } from '@/lib/navigate';

/** The same addresses as macOS's Help menu (`main/menu.ts`); a link opens in the default browser. */
const DOCS_URL = 'https://halfdesk.io/docs';
const REPORT_BUG_URL = 'https://github.com/ArtKeyAi/halfdesk/issues/new';

/**
 * Settings → Help: the Welcome page (its checklist and the app's words), the keyboard shortcuts, the docs and a bug
 * report, always reachable here. On Windows and Linux, which have no menu bar, this is Halfdesk's Help menu.
 */
export function HelpSection() {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-help`}>
      <h2 id={`${id}-help`} className="text-title-sm text-fg">
        Help
      </h2>
      <p className="mt-0.5 text-body text-fg-secondary">What Halfdesk does, the keys it answers to, and where to get help.</p>

      <div className="mt-5 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <p className="text-body font-medium text-fg">Getting started</p>
          <p id={`${id}-welcome`} className="mt-0.5 text-caption text-fg-secondary">
            The steps to a first run, what’s done, and the words the app uses.
          </p>
        </div>
        <Button className="shrink-0" aria-describedby={`${id}-welcome`} onClick={() => openAppPage('welcome')}>
          <ListChecks strokeWidth={1.75} aria-hidden />
          Show the welcome
        </Button>
      </div>

      <div className="mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <p className="text-body font-medium text-fg">Keyboard shortcuts</p>
          <p id={`${id}-keys`} className="mt-0.5 text-caption text-fg-secondary">
            Every shortcut, by where it works. Press <Kbd>?</Kbd> or <Kbd>{shortcutKey}/</Kbd> anywhere.
          </p>
        </div>
        <Button className="shrink-0" aria-describedby={`${id}-keys`} onClick={(event) => openShortcuts(event.detail === 0)}>
          <Keyboard strokeWidth={1.75} aria-hidden />
          Show shortcuts
        </Button>
      </div>

      <div className="mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <p className="text-body font-medium text-fg">Docs</p>
          <p id={`${id}-docs`} className="mt-0.5 text-caption text-fg-secondary">
            How suites, agents, keys and schedules work, step by step, on halfdesk.io.
          </p>
        </div>
        <Button className="shrink-0" aria-describedby={`${id}-docs`} onClick={() => window.open(DOCS_URL, '_blank')}>
          <BookOpen strokeWidth={1.75} aria-hidden />
          Open the docs
        </Button>
      </div>

      <div className="mt-4 flex items-start justify-between gap-6 border-t border-border pt-4">
        <div className="min-w-0">
          <p className="text-body font-medium text-fg">Report a bug</p>
          <p id={`${id}-bug`} className="mt-0.5 text-caption text-fg-secondary">
            Opens a new issue on GitHub. Copy diagnostics in About first, and paste them in.
          </p>
        </div>
        <Button className="shrink-0" aria-describedby={`${id}-bug`} onClick={() => window.open(REPORT_BUG_URL, '_blank')}>
          <Bug strokeWidth={1.75} aria-hidden />
          Report a bug
        </Button>
      </div>
    </section>
  );
}
