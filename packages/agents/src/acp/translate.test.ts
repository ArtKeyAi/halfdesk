import type { AgentEvent } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CWD, fromAgent, replyTo } from './test-fixtures';
import { createTranslator, promptContent, turnEndEvents } from './translate';

const AGY = { id: 'antigravity', name: 'Antigravity' } as const;
const translator = (servers: string[] = []) => createTranslator(AGY, FIXTURE_CWD, servers, 'win32');
const updates = (name: string) => fromAgent(name).filter((msg) => msg.method === 'session/update');
const permissions = (name: string) => fromAgent(name).filter((msg) => msg.method === 'session/request_permission');
const play = (name: string, t = translator()) => updates(name).flatMap((msg) => t.update(msg.params));
const tools = (events: AgentEvent[]) => events.flatMap((event) => (event.type === 'tool' ? [`${event.name}:${event.status}`] : []));

describe('ACP updates to events', () => {
  it('streams text and reports a tool once per status', () => {
    const events = play('turn-write-default');
    expect(events.filter((event) => event.type === 'text').map((event) => (event as { delta: string }).delta).join('')).toContain(
      'has been created',
    );
    expect(tools(events)).toEqual(['write_file:running', 'write_file:done']);
    expect(events.find((event) => event.type === 'tool')).toMatchObject({ kind: 'edit', title: 'File created.txt' });
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('ends a turn with its token usage', () => {
    expect(turnEndEvents(replyTo('turn-write-default', 'session/prompt'))).toEqual([
      { type: 'usage', inputTokens: 11607, outputTokens: 195, costUsd: null },
      { type: 'turnEnd', status: 'completed', error: null },
    ]);
    expect(turnEndEvents(replyTo('turn-strict-read-edit-cancel', 'session/prompt')).at(-1)).toEqual({
      type: 'turnEnd',
      status: 'interrupted',
      error: null,
    });
  });

  it('reads a command permission request', () => {
    const t = translator();
    play('turn-edit-and-command-default', t);
    const [request] = permissions('turn-edit-and-command-default');
    expect(t.permission(request?.params)).toEqual({
      toolCallId: expect.any(String),
      toolName: 'run_command',
      kind: 'execute',
      title: 'echo caps-run',
      detail: 'echo caps-run',
      paths: [],
      allowOptionId: 'allow',
      rejectOptionId: 'deny',
    });
  });

  it('reads strict read and edit requests with normalized paths', () => {
    const t = translator();
    const [read, edit] = permissions('turn-strict-read-edit-cancel').map((msg) => t.permission(msg.params));
    const file = `${FIXTURE_CWD}\\created.txt`;
    expect(read).toMatchObject({ toolName: 'read_file', kind: 'read', paths: [file] });
    expect(edit).toMatchObject({ toolName: 'edit_file', kind: 'edit', paths: [file], detail: 'Replace "maybe" with "strict"' });
  });

  it('reports a denied edit as declined', () => {
    const t = translator();
    const [request] = permissions('turn-strict-edit-rejected');
    t.decline(t.permission(request?.params)?.toolCallId ?? '');
    expect(tools(play('turn-strict-edit-rejected', t))).toEqual(['write_file:running', 'write_file:declined']);
  });

  it('names the path of an edit outside the folder', () => {
    const titles = play('turn-strict-outside-write').flatMap((event) => (event.type === 'tool' ? [event.title] : []));
    expect(titles).toContain('Outside the folder: C:\\Users\\user\\AppData\\Local\\Temp\\m2\\agy\\outside\\strict-out.txt');
    expect(titles).toContain('File aestrict.txt');
  });

  it('turns a malformed message into an error and skips unknown updates', () => {
    const t = translator();
    expect(t.update({ nope: true })).toEqual([{ type: 'error', message: 'Antigravity sent an update the app couldn\'t read.' }]);
    expect(t.update({ sessionId: 's', update: { sessionUpdate: 'tool_call' } })[0]?.type).toBe('error');
    expect(t.update({ sessionId: 's', update: { sessionUpdate: 'usage_update', used: 0, size: 1 } })).toEqual([]);
    expect(t.permission({ sessionId: 's' })).toBeNull();
  });
});

describe('MCP calls through a generic dispatcher (issue #1, agy 1.6.1)', () => {
  const SERVERS = ['halfdesk', 'crm_data'];
  /** A permission request for a `call_mcp_tool` call with this input. */
  const dispatched = (rawInput: unknown, name = 'call_mcp_tool') => ({
    sessionId: 's',
    toolCall: { toolCallId: `c-${JSON.stringify(rawInput)}`, name, kind: 'execute', title: 'MCP Tool x', status: 'pending', rawInput },
    options: [{ optionId: 'allow', kind: 'allow_once' }],
  });
  const askName = (t: ReturnType<typeof translator>, rawInput: unknown, name?: string) => t.permission(dispatched(rawInput, name))?.toolName;

  it("names an ask for the bridge's or a proxied server's tool as that tool, an MCP tool with no command", () => {
    const t = translator(SERVERS);
    const [bridge, proxied] = permissions('turn-mcp-dispatcher').map((msg) => t.permission(msg.params));
    expect(bridge).toMatchObject({ toolName: 'mcp_halfdesk_ping', kind: 'other', title: 'MCP Tool ping', detail: null });
    expect(proxied).toMatchObject({ toolName: 'mcp_crm_data_search_accounts', kind: 'other', detail: null });
  });

  it('reports the tool events under the real name', () => {
    const events = play('turn-mcp-dispatcher', translator(SERVERS));
    expect(tools(events)).toEqual([
      'mcp_halfdesk_ping:running',
      'mcp_halfdesk_ping:done',
      'mcp_crm_data_search_accounts:running',
      'mcp_crm_data_search_accounts:done',
    ]);
    expect(events.find((event) => event.type === 'tool')).toMatchObject({ kind: 'other', title: 'MCP Tool ping' });
  });

  it("keeps the generic name for a server the session wasn't given", () => {
    const t = translator(['halfdesk']);
    const [, proxied] = permissions('turn-mcp-dispatcher').map((msg) => t.permission(msg.params));
    expect(proxied).toMatchObject({ toolName: 'call_mcp_tool', kind: 'execute' });
  });

  it('reads the fields in any case or spelling, each once, and keeps the generic name for anything malformed', () => {
    const t = translator(SERVERS);
    expect(askName(t, { server_name: 'halfdesk', tool_name: 'ping' })).toBe('mcp_halfdesk_ping');
    expect(askName(t, { SERVER: 'crm_data', Tool: 'search_accounts', Arguments: {} })).toBe('mcp_crm_data_search_accounts');
    for (const input of [
      undefined,
      null,
      [],
      'halfdesk ping',
      { ServerName: 'halfdesk' },
      { ToolName: 'ping' },
      { ServerName: 'halfdesk', ToolName: 7 },
      { ServerName: 'halfdesk', ToolName: '../ping' },
      { ServerName: 'halfdesk', ToolName: 'ping now' },
      { ServerName: 'halfdesk', ToolName: '' },
      { ServerName: 'Halfdesk', ToolName: 'ping' },
      { ServerName: 'halfdesk', server: 'crm_data', ToolName: 'ping' },
      { ServerName: 'halfdesk', ToolName: 'ping', tool_name: 'other' },
    ]) {
      expect(askName(t, input)).toBe('call_mcp_tool');
    }
    // Only a known dispatcher is read: another tool with the same fields keeps its name.
    expect(askName(t, { ServerName: 'halfdesk', ToolName: 'ping' }, 'run_command')).toBe('run_command');
  });

  it("decides an ask by its own input, not an earlier update's", () => {
    const t = translator(SERVERS);
    const first = dispatched({ ServerName: 'halfdesk', ToolName: 'ping' }).toolCall;
    t.update({ sessionId: 's', update: { sessionUpdate: 'tool_call', ...first } });
    const later = dispatched({ ServerName: 'elsewhere', ToolName: 'ping' });
    expect(t.permission({ ...later, toolCall: { ...later.toolCall, toolCallId: first.toolCallId } })?.toolName).toBe('call_mcp_tool');
  });

  it("never reads one server's tool as another's when their names share a prefix", () => {
    // `mcp_halfdesk_source_list` is the bridge's source_list, or a server halfdesk_source's list.
    const both = translator(['halfdesk', 'halfdesk_source']);
    expect(askName(both, { ServerName: 'halfdesk_source', ToolName: 'list' })).toBe('call_mcp_tool');
    expect(askName(both, { ServerName: 'halfdesk', ToolName: 'source_list' })).toBe('call_mcp_tool');
    expect(askName(both, { ServerName: 'halfdesk', ToolName: 'ping' })).toBe('mcp_halfdesk_ping');
    expect(askName(translator(['halfdesk']), { ServerName: 'halfdesk_source', ToolName: 'list' })).toBe('call_mcp_tool');
  });
});

describe('prompt content', () => {
  it('sends the text, then each image, or names the paths when the agent takes no images', () => {
    const image = { path: 'C:\\shots\\a.png', mime: 'image/png', data: 'iVBORw0KGgo=' };
    expect(promptContent('What is this?', [image], true)).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ]);
    expect(promptContent('What is this?', [image], false)).toEqual([
      { type: 'text', text: 'What is this?\n\nAttached images:\n- C:\\shots\\a.png' },
    ]);
  });
});
