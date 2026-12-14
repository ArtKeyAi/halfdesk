import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRefusal, typedPath } from './paths';

describe('readRefusal', () => {
  it('says where to allow a folder macOS refused, and leaves other errors alone', () => {
    const refused = Object.assign(new Error("EPERM: operation not permitted, open '/Users/sam/Documents/notes/AGENTS.md'"), { code: 'EPERM' });
    expect(readRefusal(refused, 'darwin')).toContain('System Settings → Privacy & Security → Files and Folders');
    expect(readRefusal(Object.assign(new Error('denied'), { code: 'EACCES' }), 'linux')).toContain('(EACCES)');
    expect(readRefusal(Object.assign(new Error('gone'), { code: 'ENOENT' }), 'darwin')).toBeNull();
  });
});

describe('typedPath', () => {
  const home = resolve('/home/ada');

  it('expands ~ to the home folder', () => {
    expect(typedPath('~', home)).toBe(home);
    expect(typedPath('~/my-skill', home)).toBe(join(home, 'my-skill'));
    expect(typedPath('  ~/my skill/ ', home)).toBe(join(home, 'my skill'));
  });

  it('starts a relative path at the home folder, and keeps an absolute one', () => {
    expect(typedPath('projects/blog', home)).toBe(join(home, 'projects', 'blog'));
    expect(typedPath(resolve('/srv/kit'), home)).toBe(resolve('/srv/kit'));
    expect(typedPath('~other/kit', home)).toBe(join(home, '~other', 'kit'));
  });
});
