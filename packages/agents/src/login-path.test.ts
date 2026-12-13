import { describe, expect, it } from 'vitest';
import { addAgentDirs, mergePath, pathFromEnvOutput, wellKnownDirs, windowsAgentDirs } from './login-path';

describe('login PATH', () => {
  it('reads PATH from env output between the markers, past what the profile prints', () => {
    const output = 'Welcome!\nPATH=/wrong\n__HALFDESK_ENV__HOME=/home/a\nPATH=/home/a/.nvm/versions/node/v22.1.0/bin:/usr/bin\nSHELL=/bin/zsh\n__HALFDESK_ENV__';
    expect(pathFromEnvOutput(output)).toBe('/home/a/.nvm/versions/node/v22.1.0/bin:/usr/bin');
    expect(pathFromEnvOutput('no markers here')).toBeNull();
  });

  it('merges the login PATH first, then the inherited one, then the well-known folders, once each', () => {
    const known = wellKnownDirs('/home/a', (dir) => (dir === '/home/a/.nvm/versions/node' ? ['v18.20.0', 'v22.11.0', 'v22.9.0', 'alias'] : []));
    const nvm = known.filter((dir) => dir.includes('.nvm'));
    expect(nvm).toEqual(['/home/a/.nvm/versions/node/v22.11.0/bin', '/home/a/.nvm/versions/node/v22.9.0/bin', '/home/a/.nvm/versions/node/v18.20.0/bin']);

    expect(mergePath(['/home/a/.local/bin:/usr/bin/', '/usr/bin:/bin::', '/home/a/.local/bin:/snap/bin', null])).toBe('/home/a/.local/bin:/usr/bin:/bin:/snap/bin');
  });

  it('looks where the official installers, npm and Homebrew put agents, which a Dock- or Finder-started app may lack', () => {
    const known = wellKnownDirs('/Users/a', () => [], { NPM_CONFIG_PREFIX: '/Users/a/.npm-packages' });
    expect(known).toEqual(
      expect.arrayContaining(['/Users/a/.local/bin', '/Users/a/.claude/local', '/Users/a/.npm-packages/bin', '/opt/homebrew/bin', '/usr/local/bin']),
    );
    expect(windowsAgentDirs('C:\\Users\\a', { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' })).toEqual([
      'C:\\Users\\a\\.local\\bin',
      'C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin',
      'C:\\Users\\a\\AppData\\Local\\agy\\bin',
      'C:\\Users\\a\\AppData\\Roaming\\npm',
    ]);
  });

  it('adds only the folders that exist and aren\'t on PATH yet, after what PATH has', () => {
    const env: NodeJS.ProcessEnv = { Path: 'C:\\Windows' };
    addAgentDirs('win32', env, (dir) => dir.endsWith('npm') || dir.endsWith('.local\\bin'), 'C:\\Users\\a');
    expect(env['Path']).toBe('C:\\Windows;C:\\Users\\a\\.local\\bin;C:\\Users\\a\\AppData\\Roaming\\npm');
  });
});
