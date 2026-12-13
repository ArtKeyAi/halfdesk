import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, dialog: {} }));
vi.mock('./launch-env', () => ({ build: { updateTest: false } }));

const { offersMove, runsFrom } = await import('./mac-move');

const base = { platform: 'darwin' as const, packaged: true, testInstance: false, updateTest: false, inApplications: false, asked: false, hidden: false };

describe('Move to Applications', () => {
  it('asks once, only for a packaged Mac build outside Applications started with a window', () => {
    expect(offersMove(base)).toBe(true);
    expect(offersMove({ ...base, asked: true })).toBe(false);
    expect(offersMove({ ...base, inApplications: true })).toBe(false);
    expect(offersMove({ ...base, hidden: true })).toBe(false);
    expect(offersMove({ ...base, platform: 'win32' })).toBe(false);
    expect(offersMove({ ...base, packaged: false })).toBe(false);
    expect(offersMove({ ...base, testInstance: true })).toBe(false);
    expect(offersMove({ ...base, updateTest: true })).toBe(false);
  });

  it('names where it runs from', () => {
    expect(runsFrom('/private/var/folders/x/T/AppTranslocation/ABC/d/Halfdesk.app/Contents/MacOS/Halfdesk')).toBe('the disk image');
    expect(runsFrom('/Volumes/Halfdesk 0.1.4/Halfdesk.app/Contents/MacOS/Halfdesk')).toBe('the disk image');
    expect(runsFrom('/Users/sam/Downloads/Halfdesk.app/Contents/MacOS/Halfdesk')).toBe('your Downloads folder');
    expect(runsFrom('/Users/sam/Desktop/Halfdesk.app/Contents/MacOS/Halfdesk')).toBe('outside Applications');
  });
});
