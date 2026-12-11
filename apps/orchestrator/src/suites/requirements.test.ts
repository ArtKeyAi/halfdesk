import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_DECLARES } from '@halfdesk/suite';
import type { SuiteDeclares } from '@halfdesk/types';
import { describe, expect, it } from 'vitest';
import { findPackages, installDepsScript } from './deps';
import { checkRequirements, refuseMissing, type RequirementsInput, type SharedServerState } from './requirements';

const declares: SuiteDeclares = {
  ...NO_DECLARES,
  keys: [
    { name: 'EXA_API_KEY', title: 'Exa', description: 'Search', required: true },
    { name: 'BLOG_TOKEN', title: 'Blog', description: null, required: true },
    { name: 'EXTRA_KEY', title: 'Extra', description: null, required: false },
  ],
  setup: [{ id: 'brand', type: 'text', title: 'Brand name', description: null, required: true, default: null, options: [] }],
  mcpServers: [{ name: 'archive', type: 'stdio', command: 'node', args: [], env: {} }],
  requirements: {
    tools: ['node', 'npx', 'definitely-missing', 'git'],
    gpu: 'none',
    notes: null,
    files: ['templates/issue.md', 'context.md'],
    mcp: [
      { name: 'archive', title: 'Archive', why: null, tools: {}, required: true },
      { name: 'notes', title: 'Notes', why: 'Reads notes', tools: {}, required: true },
      { name: 'tinyfish', title: 'TinyFish', why: null, tools: {}, required: true },
      { name: 'dataforseo', title: null, why: null, tools: {}, required: true },
      { name: 'exa', title: 'Exa', why: null, tools: {}, required: false },
      { name: 'bhived', title: 'bhived', why: null, tools: {}, required: true },
    ],
  },
};

const servers: SharedServerState[] = [
  { id: 's-notes', name: 'notes-server', title: 'Notes', auth: 'none', signedIn: false, slots: [{ key: 'NOTES', stored: true }] },
  { id: 's-tiny', name: 'tinyfish', title: 'TinyFish', auth: 'oauth', signedIn: false, slots: [] },
  { id: 's-seo', name: 'seo', title: 'SEO', auth: 'oauth', signedIn: false, slots: [{ key: 'SEO_LOGIN', stored: false }] },
];

const input = (change: Partial<RequirementsInput> = {}): RequirementsInput => ({
  declares,
  setup: { version: 1, values: {}, keys: { BLOG_TOKEN: 'OLD_BLOG' }, mcp: { notes: 's-notes', dataforseo: 's-seo' }, skip: ['mcp:bhived'] },
  storedKeys: ['EXA_API_KEY', 'NOTES'],
  servers,
  checkTool: (name) => ({ found: name === 'git', title: name === 'node' ? 'Node.js' : name, install: name === 'node' || name === 'npx' ? 'node' : null }),
  fileExists: (path) => path === 'context.md',
  packages: [
    { folder: 'helpers', installed: false },
    { folder: '.', installed: true },
  ],
  sourceHas: (id) => id === 'mcp:tinyfish' || id === 'key:EXA_API_KEY',
  ...change,
});

