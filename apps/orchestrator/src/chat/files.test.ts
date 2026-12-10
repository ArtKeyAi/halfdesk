import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { forAgent, saveAttachments } from './files';

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

it('saves pasted bytes in the chat folder, sends images as images where the agent takes them, and small text inline', async () => {
  dir = mkdtempSync(join(tmpdir(), 'halfdesk-files-'));
  const notes = join(dir, 'notes.txt');
  writeFileSync(notes, 'Green tea, then oolong.');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');

  const files = await saveAttachments(join(dir, 'chat'), [
    { name: 'screen shot?.png', mime: 'image/png', data: png },
    { name: 'notes.txt', path: notes },
  ]);
  expect(files[0]).toMatchObject({ name: 'screen shot?.png', size: 4, image: true });
  expect(dirname(files[0]!.path)).toBe(join(dir, 'chat', 'files'));
  expect(files[0]!.path).toMatch(/[0-9a-f]{8}-screen_shot_\.png$/);
  expect(existsSync(files[0]!.path)).toBe(true);
  expect(files[1]).toEqual({ name: 'notes.txt', path: notes, size: 23, image: false });

  const taken = await forAgent(files, true);
  expect(taken.images).toEqual([{ path: files[0]!.path, mime: 'image/png' }]);
  expect(taken.note).toBe(`The user attached these files:\n- notes.txt (${notes}):\n\`\`\`\nGreen tea, then oolong.\n\`\`\``);
  // An agent that takes no images gets the image's path instead.
  expect((await forAgent(files, false)).note).toContain(`- screen shot?.png: ${files[0]!.path}`);

  await expect(saveAttachments(join(dir, 'chat'), [{ name: 'gone.txt', path: join(dir, 'gone.txt') }])).rejects.toThrow(`"gone.txt" isn't there any more`);
});
