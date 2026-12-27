import { scrub, scrubStream, type Secrets } from '@halfdesk/host';
import type { AgentEvent } from '@halfdesk/types';

/**
 * An agent's events with the key values taken out, before they're written to disk or shown. Its text comes in small
 * pieces, so a value split over two of them is hidden too: the end of a piece that may be the start of one waits for
 * the next piece, or for the next event of another kind. `rest` gives what still waits once the agent is done.
 */
export function scrubEvents(secrets: () => Secrets): { push(event: AgentEvent): AgentEvent[]; rest(): AgentEvent[] } {
  type Text = Extract<AgentEvent, { type: 'text' | 'thinking' }>;
  const stream = scrubStream(secrets);
  let last: Text | null = null;
  const text = (event: Text, delta: string): AgentEvent[] => (delta ? [{ ...event, delta }] : []);
  const rest = () => {
    const event = last;
    last = null;
    return event ? text(event, stream.rest()) : [];
  };
  return {
    push(event) {
      if (event.type !== 'text' && event.type !== 'thinking') return [...rest(), scrub(event, secrets())];
      const before = last?.type === event.type ? [] : rest();
      last = event;
      return [...before, ...text(event, stream.push(event.delta))];
    },
    rest,
  };
}