describe('checkRequirements', () => {
  it('gives each requirement its state and fixes, in onboarding order', () => {
    const items = checkRequirements(input());
    const shown = items.map(({ id, state, detail, fixes }) => [id, state, detail, fixes.map((fix) => `${fix.action}${fix.target ? `:${fix.target}` : ''}`)]);
    expect(shown).toEqual([
      ['mcp:archive', 'met', null, []],
      ['mcp:notes', 'met', null, []],
      // Not linked: a same-named shared server first, then the source project, the agent search, the registry, and run without it.
      ['mcp:tinyfish', 'missing', 'Not connected', ['useShared:s-tiny', 'importSource', 'find:tinyfish', 'registry:tinyfish', 'skip']],
      ['mcp:dataforseo', 'missing', 'Not signed in, and needs the key SEO_LOGIN', ['signIn:s-seo', 'pasteKey:SEO_LOGIN', 'skip']],
      ['mcp:exa', 'warning', 'Not connected', ['find:exa', 'registry:exa']],
      ['mcp:bhived', 'skipped', 'Not connected', ['find:bhived', 'registry:bhived']],
      ['key:EXA_API_KEY', 'missing', 'Not linked', ['useShared:EXA_API_KEY', 'importSource', 'pasteKey:EXA_API_KEY', 'skip']],
      ['key:BLOG_TOKEN', 'missing', "OLD_BLOG isn't in the keychain", ['pasteKey:OLD_BLOG', 'skip']],
      ['key:EXTRA_KEY', 'warning', 'Not linked', ['pasteKey:EXTRA_KEY']],
      ['setup:brand', 'missing', 'Not filled in', ['fill:brand', 'skip']],
      ['tool:node', 'missing', 'Not found on this computer', ['install:node', 'skip']],
      ['tool:npx', 'missing', 'Not found on this computer', ['install:node', 'skip']],
      ['tool:definitely-missing', 'missing', 'Not found on this computer', ['skip']],
      ['tool:git', 'met', null, []],
      ['file:templates/issue.md', 'missing', 'Not in the suite folder', ['include:templates/issue.md', 'skip']],
      ['file:context.md', 'met', null, []],
      ['deps:helpers', 'missing', 'Not installed', ['install:helpers', 'skip']],
      ['deps:.', 'met', null, []],
    ]);
    expect(items.find((item) => item.id === 'mcp:dataforseo')?.title).toBe('dataforseo');

    // With an agent installed, its MCP config comes after the source project, for a need not linked or a linked one missing a key.
    const withAgents = checkRequirements(input({ agentsInstalled: true }));
    const fixesOf = (id: string) => withAgents.find((item) => item.id === id)?.fixes.map((fix) => fix.action);
    expect(fixesOf('mcp:tinyfish')).toEqual(['useShared', 'importSource', 'importAgent', 'find', 'registry', 'skip']);
    expect(fixesOf('mcp:dataforseo')).toEqual(['importAgent', 'signIn', 'pasteKey', 'skip']);
  });

  it('offers a met key or linked server the source project has one quiet "Import again", never on a skipped or bundled one', () => {
    const items = checkRequirements(
      input({
        storedKeys: ['EXA_API_KEY', 'NOTES', 'EXTRA_KEY'],
        setup: { version: 1, values: {}, keys: { EXA_API_KEY: 'EXA_API_KEY', EXTRA_KEY: 'EXTRA_KEY' }, mcp: { notes: 's-notes' }, skip: ['key:EXTRA_KEY'] },
        sourceHas: (id) => ['key:EXA_API_KEY', 'key:BLOG_TOKEN', 'key:EXTRA_KEY', 'mcp:notes', 'mcp:archive'].includes(id),
      }),
    );
    const row = (id: string) => items.find((item) => item.id === id)!;
    const again = { action: 'importSource', label: 'Import again from the source project', target: null };
    expect(row('key:EXA_API_KEY')).toMatchObject({ state: 'met', fixes: [again] });
    expect(row('mcp:notes')).toMatchObject({ state: 'met', fixes: [again] });
    // The unmet key keeps the normal import; a skipped or bundled one gets nothing.
    expect(row('key:BLOG_TOKEN').state).toBe('missing');
    expect(row('key:BLOG_TOKEN').fixes.find((fix) => fix.action === 'importSource')?.label).toBe('Import from the source project');
    expect(row('key:EXTRA_KEY')).toMatchObject({ state: 'skipped', fixes: [] });
    expect(row('mcp:archive')).toMatchObject({ state: 'met', fixes: [] });
  });

  it("doesn't read the suite's own server as connected while a required key it reads isn't in the keychain", () => {
    const withKeys: SuiteDeclares = { ...declares, mcpServers: [{ name: 'archive', type: 'http', url: 'https://archive.example.com/mcp', headers: { Authorization: 'Bearer ${BLOG_TOKEN}', 'X-Extra': '${EXTRA_KEY}' } }] };
    const archive = (change: Partial<RequirementsInput> = {}) => checkRequirements(input({ declares: withKeys, ...change })).find((item) => item.id === 'mcp:archive')!;
    // BLOG_TOKEN is linked to OLD_BLOG, which isn't stored; the optional EXTRA_KEY doesn't hold it.
    expect(archive()).toMatchObject({ state: 'missing', detail: 'Needs the key BLOG_TOKEN', fixes: [{ action: 'skip' }] });
    expect(archive({ storedKeys: ['EXA_API_KEY', 'NOTES', 'OLD_BLOG'] })).toMatchObject({ state: 'met', detail: null });
  });

  it('meets an MCP need through a link once its server is signed in and its keys are stored, and refuses with one sentence while anything is missing', () => {
    const signedIn = servers.map((server) => (server.id === 's-seo' ? { ...server, signedIn: true, slots: [{ key: 'SEO_LOGIN', stored: true }] } : server));
    expect(checkRequirements(input({ servers: signedIn })).find((item) => item.id === 'mcp:dataforseo')?.state).toBe('met');
    // A link to a server that was removed reads as such.
    expect(checkRequirements(input({ servers: servers.filter((server) => server.id !== 's-notes') })).find((item) => item.id === 'mcp:notes')?.detail).toBe(
      'The server it was linked to is gone',
    );

    const small: SuiteDeclares = { ...NO_DECLARES, keys: [{ name: 'API_KEY', title: 'API', description: null, required: true }], requirements: { ...NO_DECLARES.requirements, files: ['a.md'] } };
    const items = checkRequirements(input({ declares: small, setup: { version: 1, values: {}, keys: {} }, packages: [] }));
    expect(() => refuseMissing(items)).toThrow('Connect what this suite needs first: API_KEY (key, not linked), a.md (file, not in the suite folder).');
    expect(() => refuseMissing(checkRequirements(input({ declares: small, setup: { version: 1, values: {}, keys: {}, skip: ['key:API_KEY', 'file:a.md'] }, packages: [] })))).not.toThrow();
  });
});

