import type { CompanyBasics } from '@halfdesk/types';
import { Check, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, cn, EmptyState, Field, formatCount, Input, Notice, Skeleton, Textarea } from '@halfdesk/ui';
import { platform } from '@/lib/api';
import { call, errorMessage } from '@/lib/data';
import { useHotkey } from '@/lib/use-hotkey';
import { SectionHeader } from './section-header';

const DESCRIPTION_MAX = 4000;
const saveKeys = platform === 'darwin' ? '⌘S' : 'Ctrl+S';

type FieldName = Exclude<keyof CompanyBasics, 'colors'>;
type Status = 'idle' | 'saving' | 'saved';

/** What a save sends: the one-line fields without stray spaces. */
const cleaned = (basics: CompanyBasics): CompanyBasics => ({
  ...basics,
  name: basics.name.trim(),
  website: basics.website.trim(),
  country: basics.country.trim(),
  currency: basics.currency.trim(),
  language: basics.language.trim(),
  voice: basics.voice?.trim() ?? '',
  audience: basics.audience?.trim() ?? '',
  logo: basics.logo?.trim() ?? '',
  colors: basics.colors ?? [],
});
const same = (a: CompanyBasics, b: CompanyBasics) => JSON.stringify(cleaned(a)) === JSON.stringify(cleaned(b));
/** "#0E7C66, #f5a623" as the colours it names; anything that isn't a six-digit hex is left out. */
const colorsOf = (text: string) => [...new Set(text.match(/#[0-9a-fA-F]{6}\b/g)?.map((color) => color.toLowerCase()) ?? [])].slice(0, 6);

/**
 * Company basics every suite can read: name, website, what it does, country, currency and main language. Like a
 * scope's notes in Context, they save on their own: when a field loses focus, on Enter or with Ctrl+S (⌘S), and only
 * when something changed, with a quiet "Saved". Leaving with a change unsaved (a tab or page switch unmounts without a
 * blur) saves it on the way out, so nothing typed is lost. A save never rewrites the fields, so typing on in another
 * field while one saves is never undone.
 */
export function CompanySection() {
  const [draft, setDraft] = useState<CompanyBasics | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  // What the app holds; a draft that cleans up to something else is unsaved.
  const saved = useRef<CompanyBasics | null>(null);
  const latest = useRef(draft);
  latest.current = draft;
  const saving = useRef(false);
  const mounted = useRef(true);
  const form = useRef<HTMLFormElement>(null);

  const load = useCallback(() => {
    setLoadError(null);
    call('company.get', {}).then(
      (basics) => {
        saved.current = basics;
        setDraft(basics);
      },
      (cause: unknown) => setLoadError(errorMessage(cause)),
    );
  }, []);
  useEffect(load, [load]);

  const save = useCallback(async (): Promise<void> => {
    const current = latest.current;
    if (!current || !saved.current || saving.current) return;
    const next = cleaned(current);
    if (same(next, saved.current)) return;
    saving.current = true;
    if (mounted.current) {
      setStatus('saving');
      setError(null);
    }
    try {
      saved.current = await call('company.set', next);
      if (mounted.current) setStatus('saved');
    } catch (cause) {
      if (mounted.current) {
        setError(errorMessage(cause));
        setStatus('idle');
      }
      return;
    } finally {
      saving.current = false;
    }
    // Typed more while that save was on its way, then left the form or the page: save that too.
    const after = latest.current;
    const away = !mounted.current || !form.current?.contains(document.activeElement);
    if (after && away && !same(cleaned(after), saved.current)) void save();
  }, []);

  // Leaving with unsaved changes (a tab, a page, Ctrl+1–5) saves them.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void save();
    };
  }, [save]);

  // "Saved" fades after a moment.
  useEffect(() => {
    if (status !== 'saved') return;
    const timer = window.setTimeout(() => setStatus('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [status]);

  useHotkey('s', () => void save(), { mod: true, enabled: draft !== null });

  const set = (key: FieldName) => (value: string) => setDraft((current) => (current ? { ...current, [key]: value } : current));
  // The colours field keeps what's typed; the profile keeps the colours it names.
  const [colorText, setColorText] = useState<string | null>(null);
  const colorsTyped = colorText ?? (draft?.colors ?? []).join(', ');

  if (loadError) {
    return (
      <EmptyState icon={TriangleAlert} title="Couldn't load company basics" action={<Button onClick={load}>Try again</Button>}>
        {loadError}
      </EmptyState>
    );
  }

  return (
    <section aria-labelledby="company-title">
      <SectionHeader title="About you">
        Who you are, how you sound and who you serve. Every suite reuses it, so setting up a new one never asks twice.
      </SectionHeader>
      <span id="company-title" className="sr-only">
        About you
      </span>

      {draft === null ? (
        <div aria-busy aria-label="Loading company basics" className="mt-6 flex max-w-[640px] flex-col gap-5">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex flex-col gap-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className={row === 2 ? 'h-24' : 'h-8'} />
            </div>
          ))}
        </div>
      ) : (
        <form
          ref={form}
          noValidate
          className="mt-6 flex max-w-[640px] flex-col gap-5"
          onBlur={() => void save()}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field id="company-name" label="Name">
            <Input id="company-name" value={draft.name} maxLength={200} placeholder="Northwind Studio" onChange={(e) => set('name')(e.target.value)} />
          </Field>
          <Field id="company-website" label="Website">
            <Input
              id="company-website"
              type="url"
              value={draft.website}
              maxLength={500}
              placeholder="https://example.com"
              onChange={(e) => set('website')(e.target.value)}
            />
          </Field>
          <Field
            id="company-description"
            label="What the company does"
            aside={
              draft.description.length > DESCRIPTION_MAX * 0.9
                ? `${formatCount(DESCRIPTION_MAX - draft.description.length)} characters left`
                : undefined
            }
            hint="A few sentences: what you make or offer, and for whom."
          >
            <Textarea
              id="company-description"
              rows={5}
              value={draft.description}
              maxLength={DESCRIPTION_MAX}
              className="max-h-80"
              onChange={(e) => set('description')(e.target.value)}
            />
          </Field>
          <Field id="company-audience" label="Who you serve" hint="Your customers or readers, in a sentence or two.">
            <Textarea id="company-audience" rows={2} value={draft.audience ?? ''} maxLength={2000} onChange={(e) => set('audience')(e.target.value)} />
          </Field>
          <Field id="company-voice" label="Voice" hint="Your tone, and words to use or avoid.">
            <Textarea id="company-voice" rows={2} value={draft.voice ?? ''} maxLength={2000} placeholder="Warm and plain. Say “you”, never “users”." onChange={(e) => set('voice')(e.target.value)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="company-logo" label="Logo" hint="An https link to the image.">
              <Input id="company-logo" type="url" value={draft.logo ?? ''} maxLength={1000} placeholder="https://example.com/logo.png" onChange={(e) => set('logo')(e.target.value)} />
            </Field>
            <Field id="company-colors" label="Brand colours" hint="Hex, separated by commas.">
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  id="company-colors"
                  value={colorsTyped}
                  maxLength={100}
                  placeholder="#0e7c66, #f5a623"
                  onChange={(e) => {
                    setColorText(e.target.value);
                    setDraft((current) => (current ? { ...current, colors: colorsOf(e.target.value) } : current));
                  }}
                />
                {(draft.colors ?? []).map((color) => (
                  <span key={color} aria-hidden title={color} className="size-5 shrink-0 rounded-xs border border-border" style={{ backgroundColor: color }} />
                ))}
              </div>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="company-country" label="Country">
              <Input id="company-country" value={draft.country} maxLength={100} placeholder="Germany" onChange={(e) => set('country')(e.target.value)} />
            </Field>
            <Field id="company-currency" label="Currency">
              <Input
                id="company-currency"
                value={draft.currency}
                maxLength={10}
                placeholder="EUR"
                onChange={(e) => set('currency')(e.target.value.toUpperCase())}
              />
            </Field>
            <Field id="company-language" label="Main language">
              <Input id="company-language" value={draft.language} maxLength={100} placeholder="German" onChange={(e) => set('language')(e.target.value)} />
            </Field>
          </div>

          {error && (
            <Notice
              tone="failed"
              action={
                <Button size="sm" onClick={() => void save()}>
                  Try again
                </Button>
              }
            >
              Couldn't save: {error}
            </Notice>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-4">
            <p className="text-caption text-fg-tertiary">Saves when you click away, or with {saveKeys}.</p>
            {/* The status stays mounted so it can fade out; its words hold until the fade ends. */}
            <p
              role="status"
              className={cn(
                'inline-flex items-center gap-1.5 text-caption text-fg-secondary transition-opacity duration-180 ease-out motion-reduce:duration-120',
                status === 'idle' ? 'opacity-0' : 'opacity-100',
              )}
            >
              <StatusText status={status} />
            </p>
          </div>
        </form>
      )}
    </section>
  );
}

/** Keeps the last words while fading out, so "Saved" doesn't blank before it's gone. */
function StatusText({ status }: { status: Status }) {
  const last = useRef<Exclude<Status, 'idle'>>('saved');
  if (status !== 'idle') last.current = status;
  return last.current === 'saving' ? (
    <>Saving…</>
  ) : (
    <>
      <Check className="size-3.5" strokeWidth={1.75} aria-hidden />
      Saved
    </>
  );
}
