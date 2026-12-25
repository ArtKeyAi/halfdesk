import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KEY_VARIABLE, codexEnv, launchArgs, mcpConfig, resolveCodex } from './launch';
import { ConfigReadReply } from './protocol';

const userHome = { home: null, apiKey: null };
const keyHome = { home: 'C:\\Users\\user\\AppData\\Roaming\\Halfdesk\\codex', apiKey: 'sk-test' };
let temp: string | null = null;
afterEach(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = null;
});

describe('Codex launch', () => {
  it('adds the API-key provider (no retries) and a sandbox setting only for the private home', () => {
    const user = launchArgs(userHome, 'win32').join(' ');
    expect(user).toMatch(/^app-server -c notify=\[\]/);
    expect(user).toContain('sandbox_workspace_write.exclude_tmpdir_env_var=true');
    // Native subagents are off in every session, the newer switches included (M5b).
    expect(user).toContain('features.multi_agent=false');
    expect(user).toContain('features.multi_agent_v2=false');
    expect(user).toContain('agents.enabled=false');
    expect(user).not.toContain('model_provider');
    expect(user).not.toContain('windows.sandbox');
    const keyed = launchArgs(keyHome, 'win32').join(' ');
    expect(keyed).toContain(`model_providers.halfdesk.env_key="${KEY_VARIABLE}"`);
    expect(keyed).toContain('model_providers.halfdesk.stream_max_retries=0');
    expect(keyed).toContain('model_provider="halfdesk"');
    expect(keyed).toContain('windows.sandbox="unelevated"');
    expect(keyed).not.toContain('sk-test');
    expect(launchArgs(keyHome, 'darwin').join(' ')).not.toContain('windows.sandbox');
  });

  it('keeps the user\'s CODEX_HOME on their home, and uses the private home and key variable otherwise', () => {
    const base = { PATH: 'p', CODEX_HOME: 'C:\\custom', CLAUDECODE: '1', OPENAI_API_KEY: 'x' };
    expect(codexEnv('C:\\bin\\codex.exe', userHome, {}, base)).toEqual({ PATH: 'p', CODEX_HOME: 'C:\\custom' });
    expect(codexEnv('C:\\bin\\codex.exe', keyHome, {}, base)).toEqual({ PATH: 'p', CODEX_HOME: keyHome.home, [KEY_VARIABLE]: 'sk-test' });
  });

  it('turns off only the MCP servers Codex defines at the thread\'s trust level, and adds the session\'s own', () => {
    const current = ConfigReadReply.parse({
      config: { mcp_servers: { mine: {}, repo: {} } },
      origins: { 'mcp_servers.mine.command': { name: { type: 'user' } }, 'mcp_servers.repo.url': { name: { type: 'project' } } },
    });
    expect(mcpConfig(current, false).servers).toEqual({ mine: { enabled: false } });
    expect(mcpConfig(current, true, [{ name: 'docs', type: 'http', url: 'https://example.test/mcp', headers: { A: 'b' } }]).servers).toEqual({
      mine: { enabled: false },
      repo: { enabled: false },
      docs: { enabled: true, url: 'https://example.test/mcp', http_headers: { A: 'b' } },
    });
    // A project layer that's off on disk comes back when the thread trusts the folder.
    const offOnDisk = ConfigReadReply.parse({
      config: { mcp_servers: {} },
      layers: [{ name: { type: 'project' }, config: { mcp_servers: { local: {} } }, disabledReason: 'not trusted' }],
    });
    expect(mcpConfig(offOnDisk, true).servers).toEqual({ local: { enabled: false } });
    expect(mcpConfig(offOnDisk, false).servers).toEqual({});
  });

  it('gives a session\'s server another name when Codex can\'t merge it with one it already defines', () => {
    // What a suite imported before 2026-12-23 holds in `.codex/config.toml`, beside a server of the user's own.
    const current = ConfigReadReply.parse({
      config: { mcp_servers: { github: { command: 'npx', args: ['github-mcp'] }, docs: { url: 'https://docs.test/mcp' } } },
      origins: { 'mcp_servers.github.command': { name: { type: 'user' } }, 'mcp_servers.docs.url': { name: { type: 'user' } } },
      layers: [
        {
          name: { type: 'project' },
          config: { mcp_servers: { crm: { command: 'python', args: ['./server.py'] }, tracker: { url: 'https://t.test/mcp', bearer_token_env_var: 'TOKEN' } } },
          disabledReason: 'not trusted',
        },
      ],
    });
    const proxied = (name: string) => ({ name, type: 'http' as const, url: `http://127.0.0.1:5000/mcp/${name}`, headers: {} });
    const own = (name: string) => ({ enabled: true, url: `http://127.0.0.1:5000/mcp/${name}`, http_headers: {} });
    const servers = ['crm', 'tracker', 'github', 'docs', 'crm_halfdesk'].map(proxied);

    const auto = mcpConfig(current, true, servers);
    expect(auto.servers).toEqual({
      crm: { enabled: false, command: 'python' },
      crm_halfdesk_: own('crm'),
      tracker: { enabled: false, url: 'https://t.test/mcp' },
      tracker_halfdesk: own('tracker'),
      github: { enabled: false, command: 'npx' },
      github_halfdesk: own('github'),
      // An address over an address merges, so its name stays.
      docs: own('docs'),
      crm_halfdesk: own('crm_halfdesk'),
    });
    expect(Object.fromEntries(auto.renamed)).toEqual({ crm_halfdesk_: 'crm', tracker_halfdesk: 'tracker', github_halfdesk: 'github' });
    // An untrusted folder's layer never loads, so only the user's own server is in the way.
    expect(Object.fromEntries(mcpConfig(current, false, servers).renamed)).toEqual({ github_halfdesk: 'github' });
  });

  it('resolves an npm shim to the native binary in the platform package, and skips PowerShell shims', () => {
    temp = mkdtempSync(join(tmpdir(), 'codex-launch-'));
    const pkg = join(temp, 'node_modules', '@openai', 'codex');
    const vendor = join(pkg, 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc');
    mkdirSync(join(vendor, 'bin'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{"name":"@openai/codex"}');
    writeFileSync(join(pkg, 'node_modules', '@openai', 'codex-win32-x64', 'package.json'), '{"name":"@openai/codex-win32-x64"}');
    writeFileSync(join(vendor, 'codex-package.json'), '{"entrypoint":"bin/codex.exe"}');
    writeFileSync(join(vendor, 'bin', 'codex.exe'), '');
    writeFileSync(join(temp, 'codex.cmd'), '');
    expect(resolveCodex([join(temp, 'codex.ps1'), join(temp, 'codex.cmd')], 'win32', 'x64')).toBe(join(vendor, 'bin', 'codex.exe'));
    expect(resolveCodex(['C:\\Tools\\codex.exe'], 'win32', 'x64')).toBe('C:\\Tools\\codex.exe');
  });
});
