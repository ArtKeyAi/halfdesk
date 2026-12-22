import type { ImportInfo, ImportReview } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { confirmFor, importForChat, waitForImport } from '../chat/tools';

const review = (extra: Partial<ImportReview> = {}): ImportReview => ({
  hasDashboard: false,
  name: 'Changelog kit',
  description: null,
  version: null,
  author: null,
  license: null,
  kind: 'claudePlugin',
  minTier: null,
  workflows: [],
  agents: [],
  inputs: [],
  setup: [],
  skills: [],
  scripts: [],
  keys: [],
  domains: [],
  actions: [],
  mcpServers: [],
  requirements: { tools: [], gpu: 'none', notes: null },
  files: [{ path: 'suite.yaml', kind: 'suite', bytes: 10 }],
  skipped: [],
  secretsRemoved: [],
  notes: [],
  merge: null,
  ...extra,
});

const info = (value: ImportReview): ImportInfo => ({
  id: 'imp00001',
  source: { type: 'mcpConfig', text: '{"mcpServers":{}}' },
  label: 'Pasted MCP server config',
  kind: 'claudePlugin',
  status: 'ready',
  updateOf: null,
  agentId: 'claude',
  tier: 'standard',
  startedAt: 1,
  endedAt: 2,
  progress: ['a', 'b'],
  choices: [],
  error: null,
  review: value,
  usage: null,
  suiteId: null,
});

describe('the chat and imports', () => {
  it('asks the user before accepting an import that brings code or keys, or in a mode other than Manual', async () => {
    const risky = review({
      scripts: [{ path: 'hooks/hooks.json', kind: 'hook', runs: 'node scripts/hello.mjs', when: 'SessionStart', declared: false, kept: true }],
      keys: [{ name: 'TRACKER_TOKEN', title: 'Tracker token', description: null, required: true, foundIn: [], declared: true, stored: true }],
      mcpServers: [{ name: 'tracker', type: 'http', target: 'https://api.tracker.example.com/mcp', keys: ['TRACKER_TOKEN'] }],
    });
    const card = await confirmFor('imports.accept', { importId: 'imp00001', mode: 'manual' }, async () => info(risky));
    expect(card?.title).toBe('Accept the import "Changelog kit"');
    expect(card?.detail).toContain('Runs (hook, SessionStart): node scripts/hello.mjs');
    expect(card?.detail).toContain('Connects to (MCP server tracker): https://api.tracker.example.com/mcp');
    expect(card?.detail).toContain('Binds the stored keys: TRACKER_TOKEN');

    expect(await confirmFor('imports.accept', { importId: 'imp00001', mode: 'manual' }, async () => info(review()))).toBeNull();
    expect((await confirmFor('imports.accept', { importId: 'imp00001', mode: 'auto' }, async () => info(review())))?.detail).toContain('Mode: Auto');
  });

  it('hands the chat an import that needs an agent at once, with what it is and what turning it into a suite takes', async () => {
    const stopped: ImportInfo = { ...info(review()), intent: 'import', kind: 'skill', status: 'needsAgent', agentId: null, endedAt: null, review: null };
    const answer = (await waitForImport(async () => stopped, stopped, 60_000)) as { status: string; intent: string; message: string };
    expect(answer).toMatchObject({ status: 'needsAgent', intent: 'import' });
    expect(answer.message).toMatch(/^This is a skill, not a ready suite, so nothing was imported and no agent ran\..*imports_convert.*uses tokens/);
  });

  it('gives the chat a small view of an import, without the pasted text or the file list', () => {
    const view = importForChat(info(review()));
    expect(JSON.stringify(view)).not.toContain('mcpServers":{}');
    expect(view.review?.counts.files).toBe(1);
    expect(view).not.toHaveProperty('source');
  });
});
