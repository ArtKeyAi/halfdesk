import { dashboardSdk, type InputField } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { checkCall, type CallFacts } from './call';
import { globRegExp, pathProblem } from './paths';

const field = (id: string, type: InputField['type'], extra: Partial<InputField> = {}): InputField => ({
  id,
  type,
  title: id,
  description: null,
  required: false,
  default: null,
  options: [],
  ...extra,
});

const defaultInputs = [field('topic', 'text', { required: true, default: 'Green tea' }), field('count', 'number')];

const facts: CallFacts = {
  inputs: defaultInputs,
  parameters: [field('tone', 'choice', { options: ['Calm', 'Bold'] }), field('length', 'number')],
  keys: ['SEO_API_KEY', 'PUBLISH_TOKEN', 'SINK_KEY'],
  services: ['ahrefs'],
  domains: ['api.example.com', '*.seo.test', 'localhost:8080', 'sink.example.org'],
  actions: [
    { name: 'check-links', inputs: [field('fast', 'toggle', { default: false })] },
    { name: 'publish', inputs: [field('slug', 'text', { required: true })] },
  ],
  bundles: ['posts'],
  runIds: ['run00001'],
  workflows: [
    { id: 'default', inputs: defaultInputs },
    { id: 'outreach', inputs: [field('url', 'text', { required: true })] },
  ],
  agents: ['writer', 'editor', 'outreach'],
  collections: [
    {
      name: 'backlinks',
      title: 'Backlinks',
      key: 'url',
      fields: [field('url', 'text', { required: true }), field('status', 'choice', { options: ['found', 'pitched', 'live'], default: 'found' }), field('rating', 'number')],
    },
    { name: 'rankings', title: 'Rankings', key: 'keyword', fields: [field('keyword', 'text', { required: true }), field('rank', 'number')] },
  ],
  reservedKeys: { PUBLISH_TOKEN: 'action:publish' },
  // sink.example.org was added to domains: since the user last confirmed the safety settings.
  keyDomains: ['api.example.com', '*.seo.test', 'localhost:8080'],
  pendingGates: [
    { runId: 'run00001', stepId: 'review', kind: 'approval' },
    { runId: 'run00001', stepId: 'publish', kind: 'publish' },
  ],
  outcomes: [field('replied', 'toggle', { title: 'Got a reply', required: true }), field('signed', 'choice', { title: 'Signed', options: ['yes', 'no'] })],
  schedules: [
    { id: 'abcd1234', createdBy: 'dashboard' },
    { id: 'mine0001', createdBy: 'you' },
  ],
};

const ours = 'run00001';
const theirs = 'run99999';

