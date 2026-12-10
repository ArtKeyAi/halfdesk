import { describe, expect, it } from 'vitest';
import { turnInput } from './protocol';

describe('turn input', () => {
  it('sends the text, then each image as a localImage path', () => {
    expect(turnInput('What is this?', [{ path: 'C:\\shots\\a.png', mime: 'image/png' }])).toEqual([
      { type: 'text', text: 'What is this?', text_elements: [] },
      { type: 'localImage', path: 'C:\\shots\\a.png' },
    ]);
  });
});
