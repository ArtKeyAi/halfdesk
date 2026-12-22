import type { ImportInfo, ImportIntent, ImportSource } from '@halfdesk/types';
import { File, FolderOpen, Server } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@halfdesk/ui';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@halfdesk/ui';
import { Input } from '@halfdesk/ui';
import { LoadingButton } from '@halfdesk/ui';
import { platform } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';
import { parseSource } from './describe';
import type { DialogState } from './import-flow';
import { ImportProgress } from './import-progress';
import { McpSource } from './mcp-source';
import { useReaderLine } from './use-reader';

/** What the file picker offers from either button, so a file picked from the wrong one still gets its answer. */
const FILE_TYPES = ['md', 'yaml', 'yml', 'json', 'zip', 'plugin', 'dsuite'];

/** An example path in this system's own form. `~` is the home folder on every system. */
const EXAMPLE_PATH = platform === 'win32' ? 'C:\\path\\to\\folder' : '~/path/to/folder';

/** Each button's picker in its own words, so neither lists what it doesn't do. */
const PICKERS: Record<ImportIntent, { title: string; about: string; example: string; uses: string; list: string[]; submit: string }> = {
  import: {
    title: 'Import a suite',
    about: 'Adds a suite that’s ready, just as it is. It’s instant, and no agent reads it.',
    example: 'github.com/owner/suite',
    uses: 'What you can import',
    list: ['A .dsuite file exported from Halfdesk', 'A suite’s folder, or a project made with halfdesk new', 'A public GitHub repo of either one'],
    submit: 'Import',
  },
  convert: {
    title: 'Skill to a suite',
    about: 'An agent reads your skill, plugin or project, and writes a suite from it.',
    example: 'github.com/owner/skill',
    uses: 'What you can use',
    list: [
      'A skill, or a Claude Code, Codex or Cowork plugin',
      'A plugin marketplace: you choose the plugin',
      'An agent project, with its AGENTS.md or CLAUDE.md',
      'A Goose recipe or an Archon workflow',
      'An MCP server',
    ],
    submit: 'Turn into a suite',
  },
};

/**
 * Import (I on the Suites page) and Skill to a suite (S): the source picker, then the import's progress in the same
 * dialog. Closing it while an import works leaves the import going; it stays listed on the Suites page. Cancel throws
 * it away.
 */
export function ImportDialog({
  state,
  onOpenChange,
  onReady,
}: {
  state: DialogState;
  onOpenChange: (open: boolean, instant?: boolean) => void;
  onReady: (info: ImportInfo) => void;
}) {
  return (
    <Dialog open={state.open} onOpenChange={(open) => onOpenChange(open)}>
      {/*
        The progress and MCP views fill a fixed height; the source picker fits its content. The top stays where the
        tall views would be centred, so a view change only moves the bottom edge.
      */}
      <DialogContent
        instant={state.instant}
        aria-describedby={undefined}
        className="mt-[max(32px,calc(50vh-280px))] mb-auto h-[min(560px,calc(100vh-64px))] max-w-[560px] [&:has([data-fit])]:h-fit"
        onEscapeKeyDown={() => onOpenChange(true, true)}
      >
        <ImportBody intent={state.intent} initial={state.following} instant={state.instant} onClose={() => onOpenChange(false)} onReady={onReady} />
      </DialogContent>
    </Dialog>
  );
}

function ImportBody({
  intent: asked,
  initial,
  instant,
  onClose,
  onReady,
}: {
  intent: ImportIntent;
  initial: ImportInfo | null;
  instant: boolean;
  onClose: () => void;
  onReady: (info: ImportInfo) => void;
}) {
  const [current, setCurrent] = useState<{ info: ImportInfo; instant: boolean } | null>(initial ? { info: initial, instant } : null);
  const [view, setView] = useState<'source' | 'mcp'>('source');
  // Every other way in (the sidebar, Welcome) opens Import, which links to the other picker.
  const [intent, setIntent] = useState(asked);
  const started = (info: ImportInfo, fromKeyboard: boolean) => setCurrent({ info, instant: fromKeyboard });

  if (current) {
    return (
      <ImportProgress
        key={current.info.id}
        initial={current.info}
        instant={current.instant}
        onRestart={(info) => setCurrent({ info, instant: false })}
        onClose={onClose}
        onReady={onReady}
      />
    );
  }
  if (view === 'mcp') return <McpSource onBack={() => setView('source')} onStarted={started} onClose={onClose} />;
  return <SourcePicker key={intent} intent={intent} onStarted={started} onConvert={() => setIntent('convert')} onMcp={() => setView('mcp')} onClose={onClose} />;
}

