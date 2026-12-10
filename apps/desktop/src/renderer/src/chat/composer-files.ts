import type { ChatAttachment } from '@halfdesk/types';
import { formatBytes } from '@halfdesk/ui';
import { useCallback, useRef, useState } from 'react';
import { pathForFile } from '@/lib/api';

/**
 * Files for the next message (M9): picked, dropped or pasted. A file on this computer goes by its path (main gives it
 * for a dropped or picked file); pasted bytes (a screenshot) go as base64, which the app saves in the chat's folder.
 */

/** The most files one message takes (`chat.send`). */
export const MAX_ATTACHMENTS = 10;
/** The most pasted bytes one file may have (`ChatAttachment`'s 14,000,000 base64 characters). */
const MAX_PASTED = 10 * 1024 * 1024;

export interface Attachment {
  id: string;
  name: string;
  image: boolean;
  /** A small thumbnail of an image, as a data URL (the window's policy allows no blob: images). */
  preview: string | null;
  payload: ChatAttachment;
}

let nextId = 0;

/** A file as the next message carries it, or why it can't go. */
async function toAttachment(file: File): Promise<Attachment | string> {
  const name = (file.name || (file.type.startsWith('image/') ? 'Pasted image' : 'Pasted file')).slice(0, 255);
  const image = file.type.startsWith('image/');
  const path = pathForFile(file);
  let payload: ChatAttachment;
  if (path) {
    payload = { name, path };
  } else {
    if (file.size > MAX_PASTED) return `“${name}” is ${formatBytes(file.size)}. Pasted files can be 10 MB at most: drop it from its folder instead.`;
    payload = { name, mime: (file.type || 'application/octet-stream').slice(0, 100), data: await base64(file) };
  }
  return { id: `a${++nextId}`, name, image, preview: image ? await thumbnail(file) : null, payload };
}

/** The image cropped to a 32px square (a 16px chip on a 2x screen), or null when it can't be read. */
async function thumbnail(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = 32;
    const scale = Math.max(size / bitmap.width, size / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) return null;
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    context.drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height);
    bitmap.close();
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error(`Couldn't read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

/** The composer's files: add (each says why if it can't go), remove, and clear once a message went. */
export function useAttachments(onProblem: (text: string) => void) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const current = useRef(attachments);
  current.current = attachments;

  const add = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      const room = MAX_ATTACHMENTS - current.current.length;
      if (room <= 0) {
        onProblem(`A message can carry ${MAX_ATTACHMENTS} files at most.`);
        return;
      }
      const taken = files.slice(0, room);
      const results = await Promise.all(taken.map((file) => toAttachment(file).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))));
      const added = results.filter((result): result is Attachment => typeof result !== 'string');
      const problems = results.filter((result): result is string => typeof result === 'string');
      if (files.length > room) problems.push(`A message can carry ${MAX_ATTACHMENTS} files at most, so ${files.length - room} were left out.`);
      // Files added meanwhile count too.
      setAttachments((list) => [...list, ...added.slice(0, Math.max(0, MAX_ATTACHMENTS - list.length))]);
      if (problems.length) onProblem(problems.join(' '));
    },
    [onProblem],
  );

  const remove = useCallback((id: string) => setAttachments((list) => list.filter((attachment) => attachment.id !== id)), []);

  /** After a send: only what went is cleared, so a file added while it was on its way stays. */
  const clear = useCallback((sent: Attachment[]) => {
    const ids = new Set(sent.map((attachment) => attachment.id));
    setAttachments((list) => list.filter((attachment) => !ids.has(attachment.id)));
  }, []);

  return { attachments, add, remove, clear };
}

/** Files on a drag, a drop or a paste, if it carries any. */
export const filesOf = (data: DataTransfer | null): File[] => Array.from(data?.files ?? []);

/** Whether a drag carries files (its files can't be read until the drop). */
export const dragsFiles = (data: DataTransfer | null): boolean => Boolean(data?.types.includes('Files'));
