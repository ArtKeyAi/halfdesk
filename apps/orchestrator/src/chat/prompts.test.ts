import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_DECLARES } from '@halfdesk/suite';
import { afterEach, expect, it } from 'vitest';
import { preamble } from './prompts';

let folder: string | null = null;
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = null;
});

it("gives a suite's chat its learned rules and preferences, and leaves them out when the files are missing", () => {
  folder = mkdtempSync(join(tmpdir(), 'dash-chat-prompt-'));
  const parameters = [{ id: 'tone', type: 'choice' as const, title: 'Tone', description: null, required: false, default: 'Calm', options: ['Calm', 'Bold'] }];
  const suite = { id: 'pipe0001', name: 'Blog', folder, declares: { ...NO_DECLARES, parameters } };

  expect(preamble(suite)).not.toContain('rules.md');
  writeFileSync(join(folder, 'rules.md'), '- Never publish on Fridays.\n');
  writeFileSync(join(folder, 'preferences.md'), '---\ntone: Bold\n---\nShort posts, plain words.\n');
  const text = preamble(suite);
  expect(text).toContain('## Learned rules (rules.md)');
  expect(text).toContain('- Never publish on Fridays.');
  expect(text).toContain("## The user's preferences (preferences.md)\n\nShort posts, plain words.\n\nCurrent settings:\n- Tone: Bold");
  expect(text).toContain('your own edits are kept as one change the user can undo');
  expect(preamble(null)).not.toContain('preferences');
  expect(preamble(null)).not.toContain("this suite's files yourself");
});

it('has both chats do small things themselves, start workflows and tasks as runs, use the records tools, and leave always-ask approvals to the user', () => {
  const suite = { id: 'pipe0001', name: 'Blog', folder: tmpdir(), declares: NO_DECLARES };
  expect(preamble(suite)).toContain('Answer, make a small edit or run a single command yourself');
  expect(preamble(suite)).toContain("Start this suite's workflows (runs_start) and ad-hoc tasks (runs_task");
  expect(preamble(null)).not.toContain("Don't do their work");
  expect(preamble(null)).toContain('only risky calls show the user a confirm card');
  expect(preamble(null)).toContain('plan_propose');
  expect(preamble(null)).toContain('chat_buttons');
  expect(preamble(null)).toContain('does small steps itself');
  expect(preamble(suite)).toContain('[From the dashboard] come from');
  expect(preamble(null)).toContain("Start a suite's workflows (runs_start)");
  expect(preamble(null)).toContain('records_ tools');
  expect(preamble(null)).toContain("point them to the app's approval sheet");
  expect(preamble(null)).not.toContain('[From the dashboard]');
});

it('gives both chats the app-wide context, and a suite chat its suite context but no step context', () => {
  const bundle = (notes: string) => ({ notes, items: [] });
  const context = { app: bundle('APP note.'), suite: bundle('SUITE note.'), steps: { draft: bundle('STEP note.') } };
  const appChat = preamble(null, {}, { ...context, suite: null, steps: {} });
  expect(appChat).toContain('## Context');
  expect(appChat).toContain('APP note.');
  expect(appChat).toContain('context_get');
  const suiteChat = preamble({ id: 'pipe0001', name: 'Blog', folder: tmpdir(), declares: NO_DECLARES }, {}, context);
  expect(suiteChat).toContain('APP note.');
  expect(suiteChat).toContain('SUITE note.');
  expect(suiteChat).not.toContain('STEP note.');
});

it("gives a suite's chat the parts of About you the suite names", () => {
  const onboarding = { profile: ['business' as const], features: [], services: [], questions: [], firstWin: null };
  const suite = { id: 'pipe0001', name: 'Blog', folder: tmpdir(), declares: { ...NO_DECLARES, onboarding } };
  const profile = { name: 'Acme Tea', website: '', description: 'Loose-leaf tea.', country: '', currency: '', language: '', voice: 'Warm.' };
  expect(preamble(suite, {}, null, profile)).toContain('- Name: Acme Tea\n- What they do: Loose-leaf tea.');
  expect(preamble(suite, {}, null, profile)).not.toContain('Warm.');
  expect(preamble({ ...suite, declares: NO_DECLARES }, {}, null, profile)).not.toContain('Acme Tea');
});
