import type { CompanyBasics, InputValue, SetupState, SetupStep, SiteProfile, SiteRead, SuiteDetail } from '@halfdesk/types';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button, cn, Input, LoadingButton, Notice, Skeleton, StatusDot, Textarea } from '@halfdesk/ui';
import { BrowserConnectCard } from '@/browser/browser-card';
import { ConnectCard, ServiceMark } from '@/connect/connect-card';
import { useServices } from '@/connect/use-services';
import { call, errorMessage, listen } from '@/lib/data';
import { wordsAround } from './typed-words';

/**
 * M11: the shared setup chat, in place of every suite's own onboarding. One short question at a time, in the order the
 * suite declares (`setup.get`): the About you profile from a website link, the features (recommended ones on), the
 * connect cards for what the picked features need (M12: and the browser's), the questions as quick replies, and an
 * optional first result. Answered steps fold into one line each and are never asked again; every step has Later, and
 * Skip setup goes straight to the dashboard. `item` opens it at one thing left (the checklist's row), even a connect
 * step that was continued past, until the person answers there.
 */
export function SetupChat({
  suite,
  setup,
  item,
  onState,
  onClose,
}: {
  suite: SuiteDetail;
  setup: SetupState;
  item: string | null;
  onState: (state: SetupState) => void;
  onClose: () => void;
}) {
  const [skipping, setSkipping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The thing asked for, until the person answers its step (then setup goes on at the next one).
  const [asked, setAsked] = useState(item);
  const connectItem = asked !== null && (asked.startsWith('service:') || asked === 'browser');
  const wanted = connectItem ? 'connect' : asked;
  // The step asked for (even one set to Later; a connect step even once continued past, since what's left is on it),
  // else the next one not answered yet.
  const current =
    setup.steps.find((step) => step.id === wanted && (step.state !== 'done' || connectItem)) ?? setup.steps.find((step) => step.id === setup.next) ?? null;
  const answered = setup.steps.filter((step) => step.state !== 'todo' && step.id !== current?.id);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    end.current?.scrollIntoView({ block: 'end', behavior: reduce ? 'auto' : 'smooth' });
  }, [current?.id]);

  const act = async (work: () => Promise<SetupState>, done = true) => {
    setError(null);
    try {
      onState(await work());
      if (done) setAsked(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  const answer = (step: string, extra: { features?: string[]; value?: InputValue } = {}) => act(() => call('setup.answer', { suiteId: suite.id, step, ...extra }));
  const later = (step: string) => act(() => call('setup.later', { suiteId: suite.id, step }));
  // M12: Later on the browser's card, as on a service's: it stays on the checklist, and the connect step stays up.
  const browserLater = (later = true) => act(() => call('setup.later', { suiteId: suite.id, step: 'browser', later }), false);
  // The last save of the answers into the suite failed: Try again sends them once more (`setup.applyAgain`).
  const [retrying, setRetrying] = useState(false);
  const [detailShown, setDetailShown] = useState(false);
  const applyAgain = async () => {
    setRetrying(true);
    await act(() => call('setup.applyAgain', { suiteId: suite.id }), false);
    setRetrying(false);
  };
  const skip = async () => {
    setSkipping(true);
    await act(() => call('setup.skip', { suiteId: suite.id, skipped: true }));
    onClose();
  };

  // The strip counts steps (answered or set to Later), not the checklist's things (`progress`).
  const total = setup.steps.length;
  const done = setup.steps.filter((step) => step.state !== 'todo').length;
  // About 15 s a step still to answer (the last one counts as one), so the strip never promises minutes at the end.
  const minutesLeft = total - done <= 0 ? 0 : Math.max(1, Math.round(((total - done) * 15) / 60));
  return (
    <div className="flex h-full min-h-0 flex-col transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120">
      <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-border px-6">
        <p className="min-w-0 truncate text-caption text-fg-secondary tabular-nums">
          <span className="font-medium text-fg">Setup</span> · {Math.min(done + 1, total)} of {total}
          {minutesLeft > 0 && ` · about ${minutesLeft} ${minutesLeft === 1 ? 'minute' : 'minutes'} left`}
        </p>
        {current && (
          <LoadingButton variant="ghost" size="sm" loading={skipping} onClick={() => void skip()}>
            Skip setup
          </LoadingButton>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[600px] flex-col gap-6 px-6 pt-8 pb-16">
          {answered.map((step) => (
            <Answered key={step.id} step={step} setup={setup} />
          ))}
          {setup.applyError && (
            // Never a finished setup with nothing to do: a dashboard's "Add your site" lands here when the save failed.
            <Notice
              tone="failed"
              className="appear"
              action={
                <LoadingButton size="sm" loading={retrying} onClick={() => void applyAgain()}>
                  Try again
                </LoadingButton>
              }
            >
              Your answers weren’t saved into the suite: {setup.applyError.replace(/\.?$/, '.')} Try again, or set them on the
              dashboard’s Settings page.
              {setup.applyErrorDetail && (
                <>
                  {' '}
                  <button
                    type="button"
                    aria-expanded={detailShown}
                    onClick={() => setDetailShown((shown) => !shown)}
                    className="rounded-xs text-fg underline underline-offset-2"
                  >
                    {detailShown ? 'Hide details' : 'Details'}
                  </button>
                  {detailShown && <span className="appear mt-1 block font-mono text-fg-tertiary">{setup.applyErrorDetail}</span>}
                </>
              )}
            </Notice>
          )}
          {setup.updating && (
            // Saving answers is code's alone unless a file still states an old value: then an agent rewords those lines.
            <div className="appear flex min-h-8 min-w-0 items-center gap-2 text-caption">
              <StatusDot tone="running" pulse className="mx-[3px]" />
              <p aria-live="polite" className="min-w-0 flex-1 text-fg-secondary [overflow-wrap:anywhere]">
                {setup.updating}
              </p>
            </div>
          )}
          {current ? (
            <div key={current.id} className="appear flex flex-col gap-3">
              {current.kind === 'profile' && <ProfileStep suiteId={suite.id} known={current.known} onDone={() => answer('profile')} onLater={() => later('profile')} />}
              {current.kind === 'features' && <FeaturesStep setup={setup} onDone={(ids) => answer('features', { features: ids })} onLater={() => later('features')} />}
              {current.kind === 'connect' && (
                <ConnectStep
                  suiteId={suite.id}
                  step={current}
                  setup={setup}
                  focus={asked?.startsWith('service:') ? asked.slice(8) : asked === 'browser' ? 'browser' : null}
                  onBrowserLater={(later) => void browserLater(later)}
                  onDone={() => answer('connect')}
                />
              )}
              {current.kind === 'question' && <QuestionStep step={current} onAnswer={(value) => answer(current.id, { value })} onLater={() => later(current.id)} />}
              {current.kind === 'firstWin' && <FirstWinStep suite={suite} step={current} onDone={() => answer('firstWin')} onNotNow={() => later('firstWin')} />}
            </div>
          ) : (
            <Finished setup={setup} onClose={onClose} />
          )}
          {error && <Notice tone="failed">{error}</Notice>}
          <div ref={end} />
        </div>
      </div>
    </div>
  );
}

/** What it says: one short line in the app's voice. */
const Say = ({ children }: { children: ReactNode }) => <p className="text-body text-fg [overflow-wrap:anywhere]">{children}</p>;

/** What the person answered, on the right. */
const Reply = ({ children }: { children: ReactNode }) => (
  <p className="max-w-[80%] self-end rounded-md bg-bg-muted px-3 py-1.5 text-body text-fg [overflow-wrap:anywhere]" dir="auto">
    {children}
  </p>
);

const LaterButton = ({ onClick }: { onClick: () => void }) => (
  <Button variant="ghost" size="sm" onClick={onClick}>
    Later
  </Button>
);

/** A step already answered (or set to Later), folded to its question and the answer. */
function Answered({ step, setup }: { step: SetupStep; setup: SetupState }) {
  // A connect step can be passed with what it asked for set to Later: it reads Later until all of it is connected.
  const open =
    step.kind === 'connect' &&
    setup.left.some((item) => (item.kind === 'browser' && step.browser) || (item.kind === 'service' && item.service !== null && step.services.includes(item.service)));
  const later = step.state === 'later' || open;
  const text = (() => {
    if (later) return step.kind === 'firstWin' ? 'Not now' : 'Later';
    switch (step.kind) {
      case 'profile':
        return 'Looks good';
      case 'features':
        return setup.features.filter((feature) => feature.on).map((feature) => feature.title).join(', ') || 'Nothing for now';
      case 'connect':
        return 'Done';
      case 'question':
        return step.answer === null ? 'Later' : String(step.answer);
      case 'firstWin':
        return 'Done';
    }
  })();
  const question = {
    profile: 'Your business',
    features: 'What do you want me to do?',
    connect: step.kind === 'connect' && step.services.length === 0 ? 'Connect your browser' : 'Connect what you picked',
    question: step.kind === 'question' ? step.question.ask : '',
    firstWin: step.kind === 'firstWin' ? step.firstWin.title : '',
  }[step.kind];
  return (
    <div className="flex flex-col gap-2">
      <p className="flex min-w-0 items-center gap-1.5 text-caption text-fg-secondary">
        {!later && <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />}
        <span className="truncate">{question}</span>
      </p>
      <Reply>{text}</Reply>
    </div>
  );
}

// ---- The steps --------------------------------------------------------------------------------------------------

/** The whole text is one web address: a domain (any script, a port, a path), an IP address, or anything after http(s)://. */
const WHOLE_LINK =
  /^(?:https?:\/\/\S+|(?:www\.)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?::\d{2,5})?(?:[/?#]\S*)?|(?:\d{1,3}(?:\.\d{1,3}){3}|localhost)(?::\d{2,5})?(?:[/?#]\S*)?)$/iu;
/** A web address inside a sentence ("we're at acme.com"): with its scheme or www., or a common lower-case ending. */
const INNER_LINK =
  /(?:https?:\/\/\S+|\bwww\.\S+|\b[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:com|net|org|io|co|ai|app|dev|shop|store|biz|info|me|eu|de|uk|fr|nl|es|it|ch|at|be|se|no|dk|fi|pl|ie|pt|ca|us|au|nz|in|jp|br|mx|ae|sa|eg|za|tr)\b(?:\/\S*)?)/u;

/** The web address in what the person typed, or null when it's words about the business. */
function findLink(text: string): string | null {
  const trimmed = text.trim().replace(/[.,;:!?)\]'"]+$/, '');
  if (WHOLE_LINK.test(trimmed)) return trimmed;
  return INNER_LINK.exec(text)?.[0]?.replace(/[.,;:!?)\]'"]+$/, '') ?? null;
}

/** The profile fields a website read fills. */
const SITE_FIELDS = ['name', 'website', 'description', 'country', 'audience', 'voice', 'logo', 'colors'] as const;

const BLANK_SITE = { name: '', website: '', description: '', country: '', audience: '', voice: '', logo: '', colors: [] };

/** True when two addresses are the same site (www. aside). */
function sameSite(a: string, b: string): boolean {
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return null;
    }
  };
  return host(a) !== null && host(a) === host(b);
}

/** The draft with what the site says on top; what it doesn't say keeps the draft's. */
const withSite = (draft: CompanyBasics, site: SiteProfile): CompanyBasics => ({
  ...draft,
  name: site.name || draft.name,
  website: site.website || draft.website,
  description: site.description || draft.description,
  country: site.country || draft.country,
  audience: site.audience || draft.audience,
  voice: site.voice || draft.voice,
  logo: site.logo || draft.logo,
  colors: site.colors.length > 0 ? site.colors.slice(0, 6) : draft.colors,
});

/**
 * "Drop your website link, or tell me about your business." A link is read for the profile card (Looks good / Edit):
 * the page's head at once, then the person's own agent reads more of the site in the background and the card fills in
 * by itself (fields the person already changed are kept). Words become the description to finish in Edit. A profile
 * known from another suite is offered with one tap.
 */
function ProfileStep({ suiteId, known, onDone, onLater }: { suiteId: string; known: boolean; onDone: () => Promise<void>; onLater: () => void }) {
  const [company, setCompany] = useState<CompanyBasics | null>(null);
  const [draft, setDraft] = useState<CompanyBasics | null>(null);
  const [mode, setMode] = useState<'ask' | 'review' | 'edit'>(known ? 'review' : 'ask');
  const [text, setText] = useState('');
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Why a link gave only its address, when even asking to read it failed.
  const [quiet, setQuiet] = useState<string | null>(null);
  // The website read, and the draft as its head read left it: a field still equal to it is the person's to fill in.
  const [site, setSite] = useState<SiteRead | null>(null);
  const base = useRef<CompanyBasics | null>(null);
  const readingId = useRef<string | null>(null);
  readingId.current = site?.status === 'reading' ? site.id : null;

  useEffect(() => {
    call('company.get', {}).then(
      (basics) => {
        setCompany(basics);
        setDraft(basics);
      },
      (cause: unknown) => setError(errorMessage(cause)),
    );
  }, []);

  // The agent's reading as it goes; a step left while it reads stops it.
  const siteId = site?.id ?? null;
  useEffect(() => {
    if (!siteId) return;
    return listen((event) => {
      if (event.name !== 'setup.siteChanged' || event.payload.id !== siteId) return;
      const next = event.payload;
      setSite(next);
      if (next.status === 'done' && next.profile && base.current) {
        const from = base.current;
        const filled = withSite(from, next.profile);
        setDraft((current) => {
          if (!current) return current;
          const kept = { ...current };
          for (const key of SITE_FIELDS) {
            if (JSON.stringify(current[key] ?? '') === JSON.stringify(from[key] ?? '')) Object.assign(kept, { [key]: filled[key] });
          }
          return kept;
        });
        base.current = filled;
      }
    });
  }, [siteId]);
  useEffect(() => () => void (readingId.current && call('setup.siteStop', { readId: readingId.current }).catch(() => {})), []);

  const stop = () => {
    if (readingId.current) void call('setup.siteStop', { readId: readingId.current }).then(setSite, () => {});
  };

  const read = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || !text.trim() || reading) return;
    setError(null);
    const link = findLink(text);
    if (!link) {
      setDraft({ ...draft, description: text.trim() });
      setMode('edit');
      return;
    }
    setReading(true);
    setQuiet(null);
    // What was typed around the address ("We are Northwind, find us at …") isn't lost: it's the description draft
    // when the site says nothing about itself.
    const words = wordsAround(text, link);
    const withWords = (profile: CompanyBasics): CompanyBasics => (words && !profile.description.trim() ? { ...profile, description: words } : profile);
    try {
      const started = await call('setup.readSite', { url: link, suiteId });
      // Another business's site starts the card fresh: its name and logo now, the rest as the agent reads it.
      const from = sameSite(draft.website, started.profile.website) ? draft : { ...draft, ...BLANK_SITE };
      const next = withWords(withSite(from, started.profile));
      base.current = next;
      setDraft(next);
      setSite(started);
    } catch (cause) {
      // Never a wall: the address is kept even when it couldn't be read at all, and the person adds the rest.
      setDraft(withWords({ ...draft, ...(sameSite(draft.website, link) ? {} : BLANK_SITE), website: link.slice(0, 500) }));
      setSite(null);
      setQuiet(`I couldn’t read it just now (${errorMessage(cause).replace(/\.$/, '')}), so only its address is here. Add the rest with Edit.`);
    } finally {
      setMode('review');
      setReading(false);
    }
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    stop();
    try {
      await call('company.set', draft);
      await onDone();
    } catch (cause) {
      setError(errorMessage(cause));
      setSaving(false);
    }
  };

  if (!company || !draft) {
    return error ? <Notice tone="failed">{error}</Notice> : <Skeleton className="h-24 w-full" />;
  }
  return (
    <>
      <Say>{known && mode === 'review' && draft === company ? 'I know you from your other suites. Use the same profile?' : 'Drop your website link, or tell me about your business.'}</Say>
      {mode === 'ask' && (
        <form onSubmit={(event) => void read(event)} className="flex min-w-0 items-center gap-2">
          <Input autoFocus value={text} maxLength={2000} placeholder="yourshop.com, or a few words about it" onChange={(event) => setText(event.target.value)} />
          <LoadingButton type="submit" variant="primary" loading={reading} disabled={!text.trim()}>
            {findLink(text) ? 'Read it' : 'Next'}
          </LoadingButton>
        </form>
      )}
      {reading && <p className="truncate text-caption text-fg-secondary">Reading {(findLink(text) ?? text).trim().replace(/^https?:\/\//i, '')}…</p>}
      {mode === 'review' && <ProfileCard profile={draft} filling={site?.status === 'reading'} />}
      {mode === 'edit' && <ProfileForm profile={draft} onChange={setDraft} />}
      {mode !== 'ask' && site && <SiteStatus site={site} onStop={stop} />}
      {mode !== 'ask' && !site && quiet && (
        <div className="flex min-h-8 min-w-0 items-center gap-2 text-caption">
          <StatusDot tone="idle" className="mx-[3px]" />
          <p className="line-clamp-2 min-w-0 flex-1 text-fg-secondary [overflow-wrap:anywhere]">{quiet}</p>
        </div>
      )}
      {error && <Notice tone="failed">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        {mode !== 'ask' && (
          <LoadingButton variant="primary" loading={saving} onClick={() => void save()}>
            {mode === 'edit' ? 'Save' : 'Looks good'}
          </LoadingButton>
        )}
        {mode === 'review' && <Button onClick={() => setMode('edit')}>Edit</Button>}
        {mode === 'review' && known && draft === company && <Button variant="ghost" onClick={() => setMode('ask')}>Use another site</Button>}
        <LaterButton
          onClick={() => {
            stop();
            onLater();
          }}
        />
      </div>
    </>
  );
}

/**
 * The agent's reading, in one line under the card that keeps its height through its states: the running dot, the page
 * it just read and Stop; then a check and how many pages it read; or, when it couldn't read more, a grey dot and why
 * (the card keeps what the home page says).
 */
function SiteStatus({ site, onStop }: { site: SiteRead; onStop: () => void }) {
  const latest = site.progress.at(-1) ?? null;
  const pages = site.pages.length;
  const line =
    site.status === 'reading'
      ? 'Reading more of your site…'
      : site.status === 'done'
        ? pages > 0
          ? `Read ${pages} ${pages === 1 ? 'page' : 'pages'} of your site`
          : 'Read your site'
        : (site.note ?? 'Couldn’t read more of your site.');
  return (
    <div className="flex min-h-8 min-w-0 items-center gap-2 text-caption">
      {site.status === 'done' ? (
        <Check className="size-3.5 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
      ) : (
        <StatusDot tone={site.status === 'reading' ? 'running' : 'idle'} pulse={site.status === 'reading'} className="mx-[3px]" />
      )}
      <p aria-live="polite" className="line-clamp-2 min-w-0 flex-1 text-fg-secondary [overflow-wrap:anywhere]" title={site.status === 'headOnly' ? line : undefined}>
        {line}
        {site.status === 'reading' && latest && <span className="text-fg-tertiary"> · {latest}</span>}
      </p>
      {site.status === 'reading' && (
        <Button variant="ghost" size="sm" onClick={onStop}>
          Stop
        </Button>
      )}
    </div>
  );
}

/** The logo as a data: URL, fetched by the orchestrator (the window loads no outside images): undefined while it loads, null when it can't. */
function useLogo(url: string): string | null | undefined {
  const [loaded, setLoaded] = useState<{ url: string; dataUrl: string | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    const settle = (dataUrl: string | null) => {
      if (live) setLoaded({ url, dataUrl });
    };
    call('setup.logo', { url }).then(({ dataUrl }) => settle(dataUrl), () => settle(null));
    return () => {
      live = false;
    };
  }, [url]);
  return loaded?.url === url ? loaded.dataUrl : undefined;
}

/**
 * The profile as the suites will use it. The logo shows small in the Brand row (its tile is there while it loads, so
 * nothing moves), or is named when it can't be shown. While the agent reads, a row it may still fill shows a
 * placeholder line instead of "Not said yet".
 */
function ProfileCard({ profile, filling = false }: { profile: CompanyBasics; filling?: boolean }) {
  const logo = useLogo(profile.logo ?? '');
  const rows: Array<[string, string]> = [
    ['What you do', profile.description],
    ['Country', profile.country],
    ['Who you serve', profile.audience ?? ''],
    ['Voice', profile.voice ?? ''],
  ];
  return (
    <section aria-label="Your profile" aria-busy={filling} className="rounded-md border border-border bg-bg p-4">
      <p key={profile.name} className="appear truncate text-title-sm text-fg" dir="auto">
        {profile.name || 'Your business'}
      </p>
      {profile.website && <p className="truncate text-caption text-fg-secondary">{profile.website.replace(/^https?:\/\//, '')}</p>}
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-caption">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-fg-tertiary">{label}</dt>
            {!value && filling ? (
              <dd className="flex h-[1lh] items-center">
                <Skeleton className="h-2.5 w-3/5" />
              </dd>
            ) : (
              <dd key={value} className={cn('appear line-clamp-3 [overflow-wrap:anywhere]', value ? 'text-fg' : 'text-fg-tertiary')} dir="auto">
                {value || 'Not said yet: Edit to add it'}
              </dd>
            )}
          </div>
        ))}
        {((profile.colors?.length ?? 0) > 0 || profile.logo) && (
          <>
            <dt className="self-center text-fg-tertiary">Brand</dt>
            <dd className={cn('flex min-w-0 items-center gap-1.5 text-fg', profile.logo && 'min-h-6')}>
              {profile.logo && logo !== null && (
                <span className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-xs border border-border bg-bg-subtle">
                  {logo && (
                    <img
                      src={logo}
                      alt="Logo"
                      className="size-5 object-contain transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120"
                    />
                  )}
                </span>
              )}
              {profile.colors?.map((color) => (
                <span key={color} title={color} className="size-4 shrink-0 rounded-xs border border-border" style={{ backgroundColor: color }} />
              ))}
              {profile.logo && logo === null && <span className="truncate text-fg-secondary">{(profile.colors?.length ?? 0) > 0 ? '· ' : ''}Logo found</span>}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

function ProfileForm({ profile, onChange }: { profile: CompanyBasics; onChange: (profile: CompanyBasics) => void }) {
  const field = (key: 'name' | 'website' | 'description' | 'country' | 'audience' | 'voice', label: string, long = false) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-caption font-medium text-fg">{label}</span>
      {long ? (
        <Textarea rows={2} value={profile[key] ?? ''} maxLength={key === 'description' ? 4000 : 2000} onChange={(event) => onChange({ ...profile, [key]: event.target.value })} />
      ) : (
        <Input value={profile[key] ?? ''} maxLength={key === 'website' ? 500 : key === 'country' ? 100 : 200} onChange={(event) => onChange({ ...profile, [key]: event.target.value })} />
      )}
    </label>
  );
  return (
    <section aria-label="Edit your profile" className="flex flex-col gap-3 rounded-md border border-border bg-bg p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {field('name', 'Name')}
        {field('website', 'Website')}
      </div>
      {field('description', 'What you do', true)}
      {field('country', 'Country')}
      {field('audience', 'Who you serve', true)}
      {field('voice', 'Voice: your tone, and words to use or avoid', true)}
    </section>
  );
}

/**
 * "What do you want me to do?" Chips, the recommended ones already on. Explain shows what each unlocks. A feature that
 * works in the person's browser and is off gets one line saying what it would add: a hint, never a must.
 */
function FeaturesStep({ setup, onDone, onLater }: { setup: SetupState; onDone: (ids: string[]) => Promise<void>; onLater: () => void }) {
  const [on, setOn] = useState(() => new Set(setup.features.filter((feature) => feature.on).map((feature) => feature.id)));
  const [explain, setExplain] = useState(false);
  const browserOff = setup.features.find((feature) => feature.browser && !on.has(feature.id)) ?? null;
  const browserHint = browserOff ? `${browserOff.title}, when you turn it on${browserOff.unlocks ? `: ${browserOff.unlocks}` : ''}` : null;
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) =>
    setOn((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <>
      <Say>What do you want me to do?</Say>
      <div role="group" aria-label="Features" className="flex flex-wrap gap-2">
        {setup.features.map((feature) => {
          const picked = on.has(feature.id);
          return (
            <button
              key={feature.id}
              type="button"
              aria-pressed={picked}
              title={feature.unlocks ?? undefined}
              onClick={() => toggle(feature.id)}
              className={cn(
                'pressable inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-body transition-colors duration-150 ease-out',
                picked ? 'border-border-strong bg-bg-emphasis text-fg' : 'border-border bg-bg text-fg-secondary hover:bg-bg-muted hover:text-fg',
              )}
            >
              {picked && <Check className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />}
              {feature.title}
            </button>
          );
        })}
      </div>
      {explain ? (
        <ul className="appear flex flex-col gap-1 text-caption text-fg-secondary">
          {setup.features.map((feature) => (
            <li key={feature.id} dir="auto">
              <span className="text-fg">{feature.title}</span>
              {feature.unlocks ? `: ${feature.unlocks}` : ''}
              {feature.browser && <span className="text-fg-tertiary"> · In your browser, optional</span>}
              {feature.recommended && <span className="text-fg-tertiary"> · Recommended</span>}
            </li>
          ))}
        </ul>
      ) : (
        browserHint && (
          <p dir="auto" className="text-caption text-fg-tertiary [overflow-wrap:anywhere]">
            {browserHint}
          </p>
        )
      )}
      <div className="flex flex-wrap items-center gap-2">
        <LoadingButton
          variant="primary"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            await onDone(setup.features.filter((feature) => on.has(feature.id)).map((feature) => feature.id));
            setBusy(false);
          }}
        >
          Continue
        </LoadingButton>
        {!explain && (
          <Button variant="ghost" onClick={() => setExplain(true)}>
            Explain
          </Button>
        )}
        <LaterButton onClick={onLater} />
      </div>
    </>
  );
}

/**
 * The connect cards for what the picked features need, all at once; each is done or set to Later on its own. M12: the
 * browser's card (the same stepper as everywhere) sits with them when the suite uses the browser, first when the
 * checklist asked for it; connected (paired, a code saved or tested) counts as done.
 */
function ConnectStep({
  suiteId,
  step,
  setup,
  focus,
  onBrowserLater,
  onDone,
}: {
  suiteId: string;
  step: Extract<SetupStep, { kind: 'connect' }>;
  setup: SetupState;
  focus: string | null;
  /** Later on the browser's card (true), or Connect now on its folded row (false). */
  onBrowserLater: (later: boolean) => void;
  onDone: () => Promise<void>;
}) {
  const { services, put } = useServices(suiteId);
  const [busy, setBusy] = useState(false);
  const setLater = (service: string, later: boolean) => call('services.later', { suiteId, service, later }).then(put, () => {});
  const cards = (services ?? []).filter((service) => step.services.includes(service.id));
  // One asked for from the checklist comes first.
  cards.sort((a, b) => Number(b.id === focus) - Number(a.id === focus));
  // The browser is left until it's connected; set to Later, it no longer holds the step up.
  const browserLeft = step.browser ? setup.left.find((item) => item.id === 'browser') : undefined;
  const open = cards.filter((service) => service.via === null && !service.later).length + (browserLeft && !browserLeft.later ? 1 : 0);
  const count = cards.length + (step.browser ? 1 : 0);
  // Set to Later (and not asked for from the checklist), the browser folds to one line too.
  const browserCard =
    step.browser &&
    (browserLeft?.later && focus !== 'browser' ? (
      <LaterCard key="browser" title="Your browser" onConnect={() => onBrowserLater(false)} />
    ) : (
      <div key="browser" className="appear">
        <BrowserConnectCard suiteId={suiteId} primary={false} onLater={browserLeft && !browserLeft.later ? () => onBrowserLater(true) : undefined} />
      </div>
    ));
  return (
    <>
      <Say>
        {count === 1 && step.browser
          ? 'Connect your browser so I can work in it, signed in as you.'
          : count === 1 && cards.length === 1
            ? `Connect ${cards[0]!.title} so I can do that.`
            : 'Connect what you picked. Each one takes a moment, and you can do any of them later.'}
      </Say>
      {services === null && step.services.length > 0 ? (
        <Skeleton className="h-28 w-full" />
      ) : (
        <div className="flex flex-col gap-3">
          {focus === 'browser' && browserCard}
          {cards.map((service) =>
            // Set to Later (and not asked for from the checklist): folded to one line until Connect now.
            service.later && service.via === null && service.id !== focus ? (
              <LaterCard key={service.id} title={service.title} onConnect={() => void setLater(service.id, false)} />
            ) : (
              <div key={service.id} className="appear">
                <ConnectCard
                  suiteId={suiteId}
                  service={service}
                  primary={false}
                  autoFocus={service.id === focus}
                  onSaved={put}
                  onLater={service.later ? undefined : () => void setLater(service.id, true)}
                />
              </div>
            ),
          )}
          {focus !== 'browser' && browserCard}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <LoadingButton
          variant="primary"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            await onDone();
            setBusy(false);
          }}
        >
          {open === 0 ? 'Continue' : 'Continue without the rest'}
        </LoadingButton>
      </div>
    </>
  );
}

/** A service (or the browser) set to Later, folded to one line: it waits on the dashboard's checklist, and Connect now opens its card again. */
function LaterCard({ title, onConnect }: { title: string; onConnect: () => void }) {
  return (
    <section aria-label={title} className="appear flex min-w-0 items-center gap-3 rounded-md border border-border bg-bg py-2 pr-2 pl-4">
      <ServiceMark title={title} className="size-6 text-caption" />
      <p className="min-w-0 flex-1 truncate text-caption text-fg-tertiary">
        <span className="text-body font-medium text-fg">{title}</span>
        <span> · Later · on the dashboard’s checklist</span>
      </p>
      <Button variant="ghost" size="sm" className="shrink-0" onClick={onConnect}>
        Connect now
      </Button>
    </section>
  );
}

/** A question as quick replies; the recommended answer is the primary button, so a tap goes on. */
function QuestionStep({ step, onAnswer, onLater }: { step: Extract<SetupStep, { kind: 'question' }>; onAnswer: (value: InputValue) => Promise<void>; onLater: () => void }) {
  const { question } = step;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const reply = async (value: InputValue) => {
    setBusy(String(value));
    await onAnswer(value);
    setBusy(null);
  };
  return (
    <>
      <Say>{question.ask}</Say>
      {question.choices.length > 0 ? (
        <div role="group" aria-label={question.ask} className="flex flex-wrap items-center gap-2">
          {question.choices.map((choice) => {
            const recommended = question.default !== null && String(question.default) === String(choice);
            return (
              <LoadingButton key={String(choice)} variant={recommended ? 'primary' : 'secondary'} loading={busy === String(choice)} disabled={busy !== null && busy !== String(choice)} onClick={() => void reply(choice)}>
                {String(choice)}
                {recommended && <span className="font-normal opacity-70">· Recommended</span>}
              </LoadingButton>
            );
          })}
          <LaterButton onClick={onLater} />
        </div>
      ) : (
        <form
          className="flex min-w-0 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) void reply(text.trim());
          }}
        >
          <Input autoFocus value={text} maxLength={500} placeholder={question.default !== null ? String(question.default) : ''} onChange={(event) => setText(event.target.value)} />
          <LoadingButton type="submit" variant="primary" loading={busy !== null} disabled={!text.trim()}>
            Next
          </LoadingButton>
          <LaterButton onClick={onLater} />
        </form>
      )}
    </>
  );
}

/** The optional first result: run it now, or not now (set to Later: it folds to "Not now"). */
function FirstWinStep({
  suite,
  step,
  onDone,
  onNotNow,
}: {
  suite: SuiteDetail;
  step: Extract<SetupStep, { kind: 'firstWin' }>;
  onDone: () => Promise<void>;
  onNotNow: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      if (step.firstWin.kind === 'action') await call('actions.run', { suiteId: suite.id, name: step.firstWin.id, inputs: {} });
      else await call('runs.start', { suiteId: suite.id, inputs: {}, workflow: step.firstWin.id });
      await onDone();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  return (
    <>
      <Say>Want to see it work? I can start with this now.</Say>
      <div className="flex flex-wrap items-center gap-2">
        <LoadingButton variant="primary" loading={busy} onClick={() => void run()}>
          {step.firstWin.title}
        </LoadingButton>
        <Button variant="ghost" disabled={busy} onClick={() => void onNotNow()}>
          Not now
        </Button>
      </div>
      {error && <Notice tone="failed">{error}</Notice>}
    </>
  );
}

function Finished({ setup, onClose }: { setup: SetupState; onClose: () => void }) {
  const left = setup.left.length;
  return (
    <div className="appear flex flex-col gap-3">
      {/* Not while the answers' save failed: the notice above says what's left to do. */}
      {!setup.applyError && (
        <p className="flex items-center gap-2 text-body text-fg">
          <Check className="size-4 shrink-0 text-status-running" strokeWidth={2} aria-hidden />
          You’re set.
        </p>
      )}
      {left > 0 && (
        <p className="text-caption text-fg-secondary">
          {left} {left === 1 ? 'thing is' : 'things are'} left for later. {left === 1 ? 'It’s' : 'They’re'} on the dashboard’s checklist, and anything it needs is asked for when it’s needed.
        </p>
      )}
      <Button variant="primary" className="self-start" autoFocus onClick={onClose}>
        Open the dashboard
      </Button>
    </div>
  );
}
