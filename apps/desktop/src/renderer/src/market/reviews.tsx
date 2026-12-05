import type { MarketRating, MarketReview, MarketSlug } from '@halfdesk/types';
import { Star } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Button,
  cn,
  formatAgo,
  formatCount,
  LoadingButton,
  Notice,
  Skeleton,
  Textarea,
} from '@halfdesk/ui';
import { call, errorMessage } from '@/lib/data';
import { averageLabel, Stars } from './parts';

const starWords = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

/**
 * Ratings and reviews: the average, then this machine's own rating when the suite is installed here (stars and an
 * optional review; rating again replaces it), then the reviews, ten at a time. The owner hides a review on the
 * website's admin page, never from the app.
 */
export function Reviews({
  slug,
  rating,
  installed,
  mine,
  onRated,
}: {
  slug: MarketSlug;
  rating: MarketRating;
  /** Only an installed suite can be rated. */
  installed: boolean;
  mine: { stars: number; text: string } | null;
  onRated: (rating: MarketRating, mine: { stars: number; text: string }) => void;
}) {
  const [reviews, setReviews] = useState<MarketReview[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setError(null);
    call('market.reviews', { slug }).then(
      (list) => {
        if (!live) return;
        setReviews(list.reviews);
        setNext(list.next);
      },
      (cause: unknown) => live && setError(errorMessage(cause)),
    );
    return () => {
      live = false;
    };
  }, [slug, attempt]);

  const more = () => {
    if (!next) return;
    setLoadingMore(true);
    call('market.reviews', { slug, cursor: next }).then(
      (list) => {
        setReviews((current) => [...(current ?? []), ...list.reviews.filter((r) => !current?.some((c) => c.id === r.id))]);
        setNext(list.next);
        setLoadingMore(false);
      },
      (cause: unknown) => {
        setError(errorMessage(cause));
        setLoadingMore(false);
      },
    );
  };

  return (
    <section aria-labelledby="suite-reviews">
      <h3 id="suite-reviews" className="text-title-sm text-fg">
        Ratings and reviews
      </h3>
      <div className="mt-2 flex items-center gap-3">
        {rating.count > 0 ? (
          <>
            <span className="text-title text-fg tabular-nums">{averageLabel(rating.average)}</span>
            <span className="flex flex-col gap-0.5">
              <Stars value={rating.average} size={14} />
              <span className="text-caption text-fg-tertiary tabular-nums">
                {rating.count === 1 ? '1 rating' : `${formatCount(rating.count)} ratings`}
              </span>
            </span>
          </>
        ) : (
          <p className="text-body text-fg-secondary">No ratings yet.</p>
        )}
      </div>

      {installed && (
        <RateForm
          slug={slug}
          mine={mine}
          onRated={(next, mineNow) => {
            onRated(next, mineNow);
            setAttempt((n) => n + 1);
          }}
        />
      )}

      {error && (
        <Notice tone="failed" className="mt-4" action={<Button size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}>
          {error}
        </Notice>
      )}

      {reviews === null ? (
        !error && (
          <ul aria-hidden className="mt-5 border-t border-border">
            {[0, 1].map((i) => (
              <li key={i} className="flex flex-col gap-2 border-b border-border py-3.5">
                <Skeleton className="h-3 w-40" />
                <Skeleton className="h-3.5 w-full max-w-[520px]" />
              </li>
            ))}
          </ul>
        )
      ) : reviews.length === 0 ? (
        rating.count > 0 && <p className="mt-4 text-body text-fg-secondary">The ratings so far came without a written review.</p>
      ) : (
        <ul aria-label="Reviews" className="mt-5 border-t border-border">
          {reviews.map((review) => (
            <li key={review.id} className="flex items-start gap-4 border-b border-border py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-fg-tertiary tabular-nums">
                  <span className="sr-only">{review.stars} out of 5 stars</span>
                  <Stars value={review.stars} />
                  <span>Version {review.version}</span>
                  <span aria-hidden>·</span>
                  <span>{formatAgo(review.createdAt)}</span>
                </div>
                {review.text ? (
                  <ReviewText text={review.text} />
                ) : (
                  <p className="mt-1.5 text-body text-fg-tertiary">A rating without a review.</p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {next && (
        <div className="mt-4">
          <LoadingButton size="sm" loading={loadingMore} onClick={more}>
            Show more reviews
          </LoadingButton>
        </div>
      )}
    </section>
  );
}

/** A review's text, folded to six lines with "Show all" when it's longer. */
function ReviewText({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <>
      <p ref={ref} dir="auto" className={cn('mt-1.5 max-w-[640px] text-body whitespace-pre-line text-fg [overflow-wrap:anywhere]', !open && 'line-clamp-6')}>
        {text}
      </p>
      {(long || open) && (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1 rounded-xs text-caption text-fg-secondary underline underline-offset-2 hover:text-fg">
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </>
  );
}

/** This machine's rating: five stars (arrow keys move, like any radio group) and an optional review. */
function RateForm({ slug, mine, onRated }: { slug: MarketSlug; mine: { stars: number; text: string } | null; onRated: (rating: MarketRating, mine: { stars: number; text: string }) => void }) {
  const id = useId();
  const [stars, setStars] = useState(mine?.stars ?? 0);
  const [hover, setHover] = useState(0);
  const [text, setText] = useState(mine?.text ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const changed = stars !== (mine?.stars ?? 0) || text !== (mine?.text ?? '');

  const pick = (value: number) => {
    setStars(value);
    setSaved(false);
  };
  const onKey = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const value = Math.min(5, Math.max(1, (stars || 0) + step));
    pick(value);
    buttons.current[value - 1]?.focus();
  };

  const submit = async () => {
    if (!stars || saving) return;
    setSaving(true);
    setError(null);
    try {
      const rating = await call('market.rate', { slug, stars, text: text.trim() });
      onRated(rating, { stars, text: text.trim() });
      setSaved(true);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const shown = hover || stars;
  return (
    <div className="mt-5 max-w-[640px] rounded-md border border-border p-4">
      <p id={`${id}-label`} className="text-body font-medium text-fg">
        {mine ? 'Your rating' : 'Rate this suite'}
      </p>
      <div className="mt-2 flex items-center gap-3">
        <div role="radiogroup" aria-labelledby={`${id}-label`} className="flex" onPointerLeave={() => setHover(0)} onKeyDown={onKey}>
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              ref={(el) => {
                buttons.current[value - 1] = el;
              }}
              type="button"
              role="radio"
              aria-checked={stars === value}
              aria-label={`${value} ${value === 1 ? 'star' : 'stars'}, ${starWords[value]}`}
              tabIndex={stars ? (stars === value ? 0 : -1) : value === 1 ? 0 : -1}
              onPointerEnter={() => setHover(value)}
              onClick={() => pick(value)}
              className="pressable flex size-7 items-center justify-center rounded-xs"
            >
              <Star
                className={cn('size-5 transition-colors duration-120 ease-out', value <= shown ? 'fill-fg text-fg' : 'fill-transparent text-border-strong')}
                strokeWidth={1.5}
                aria-hidden
              />
            </button>
          ))}
        </div>
        <span className="text-caption text-fg-secondary" aria-live="polite">
          {shown ? starWords[shown] : 'Pick 1 to 5 stars'}
        </span>
      </div>
      <label htmlFor={`${id}-text`} className="mt-3 block text-label text-fg">
        Review <span className="font-normal text-fg-tertiary">(optional)</span>
      </label>
      <Textarea
        id={`${id}-text`}
        dir="auto"
        value={text}
        maxLength={2000}
        placeholder="What did it do well, and what should it do better?"
        onChange={(event) => {
          setText(event.target.value);
          setSaved(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void submit();
        }}
        className="mt-1.5 min-h-16"
      />
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <LoadingButton size="sm" loading={saving} disabled={!stars || (!changed && Boolean(mine))} onClick={() => void submit()}>
          {mine ? 'Update rating' : 'Rate'}
        </LoadingButton>
        <p className="min-w-0 flex-1 text-caption text-fg-tertiary" aria-live="polite">
          {saved ? 'Thanks. Your rating is in.' : mine ? 'Rating again replaces your rating.' : 'Sent with a random key made on this computer: no name and no account.'}
        </p>
        {text.length > 1800 && <span className="text-caption text-fg-tertiary tabular-nums">{formatCount(2000 - text.length)} left</span>}
      </div>
      {error && (
        <Notice tone="failed" className="mt-3">
          Couldn’t send your rating: {error}
        </Notice>
      )}
    </div>
  );
}
