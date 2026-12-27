/**
 * Stored key values taken out of what a dashboard, a step or a script gives back: each value becomes its label
 * (`[NAME]`). Which values to scrub is the caller's (the orchestrator's `createSecrets`).
 */

/** Values to replace, longest first, with what replaces each. */
export type Secrets = ReadonlyArray<{ value: string; label: string }>;

export const NO_SECRETS: Secrets = [];

function scrubText(text: string, secrets: Secrets): string {
  let out = text;
  for (const { value, label } of secrets) if (out.includes(value)) out = out.split(value).join(label);
  return out;
}

/** The value with every secret replaced, walking strings, arrays and plain objects (keys included). Untouched without secrets. */
export function scrub<T>(value: T, secrets: Secrets): T {
  if (secrets.length === 0) return value;
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return scrubText(item, secrets);
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) => [scrubText(key, secrets), walk(entry)]));
    return item;
  };
  return walk(value) as T;
}

/** Where a value may have begun that the text ends in the middle of; the text's end when nowhere. */
function unfinished(text: string, secrets: Secrets, from: number): number {
  let start = text.length;
  for (const { value } of secrets) {
    for (let at = Math.max(from, text.length - value.length + 1); at < start; at++) if (value.startsWith(text.slice(at))) start = at;
  }
  return start;
}

/**
 * `scrub` for text that arrives in pieces, so a value split over them is hidden too. `push` gives back what can be shown
 * or written now: everything, except an end that may be the start of a value, which waits for the next piece. `rest`
 * gives that end once nothing more comes. `secrets` is read at each piece: a key may be connected meanwhile.
 */
export function scrubStream(secrets: () => Secrets): { push(piece: string): string; rest(): string } {
  let held = '';
  return {
    push(piece) {
      const text = held + piece;
      const values = secrets();
      const longest = values[0]?.value.length ?? 0;
      const next = values.map(({ value }) => text.indexOf(value));
      let out = '';
      let from = 0;
      for (;;) {
        // The next whole value, the longest one there (they come longest first).
        let first = -1;
        for (const [index, { value }] of values.entries()) {
          if (next[index]! >= 0 && next[index]! < from) next[index] = text.indexOf(value, from);
          if (next[index]! >= 0 && (first < 0 || next[index]! < next[first]!)) first = index;
        }
        const at = first < 0 ? text.length : next[first]!;
        // Only the end can hold an unfinished one, and a longer value may still begin where a shorter one is whole.
        const begun = text.length - at < longest ? unfinished(text, values, from) : text.length;
        if (first < 0 || begun <= at) {
          held = text.slice(begun);
          return out + text.slice(from, begun);
        }
        out += text.slice(from, at) + values[first]!.label;
        from = at + values[first]!.value.length;
      }
    },
    rest() {
      const end = scrubText(held, secrets());
      held = '';
      return end;
    },
  };
}