/** Every SDK method, once allowed and once refused (with part of the reason). */
const cases: Record<string, { allowed: unknown; refused: unknown; reason: string }> = {
  'suite.get': { allowed: {}, refused: 'all', reason: 'expected object' },
  'runs.list': { allowed: { limit: 20 }, refused: { limit: 0 }, reason: 'limit' },
  'runs.get': { allowed: { runId: ours }, refused: { runId: theirs }, reason: "isn't one of this suite's runs" },
  'runs.start': {
    allowed: { inputs: { url: 'https://news.example.org/a' }, workflow: 'outreach', record: { collection: 'backlinks', id: 'https://news.example.org/a' } },
    refused: { inputs: {}, workflow: 'outreach' },
    reason: 'url is required.',
  },
  'runs.task': {
    allowed: { title: 'Find topics', prompt: 'List five.', tier: 'fast', agents: ['writer', 'editor'], maxTurns: 12, record: { collection: 'rankings', id: 'seo tools' } },
    refused: { title: 'Find topics', prompt: 'List five.', agents: ['writer', 'publisher'] },
    reason: 'no subagent "publisher"',
  },
  'runs.stop': { allowed: { runId: ours }, refused: { runId: theirs }, reason: "isn't one of this suite's runs" },
  'runs.resume': { allowed: { runId: ours }, refused: { runId: 'nope' }, reason: 'runId' },
  'runs.decide': {
    allowed: { runId: ours, stepId: 'review', decision: 'approve' },
    refused: { runId: ours, stepId: 'nope', decision: 'approve' },
    reason: "isn't waiting for approval",
  },
  'runs.answer': {
    allowed: { runId: ours, requestId: 'ideas:1', answer: { type: 'permission', decision: 'allow' } },
    refused: { runId: ours, requestId: 'ideas:1', answer: { type: 'maybe' } },
    reason: 'answer',
  },
  'runs.feedback': {
    allowed: { runId: ours, verdict: 'comment', comment: 'Shorter, please.' },
    refused: { runId: theirs, verdict: 'approve', comment: null },
    reason: "isn't one of this suite's runs",
  },
  'runs.undo': { allowed: {}, refused: [], reason: 'expected object' },
  'runs.estimate': { allowed: undefined, refused: 'now', reason: 'expected object' },
  'files.list': { allowed: { glob: 'data/**/*.json', fields: true }, refused: { glob: '../**' }, reason: '. or .. parts' },
  'files.read': { allowed: { path: 'notes/draft.md' }, refused: { path: 'C:/Windows/win.ini' }, reason: 'relative to the suite folder' },
  'files.write': { allowed: { path: 'data/backlinks.json', text: '[]' }, refused: { path: '.claude/settings.json', text: '{}' }, reason: 'generates this file' },
  'files.delete': { allowed: { path: 'data/old.json' }, refused: { path: 'CLAUDE.md' }, reason: 'generates this file' },
  'net.fetch': {
    allowed: { url: 'https://api.example.com/v1/rank', keyHeaders: [{ header: 'Authorization', key: 'SEO_API_KEY', format: 'Bearer {key}' }] },
    refused: { url: 'https://api.example.com/v1/rank', keyHeaders: [{ header: 'Authorization', key: 'OPENAI_API_KEY' }] },
    reason: "OPENAI_API_KEY isn't a key this suite declares",
  },
  'files.open': { allowed: { path: 'notes/published.md' }, refused: { path: '.git/config' }, reason: '.git folders are off limits' },
  'files.reveal': { allowed: { path: 'notes' }, refused: { path: 'notes\\draft.md' }, reason: 'forward slashes' },
  'files.import': { allowed: { accept: ['csv', '.PDF'], multiple: true }, refused: { accept: ['*.csv'] }, reason: 'an extension' },
  'files.importDropped': { allowed: { files: [new File(['a'], 'bank.csv')] }, refused: { files: [{ name: 'bank.csv' }] }, reason: 'a File from a drop' },
  'files.export': { allowed: { name: 'q3.csv', from: 'reports/q3.csv' }, refused: { name: 'q3.csv', from: '../q3.csv' }, reason: 'can\'t contain . or ..' },
  'files.openExported': { allowed: { path: 'C:\\Users\\me\\Downloads\\q3.csv' }, refused: { path: '' }, reason: 'path' },
  'files.revealExported': { allowed: { path: '/home/me/q3.csv' }, refused: {}, reason: 'path' },
  'parameters.get': { allowed: {}, refused: 7, reason: 'expected object' },
  'parameters.save': { allowed: { values: { tone: 'Bold' } }, refused: { values: { voice: 'loud' } }, reason: 'no parameter "voice"' },
  'changes.list': { allowed: {}, refused: 'x', reason: 'expected object' },
  'changes.undo': { allowed: {}, refused: false, reason: 'expected object' },
  'chat.get': { allowed: {}, refused: 1, reason: 'expected object' },
  'chat.send': { allowed: { text: 'Find three new topics.' }, refused: { text: '' }, reason: 'text' },
  'approvals.show': { allowed: { runId: ours, stepId: 'publish' }, refused: { runId: ours, stepId: 'draft' }, reason: "isn't waiting for approval" },
  'connect.show': { allowed: { key: 'SEO_API_KEY' }, refused: { key: 'OPENAI_API_KEY' }, reason: "OPENAI_API_KEY isn't a key this suite declares" },
  // M11: the setup, its checklist and the app's setup chat.
  'setup.get': { allowed: {}, refused: 'x', reason: 'expected object' },
  'setup.open': { allowed: { item: 'service:ahrefs' }, refused: { item: 'service:stripe' }, reason: "isn't something this suite's setup has" },
  'setup.dismiss': { allowed: { dismissed: true }, refused: { dismissed: 'yes' }, reason: 'expected boolean' },
  'setup.expand': { allowed: { expanded: true }, refused: { expanded: 'yes' }, reason: 'expected boolean' },
  'records.collections': { allowed: {}, refused: 'x', reason: 'expected object' },
  'records.list': { allowed: { collection: 'backlinks', where: { status: 'live' }, limit: 50 }, refused: { collection: 'topics' }, reason: 'no collection "topics"' },
  'records.get': { allowed: { collection: 'backlinks', id: 'a' }, refused: { collection: 'posts', id: 'a' }, reason: 'no collection "posts"' },
  'records.upsert': {
    allowed: { collection: 'backlinks', fields: { url: 'https://a.example.org/', status: 'pitched', rating: 4 } },
    refused: { collection: 'backlinks', fields: { status: 'sent', colour: 'red' } },
    reason: 'Unknown field "colour".',
  },
  'records.delete': { allowed: { collection: 'backlinks', id: 'a' }, refused: { collection: 'Back Links', id: 'a' }, reason: 'collection' },
  'records.history': { allowed: { collection: 'rankings', field: 'rank' }, refused: { collection: 'keywords', id: 'a' }, reason: 'no collection "keywords"' },
  // M6.
  'schedules.list': { allowed: {}, refused: 'x', reason: 'expected object' },
  'schedules.propose': {
    allowed: { target: { workflow: 'outreach', inputs: { url: 'https://news.example.org/a' }, record: null }, cron: '0 9 * * 1' },
    refused: { target: { workflow: 'growth', inputs: {}, record: null }, cron: '0 9 * * 1' },
    reason: 'no workflow "growth"',
  },
  'schedules.pause': { allowed: { scheduleId: 'mine0001' }, refused: { scheduleId: 'zzzz9999' }, reason: "isn't one of this suite's" },
  'schedules.remove': { allowed: { scheduleId: 'abcd1234' }, refused: { scheduleId: 'mine0001' }, reason: 'removes only the schedules it proposed' },
  'outcomes.get': { allowed: { runId: ours }, refused: { runId: theirs }, reason: "isn't one of this suite's runs" },
  'outcomes.set': { allowed: { runId: ours, values: { replied: true, signed: null } }, refused: { runId: ours, values: { colour: 'red' } }, reason: 'Unknown field "colour".' },
  'rules.list': { allowed: {}, refused: 'x', reason: 'expected object' },
  // M6d: declared actions and bundles only, documents inside the folder.
  'documents.get': { allowed: { path: 'reports/week.md' }, refused: { path: '../secret.md' }, reason: '. or .. parts' },
  'bundles.list': { allowed: { name: 'posts' }, refused: { name: 'drafts' }, reason: 'no bundle "drafts"' },
  'bundles.get': { allowed: { name: 'posts', key: 'tea' }, refused: { name: 'drafts', key: 'tea' }, reason: 'no bundle "drafts"' },
  'actions.list': { allowed: {}, refused: 'x', reason: 'expected object' },
  'actions.run': { allowed: { name: 'publish', inputs: { slug: 'tea' } }, refused: { name: 'publish', inputs: {} }, reason: 'is required.' },
};

