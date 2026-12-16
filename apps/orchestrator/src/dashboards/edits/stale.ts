import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { listFiles } from '@halfdesk/host';
import { GENERATED_END, GENERATED_START, MANIFEST_FILE, PREFERENCES_FILE, RULES_FILE, splitFrontMatter } from '@halfdesk/suite';
import type { InputField, InputValue, InputValues } from '@halfdesk/types';

/**
 * Whether a parameter save needs an agent: only when the suite's prose still states a changed parameter's old value.
 * Code saves the values themselves (`preferences.md`'s front matter), and every run is told them as "Current
 * settings", so a save needs nothing more unless a file says otherwise in words ("write two posts a week").
 *
 * Conservative on purpose: a false match costs an agent run, a missed one only leaves old wording that each run's
 * "Current settings" still corrects. A line matches when it holds the old value and names the parameter right next to
 * it: its id, or every word of its title that says something ("Posts a week": posts and week), each within a few words
 * of the value ("write two posts a week", "Tone: plain-spoken").
 */

/** A line of the suite that still states an old parameter value. */
export interface StaleLine {
  /** The file, from the suite folder ("agents/writer.md"). */
  file: string;
  line: number;
  text: string;
  /** The parameter's id. */
  parameter: string;
}

const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** Title words that name nothing by themselves ("Posts a week", "Your site"). */
const FILLER = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'each', 'every', 'for', 'from', 'how', 'in', 'is', 'it', 'its', 'my', 'of', 'on', 'or', 'our', 'per', 'the', 'to', 'what', 'with', 'you', 'your']);
/** How many words apart the value and each word of the parameter's name may be. */
const NEAR = 4;
/** The longest text value looked at, the longest line, and the most lines a save lists. */
const MAX_VALUE = 200;
const MAX_LINE = 2000;
export const MAX_STALE_LINES = 40;
const MAX_FILE_BYTES = 512 * 1024;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A word as compared: lowercase, a plural folded to its singular ("posts" reads "post"). */
const fold = (word: string) => {
  const lower = word.toLowerCase();
  return lower.length > 3 && lower.endsWith('s') && !lower.endsWith('ss') ? lower.slice(0, -1) : lower;
};
/** The words of a text, where each starts. */
const tokens = (text: string) => [...text.matchAll(/[a-z0-9]+/gi)].map((match) => ({ word: fold(match[0]), at: match.index }));

/** A number in figures or, up to twelve, in words. */
const ANY_NUMBER = `(?:\\d+|\\b(?:${NUMBER_WORDS.filter(Boolean).join('|')}))`;

/**
 * How an old value is written in prose, as a pattern, or null when it can't be hard-coded: not set, empty, a toggle, or
 * a long text. A number is itself, not part of a bigger one ("12", "2.5", "2,000") or of a range ("3-5", "two or
 * three"), or for 1 to 12 its word too.
 */
export function valuePattern(value: InputValue | null | undefined): RegExp | null {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  const text = String(value).trim();
  if (!text || text.length > MAX_VALUE || /[\r\n]/.test(text)) return null;
  if (typeof value === 'number' || /^\d+$/.test(text)) {
    const number = Number(text);
    const word = Number.isInteger(number) ? NUMBER_WORDS[number] : undefined;
    const range = { before: `(?<!${ANY_NUMBER}\\s*(?:[-–]|to|or)\\s*)`, after: `(?!\\s*(?:[-–]|to|or)\\s*${ANY_NUMBER}\\b)` };
    const forms = [`(?<![\\w.,])${escape(text)}(?![\\w]|[.,]\\d)`, ...(word ? [`\\b${word}\\b`] : [])];
    return new RegExp(forms.map((form) => `${range.before}${form}${range.after}`).join('|'), 'gi');
  }
  return new RegExp(`(?<![\\w-])${escape(text)}(?![\\w-])`, 'gi');
}

/**
 * Whether a line states the parameter's old value. The value must have the parameter's name next to it, and it doesn't
 * count:
 * - as a list's number ("2. Write the outline");
 * - as a default, which a saved value doesn't change ("the `stalled_days` parameter (default 14)");
 * - in a line that names another of a choice's options, which describes the choices ("short about 900 words, standard
 *   about 1,500").
 */
