/** The Halfdesk mark, the website's logo (`logo/halfdesk-mark.svg`): two halves of a desk that lock together. */
export function HalfdeskMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 256 256" fill="currentColor" aria-hidden className={className}>
      <path d="M16 40A24 24 0 0 1 40 16L56 16A24 24 0 0 1 80 40L80 96A48 48 0 0 0 128 144A16 16 0 0 1 144 160L144 216A24 24 0 0 1 120 240L40 240A24 24 0 0 1 16 216Z" />
      <path d="M112 40A24 24 0 0 1 136 16L216 16A24 24 0 0 1 240 40L240 216A24 24 0 0 1 216 240L200 240A24 24 0 0 1 176 216L176 160A48 48 0 0 0 128 112A16 16 0 0 1 112 96Z" />
    </svg>
  );
}