describe('checkCall', () => {
  it('has a case for every SDK method', () => {
    expect(Object.keys(cases).sort()).toEqual(Object.keys(dashboardSdk).sort());
  });

  it.each(Object.entries(cases))('%s: allows a good call and refuses a bad one with a reason', (method, { allowed, refused, reason }) => {
    const ok = checkCall(facts, { method, params: allowed });
    expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true, method });
    const no = checkCall(facts, { method, params: refused });
    expect(no.ok).toBe(false);
    if (!no.ok) expect(no.reason).toContain(reason);
  });

  it('refuses a method the SDK lacks, and an inherited name', () => {
    expect(checkCall(facts, { method: 'keys.list', params: {} })).toEqual({ ok: false, reason: 'There is no dashboard call "keys.list".' });
    expect(checkCall(facts, { method: 'toString', params: {} }).ok).toBe(false);
  });

  it('returns checked values: inputs with defaults, extra fields dropped as zod does', () => {
    const start = checkCall(facts, { method: 'runs.start', params: { inputs: { count: 2 }, colour: 'red' } });
    expect(start).toEqual({ ok: true, method: 'runs.start', params: { inputs: { topic: 'Green tea', count: 2 } } });
    const save = checkCall(facts, { method: 'parameters.save', params: { values: { length: 'long' } } });
    expect(save).toMatchObject({ ok: false, reason: 'parameters.save: length must be a number.' });
  });

  it("sends keys only to the suite's declared domains, and anything without keys anywhere", () => {
    const keyHeaders = [{ header: 'X-Key', key: 'SEO_API_KEY' }];
    const fetch = (url: string, withKeys = true) => checkCall(facts, { method: 'net.fetch', params: { url, ...(withKeys ? { keyHeaders } : {}) } });
    expect(fetch('https://API.example.com:443/v1').ok).toBe(true);
    expect(fetch('https://eu.rank.seo.test/x').ok).toBe(true);
    expect(fetch('http://localhost:8080/x').ok).toBe(true);
    expect(fetch('https://seo.test/x')).toMatchObject({ ok: false, reason: expect.stringContaining('Declare it under domains:') });
    expect(fetch('https://api.example.com.evil.test/x').ok).toBe(false);
    expect(fetch('http://localhost:9090/x').ok).toBe(false);
    expect(fetch('https://anywhere.test/x', false).ok).toBe(true);
  });

  it('passes a decision on any of its pending gates, money, publish, send and delete included (2026-11-30)', () => {
    for (const kind of ['money', 'publish', 'send', 'delete'] as const) {
      const gates = { ...facts, pendingGates: [{ runId: ours, stepId: 'act', kind }] };
      for (const decision of ['approve', 'reject'] as const) {
        expect(checkCall(gates, { method: 'runs.decide', params: { runId: ours, stepId: 'act', decision } }).ok).toBe(true);
      }
      // The app's own sheet is how a dashboard asks for it.
      expect(checkCall(gates, { method: 'approvals.show', params: { runId: ours, stepId: 'act' } }).ok).toBe(true);
    }
    expect(checkCall(facts, { method: 'runs.decide', params: { runId: ours, stepId: 'review', decision: 'reject', comment: 'No.' } }).ok).toBe(true);
    // A gate the facts don't show as pending is refused rather than guessed at.
    expect(checkCall({ ...facts, pendingGates: [] }, { method: 'runs.decide', params: { runId: ours, stepId: 'review', decision: 'approve' } })).toMatchObject({
      ok: false,
      reason: "runs.decide: that step isn't waiting for approval.",
    });
  });

  it('never sends a reserved key, and sends keys only to confirmed domains (D8, D10)', () => {
    const fetch = (url: string, key: string) => checkCall(facts, { method: 'net.fetch', params: { url, keyHeaders: [{ header: 'Authorization', key, format: 'Bearer {key}' }] } });
    expect(fetch('https://api.example.com/v1', 'PUBLISH_TOKEN')).toEqual({
      ok: false,
      reason: 'net.fetch: PUBLISH_TOKEN is reserved for the action publish; it never reaches a dashboard.',
    });
    expect(fetch('https://sink.example.org/send', 'SINK_KEY')).toEqual({ ok: false, reason: "net.fetch: sink.example.org isn't confirmed yet; confirm it in the app first." });
    expect(checkCall({ ...facts, keyDomains: [...facts.keyDomains, 'sink.example.org'] }, { method: 'net.fetch', params: { url: 'https://SINK.example.org/send', keyHeaders: [{ header: 'X-Key', key: 'SINK_KEY' }] } }).ok).toBe(true);
    // Without key headers, an unconfirmed domain can still be fetched.
    expect(checkCall(facts, { method: 'net.fetch', params: { url: 'https://sink.example.org/send' } }).ok).toBe(true);
  });

  it('runs a workflow that exists, with its own inputs, and links only to collections that exist', () => {
    const start = (params: unknown) => checkCall(facts, { method: 'runs.start', params });
    expect(start({ inputs: {}, workflow: 'grow' })).toMatchObject({ ok: false, reason: 'runs.start: this suite has no workflow "grow" (it has default, outreach).' });
    expect(start({ inputs: { url: 'https://a.example.org/' }, workflow: 'outreach', record: { collection: 'posts', id: 'x' } })).toMatchObject({
      ok: false,
      reason: 'runs.start: this suite has no collection "posts".',
    });
    expect(start({ inputs: { url: 'https://a.example.org/', topic: 'dropped' }, workflow: 'outreach' })).toEqual({
      ok: true,
      method: 'runs.start',
      params: { inputs: { url: 'https://a.example.org/' }, workflow: 'outreach' },
    });
    // A suite from before M5b lists no workflows: the default takes the top-level inputs.
    expect(checkCall({ ...facts, workflows: [] }, { method: 'runs.start', params: { inputs: {} } })).toMatchObject({ ok: true, params: { inputs: { topic: 'Green tea' } } });
  });

  it('keeps schedules to proposals: never on, never pre-approved, and only its own removed (M6)', () => {
    const propose = checkCall(facts, {
      method: 'schedules.propose',
      params: { target: { workflow: 'outreach', inputs: { url: 'https://a.example.org/', colour: 'red' }, record: null }, cron: '0 9 * * *', on: true, skipApproval: true, preApproved: true },
    });
    // What a dashboard can't ask for isn't in the checked call at all (the orchestrator adds `on: false` itself).
    expect(propose).toEqual({
      ok: true,
      method: 'schedules.propose',
      params: { target: { workflow: 'outreach', inputs: { url: 'https://a.example.org/' }, record: null }, cron: '0 9 * * *' },
    });
    expect(checkCall(facts, { method: 'schedules.propose', params: { target: { workflow: 'outreach', inputs: {}, record: null }, cron: '0 9 * * *' } })).toMatchObject({
      ok: false,
      reason: 'schedules.propose: url is required.',
    });
    expect(checkCall(facts, { method: 'schedules.propose', params: { target: { workflow: 'outreach', inputs: { url: 'x' }, record: { collection: 'posts', id: 'a' } }, cron: '0 9 * * *' } })).toMatchObject({
      ok: false,
      reason: 'schedules.propose: this suite has no collection "posts".',
    });
    // M8b: an action target, as AUTHORING.md documents it: the action must be declared, and its inputs fit it.
    expect(checkCall(facts, { method: 'schedules.propose', params: { target: { kind: 'action', name: 'check-links', inputs: {}, record: null }, cron: '0 9 * * *' } })).toEqual({
      ok: true,
      method: 'schedules.propose',
      params: { target: { kind: 'action', name: 'check-links', inputs: { fast: false }, record: null }, cron: '0 9 * * *' },
    });
    expect(checkCall(facts, { method: 'schedules.propose', params: { target: { kind: 'action', name: 'rank-check', inputs: {}, record: null }, cron: '0 9 * * *' } })).toMatchObject({
      ok: false,
      reason: 'schedules.propose: this suite has no action "rank-check".',
    });
    // Pause any of this suite's; remove only what a dashboard proposed; another suite's schedule is out of reach.
    expect(checkCall(facts, { method: 'schedules.pause', params: { scheduleId: 'abcd1234' } }).ok).toBe(true);
    expect(checkCall(facts, { method: 'schedules.remove', params: { scheduleId: 'mine0001' } })).toEqual({
      ok: false,
      reason: 'schedules.remove: a dashboard removes only the schedules it proposed. Pause this one instead.',
    });
    expect(checkCall({ ...facts, schedules: [] }, { method: 'schedules.remove', params: { scheduleId: 'abcd1234' } })).toMatchObject({ ok: false, reason: expect.stringContaining("isn't one of this suite's") });
    for (const method of ['schedules.setOn', 'schedules.accept', 'schedules.update', 'schedules.create']) expect(checkCall(facts, { method, params: { scheduleId: 'abcd1234', on: true } }).ok).toBe(false);
  });

  it('checks outcome fields, and keeps the outcomes collection read only (M6)', () => {
    const set = (values: unknown, withFacts = facts) => checkCall(withFacts, { method: 'outcomes.set', params: { runId: ours, values } });
    expect(set({ replied: true })).toEqual({ ok: true, method: 'outcomes.set', params: { runId: ours, values: { replied: true } } });
    // Every outcome is optional, so a required one can still be cleared.
    expect(set({ replied: null }).ok).toBe(true);
    expect(set({ replied: 'yes' })).toMatchObject({ ok: false, reason: 'outcomes.set: Got a reply must be true or false.' });
    expect(set({ signed: 'maybe' })).toMatchObject({ ok: false, reason: 'outcomes.set: Signed must be one of: yes, no.' });
    // Nothing to record is allowed (the run comes back as it is).
    expect(set({}).ok).toBe(true);
    expect(set({ replied: true }, { ...facts, outcomes: [] })).toMatchObject({ ok: false, reason: expect.stringContaining('records no outcomes') });

    const withOutcomes = { ...facts, collections: [...facts.collections, { name: 'outcomes', title: 'Outcomes', key: null, fields: facts.outcomes.map((item) => ({ ...item, required: false })) }] };
    expect(checkCall(withOutcomes, { method: 'records.list', params: { collection: 'outcomes', where: { replied: true } } }).ok).toBe(true);
    expect(checkCall(withOutcomes, { method: 'records.history', params: { collection: 'outcomes', field: 'replied' } }).ok).toBe(true);
    for (const method of ['records.upsert', 'records.delete']) {
      expect(checkCall(withOutcomes, { method, params: { collection: 'outcomes', id: ours, fields: { replied: true } } })).toEqual({ ok: false, reason: `${method}: outcomes are recorded on a run: use recordOutcome.` });
    }
  });

  it('only fetches http and https', () => {
    expect(checkCall(facts, { method: 'net.fetch', params: { url: 'file:///C:/secret.txt' } })).toMatchObject({ ok: false, reason: expect.stringContaining('http') });
    expect(checkCall(facts, { method: 'net.fetch', params: { url: 'http://127.0.0.1:8080/x' } }).ok).toBe(true);
  });
});

