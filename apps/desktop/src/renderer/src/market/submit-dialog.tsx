import { MARKET_CATEGORY_TITLES, MarketCategory, MarketSlug, type MarketSubmission, type SubmitPreview, type SuiteId } from '@halfdesk/types';
import { Check, ImagePlus, X } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Field,
  formatBytes,
  formatCount,
  Input,
  Kbd,
  LoadingButton,
  Notice,
  Segmented,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  StatusDot,
  Textarea,
  useInstant,
} from '@halfdesk/ui';
import { Sortable } from '@/editor/sortable';
import { platform } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';
import { ListingMarkdown } from './markdown';
import { useSubmission } from './store';
import { SubmissionStatus } from './submission-status';

const MAX_SHOTS = 8;
const submitKey = platform === 'darwin' ? '⌘↵' : 'Ctrl ↵';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HTTPS = /^https:\/\/\S+$/;

type Shot = { path: string; caption: string };

/**
 * Send for review (a suite's More menu, and the Marketplace page): anyone can send a suite; the Halfdesk team checks it
 * on the website before it's listed. It reads what would be sent (`market.submitPreview`) and shows what stops it
 * first; then the listing; then who sends it; then a summary of what leaves this computer; then "Sent for review".
 */
export function SubmitDialog({ suiteId, open, instant, onOpenChange }: { suiteId: SuiteId; open: boolean; instant: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/*
        The form keeps one height while it loads and scrolls inside; the result fits its text. The top stays where the
        form would be centred, so a step change moves only the bottom edge, in the same frame (CSS, not state), as in
        the import dialog.
      */}
      <DialogContent
        instant={instant}
        aria-describedby={undefined}
        className="mt-[max(32px,calc(50vh-360px))] mb-auto h-[min(720px,calc(100vh-64px))] max-w-[640px] [&:has([data-fit])]:h-fit"
      >
        {open && <SubmitBody suiteId={suiteId} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function SubmitBody({ suiteId, onClose }: { suiteId: SuiteId; onClose: () => void }) {
  const [preview, setPreview] = useState<SubmitPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ step: 'form' } | { step: 'sending' } | { step: 'done'; sent: MarketSubmission }>({ step: 'form' });

  useEffect(() => {
    let live = true;
    setLoadError(null);
    call('market.submitPreview', { suiteId }).then(
      (next) => live && setPreview(next),
      (cause: unknown) => live && setLoadError(errorMessage(cause)),
    );
    return () => {
      live = false;
    };
  }, [suiteId, attempt]);

  if (state.step === 'done') {
    return (
      <Shell title="Send for review" onClose={onClose} fit>
        <div className="flex flex-col items-center gap-3 px-6 pt-4 pb-8 text-center">
          <span className="flex size-10 items-center justify-center rounded-md bg-bg-muted">
            <Check className="size-5 text-fg" strokeWidth={1.75} aria-hidden />
          </span>
          <p dir="auto" className="max-w-[420px] text-title-sm [overflow-wrap:anywhere] text-fg">
            {state.sent.name} {state.sent.receipt.version}
          </p>
          <p className="max-w-[420px] text-body text-fg-secondary">
            Sent for review. The Halfdesk team checks every suite before it’s listed. What they decide shows in this suite’s menu and on the Marketplace page.
          </p>
        </div>
        <Footer>
          <Button variant="primary" autoFocus onClick={onClose}>
            Done
          </Button>
        </Footer>
      </Shell>
    );
  }

  if (loadError) {
    return (
      <Shell title="Send for review" onClose={onClose}>
        <div className="px-6 pb-6">
          <Notice tone="failed" action={<Button size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}>
            Couldn’t read what would be sent: {loadError}
          </Notice>
        </div>
      </Shell>
    );
  }

  if (!preview) {
    return (
      <Shell title="Send for review" onClose={onClose}>
        <div aria-busy aria-label="Reading the suite" className="flex flex-col gap-5 px-6 pt-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-8 w-full rounded-sm" />
            </div>
          ))}
        </div>
      </Shell>
    );
  }

  return (
    <SubmitForm
      preview={preview}
      sending={state.step === 'sending'}
      onSending={(busy) => setState({ step: busy ? 'sending' : 'form' })}
      onDone={(sent) => setState({ step: 'done', sent })}
      onClose={onClose}
    />
  );
}

