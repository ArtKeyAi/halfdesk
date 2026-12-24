import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GENERATED_END, GENERATED_START } from '@halfdesk/suite';
import type { InputField } from '@halfdesk/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { staleLines } from './stale';

const field = (id: string, title: string, type: InputField['type'], options: string[] = []): InputField =>
  ({ id, title, type, options, required: false, default: null, description: null }) as InputField;
const FIELDS = [field('postsPerWeek', 'Posts a week', 'number'), field('tone', 'Tone', 'choice', ['plain-spoken', 'expert', 'playful']), field('site', 'Your site', 'text')];
const SAVED = { postsPerWeek: 2, tone: 'plain-spoken' };

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'halfdesk-stale-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function suite(files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

describe('which saved parameters need an agent', () => {
  it('finds a line that still states an old value next to its name', () => {
    suite({
      'agents/writer.md': '# Writer\n\nWrite two posts a week, on weekdays.\n',
      'skills/blog/SKILL.md': '---\nname: blog\n---\nUse a plain-spoken tone in every draft.\n',
      'preferences.md': '---\npostsPerWeek: 2\n---\n- **Posts a week:** 2.\n',
      'suite.yaml': 'name: Blog\nworkflows:\n  plan:\n    instructions: Plan 2 posts per week.\n',
    });
    const stale = staleLines(folder, FIELDS, SAVED, { ...SAVED, postsPerWeek: 3, tone: 'expert' });
    expect(stale.map(({ file, line, parameter }) => `${file}:${line} ${parameter}`)).toEqual([
      'preferences.md:4 postsPerWeek',
      'suite.yaml:4 postsPerWeek',
      'agents/writer.md:3 postsPerWeek',
      'skills/blog/SKILL.md:4 tone',
    ]);
    expect(stale[2]).toMatchObject({ text: 'Write two posts a week, on weekdays.' });
  });

  it("doesn't count the values code writes, defaults, generated text, list numbers, other counts or a choice's options", () => {
    suite({
      'preferences.md': '---\npostsPerWeek: 2\ntone: plain-spoken\n---\n# Your preferences\n',
      'suite.yaml': [
        'name: Blog',
        'parameters:',
        '  postsPerWeek: { type: number, title: Posts a week, default: 2 }',
        'workflows:',
        '  plan:',
        '    description: Schedules posts by your posts-a-week setting.',
        '    instructions: Read the `postsPerWeek` parameter (default 2) and plan that many posts a week.',
        '',
      ].join('\n'),
      'AGENTS.md': `# Blog\n\n${GENERATED_START}\nWrite two posts a week.\n${GENERATED_END}\n\n2. Plan the posts for the week.\n`,
      'agents/editor.md': 'Never let two posts chase one keyword in the same week of the plan.\n| Refreshing old posts | 2-5 posts per week at most |\n',
      'skills/voice/SKILL.md': 'The tone setting is plain-spoken, expert or playful.\n',
    });
    expect(staleLines(folder, FIELDS, SAVED, { ...SAVED, postsPerWeek: 3, tone: 'expert' })).toEqual([]);
  });

  it("doesn't count a line that only quotes the value: an example, sample code, a condition, or one that gives way to the user", () => {
    const length = field('length', 'Post length', 'choice', ['short', 'standard', 'long']);
    suite({
      'agents/planner.md': [
        '# Planner',
        '',
        '**Examples:**',
        '- Two posts a week when standard is three posts a week (fewer but fine)',
        '',
        'Write two posts a week, for example on Monday and Thursday.',
        '',
        '```json',
        '{ "title": "Two posts a week" }',
        '```',
        '',
        '## Example',
        '',
        'Their plan says two posts a week.',
        '### What to say',
        'Two posts a week is a good start.',
        '## Style',
        'With a tone of `plain-spoken`, skip the jokes. When the tone is plain-spoken, use short words.',
        'A plan can be small, e.g. two posts a week.',
        'On two posts a week, skip the calendar.',
        '| Word count | The long post length (about 2,500 words), unless the user sets otherwise |',
        'Keep the tone plain-spoken, even in tables.',
      ].join('\n'),
      'suite.yaml': 'name: Blog\nactions:\n  buy:\n    description: Buys two posts a week.\n    gate: { kind: money, label: Two posts a week }\n',
    });
    const stale = staleLines(folder, [...FIELDS, length], { ...SAVED, length: 'long' }, { postsPerWeek: 3, tone: 'expert', length: 'short' });
    expect(stale.map(({ file, line }) => `${file}:${line}`)).toEqual(['suite.yaml:4', 'agents/planner.md:6', 'agents/planner.md:22']);
  });

  it('never needs an agent for a parameter that had no value', () => {
    suite({ 'AGENTS.md': 'Audit your site: not set yet.\n' });
    expect(staleLines(folder, FIELDS, SAVED, { ...SAVED, site: 'https://acme.example' })).toEqual([]);
  });
});
