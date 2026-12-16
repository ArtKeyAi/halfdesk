import type { DocumentInfo } from '@halfdesk/types';
import { Button, EmptyState, Notice, Skeleton } from '@halfdesk/ui';
import { useState } from 'react';
import { fileUrl } from '../../client/frame';
import { revealFile } from '../../react/actions';
import { useDocument } from '../../react/files';
import { fileKind, formatNumber } from '../format';
import { DocumentIcon, FolderIcon } from '../icons';
import { Markdown } from '../markdown';
import { errorMessage, revealLabel } from './util';

/** JSON past this many lines folds, with "Show all". */
const JSON_LINES = 40;

const ACRONYMS = new Set(['url', 'id', 'seo', 'api', 'cta', 'faq', 'pdf']);

/** "meta_title" and "metaTitle" read as "Meta title"; "page_url" as "Page URL". */
function fieldLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((word) => (ACRONYMS.has(word) ? word.toUpperCase() : word))
    .join(' ');
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

/** A field's number in full ("1,234,567", "-0.000123"): a document's figure is a fact, not a rounded summary. */
const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 10 });

const isUrl = (value: string) => /^https?:\/\/\S+$/i.test(value);

/** A field's value as the list shows it: unset is an en dash, URLs drop their scheme, numbers use tabular figures. */
function FieldValue({ value }: { value: unknown }) {
  const unset = <span className="text-fg-tertiary">–</span>;
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) return unset;
  if (typeof value === 'number') return <span className="tabular-nums">{number.format(value)}</span>;
  if (typeof value === 'boolean') return <>{value ? 'Yes' : 'No'}</>;
  if (typeof value === 'string' && isUrl(value.trim())) {
    const url = value.trim();
    return (
      <a href={url} target="_blank" rel="noreferrer" title={url} className="block truncate">
        {url.replace(/^https?:\/\//i, '').replace(/\/$/, '')}
      </a>
    );
  }
  const text = Array.isArray(value) && value.every((item) => typeof item !== 'object' || item === null)
    ? value.map(String).join(', ')
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
  return (
    <span title={text} className="line-clamp-3 [overflow-wrap:break-word]">
      {text}
    </span>
  );
}

/** The quiet key-value list of a document's or a bundle item's fields, one pair per row. */
export function FieldList({ fields, hide = [] }: { fields: Record<string, unknown>; hide?: readonly string[] }) {
  const entries = Object.entries(fields).filter(([key]) => !hide.includes(key));
  if (entries.length === 0) return null;
  return (
    <dl className="grid grid-cols-[fit-content(40%)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 select-text">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-label text-fg-tertiary [overflow-wrap:break-word]">{fieldLabel(key)}</dt>
          <dd className="min-w-0 text-body text-fg">
            <FieldValue value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Lines held while a document loads, at the size of what's coming. */
export function DocumentSkeleton() {
  return (
    <div aria-hidden className="flex max-w-[640px] flex-col gap-2.5">
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

function CantShow({ path, reason }: { path: string; reason: string }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-fg-secondary">
        <span className="min-w-0 [overflow-wrap:break-word]">{reason}</span>
        <Button size="sm" variant="ghost" onClick={() => revealFile({ path }).catch((cause: unknown) => setError(errorMessage(cause)))}>
          <FolderIcon aria-hidden />
          {revealLabel}
        </Button>
      </p>
      {error && <Notice tone="failed">Couldn’t show {path}: {error}</Notice>}
    </div>
  );
}

function JsonBody({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  let formatted = text;
  try {
    formatted = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Not JSON after all, or cut short: shown as written.
  }
  const lines = formatted.split('\n');
  const folded = !all && lines.length > JSON_LINES;
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <pre className="w-full overflow-x-auto rounded-sm border border-border bg-bg-subtle p-3 font-mono text-mono text-fg select-text">
        {folded ? lines.slice(0, JSON_LINES).join('\n') : formatted}
      </pre>
      {folded && (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show all {formatNumber(lines.length)} lines
        </Button>
      )}
    </div>
  );
}

/** A document's body as reading text, at most 640px wide: Markdown rendered, JSON formatted, text as written. */
export function DocumentBody({ doc }: { doc: DocumentInfo }) {
  const kind = fileKind(doc.path);
  const json = /\.json$/i.test(doc.path);
  if (kind === 'image') return <img src={fileUrl(doc.path)} alt={doc.path} className="max-h-[70vh] max-w-full rounded-sm border border-border object-contain" />;
  if (kind !== 'markdown' && kind !== 'text') return <CantShow path={doc.path} reason="This kind of file can’t be shown here." />;
  if (!doc.body.trim()) return <p className="text-body text-fg-tertiary">This file is empty.</p>;
  return (
    <div className="flex max-w-[640px] min-w-0 flex-col gap-3">
      {doc.truncated && <Notice>Showing the start of this file. Open it to read the rest.</Notice>}
      {kind === 'markdown' ? (
        <Markdown basePath={doc.path}>{doc.body}</Markdown>
      ) : json ? (
        <JsonBody text={doc.body} />
      ) : (
        <pre className="font-sans text-body whitespace-pre-wrap text-fg select-text [overflow-wrap:break-word]">{doc.body}</pre>
      )}
    </div>
  );
}

/**
 * A document of the suite folder with its fields and its body: the fields first (frontmatter, then `meta.json`, as a
 * quiet key-value list), then the body as reading text. Markdown renders with the frontmatter hidden; JSON shows
 * formatted. It stays current while a run rewrites the file. `<DocumentView path="reports/weekly.md" />`.
 */
export function DocumentView({ path }: { path: string }) {
  const doc = useDocument(path);
  // A file a run hasn't written yet (the suite's reader says `There is no file "…"`) is an empty page, not an error.
  if (doc.error && !doc.data && doc.error.startsWith('There is no file "')) {
    return (
      <EmptyState icon={DocumentIcon} title="Nothing to read yet" className="py-10">
        {`${path} shows here once a run writes it.`}
      </EmptyState>
    );
  }
  if (doc.error && !doc.data) return <CantShow path={path} reason={`Couldn’t read ${path}: ${doc.error}`} />;
  if (!doc.data) return <DocumentSkeleton />;
  return (
    <article className="flex min-w-0 flex-col gap-6">
      {Object.keys(doc.data.fields).length > 0 && (
        <div className="max-w-[640px]">
          <FieldList fields={doc.data.fields} />
        </div>
      )}
      <DocumentBody doc={doc.data} />
    </article>
  );
}
