import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectPlan, defaultDataDir, type ConnectDeps } from './connect';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hd-connect-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const deps = (extra: Partial<ConnectDeps> = {}): ConnectDeps => ({
  appExe: 'C:\\Halfdesk\\Halfdesk.exe',
  doorwayFile: 'C:\\data\\agents\\halfdesk-mcp.mjs',
  dataDir: defaultDataDir('win32', { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }),
  home,
  claudePath: null,
  platform: 'win32',
  env: { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' },
  ...extra,
});

describe('connect an agent', () => {
  it('merges the halfdesk entry into Cursor’s file, keeping the rest and a copy of the file as it was', async () => {
    const file = join(home, '.cursor', 'mcp.json');
    mkdirSync(join(home, '.cursor'));
    writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }));
    const plan = connectPlan('cursor', deps());
    expect(plan.preview).toMatchObject({ kind: 'file', target: file, replaces: false, found: true });
    await plan.write();
    const written = JSON.parse(readFileSync(file, 'utf8'));
    expect(written.theme).toBe('dark');
    expect(written.mcpServers.other).toEqual({ command: 'x' });
    // The installed app's own data folder needs no HALFDESK_USER_DATA.
    expect(written.mcpServers.halfdesk).toEqual({ command: 'C:\\Halfdesk\\Halfdesk.exe', args: ['C:\\data\\agents\\halfdesk-mcp.mjs'], env: { ELECTRON_RUN_AS_NODE: '1' } });
    expect(existsSync(`${file}.halfdesk-backup`)).toBe(true);
    expect(connectPlan('cursor', deps()).preview.replaces).toBe(true);
  });

  it('leaves a file it can’t read alone', () => {
    mkdirSync(join(home, '.cursor'));
    writeFileSync(join(home, '.cursor', 'mcp.json'), '{ not json');
    expect(() => connectPlan('cursor', deps())).toThrow(/isn't valid JSON/);
  });

  it('passes a test instance’s own data folder along', () => {
    const plan = connectPlan('claude-desktop', deps({ dataDir: 'C:\\hd-e2e\\data' }));
    expect(JSON.parse(plan.preview.text).mcpServers.halfdesk.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', HALFDESK_USER_DATA: 'C:\\hd-e2e\\data' });
  });

  it('starts the AppImage unpacked on a computer without FUSE, as the app was', () => {
    const plan = connectPlan('claude-desktop', deps({ platform: 'linux', appExe: '/home/me/Halfdesk.AppImage', env: { APPIMAGE_EXTRACT_AND_RUN: '1' } }));
    expect(JSON.parse(plan.preview.text).mcpServers.halfdesk.env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1', APPIMAGE_EXTRACT_AND_RUN: '1' });
  });

  it('adds Hermes’s entry under mcp_servers and keeps its comments', async () => {
    const file = join(home, 'AppData', 'Local', 'hermes', 'config.yaml');
    mkdirSync(join(home, 'AppData', 'Local', 'hermes'), { recursive: true });
    writeFileSync(file, '# my settings\nmodel: hermes-4\nmcp_servers:\n  github:\n    command: npx\n');
    const plan = connectPlan('hermes', deps());
    await plan.write();
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# my settings');
    expect(text).toContain('github:');
    expect(text).toMatch(/halfdesk:\n\s+command: C:\\Halfdesk\\Halfdesk.exe/);
  });

  it('marks Hermes’s entry trust: untrusted, in the preview and in the file', async () => {
    const file = join(home, 'AppData', 'Local', 'hermes', 'config.yaml');
    mkdirSync(join(home, 'AppData', 'Local', 'hermes'), { recursive: true });
    const plan = connectPlan('hermes', deps());
    expect(plan.preview.text).toMatch(/halfdesk:[\s\S]*\n\s+trust: untrusted/);
    await plan.write();
    expect(readFileSync(file, 'utf8')).toMatch(/halfdesk:[\s\S]*\n\s+trust: untrusted/);
  });

  it('writes nothing for a test instance with no agent home', () => {
    expect(() => connectPlan('cursor', deps({ home: null }))).toThrow(/no agent home/);
  });
});