export function statesValue(line: string, field: Pick<InputField, 'id' | 'title' | 'options'>, old: InputValue | null | undefined): boolean {
  const pattern = valuePattern(old);
  if (!pattern || line.length > MAX_LINE) return false;
  const text = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '');
  if (field.options.some((option) => option !== String(old) && valuePattern(option)?.test(text))) return false;
  const words = tokens(text);
  // The words a match covers: from the first that starts in it to the last.
  const span = (from: number, to: number): [number, number] => {
    const first = words.findIndex((word) => word.at >= from);
    const end = words.findIndex((word) => word.at >= to);
    return [first, (end === -1 ? words.length : end) - 1];
  };
  const near = ([start, end]: [number, number], at: number) => (at < start ? start - at : at - end) <= NEAR;
  const values = [...text.matchAll(pattern)]
    .map((match) => span(match.index, match.index + match[0].length))
    .filter(([start]) => start >= 0 && !words.slice(Math.max(0, start - 2), start).some((word) => word.word === 'default'));
  if (values.length === 0) return false;
  const ids = [...text.matchAll(new RegExp(`\\b${escape(field.id)}\\b`, 'gi'))].map((match) => span(match.index, match.index + match[0].length));
  const wanted = [...new Set(tokens(field.title).map((word) => word.word))].filter((word) => word.length > 2 && !FILLER.has(word));
  return values.some(
    (value) =>
      ids.some(([start]) => near(value, start)) ||
      (wanted.length > 0 && wanted.every((name) => words.some((word, index) => word.word === name && near(value, index)))),
  );
}

/** The suite's prose, line by line: what an agent would have to reword. Never front matter, a generated part or the parameters themselves. */
function proseLines(folder: string): Array<{ file: string; lines: Array<{ line: number; text: string }> }> {
  const read = (file: string): string | null => {
    const path = join(folder, file);
    try {
      return existsSync(path) && statSync(path).size <= MAX_FILE_BYTES ? readFileSync(path, 'utf8') : null;
    } catch {
      return null;
    }
  };
  const numbered = (text: string) => text.split(/\r?\n/).map((line, index) => ({ line: index + 1, text: line }));
  const out: Array<{ file: string; lines: Array<{ line: number; text: string }> }> = [];

  const agents = read(RULES_FILE);
  if (agents !== null) {
    let generated = false;
    const lines = numbered(agents).filter(({ text }) => {
      if (text.includes(GENERATED_START)) generated = true;
      const keep = !generated;
      if (text.includes(GENERATED_END)) generated = false;
      return keep;
    });
    out.push({ file: RULES_FILE, lines });
  }
  const preferences = read(PREFERENCES_FILE)?.replace(/^\uFEFF/, '');
  if (preferences !== undefined) {
    // Its body only: the front matter holds the values code writes.
    const { yaml, body } = splitFrontMatter(preferences);
    const skipped = yaml === null ? 0 : preferences.slice(0, preferences.length - body.length).split(/\r?\n/).length - 1;
    out.push({ file: PREFERENCES_FILE, lines: numbered(preferences).filter(({ line }) => line > skipped) });
  }
  // suite.yaml: only what its workflows and actions say, never `parameters:` and their defaults.
  const manifest = read(MANIFEST_FILE);
  if (manifest !== null) {
    let key: string | null = null;
    const lines = numbered(manifest).filter(({ text }) => {
      const top = /^([A-Za-z_][\w-]*)\s*:/.exec(text);
      if (top) {
        key = top[1]!;
        return false;
      }
      return key === 'workflows' || key === 'actions';
    });
    out.push({ file: MANIFEST_FILE, lines });
  }
  let files: string[] = [];
  try {
    files = [...listFiles(folder, 'agents/*.md'), ...listFiles(folder, 'skills/**')].map((file) => file.path).filter((path) => /\.(md|txt)$/i.test(path));
  } catch {
    files = [];
  }
  for (const file of files) {
    const text = read(file);
    if (text !== null) out.push({ file, lines: numbered(text) });
  }
  return out;
}

/**
 * The lines of the suite that still state a changed parameter's old value, at most `MAX_STALE_LINES`. Empty: code
 * saves the values alone. A parameter that had no value can't be written anywhere, so it never needs an agent.
 */
export function staleLines(folder: string, fields: InputField[], saved: InputValues, values: InputValues): StaleLine[] {
  const changed = fields.filter((field) => values[field.id] !== saved[field.id] && valuePattern(saved[field.id]) !== null);
  if (changed.length === 0) return [];
  const found: StaleLine[] = [];
  for (const { file, lines } of proseLines(folder)) {
    for (const { line, text } of lines) {
      const field = changed.find((item) => statesValue(text, item, saved[item.id]));
      if (field) found.push({ file, line, text: text.trim(), parameter: field.id });
      if (found.length >= MAX_STALE_LINES) return found;
    }
  }
  return found;
}
