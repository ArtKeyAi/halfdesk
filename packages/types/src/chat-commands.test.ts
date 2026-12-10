import { describe, expect, it } from 'vitest';
import { matchCommands, parseCommand, unescapeCommand } from './chat-commands';

describe('slash commands', () => {
  it('parses a known command and its arguments', () => {
    expect(parseCommand('/mode auto')).toEqual({ name: 'mode', args: 'auto' });
    expect(parseCommand('  /task write the\nweekly report ')).toEqual({ name: 'task', args: 'write the\nweekly report' });
    expect(parseCommand('/new')).toEqual({ name: 'new', args: '' });
  });

  it('leaves paths, unknown names and escaped slashes as messages', () => {
    expect(parseCommand('/etc/hosts is broken')).toBeNull();
    expect(parseCommand('/deploy now')).toBeNull();
    expect(parseCommand('please /run it')).toBeNull();
    expect(parseCommand('//mode auto')).toBeNull();
    expect(unescapeCommand('//mode auto')).toBe('/mode auto');
  });

  it('lists the commands that match what is typed, prefix matches first', () => {
    expect(matchCommands('mo').map((command) => command.name)).toEqual(['mode', 'model']);
    expect(matchCommands('e').map((command) => command.name)[0]).toBe('effort');
  });
});
