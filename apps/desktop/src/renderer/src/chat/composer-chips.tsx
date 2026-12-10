import type { ChatFile, ChatRef } from '@halfdesk/types';
import { FileIcon, FileText, ImageIcon, Play, Rows3, Workflow, X, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@halfdesk/ui';

/**
 * The small chips for what goes with a message: an @mention (`ChatRef`) or a file. The composer shows them above the
 * message box, removable; the transcript shows them under the message they went with.
 */

const refIcons: Record<ChatRef['type'], LucideIcon> = { suite: Workflow, file: FileText, record: Rows3, run: Play };

const refKinds: Record<ChatRef['type'], string> = { suite: 'Suite', file: 'File', record: 'Record', run: 'Run' };

/** One ref, whatever its label: the same suite, file, record or run is mentioned once. */
export function refKey(ref: ChatRef): string {
  switch (ref.type) {
    case 'suite':
      return `suite:${ref.suiteId}`;
    case 'file':
      return `file:${ref.suiteId}:${ref.path}`;
    case 'record':
      return `record:${ref.suiteId}:${ref.collection}:${ref.id}`;
    case 'run':
      return `run:${ref.runId}`;
  }
}

export function RefChip({ value, onRemove }: { value: ChatRef; onRemove?: () => void }) {
  const Icon = refIcons[value.type];
  return (
    <Chip label={value.label} title={`${refKinds[value.type]}: ${value.label}`} onRemove={onRemove} lead={<Icon className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />} />
  );
}

/** A file the composer holds: a thumbnail for an image it can show, else an icon. */
export function AttachmentChip({ name, image, preview, onRemove }: { name: string; image: boolean; preview: string | null; onRemove?: () => void }) {
  const lead = preview ? (
    <img src={preview} alt="" className="size-4 shrink-0 rounded-[3px] object-cover" draggable={false} />
  ) : (
    <FileLead image={image} />
  );
  return <Chip label={name} title={name} onRemove={onRemove} lead={lead} />;
}

/** A file a sent message carried, as the transcript keeps it. */
export function FileChip({ file }: { file: ChatFile }) {
  return <Chip label={file.name} title={file.path} lead={<FileLead image={file.image} />} />;
}

function FileLead({ image }: { image: boolean }) {
  const Icon = image ? ImageIcon : FileIcon;
  return <Icon className="size-3.5 shrink-0 text-fg-tertiary" strokeWidth={1.75} aria-hidden />;
}

function Chip({ label, title, lead, onRemove }: { label: string; title: string; lead: ReactNode; onRemove?: (() => void) | undefined }) {
  return (
    <span
      title={title}
      className={cn(
        'appear inline-flex h-6 max-w-[220px] min-w-0 items-center gap-1.5 rounded-xs border border-border bg-bg-subtle pl-1.5 text-caption text-fg-secondary',
        onRemove ? 'pr-0.5' : 'pr-2',
      )}
    >
      {lead}
      <span className="min-w-0 truncate">{label}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          onClick={onRemove}
          // Keeps the caret where it is in the message box.
          onMouseDown={(event) => event.preventDefault()}
          className="grid size-5 shrink-0 place-items-center rounded-[3px] text-fg-tertiary transition-colors duration-120 ease-out hover:bg-bg-emphasis hover:text-fg"
        >
          <X className="size-3" strokeWidth={1.75} aria-hidden />
        </button>
      )}
    </span>
  );
}