describe('paths', () => {
  it('refuses every way out of the folder and the Windows tricks, ignoring case', () => {
    for (const path of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'c:x', 'a//b', 'a/', './a', 'a\u0000b', 'a:stream', 'NUL', 'con.txt', 'data/aux.json', '.GIT/config', 'x/.git/HEAD', 'a. /b', 'a./b']) {
      expect(pathProblem(path, 'read'), path).not.toBeNull();
    }
    // M6c: the app's own folder (the context) is read-only to dashboards, and edit jobs never copy or change it.
    for (const path of ['claude.md', 'OpenCode.jsonc', '.Claude/settings.json', '.codex', '.agents/skills/x/SKILL.md', '.opencode/agent/a.md', '.halfdesk/context/notes.md', '.HalfDesk']) {
      expect(pathProblem(path, 'write'), path).not.toBeNull();
      expect(pathProblem(path, 'read'), path).toBeNull();
    }
    expect(pathProblem('docs/CLAUDE.md', 'write')).toBeNull();
    expect(pathProblem('data/backlinks 2026.json', 'write')).toBeNull();
  });

  it('matches globs within folders and across them', () => {
    expect(globRegExp('data/*.json').test('data/a.json')).toBe(true);
    expect(globRegExp('data/*.json').test('data/x/a.json')).toBe(false);
    expect(globRegExp('**/*.md').test('notes/drafts/a.md')).toBe(true);
    expect(globRegExp('**/*.md').test('a.md')).toBe(true);
    expect(globRegExp('data/**').test('data/x/y.json')).toBe(true);
    expect(globRegExp('report-?.csv').test('REPORT-1.csv')).toBe(true);
    expect(globRegExp('a+b.txt').test('aab.txt')).toBe(false);
  });
});
