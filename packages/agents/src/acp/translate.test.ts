import type { AgentEvent } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CWD, fromAgent, replyTo } from './test-fixtures';
import { createTranslator, promptContent, turnEndEvents } from './translate';

const translator = () => createTranslator('Antigravity', FIXTURE_CWD, 'win32');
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
