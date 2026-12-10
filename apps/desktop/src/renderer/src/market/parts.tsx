import type { MarketPublisherRef, MarketRating, MarketSuiteCard, MediaId, PublisherBadge } from '@halfdesk/types';
import { ArrowDownToLine, BadgeCheck, CircleCheck, Star } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn, formatCount, Skeleton, Tooltip, TooltipContent, TooltipTrigger } from '@halfdesk/ui';
// Main's own module, so a suite without its own icon gets the same letter-on-colour tile as the AI Suites list.
import { iconColour, iconLetter } from '../../../main/suite-icon';
import { useMedia } from './store';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const oneDecimal = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** "18.2K installs", "1 install", "No installs yet". */
export function installsLabel(installs: number): string {
  if (installs === 0) return 'No installs yet';
  return `${installs < 10_000 ? formatCount(installs) : compact.format(installs)} ${installs === 1 ? 'install' : 'installs'}`;
}

export function averageLabel(average: number): string {
  return oneDecimal.format(average);
}

const iconSizes = {
  20: 'size-5 rounded-xs text-[11px]',
  // The AI Suites list's size (`SuiteIcon`), for an install's tile there.
  24: 'size-6 rounded-sm text-[13px]',
  32: 'size-8 rounded-sm text-[15px]',
  40: 'size-10 rounded-md text-[17px]',
  56: 'size-14 rounded-lg text-[24px]',
} as const;

/**
 * A suite's icon: its own image from the marketplace, else its initial in white on its identity colour, as on the
 * AI Suites list (DESIGN.md: the Only Colour Rule's one exception). The tile is there from the first frame, so nothing
 * moves when the image arrives; the image fades in over it.
 */
export function MarketIcon({ slug, name, icon, size }: { slug: string; name: string; icon: MediaId | null; size: keyof typeof iconSizes }) {
  const url = useMedia(icon);
  const [broken, setBroken] = useState(false);
  return (
    <span
      aria-hidden
      style={icon ? undefined : { backgroundColor: iconColour(slug), color: '#FFFFFF' }}
      className={cn('relative flex shrink-0 items-center justify-center overflow-hidden leading-none font-semibold select-none', iconSizes[size], icon && 'bg-bg-muted')}
    >
      {!icon && iconLetter(name)}
      {url && !broken && (
        <img
          src={url}
          alt=""
          draggable={false}
          onError={() => setBroken(true)}
          className="absolute inset-0 size-full object-cover transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120"
        />
      )}
    </span>
  );
}

/** A publisher's picture, square like every non-status shape; their initial on `bg-emphasis` without one. */
export function PublisherAvatar({ name, avatar, size }: { name: string; avatar: MediaId | null; size: 20 | 56 }) {
  const url = useMedia(avatar);
  const [broken, setBroken] = useState(false);
  return (
    <span
      aria-hidden
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden bg-bg-emphasis leading-none font-semibold text-fg-secondary select-none',
        size === 20 ? 'size-5 rounded-xs text-[11px]' : 'size-14 rounded-lg text-[24px]',
      )}
    >
      {iconLetter(name)}
      {url && !broken && (
        <img
          src={url}
          alt=""
          draggable={false}
          onError={() => setBroken(true)}
          className="absolute inset-0 size-full object-cover transition-opacity duration-180 ease-out starting:opacity-0 motion-reduce:duration-120"
        />
      )}
    </span>
  );
}

export const badgeWords: Record<PublisherBadge, { word: string; meaning: string }> = {
  official: { word: 'Official', meaning: 'Made and kept up to date by Halfdesk.' },
  verified: { word: 'Verified', meaning: 'Halfdesk checked who this publisher is, and published it for them with credit.' },
};

/**
 * Official (Halfdesk's own) or Verified (an outside author whose identity was checked): a glyph and a word, greyscale
 * like everything without a state. `compact` keeps the glyph alone, with the word in a tooltip and to screen readers.
 */
export function BadgeMark({ badge, compact = false, className }: { badge: PublisherBadge | null; compact?: boolean; className?: string }) {
  if (!badge) return null;
  const Icon = badge === 'official' ? BadgeCheck : CircleCheck;
  const { word, meaning } = badgeWords[badge];
  const mark = (
    <span className={cn('inline-flex shrink-0 items-center gap-1 align-middle text-fg-secondary', className)}>
      <Icon className={cn('shrink-0', compact ? 'size-3.5' : 'size-4', badge === 'official' ? 'text-fg' : 'text-fg-secondary')} strokeWidth={1.75} aria-hidden />
      {compact ? <span className="sr-only">{word}</span> : <span className={cn('text-caption', badge === 'official' && 'font-medium text-fg')}>{word}</span>}
    </span>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={compact ? undefined : 0} className="inline-flex rounded-xs">
          {mark}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[280px]">
        {compact ? `${word}. ` : ''}
        {meaning}
      </TooltipContent>
    </Tooltip>
  );
}

/** The publisher's name and badge glyph, as one line that truncates the name first. */
export function PublisherLine({ publisher, className }: { publisher: MarketPublisherRef; className?: string }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-1', className)}>
      <span dir="auto" className="min-w-0 truncate">
        {publisher.name}
      </span>
      <BadgeMark badge={publisher.badge} compact />
    </span>
  );
}

