import { describe, expect, it } from 'vitest';
import { appAction, toolTitle } from './chat-log';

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
  });
});
