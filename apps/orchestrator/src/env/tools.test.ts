import { describe, expect, it } from 'vitest';
import { findBrew, installPlan } from './tools';

describe('installing a missing program', () => {
  it('uses Homebrew on macOS only when it is there, by its own path, and the download page otherwise', () => {
    expect(installPlan('ffmpeg', 'darwin', () => '/opt/homebrew/bin/brew')).toEqual({ manager: 'brew', command: '/opt/homebrew/bin/brew install ffmpeg', url: 'https://ffmpeg.org/download.html' });
    expect(installPlan('ffmpeg', 'darwin', () => null)).toEqual({ manager: null, command: null, url: 'https://ffmpeg.org/download.html' });
    expect(installPlan('ffmpeg', 'win32').command).toBe('winget install --id Gyan.FFmpeg -e --source winget');
  });

  it('finds Homebrew where its installer puts it before looking on PATH', () => {
    expect(findBrew((path) => path === '/usr/local/bin/brew', () => [])).toBe('/usr/local/bin/brew');
    expect(findBrew(() => false, () => ['/somewhere/brew'])).toBe('/somewhere/brew');
    expect(findBrew(() => false, () => [])).toBeNull();
  });
});
