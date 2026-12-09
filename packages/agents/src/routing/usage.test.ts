import { describe, expect, it } from 'vitest';
import { usageLimitError } from '../limits';
import { nudgesFor } from './route';
import { HOUR, NOW, agent, agyUsage, window } from './test-fixtures';
import { limitedAgents, usedPercent, windowKind, windowsFor } from './usage';

const agents = [agent('claude'), agent('codex'), agent('opencode'), agent('antigravity')];

describe('plan windows', () => {
  it('reads a window\'s kind, also from readings made before kinds existed', () => {
    expect(windowKind({ id: 'seven_day', label: 'Weekly limit' })).toBe('weekly');
    expect(windowKind({ id: 'gemini-5h', label: 'Gemini Models: 5-hour limit' })).toBe('fiveHour');
    expect(windowKind({ id: 'primary', label: '30-day' })).toBe('other');
    expect(windowKind({ id: 'primary', label: 'Weekly', kind: 'fiveHour' })).toBe('fiveHour');
  });

  it('applies Antigravity\'s group windows only to their own models', () => {
    const usage = agyUsage();
    expect(windowsFor(usage, 'claude-sonnet-5-5').map((item) => item.id)).toEqual(['3p-weekly', '3p-5h']);
    expect(windowsFor(usage, 'gemini-3.8-flash').map((item) => item.id)).toEqual(['gemini-weekly', 'gemini-5h']);
    expect(usedPercent(usage, 'gemini-4-neon')).toBe(2.3);
    expect(usedPercent(usage, 'claude-opus-5-5')).toBe(0);
  });
});

describe('limitedAgents', () => {
  it('lists an agent with a window at 100% until its reset, and not after it', () => {
    const usage = { claude: [window('fiveHour', 40), window('weekly', 100)] };
    expect(limitedAgents({ usage, now: NOW })).toEqual([{ agentId: 'claude', until: NOW + 24 * HOUR, reason: "Claude subscription's weekly window is used up" }]);
    expect(limitedAgents({ usage, now: NOW + 25 * HOUR })).toEqual([]);
  });

  it('lists an agent after a usage-limit error until its reset, or for 15 minutes without one', () => {
    const errors = [
      { agentId: 'codex' as const, error: usageLimitError('You hit your limit.', NOW + 2 * HOUR), at: NOW - HOUR },
      { agentId: 'opencode' as const, error: usageLimitError('Rate limited.', null), at: NOW - 5 * 60_000 },
      { agentId: 'antigravity' as const, error: 'Something else failed.', at: NOW },
    ];
    expect(limitedAgents({ usage: {}, errors, now: NOW })).toEqual([
      { agentId: 'codex', until: NOW + 2 * HOUR, reason: 'OpenAI subscription hit its usage limit' },
      { agentId: 'opencode', until: NOW + 10 * 60_000, reason: 'Model providers hit their usage limit' },
    ]);
  });

  it('doesn\'t list Antigravity when only its Gemini group is used up, and does when every group is', () => {
    const gemini = agyUsage().map((item) => (item.id === 'gemini-weekly' ? { ...item, usedPercent: 100, resetsAt: NOW + HOUR } : item));
    expect(limitedAgents({ usage: { antigravity: gemini }, now: NOW })).toEqual([]);
    const both = gemini.map((item) => (item.id === '3p-5h' ? { ...item, usedPercent: 100, resetsAt: NOW + 3 * HOUR } : item));
    expect(limitedAgents({ usage: { antigravity: both }, now: NOW })).toEqual([
      { agentId: 'antigravity', until: NOW + HOUR, reason: "Google AI subscription's model groups are all used up" },
    ]);
  });
});

describe('nudgesFor', () => {
  const usage = { claude: [window('fiveHour', 30), window('weekly', 82)], codex: [window('other', 10)] };

  it('suggests one move per agent per 5-hour or weekly window at 80%, to the best other agent', () => {
    expect(nudgesFor({ agents, usage, now: NOW, moves: [], dismissed: [] })).toEqual([
      {
        id: `claude:weekly:${NOW + 24 * HOUR}`,
        agentId: 'claude',
        window: 'weekly',
        windowLabel: 'weekly window',
        usedPercent: 82,
        resetsAt: NOW + 24 * HOUR,
        to: 'codex',
        since: NOW,
      },
    ]);
  });

  it('stays quiet once moved, after "Not now" until the reset, and at 100% where fallback takes over', () => {
    const moved = [{ from: 'claude' as const, to: 'codex' as const, until: NOW + 24 * HOUR, acceptedAt: NOW }];
    expect(nudgesFor({ agents, usage, now: NOW, moves: moved, dismissed: [] })).toEqual([]);
    expect(nudgesFor({ agents, usage, now: NOW, moves: [], dismissed: [`claude:weekly:${NOW + 24 * HOUR}`] })).toEqual([]);
    expect(nudgesFor({ agents, usage: { claude: [window('weekly', 100)] }, now: NOW, moves: [], dismissed: [] })).toEqual([]);
  });
});
