import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { PromptImage } from './adapter';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** An image's bytes as base64, for agents that take images inline. */
export interface ImageData extends PromptImage {
  data: string;
}

/** Refuses an image that isn't a readable file or is over 10 MB, before anything is sent. */
async function checkImage(image: PromptImage): Promise<void> {
  const info = await stat(image.path).catch(() => null);
  if (!info?.isFile()) throw new Error(`Couldn't read the image ${basename(image.path)}.`);
  if (info.size > MAX_IMAGE_BYTES) throw new Error(`The image ${basename(image.path)} is over 10 MB. Attach a smaller one.`);
}

/** For agents that read the files themselves (Codex, OpenCode). */
export async function checkImages(images: readonly PromptImage[]): Promise<void> {
  await Promise.all(images.map(checkImage));
}

/** For agents that take the bytes in the message (Claude Code, ACP). */
export function readImages(images: readonly PromptImage[]): Promise<ImageData[]> {
  return Promise.all(
    images.map(async (image) => {
      await checkImage(image);
      return { ...image, data: (await readFile(image.path)).toString('base64') };
    }),
  );
}