function SubmitForm({
  preview,
  sending,
  onSending,
  onDone,
  onClose,
}: {
  preview: SubmitPreview;
  sending: boolean;
  onSending: (busy: boolean) => void;
  onDone: (sent: MarketSubmission) => void;
  onClose: () => void;
}) {
  const id = useId();
  const last = preview.last;
  const submission = useSubmission(preview.suiteId);
  const [slug, setSlug] = useState(preview.slugSuggestion);
  const [category, setCategory] = useState<MarketCategory | ''>(last?.category ?? '');
  const [tagline, setTagline] = useState(last?.tagline ?? '');
  const [description, setDescription] = useState(last?.description ?? preview.description);
  const [descView, setDescView] = useState<'write' | 'preview'>('write');
  const [changelog, setChangelog] = useState(last ? last.changelog : 'First release.');
  const [sourceUrl, setSourceUrl] = useState(last?.sourceUrl ?? '');
  const [creditName, setCreditName] = useState(last?.credits?.name ?? '');
  const [creditUrl, setCreditUrl] = useState(last?.credits?.url ?? '');
  const [shots, setShots] = useState<Shot[]>([]);
  const [author, setAuthor] = useState(preview.author);
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const categoryMenu = useInstant();
  const shotMenu = useInstant();

  const slugError = !MarketSlug.safeParse(slug).success ? 'Lowercase letters, digits and dashes, up to 64, starting and ending with a letter or digit.' : null;
  const sourceError = sourceUrl && !HTTPS.test(sourceUrl) ? 'A link that starts with https://' : null;
  const creditError = (creditName.trim() || creditUrl) && !(creditName.trim() && HTTPS.test(creditUrl)) ? 'Both the original’s name and a link that starts with https://' : null;
  const emailError = email && !EMAIL.test(email) ? 'An email address, like you@example.com' : null;
  const missing = [!tagline.trim() && 'a tagline', !category && 'a category', !author.trim() && 'your name'].filter(Boolean) as string[];
  const blocked = preview.problems.length > 0;
  const ready = !blocked && !slugError && !sourceError && !creditError && !emailError && missing.length === 0;
  const left = preview.images.filter((image) => !shots.some((shot) => shot.path === image));

  const send = async () => {
    setTried(true);
    if (!ready || sending || !category) return;
    setError(null);
    onSending(true);
    try {
      onDone(
        await call('market.submit', {
          suiteId: preview.suiteId,
          slug,
          category,
          tagline: tagline.trim(),
          description,
          changelog,
          credits: creditName.trim() && creditUrl ? { name: creditName.trim(), url: creditUrl } : null,
          sourceUrl: sourceUrl.trim() || null,
          screenshots: shots.map((shot) => ({ path: shot.path, caption: shot.caption.trim() })),
          author: { name: author.trim(), email: email || null },
          note: note.trim(),
        }),
      );
    } catch (cause) {
      setError(errorMessage(cause));
      onSending(false);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void send();
        }
      }}
    >
      <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-4">
        <div className="min-w-0 flex-1">
          <DialogTitle dir="auto" className="text-left [overflow-wrap:anywhere]">
            Send {preview.name} for review
          </DialogTitle>
          <DialogDescription className="mt-1">The Halfdesk team checks every suite before it’s listed. Nothing is public until then.</DialogDescription>
        </div>
        <CloseButton onClose={onClose} disabled={sending} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pb-6">
        {submission && (
          <section aria-label="Last sent" className="flex flex-col gap-1.5 border-b border-border pb-4">
            <p className="text-label text-fg">Last sent</p>
            <SubmissionStatus submission={submission} onLeave={onClose} />
          </section>
        )}

        {blocked && (
          <div role="alert" className="rounded-md bg-status-waiting-subtle px-4 py-3">
            <p className="flex items-center gap-2 text-body font-medium text-fg">
              <StatusDot tone="waiting" />
              {preview.problems.length === 1 ? 'Fix this before sending' : `Fix these ${preview.problems.length} things before sending`}
            </p>
            {/* The items' text lines up with the heading's; their bullets hang under the dot. */}
            <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4 text-body text-fg marker:text-fg-tertiary">
              {preview.problems.map((problem) => (
                <li key={problem} className="[overflow-wrap:anywhere]">
                  {problem}
                </li>
              ))}
            </ul>
            <p className="mt-2 pl-4 text-caption text-fg-secondary">Change the suite, then open this again. Nothing has been sent.</p>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${id}-slug`} label="Address" hint={`halfdesk://suite/${slug || '…'}`} error={tried ? slugError : null}>
            <Input
              id={`${id}-slug`}
              value={slug}
              maxLength={64}
              invalid={tried && Boolean(slugError)}
              onChange={(event) => setSlug(event.target.value.toLowerCase())}
              className="font-mono text-[13px]"
            />
          </Field>
          <Field id={`${id}-category`} label="Category" error={tried && !category ? 'Pick where it’s listed.' : null}>
            <Select value={category} onValueChange={(value) => setCategory(value as MarketCategory)}>
              <SelectTrigger id={`${id}-category`} invalid={tried && !category} {...categoryMenu.trigger}>
                <SelectValue placeholder="Choose a category" />
              </SelectTrigger>
              <SelectContent instant={categoryMenu.instant} {...categoryMenu.content}>
                {MarketCategory.options.map((value) => (
                  <SelectItem key={value} value={value}>
                    {MARKET_CATEGORY_TITLES[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>

        <Field
          id={`${id}-tagline`}
          label="Tagline"
          aside={<span className="tabular-nums">{formatCount(140 - tagline.length)} left</span>}
          hint="One sentence on what it does, shown under its name."
          error={tried && !tagline.trim() ? 'Write one sentence on what it does.' : null}
        >
          <Input id={`${id}-tagline`} dir="auto" value={tagline} maxLength={140} invalid={tried && !tagline.trim()} onChange={(event) => setTagline(event.target.value)} />
        </Field>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={`${id}-description`} className="text-label text-fg">
              Description
            </label>
            <Segmented
              aria-label="Description view"
              className="h-7 [&>*]:h-5"
              value={descView}
              onValueChange={setDescView}
              options={[
                { value: 'write', label: 'Write' },
                { value: 'preview', label: 'Preview' },
              ]}
            />
          </div>
          {descView === 'write' ? (
            <Textarea
              id={`${id}-description`}
              dir="auto"
              value={description}
              maxLength={20000}
              placeholder="What it does, how it works and what the user gets. Markdown; no HTML."
              onChange={(event) => setDescription(event.target.value)}
              className="min-h-40 font-mono text-[13px]"
            />
          ) : (
            <div className="min-h-40 rounded-sm border border-border px-3 py-2">
              {description.trim() ? <ListingMarkdown text={description} /> : <p className="text-body text-fg-tertiary">Nothing written yet.</p>}
            </div>
          )}
          <p className="text-caption text-fg-tertiary">Markdown, started from suite.yaml’s description. Raw HTML and images in it are never shown.</p>
        </div>

        <Field id={`${id}-changelog`} label="What’s new" hint="Shown with this version on its page, and in the update review.">
          <Textarea id={`${id}-changelog`} dir="auto" value={changelog} maxLength={5000} onChange={(event) => setChangelog(event.target.value)} className="min-h-20" />
        </Field>

        <section aria-labelledby={`${id}-shots`} className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-3">
            <h3 id={`${id}-shots`} className="text-label text-fg">
              Screenshots <span className="font-normal text-fg-tertiary tabular-nums">{shots.length} of {MAX_SHOTS}</span>
            </h3>
            {preview.images.length > 0 && (
              <Select
                value=""
                onValueChange={(path) => setShots((current) => (current.length < MAX_SHOTS ? [...current, { path, caption: '' }] : current))}
                disabled={shots.length >= MAX_SHOTS || left.length === 0}
              >
                <SelectTrigger aria-label="Add a screenshot" className="h-7 w-auto gap-1.5 border-0 px-2 text-label text-fg-secondary enabled:hover:text-fg [&>svg:last-child]:hidden" {...shotMenu.trigger}>
                  <ImagePlus className="size-4" strokeWidth={1.75} aria-hidden />
                  <span>Add screenshot</span>
                </SelectTrigger>
                <SelectContent instant={shotMenu.instant} align="end" {...shotMenu.content}>
                  {left.map((image) => (
                    <SelectItem key={image} value={image} className="font-mono text-[13px]">
                      {image}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {shots.length > 0 ? (
            <Sortable items={shots} keyOf={(shot) => shot.path} nameOf={(shot) => shot.path} onChange={setShots} label="Screenshots, in order" numberClass="pt-0">
              {(shot) => (
                <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-caption text-fg-secondary" title={shot.path}>
                      {shot.path}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${shot.path}`}
                      className="w-7 shrink-0 px-0"
                      onClick={() => setShots((current) => current.filter((s) => s.path !== shot.path))}
                    >
                      <X strokeWidth={1.75} aria-hidden />
                    </Button>
                  </div>
                  <Input
                    aria-label={`Caption for ${shot.path}`}
                    dir="auto"
                    value={shot.caption}
                    maxLength={140}
                    placeholder="Caption (optional)"
                    onChange={(event) => setShots((current) => current.map((s) => (s.path === shot.path ? { ...s, caption: event.target.value } : s)))}
                    className="h-7"
                  />
                </div>
              )}
            </Sortable>
          ) : (
            <p className="rounded-sm border border-dashed border-border-strong px-3 py-3 text-caption text-fg-tertiary">
              {preview.images.length === 0
                ? 'There are no images in the suite’s folder. Add PNG, JPEG or WebP files to it to use them here.'
                : `Pick up to ${MAX_SHOTS} of the ${formatCount(preview.images.length)} images in the suite’s folder. Drag to reorder, or Alt+↑/↓.`}
            </p>
          )}
        </section>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-label text-fg">Wraps an open-source workflow</span>
            <span className="text-caption text-fg-tertiary">Optional</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input aria-label="The original’s name and authors" dir="auto" value={creditName} maxLength={100} placeholder="Name, by its authors" invalid={tried && Boolean(creditError)} onChange={(event) => setCreditName(event.target.value)} />
            <Input aria-label="Link to the original" value={creditUrl} maxLength={300} placeholder="https://github.com/…" invalid={tried && Boolean(creditError)} onChange={(event) => setCreditUrl(event.target.value.trim())} />
          </div>
          <p className={cn('text-caption', tried && creditError ? 'text-fg' : 'text-fg-tertiary')}>
            {tried && creditError ? creditError : 'Credited with a link on its page, for a suite built on someone else’s workflow.'}
          </p>
        </div>

        <Field id={`${id}-source`} label="Source link" aside="Optional" hint="Where its files can be read, such as a GitHub repository." error={sourceError}>
          <Input id={`${id}-source`} value={sourceUrl} maxLength={300} placeholder="https://github.com/…" invalid={Boolean(sourceError)} onChange={(event) => setSourceUrl(event.target.value.trim())} />
        </Field>

        <fieldset className="flex flex-col gap-4 border-t border-border pt-5">
          <legend className="sr-only">About you</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id={`${id}-author`} label="Your name" hint="Remembered on this computer for next time." error={tried && !author.trim() ? 'Who the suite is from.' : null}>
              <Input id={`${id}-author`} dir="auto" value={author} maxLength={80} autoComplete="name" invalid={tried && !author.trim()} onChange={(event) => setAuthor(event.target.value)} />
            </Field>
            <Field id={`${id}-email`} label="Email" aside="Optional" hint="Only the Halfdesk team sees it, to reply about your suite." error={emailError}>
              <Input id={`${id}-email`} type="email" value={email} maxLength={254} autoComplete="email" invalid={Boolean(emailError)} onChange={(event) => setEmail(event.target.value.trim())} />
            </Field>
          </div>
          <Field id={`${id}-note`} label="Note to the reviewer" aside="Optional">
            <Textarea id={`${id}-note`} dir="auto" value={note} maxLength={2000} placeholder="Anything that helps the review: how to try it, what it needs." onChange={(event) => setNote(event.target.value)} className="min-h-16" />
          </Field>
        </fieldset>

        <Summary preview={preview} />

        {error && (
          <Notice tone="failed" className="text-body">
            Couldn’t send it: {error}
          </Notice>
        )}
      </div>

      <Footer>
        <p className="mr-auto min-w-0 truncate text-caption text-fg-tertiary">
          {sending ? (
            <span className="inline-flex items-center gap-1.5">
              <Spinner />
              Exporting, checking for secrets and sending…
            </span>
          ) : tried && missing.length > 0 ? (
            `Still needs ${missing.join(', ')}.`
          ) : null}
        </p>
        <Button variant="ghost" onClick={onClose} disabled={sending}>
          Cancel
        </Button>
        <LoadingButton type="submit" variant="primary" loading={sending} disabled={blocked || !preview.version}>
          Send {preview.version ?? ''}
          <Kbd variant="inherit" className="ml-1">
            {submitKey}
          </Kbd>
        </LoadingButton>
      </Footer>
    </form>
  );
}

/** What leaves this computer, stated before the click: no data, context, preferences or learned rules, and no secrets. */
function Summary({ preview }: { preview: SubmitPreview }) {
  const lines: ReactNode[] = [
    <>The suite itself: {formatCount(preview.files)} files, {formatBytes(preview.bytes)}.</>,
    <>Leaves out your data, the suite’s context, your preferences and the rules it learned from you.</>,
    <>Checked for keys and secrets before anything leaves this computer.</>,
  ];
  return (
    <section aria-label="What it sends" className="rounded-md border border-border bg-bg-subtle px-4 py-3">
      <p className="text-label text-fg">What it sends</p>
      <ul className="mt-1.5 flex flex-col gap-1">
        {lines.map((line, i) => (
          <li key={i} className="flex items-start gap-2 text-body text-fg-secondary">
            <Check className="mt-0.5 size-4 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">{line}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A step's frame: its title with Close, then the step. `fit` marks a short step: the dialog fits it (see SubmitDialog). */
function Shell({ title, onClose, fit = false, children }: { title: string; onClose: () => void; fit?: boolean; children: ReactNode }) {
  return (
    <div data-fit={fit || undefined} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-4">
        <DialogTitle>{title}</DialogTitle>
        <CloseButton onClose={onClose} />
      </div>
      {children}
    </div>
  );
}

function CloseButton({ onClose, disabled }: { onClose: () => void; disabled?: boolean }) {
  return (
    <Button size="sm" variant="ghost" aria-label="Close" className="-mt-1 -mr-2 w-7 shrink-0 px-0" disabled={disabled} onClick={onClose}>
      <X strokeWidth={1.75} aria-hidden />
    </Button>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return <div className="mt-auto flex items-center justify-end gap-2 border-t border-border px-6 py-4">{children}</div>;
}
