import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { promptBody } from './protocol';

describe('prompt body', () => {
  it('sends the text, and each image as a file URI', () => {
    const path = process.platform === 'win32' ? 'C:\\shots\\a b.png' : '/shots/a b.png';
    expect(promptBody('What is this?', [{ path, mime: 'image/png' }])).toEqual({
      text: 'What is this?',
      files: [{ uri: pathToFileURL(path).href }],
    });
  });
});