describe('the browser', () => {
  const feature = (id: string, needs: string[][], recommended = false) => ({ id, title: id === 'live' ? 'Checks in your browser' : 'Reports', unlocks: id === 'live' ? 'See pages as you see them.' : null, needs, recommended });
  const withBrowser = (features: ReturnType<typeof feature>[]): SuiteDeclares => ({
    ...NO_DECLARES,
    browser: { why: 'Opens your pages.', vision: false },
    onboarding: { profile: [], features, services: [], questions: [], firstWin: null },
  });
  const browser = (declares: SuiteDeclares, change: Partial<RequirementsInput> = {}) =>
    checkRequirements(input({ declares, setup: { version: 1, values: {}, keys: {} }, packages: [], browser: 'install', ...change })).find((item) => item.kind === 'browser')!;

  it('is required only while a picked feature needs it, else optional with a hint, and never offers "Run without it"', () => {
    const features = [feature('live', [['browser']]), feature('reports', [])];
    // Off by default and never picked: optional, and the line says what turning its feature on adds.
    expect(browser(withBrowser(features))).toMatchObject({
      required: false,
      state: 'warning',
      why: 'Checks in your browser, when you turn it on: See pages as you see them.',
      fixes: [{ action: 'browser' }],
    });
    // Picked in the setup chat: required, and missing until it's connected.
    expect(browser(withBrowser(features), { features: ['live'] })).toMatchObject({ required: true, state: 'missing', why: 'Opens your pages.', fixes: [{ action: 'browser' }] });
    // Turned off again (or recommended but not picked): optional.
    expect(browser(withBrowser([feature('live', [['browser']], true)]), { features: ['reports'] })).toMatchObject({ required: false, state: 'warning' });
    // Recommended and not chosen yet counts as picked.
    expect(browser(withBrowser([feature('live', [['browser']], true)]))).toMatchObject({ required: true, state: 'missing' });
    // No feature names it: optional.
    expect(browser(withBrowser([feature('reports', [])]))).toMatchObject({ required: false, state: 'warning', why: 'Opens your pages.' });
    // Connected: met, picked or not.
    expect(browser(withBrowser(features), { browser: 'test' })).toMatchObject({ state: 'met', detail: null, fixes: [] });
  });
});

describe('kept dependencies', () => {
  it('finds package.json files with dependencies outside node_modules and dashboard/, and quotes the install folder', () => {
    const base = mkdtempSync(join(tmpdir(), 'dash-deps-'));
    try {
      const write = (path: string, json: object) => {
        mkdirSync(join(base, path, '..'), { recursive: true });
        writeFileSync(join(base, path), JSON.stringify(json));
      };
      write('helpers/package.json', { dependencies: { 'left-pad': '1.3.0' } });
      write('tools/package.json', { devDependencies: { vitest: '1' } });
      write('dashboard/package.json', { dependencies: { react: '19' } });
      write('done/package.json', { dependencies: { a: '1' } });
      write('done/node_modules/a/package.json', { dependencies: { b: '1' } });
      expect(findPackages(base).sort((a, b) => a.folder.localeCompare(b.folder))).toEqual([
        { folder: 'done', installed: true },
        { folder: 'helpers', installed: false },
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
    expect(installDepsScript("C:\\Users\\O'Neil\\blog\\helpers", 'win32')).toBe("Set-Location -LiteralPath 'C:\\Users\\O''Neil\\blog\\helpers'; if ($?) { npm install --ignore-scripts }");
    expect(installDepsScript("/home/o'neil/helpers", 'linux')).toBe("cd '/home/o'\\''neil/helpers' && npm install --ignore-scripts");
  });
});
