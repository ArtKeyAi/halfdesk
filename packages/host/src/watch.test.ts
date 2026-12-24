import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedPath, createBatcher } from './watch';

afterEach(() => {
  vi.useRealTimers();
});

describe('the folder watcher', () => {
  it('ignores the app and tool folders, and stops when the folder itself goes', () => {
    expect(changedPath('posts\\a\\post.md')).toBe('posts/a/post.md');
    expect(changedPath('.git\\index')).toBeNull();
    expect(changedPath('node_modules/x/y.js')).toBeNull();
    expect(changedPath('.halfdesk/context/notes.md')).toBeNull();
    expect(changedPath('\\\\?\\C:\\suites\\blog')).toBe('gone');
  });

  it('hands over the paths once nothing changed for 300 ms', () => {
    vi.useFakeTimers();
    const flushed: string[][] = [];
    const batch = createBatcher((paths) => flushed.push(paths));
    batch.add('a.md');
    vi.advanceTimersByTime(200);
    batch.add('b.md');
    batch.add('a.md');
    vi.advanceTimersByTime(299);
    expect(flushed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(flushed).toEqual([['a.md', 'b.md']]);
  });

  it('says when names were lost, once', () => {
    vi.useFakeTimers();
    const flushed: Array<[string[], boolean]> = [];
    const batch = createBatcher((paths, lost) => flushed.push([paths, lost]));
    batch.add(null);
    vi.advanceTimersByTime(300);
    batch.add('a.md');
    vi.advanceTimersByTime(300);
    expect(flushed).toEqual([[[], true], [['a.md'], false]]);
  });
});