/**
 * Five stars filled to the average, in `fg` over `border-strong`: a rating is a measure, not a state, so it has no hue
 * (amber would read as "waiting for you").
 */
export function Stars({ value, size = 12, className }: { value: number; size?: 12 | 14 | 16; className?: string }) {
  const box = size === 12 ? 'size-3' : size === 14 ? 'size-3.5' : 'size-4';
  const row = (filled: boolean) =>
    Array.from({ length: 5 }, (_, i) => (
      <Star key={i} className={cn(box, 'shrink-0', filled ? 'fill-fg text-fg' : 'fill-bg-emphasis text-bg-emphasis')} strokeWidth={1.5} aria-hidden />
    ));
  return (
    <span aria-hidden className={cn('relative inline-flex shrink-0 gap-px', className)}>
      {row(false)}
      <span className="absolute inset-y-0 left-0 flex gap-px overflow-hidden" style={{ width: `${Math.max(0, Math.min(5, value)) * 20}%` }}>
        {row(true)}
      </span>
    </span>
  );
}

/** Installs in a meta line: a download glyph and a compact count ("18.2K"), the full number to screen readers and on hover. */
export function InstallsShort({ installs }: { installs: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums" title={installsLabel(installs)} aria-label={installsLabel(installs)}>
      <ArrowDownToLine className="size-3 text-fg-tertiary" strokeWidth={1.75} aria-hidden />
      {installs < 10_000 ? formatCount(installs) : compact.format(installs)}
    </span>
  );
}

/** "4.7 ★ (312)" in a row's meta line; "No ratings" with none. */
export function RatingShort({ rating }: { rating: MarketRating }) {
  if (rating.count === 0) return <span className="whitespace-nowrap">No ratings</span>;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums" aria-label={`Rated ${averageLabel(rating.average)} out of 5 by ${formatCount(rating.count)}`}>
      <Star className="size-3 fill-fg-secondary text-fg-secondary" strokeWidth={1.5} aria-hidden />
      {averageLabel(rating.average)}
      <span className="text-fg-tertiary">({rating.count < 10_000 ? formatCount(rating.count) : compact.format(rating.count)})</span>
    </span>
  );
}

/**
 * A suite in a grid: a cell of a ruled grid, not a floating card (DESIGN.md "Marketplace"): its icon, name, two lines
 * of tagline, then the publisher with its badge, rating and installs. The whole cell is one button, so Enter opens it.
 */
export function SuiteCell({ suite, onOpen }: { suite: MarketSuiteCard; onOpen: (slug: string, instant: boolean) => void }) {
  return (
    // The last cell has no rule on its right: in a short last row it would stand beside empty space.
    <li className="min-w-0 border-r border-b border-border last:border-r-0">
      <button
        type="button"
        onClick={(event) => onOpen(suite.slug, event.detail === 0)}
        className="flex h-full w-full min-w-0 gap-3 px-4 py-3.5 text-left transition-colors duration-120 ease-out hover:bg-bg-muted focus-visible:-outline-offset-2"
      >
        <MarketIcon slug={suite.slug} name={suite.name} icon={suite.icon} size={40} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span dir="auto" className="truncate text-body font-medium text-fg" title={suite.name}>
            {suite.name}
          </span>
          <span dir="auto" className="mt-0.5 line-clamp-2 min-h-10 text-body text-fg-secondary [overflow-wrap:anywhere]" title={suite.tagline}>
            {suite.tagline}
          </span>
          <span className="mt-2 flex min-w-0 items-center gap-2 text-caption text-fg-tertiary">
            <PublisherLine publisher={suite.publisher} className="text-fg-secondary" />
            <span aria-hidden>·</span>
            <RatingShort rating={suite.rating} />
            <span aria-hidden>·</span>
            <InstallsShort installs={suite.installs} />
          </span>
        </span>
      </button>
    </li>
  );
}

/** The ruled grid: one column in a narrow window, two from 600px of room, three from 960px. */
export function SuiteGrid({ label, children, busy }: { label: string; children: ReactNode; busy?: boolean }) {
  return (
    <div className="@container overflow-hidden border-t border-border">
      <ul aria-label={label} aria-busy={busy || undefined} className="-mr-px grid grid-cols-1 @min-[600px]:grid-cols-2 @min-[960px]:grid-cols-3">
        {children}
      </ul>
    </div>
  );
}

/** A bar in a box of its text's line height, so a skeleton has the height of what's coming. */
export function SkeletonLine({ box, bar }: { box: string; bar: string }) {
  return (
    <span className={cn('flex items-center', box)}>
      <Skeleton className={bar} />
    </span>
  );
}

/** A cell's space while it loads, line for line: the name, two lines of tagline and the meta line. */
export function SuiteCellSkeleton() {
  return (
    <li aria-hidden className="flex gap-3 border-r border-b border-border px-4 py-3.5 last:border-r-0">
      <Skeleton className="size-10 shrink-0 rounded-md" />
      <span className="flex min-w-0 flex-1 flex-col">
        <SkeletonLine box="h-5" bar="h-3.5 w-32" />
        <SkeletonLine box="mt-0.5 h-5" bar="h-3 w-full" />
        <SkeletonLine box="h-5" bar="h-3 w-3/4" />
        <SkeletonLine box="mt-2 h-4" bar="h-3 w-40" />
      </span>
    </li>
  );
}
