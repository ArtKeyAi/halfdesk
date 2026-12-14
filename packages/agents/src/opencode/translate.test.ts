import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CWD, readEvents, replay } from './test-fixtures';
import { createTranslator, formReply, permissionReply } from './translate';
import type { FormField } from './protocol';

describe('OpenCode event translation', () => {
  it('turns a real three-turn session into text, tools, permissions, usage and completed turns', () => {
    const { of, text, events } = replay('modes');
    expect(text.length).toBeGreaterThan(0);
    expect(of('permission')).toEqual([
      {
        type: 'permission',
        requestId: 'per_1',
        toolName: 'write',
        kind: 'edit',
        title: 'Edit manual.txt',
        detail: 'manual.txt (added, +1 -0)',
        paths: [resolve(FIXTURE_CWD, 'manual.txt')],
        subagent: undefined,
      },
      {
        type: 'permission',
        requestId: 'per_2',
        toolName: 'shell',
        kind: 'execute',
        title: 'Run echo m2-accept',
        detail: 'echo m2-accept',
        paths: [],
        subagent: undefined,
      },
    ]);
    expect(of('tool').map((tool) => [tool.name, tool.kind, tool.status])).toEqual([
      ['write', 'edit', 'running'],
      ['write', 'edit', 'done'],
      ['write', 'edit', 'running'],
      ['write', 'edit', 'done'],
      ['shell', 'execute', 'running'],
      ['shell', 'execute', 'done'],
      ['write', 'edit', 'running'],
      ['write', 'edit', 'done'],
      ['shell', 'execute', 'running'],
      ['shell', 'execute', 'done'],
    ]);
    expect(of('tool').slice(0, 2).map((tool) => [tool.status, tool.title])).toEqual([
      ['running', 'manual.txt'],
      ['done', 'manual.txt'],
    ]);
    expect(of('usage')).toHaveLength(3);
    expect(of('usage')[0]?.costUsd).toBe(0);
    expect(of('turnEnd')).toEqual([
      { type: 'turnEnd', status: 'completed', error: null },
      { type: 'turnEnd', status: 'completed', error: null },
      { type: 'turnEnd', status: 'completed', error: null },
    ]);
    expect(of('error')).toEqual([]);
    expect(events.at(-1)).toEqual({ type: 'turnEnd', status: 'completed', error: null });
  });

  it('ends the turn as interrupted with the tool declined after a plain reject', () => {
    const { of } = replay('reject', { answer: 'reject' });
    expect(of('tool').map((tool) => tool.status)).toEqual(['running', 'declined']);
    expect(of('turnEnd')).toEqual([{ type: 'turnEnd', status: 'interrupted', error: null }]);
    expect(of('requestCancelled')).toEqual([]);
  });

  it('keeps the turn going after a reject with a message', () => {
    const { of } = replay('reject-message', { answer: 'reject' });
    expect(of('tool').map((tool) => tool.status)).toEqual(['running', 'declined']);
    expect(of('turnEnd')).toEqual([{ type: 'turnEnd', status: 'completed', error: null }]);
  });

  it('cancels a pending permission and fails its tool when the turn is interrupted', () => {
    const { of } = replay('interrupt', { answer: 'none' });
    expect(of('permission')).toHaveLength(1);
    expect(of('requestCancelled')).toEqual([{ type: 'requestCancelled', requestId: of('permission')[0]?.requestId }]);
    expect(of('tool').map((tool) => tool.status)).toEqual(['running', 'failed']);
    expect(of('turnEnd')).toEqual([{ type: 'turnEnd', status: 'interrupted', error: null }]);
  });

  it('names the provider in an error event when its key is rejected, and fails the turn', () => {
    const { of } = replay('auth-expired');
    const message = 'openrouter rejected its sign-in or key (401): API key expired.';
    expect(of('error')).toEqual([{ type: 'error', message }]);
    expect(of('turnEnd')).toEqual([{ type: 'turnEnd', status: 'failed', error: message }]);
  });

  it('tags a subagent child\'s tools and permissions with its session and reports the child once', () => {
    const { of, children } = replay('subagent');
    expect(children).toEqual(['ses_2']);
    const childAsk = of('permission').find((event) => event.subagent === 'ses_2');
    expect(childAsk).toMatchObject({ toolName: 'shell', kind: 'execute', subagent: 'ses_2' });
    expect(of('tool').filter((tool) => tool.name === 'shell').every((tool) => tool.subagent === 'ses_2')).toBe(true);
    expect(of('tool').find((tool) => tool.name === 'subagent')?.subagent).toBeUndefined();
  });

  it('turns a question form into a question event and maps answers back to field values', () => {
    const { of } = replay('question', { answer: 'none' });
    expect(of('question')).toEqual([
      {
        type: 'question',
        requestId: 'frm_1',
        questions: [
          {
            question: 'Which color should the file use?',
            header: 'Color',
            options: [
              { label: 'Blue', description: 'A calm blue' },
              { label: 'Green', description: 'A fresh green' },
            ],
            multiSelect: false,
          },
          {
            question: 'Which sizes?',
            header: 'Sizes',
            options: [
              { label: 'Small', description: 'S' },
              { label: 'Large', description: 'L' },
            ],
            multiSelect: true,
          },
        ],
        subagent: undefined,
      },
    ]);
    // The recorded run answered on the wire, so the server's form.replied closes the request.
    expect(of('requestCancelled')).toEqual([{ type: 'requestCancelled', requestId: 'frm_1' }]);
    const form = (readEvents('question').find((event) => (event as { type: string }).type === 'form.created') as { data: { form: { fields: FormField[] } } }).data.form;
    expect(formReply(form.fields, { type: 'question', answers: { 'Which color should the file use?': 'Green', 'Which sizes?': 'Small, Large' } })).toEqual({
      answer: { q0: 'Green', q1: ['Small', 'Large'] },
    });
  });

  it('says what a call asking to work outside the folder does', () => {
    const translator = createTranslator({ cwd: FIXTURE_CWD });
    translator.setRoot('ses_1', null);
    translator.push({ type: 'session.tool.input.started', data: { sessionID: 'ses_1', id: 'call_1', name: 'read' } });
    const step = translator.push({
      type: 'permission.asked',
      data: { id: 'per_1', sessionID: 'ses_1', action: 'external_directory', resources: ['/home/tester/*'], save: ['*'], metadata: {}, source: { type: 'tool', id: 'call_1' } },
    });
    expect(step.events).toEqual([
      {
        type: 'permission',
        requestId: 'per_1',
        toolName: 'read',
        kind: 'other',
        callKind: 'read',
        title: 'Work outside the folder: /home/tester/*',
        detail: null,
        paths: ['/home/tester/*'],
        subagent: undefined,
      },
    ]);
  });

  it('names an MCP tool that asks from inside Code Mode by its own id', () => {
    const translator = createTranslator({ cwd: FIXTURE_CWD });
    translator.setRoot('ses_1', null);
    translator.push({ type: 'session.tool.input.started', data: { sessionID: 'ses_1', id: 'call_1', name: 'execute' } });
    const step = translator.push({
      type: 'permission.asked',
      data: { id: 'per_1', sessionID: 'ses_1', action: 'halfdesk_ping', resources: ['*'], save: ['*'], metadata: { input: { text: 'hello' } }, source: { type: 'tool', id: 'call_1' } },
    });
    expect(step.events).toEqual([
      { type: 'permission', requestId: 'per_1', toolName: 'halfdesk_ping', kind: 'other', title: 'halfdesk_ping: *', detail: null, paths: [], subagent: undefined },
    ]);
  });

  it('maps allow to once and deny to reject, never always', () => {
    expect(permissionReply({ type: 'permission', decision: 'allow' })).toEqual({ decision: 'once' });
    expect(permissionReply({ type: 'permission', decision: 'deny' })).toEqual({ decision: 'reject' });
    expect(permissionReply({ type: 'permission', decision: 'deny', message: 'Not here.' })).toEqual({ decision: 'reject', message: 'Not here.' });
  });

  it('reports a malformed event as an error and ignores unknown types', () => {
    const translator = createTranslator({ cwd: FIXTURE_CWD });
    translator.setRoot('ses_1', null);
    expect(translator.push({ type: 'permission.asked', data: { sessionID: 'ses_1' } }).events).toEqual([
      { type: 'error', message: 'The model engine sent a "permission.asked" event the app couldn\'t read.' },
    ]);
    expect(translator.push('not an event').events).toEqual([{ type: 'error', message: 'The model engine sent an event the app couldn\'t read.' }]);
    expect(translator.push({ type: 'tui.toast.show', data: {} }).events).toEqual([]);
  });
});
