import { describe, expect, it } from 'vitest';
import { claudeEnv, launch } from './launch';
import { cliMode, modeProblem } from './modes';
import type { InitModel } from './account';

describe('Claude Code launch', () => {
  it('maps Manual, Accept edits and Auto to default, acceptEdits and auto', () => {
    expect([cliMode('manual'), cliMode('acceptEdits'), cliMode('auto')]).toEqual(['default', 'acceptEdits', 'auto']);
  });

  it('refuses Auto on a model the CLI says lacks it, and allows models it does not know', () => {
    const models: InitModel[] = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', supportsAutoMode: true },
      { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', supportsAutoMode: true },
      { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' },
    ];
    expect(modeProblem('auto', 'claude-haiku-4-5-20251001', models)).toContain('Haiku 4.5');
    expect(modeProblem('auto', 'haiku', models)).toBeNull();
    expect(modeProblem('auto', null, models)).toBeNull();
    expect(modeProblem('auto', 'some-new-model', models)).toBeNull();
    expect(modeProblem('manual', 'claude-haiku-4-5-20251001', models)).toBeNull();
  });

  it('isolates the session, sets model and mode, resumes, and passes only the session MCP servers', () => {
    const { args } = launch({
      mode: 'acceptEdits',
      model: 'haiku',
      resumeId: 'abc',
      mcpServers: [{ name: 'files', type: 'stdio', command: 'node', args: ['server.js'], env: {} }],
    });
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(args.slice(0, 2)).toEqual(['-p', '--input-format']);
    expect(after('--setting-sources')).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(after('--permission-prompt-tool')).toBe('stdio');
    expect(after('--permission-mode')).toBe('acceptEdits');
    expect(after('--model')).toBe('haiku');
    expect(after('--resume')).toBe('abc');
    expect(JSON.parse(after('--mcp-config') ?? '')).toEqual({
      mcpServers: { files: { type: 'stdio', command: 'node', args: ['server.js'], env: {} } },
    });
    expect(launch({ mode: 'manual', model: null }).args).not.toContain('--model');
  });

  it('passes the thinking level as --effort, on a resume too, and no --effort for the default', () => {
    const { args } = launch({ mode: 'manual', model: 'opus', effort: 'xhigh', resumeId: 'abc' });
    expect(args[args.indexOf('--effort') + 1]).toBe('xhigh');
    expect(launch({ mode: 'manual', model: 'opus', effort: null }).args).not.toContain('--effort');
  });

  it("passes a suite's hooks as --settings, and no settings without them", () => {
    const hooks = { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'node "C:/p/hooks/mark.js"', timeout: 30 }] }] };
    const { args } = launch({ mode: 'manual', model: null, hooks });
    expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '')).toEqual({ hooks });
    expect(launch({ mode: 'manual', model: null }).args).not.toContain('--settings');
  });

  it('keeps a session without a shell to the file tools, and leaves the default tool set otherwise', () => {
    const { args } = launch({ mode: 'acceptEdits', model: null, shell: false, mcpServers: [{ name: 'halfdesk', type: 'http', url: 'http://127.0.0.1:1/mcp', headers: {} }] });
    const tools = args[args.indexOf('--tools') + 1]?.split(',') ?? [];
    expect(tools).toEqual(['Read', 'Edit', 'Write', 'Glob', 'Grep', 'NotebookEdit', 'ToolSearch']);
    for (const runsCommands of ['Bash', 'PowerShell', 'Monitor', 'WebFetch', 'WebSearch', 'Task', 'Skill']) expect(tools).not.toContain(runsCommands);
    // The bridge still comes in through the MCP config.
    expect(args).toContain('--strict-mcp-config');
    expect(JSON.parse(args[args.indexOf('--mcp-config') + 1] ?? '')).toMatchObject({ mcpServers: { halfdesk: { type: 'http' } } });
    expect(launch({ mode: 'acceptEdits', model: null }).args).not.toContain('--tools');
    expect(launch({ mode: 'acceptEdits', model: null, shell: true }).args).not.toContain('--tools');
    // Without native subagents, only Agent (Task) and Workflow go; Bash, Edit, ToolSearch and MCP tools stay (M5b).
    const noSubagents = launch({ mode: 'acceptEdits', model: null, noSubagents: true }).args;
    expect(noSubagents.slice(noSubagents.indexOf('--disallowedTools'), noSubagents.indexOf('--disallowedTools') + 2)).toEqual(['--disallowedTools', 'Agent,Workflow']);
    expect(noSubagents).not.toContain('--tools');
    expect(launch({ mode: 'acceptEdits', model: null }).args).not.toContain('--disallowedTools');
  });

  it('keeps a lean session to the files, the shell and ToolSearch, and a lean session without a shell to the files', () => {
    const lean = launch({ mode: 'auto', model: null, lean: true }).args;
    const tools = lean[lean.indexOf('--tools') + 1]?.split(',') ?? [];
    expect(tools).toEqual(['Read', 'Edit', 'Write', 'Glob', 'Grep', 'ToolSearch', 'Bash', 'PowerShell']);
    for (const heavy of ['WebFetch', 'WebSearch', 'Task', 'Workflow', 'Skill', 'Monitor', 'CronCreate']) expect(tools).not.toContain(heavy);
    const noShell = launch({ mode: 'auto', model: null, lean: true, shell: false }).args;
    expect(noShell[noShell.indexOf('--tools') + 1]).not.toContain('Bash');
  });

  it('keeps no transcript for a throwaway session', () => {
    expect(launch({ mode: 'manual', model: null, persist: false }).args).toContain('--no-session-persistence');
    expect(launch({ mode: 'manual', model: null }).args).not.toContain('--no-session-persistence');
  });

  it('keeps MCP env and header values off the command line, passing them as variables the config names', () => {
    const { args, env } = launch({
      mode: 'manual',
      model: 'haiku',
      mcpServers: [
        { name: 'files', type: 'stdio', command: 'node', args: ['server.js'], env: { API_KEY: 'secret-one', REGION: 'eu' } },
        { name: 'web', type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer secret-two' } },
      ],
    });
    expect(args.join(' ')).not.toContain('secret');
    expect(JSON.parse(args[args.indexOf('--mcp-config') + 1] ?? '')).toEqual({
      mcpServers: {
        files: { type: 'stdio', command: 'node', args: ['server.js'], env: { API_KEY: '${HALFDESK_MCP_1}', REGION: '${HALFDESK_MCP_2}' } },
        web: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: '${HALFDESK_MCP_3}' } },
      },
    });
    expect(env).toMatchObject({ HALFDESK_MCP_1: 'secret-one', HALFDESK_MCP_2: 'eu', HALFDESK_MCP_3: 'Bearer secret-two' });
  });

  it('runs subagents in the foreground, so their replies come back in the turn that asked for them', () => {
    // As the session starts it: the launch's variables go through the allow-list environment.
    const env = claudeEnv(launch({ mode: 'manual', model: null }).env, { Path: 'C:\\bin' });
    expect(env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS']).toBe('1');
  });

  it('keeps the user\'s CLAUDE_CONFIG_DIR but no other Claude or Anthropic variable', () => {
    const env = claudeEnv({}, {
      Path: 'C:\\bin',
      CLAUDE_CONFIG_DIR: 'D:\\claude',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'desktop',
      CLAUDE_EFFORT: 'high',
      ANTHROPIC_BASE_URL: 'http://proxy',
      USE_STAGING_OAUTH: '1',
    });
    expect(env).toEqual({ Path: 'C:\\bin', CLAUDE_CONFIG_DIR: 'D:\\claude' });
  });
});
