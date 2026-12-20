import type { AgentEvent, ChatItem } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { appAction, fold, toolTitle } from './chat-log';

describe("a chat step's line", () => {
  it("says what a step did when it came with only its tool's raw name, and keeps a real title", () => {
    expect(toolTitle('execute', 'execute')).toBe('Run a command');
    expect(toolTitle('execute', 'bash')).toBe('Run a command');
    expect(toolTitle('read', 'read')).toBe('Read a file');
    expect(toolTitle('other', '')).toBe('Use a tool');
    expect(toolTitle('execute', 'node --version')).toBe('node --version');
    expect(toolTitle('read', 'Read notes/plan.md')).toBe('Read notes/plan.md');
  });

  it('reads an app call without a title of its own in words', () => {
    expect(appAction('mcp__halfdesk__suites_read_file')?.title).toBe('Suites: read file');
    expect(appAction('mcp_halfdesk_suites_read_file')?.title).toBe('Suites: read file');
  });
});

describe("an answer's footer", () => {
  it('names the model on every answer of a session, and the new one once another session starts', () => {
    const user = (id: string, at: number): ChatItem => ({ type: 'user', id, text: id, at });
    const agent = (event: AgentEvent, at: number): ChatItem => ({ type: 'agent', event, at });
    const answer = (text: string, at: number) => [agent({ type: 'text', delta: text }, at), agent({ type: 'turnEnd', status: 'completed', error: null }, at + 1)];
    const log = fold([
      user('u1', 1),
      agent({ type: 'started', sessionId: 's1', model: 'northwind/llama3.2:3b' }, 2),
      ...answer('one', 3),
      user('u2', 5),
      ...answer('two', 6),
      // Another provider in use: the session starts again there.
      user('u3', 8),
      agent({ type: 'started', sessionId: 's1', model: 'southwind/qwen3:8b' }, 9),
      ...answer('three', 10),
      // An agent that doesn't say its model: no name, rather than the last one's.
      user('u4', 12),
      agent({ type: 'started', sessionId: 's2', model: null }, 13),
      ...answer('four', 14),
    ]);
    expect(log.flatMap((message) => (message.role === 'assistant' ? [message.model] : []))).toEqual(['northwind/llama3.2:3b', 'northwind/llama3.2:3b', 'southwind/qwen3:8b', null]);
  });
});
