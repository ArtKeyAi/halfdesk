import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { PromptImage } from '@halfdesk/agents';
import type { ChatAttachment, ChatFile } from '@halfdesk/types';
import { INLINE_TEXT_LIMIT } from './refs';

/**
 * M9 attachments: files dropped or pasted into the message box. Pasted bytes are saved in the chat's folder first;
 * images go to the agent as images where it takes them, other files by path, with small text files inline.
 */

/** Pasted bytes are refused past this size. */
export const PASTE_LIMIT = 10 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MIME_EXTENSIONS: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };

const imageMime = (path: string): string | null => IMAGE_TYPES[extname(path).toLowerCase()] ?? null;

/** A name safe on every platform, and short: Windows limits path length. */
function safeName(name: string, mime: string | null): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(-60) || 'file';
  const extension = mime ? MIME_EXTENSIONS[mime] : undefined;
  return extension && !imageMime(cleaned) ? `${cleaned}${extension}` : cleaned;
}

/** The message's files: a path must be a file that exists; pasted bytes are saved under `<chat folder>/files/`. */
export async function saveAttachments(chatDir: string, attachments: readonly ChatAttachment[]): Promise<ChatFile[]> {
  const files: ChatFile[] = [];
  for (const attachment of attachments) {
    if ('path' in attachment) {
      const stats = await stat(attachment.path).catch(() => null);
      if (!stats?.isFile()) throw new Error(`"${attachment.name}" isn't there any more (${attachment.path}).`);
      files.push({ name: attachment.name, path: attachment.path, size: stats.size, image: imageMime(attachment.path) !== null });
      continue;
    }
    const data = Buffer.from(attachment.data, 'base64');
    if (data.length > PASTE_LIMIT) throw new Error(`"${attachment.name}" is over 10 MB. Save it as a file and attach that instead.`);
    const dir = join(chatDir, 'files');
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${randomUUID().slice(0, 8)}-${safeName(attachment.name, attachment.mime)}`);
    await writeFile(path, data);
    files.push({ name: attachment.name, path, size: data.length, image: imageMime(path) !== null });
  }
  return files;
}

/** A small file without NUL bytes reads as text. */
async function smallText(file: ChatFile): Promise<string | null> {
  if (file.size > INLINE_TEXT_LIMIT) return null;
  const data = await readFile(file.path).catch(() => null);
  return data && !data.includes(0) ? data.toString('utf8') : null;
}

/** What goes to the agent: images as images when it takes them, and an app note for the rest. */
export async function forAgent(files: readonly ChatFile[], takesImages: boolean): Promise<{ images: PromptImage[]; note: string | null }> {
  const images: PromptImage[] = [];
  const lines: string[] = [];
  for (const file of files) {
    const mime = file.image ? imageMime(file.path) : null;
    if (mime && takesImages) {
      images.push({ path: file.path, mime });
      continue;
    }
    const text = mime ? null : await smallText(file);
    lines.push(text === null ? `- ${file.name}: ${file.path}` : `- ${file.name} (${file.path}):\n\`\`\`\n${text}\n\`\`\``);
  }
  return { images, note: lines.length > 0 ? `The user attached these files:\n${lines.join('\n')}` : null };
}