function SourcePicker({
  intent,
  onStarted,
  onConvert,
  onMcp,
  onClose,
}: {
  intent: ImportIntent;
  onStarted: (info: ImportInfo, fromKeyboard: boolean) => void;
  /** Switches Import's picker to Skill to a suite's. */
  onConvert: () => void;
  onMcp: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<'text' | 'folder' | 'file' | null>(null);
  const reader = useReaderLine();
  const converts = intent === 'convert';
  const words = PICKERS[intent];

  const start = async (source: ImportSource, via: 'text' | 'folder' | 'file', fromKeyboard: boolean) => {
    setStarting(via);
    setError(null);
    try {
      onStarted(await call('imports.start', { source, intent }), fromKeyboard);
    } catch (cause) {
      setError(errorMessage(cause));
      setStarting(null);
    }
  };

  const submit = (event: FormEvent, fromKeyboard: boolean) => {
    event.preventDefault();
    if (starting) return;
    const parsed = parseSource(text);
    if ('error' in parsed) {
      setError(parsed.error);
      return;
    }
    void start(parsed.source, 'text', fromKeyboard);
  };

  const pick = async (type: 'folder' | 'file') => {
    if (starting) return;
    setError(null);
    try {
      const { path } =
        type === 'folder'
          ? await call('files.pickFolder', { title: converts ? 'Choose the folder to turn into a suite' : 'Import a folder' })
          : await call('files.pickFile', { title: converts ? 'Choose the file to turn into a suite' : 'Import a file', extensions: FILE_TYPES });
      if (!path) return;
      setText(path);
      await start({ type, path }, type, false);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  return (
    <form data-fit className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => submit(event, true)} noValidate>
      <div className="px-6 pt-6">
        <DialogTitle>{words.title}</DialogTitle>
        <DialogDescription className="mt-1">{words.about}</DialogDescription>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-5 pb-6">
        <label htmlFor="import-source" className="mb-1.5 text-label text-fg">
          GitHub link or path
        </label>
        <Input
          id="import-source"
          autoFocus
          value={text}
          maxLength={2000}
          invalid={Boolean(error)}
          aria-describedby={error ? 'import-source-error' : undefined}
          placeholder={`${words.example}, or ${EXAMPLE_PATH}`}
          disabled={starting !== null && starting !== 'text'}
          onChange={(event) => {
            setText(event.target.value);
            if (error) setError(null);
          }}
        />
        {/* Room for one line of error is kept, so the buttons below never move when it appears. */}
        <p id="import-source-error" role={error ? 'alert' : undefined} className="mt-1.5 min-h-4 text-caption text-fg [overflow-wrap:anywhere]">
          {error && (
            <>
              <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-status-failed align-middle" />
              {error}
            </>
          )}
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <LoadingButton size="sm" loading={starting === 'folder'} disabled={starting !== null && starting !== 'folder'} onClick={() => void pick('folder')}>
            <FolderOpen strokeWidth={1.75} aria-hidden />
            Choose folder…
          </LoadingButton>
          <LoadingButton size="sm" loading={starting === 'file'} disabled={starting !== null && starting !== 'file'} onClick={() => void pick('file')}>
            <File strokeWidth={1.75} aria-hidden />
            Choose file…
          </LoadingButton>
          {converts && (
            <Button size="sm" variant="ghost" disabled={starting !== null} onClick={onMcp}>
              <Server strokeWidth={1.75} aria-hidden />
              MCP server…
            </Button>
          )}
        </div>

        <section aria-labelledby="import-kinds" className="pt-8">
          <h3 id="import-kinds" className="text-label text-fg">
            {words.uses}
          </h3>
          <ul className="mt-1 flex flex-col gap-0.5 text-caption text-fg-secondary">
            {words.list.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="mt-4 text-caption text-fg-secondary">It’s read from a safe copy. Nothing in it runs until you’ve reviewed it and added it.</p>
        </section>
      </div>

      <div className="flex items-center justify-between gap-6 border-t border-border px-6 py-4">
        {converts ? (
          <p className="min-w-0 text-caption text-pretty text-fg-secondary">{reader}</p>
        ) : (
          <Button variant="ghost" size="sm" className="-ml-2.5" disabled={starting !== null} onClick={onConvert}>
            Have a skill or project instead?
          </Button>
        )}
        <div className="flex shrink-0 gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <LoadingButton
            type="submit"
            variant="primary"
            loading={starting === 'text'}
            disabled={!text.trim() || (starting !== null && starting !== 'text')}
            // A click has a pointer detail; Enter submits the form with none, and appears at once.
            onClick={(event) => {
              if (event.detail > 0) submit(event, false);
            }}
          >
            {words.submit}
          </LoadingButton>
        </div>
      </div>
    </form>
  );
}
