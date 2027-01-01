import type { AgentEvent } from '@halfdesk/types';
import { expect, it } from 'vitest';
import { scrubEvents } from './scrub-events';

it('hides a value an agent writes in two pieces of text, and keeps the order of its events', () => {
  const clean = scrubEvents(() => [{ value: 'sk-fake-0123456789', label: '[CRM]' }]);
  const tool = { type: 'tool', id: '1', name: 'Bash', kind: 'execute', title: 'echo sk-fake-0123456789', detail: null, status: 'done', paths: [] } as unknown as AgentEvent;
  const events: AgentEvent[] = [
    { type: 'text', delta: 'The key is sk-fake-01' },
    { type: 'text', delta: '23456789, and it starts with sk-' },
    tool,
    { type: 'thinking', delta: 's' },
    { type: 'text', delta: 'k' },
  ];
  expect([...events.flatMap((event) => clean.push(event)), ...clean.rest()]).toEqual([
    { type: 'text', delta: 'The key is ' },
    { type: 'text', delta: '[CRM], and it starts with ' },
    { type: 'text', delta: 'sk-' },
    { ...tool, title: 'echo [CRM]' },
    { type: 'thinking', delta: 's' },
    { type: 'text', delta: 'k' },
  ]);
});
