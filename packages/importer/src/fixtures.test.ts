import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { ImportReview } from '@halfdesk/types';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanTemps, FIXTURES, importCase, type FixtureCase, type Imported } from './test-helpers';

/**
 * Every fixture's detection and translation against its `expected.json`: the summary, the baseline draft, the build
 * (which ends with `loadSuite`) and the review. Where the importer's design differs from the fixture on purpose,
 * the check is adapted and the deviation is listed in docs/milestones/m4/importer.md.
 */

afterAll(cleanTemps);

interface Expected extends FixtureCase {
  kind: string;
  name: string;
  description?: string | null;
  version?: string | null;
  author?: string | null;
  license?: string | null;
  choices?: Array<{ name: string; supported: boolean; reason?: string }>;
  agents?: Array<{ name: string; file?: string; from?: string }>;
  steps?: Array<{ id: string; gate?: unknown }>;
  skills?: Array<{ name: string; path: string }>;
  commands?: Array<{ name: string }>;
  mcpServers?: Array<{ name: string; type: string; target: string }>;
  scripts?: Array<{ path: string; kind: string }>;
  keys?: Array<{ proposedName: string }>;
  domains?: Array<{ host: string }>;
  inputs?: Array<{ id: string; type: string; required?: boolean }>;
  setup?: Array<{ id: string; type: string; options?: string[]; default?: unknown }>;
  requirements?: { tools: string[] };
  skipped?: Array<{ path: string; reason: string }>;
  secretsRemoved?: Array<{ proposedName: string }>;
  sameAsCase?: number;
}

/** Tools the fixtures list that only the import agent can infer (from an agent's prose). */
const INFERRED_TOOLS: Record<string, string[]> = { 'claude-plugin': ['git'] };

function loadCases(): Array<{ fixture: string; testCase: Expected; index: number }> {
  return readdirSync(FIXTURES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const expected = JSON.parse(readFileSync(join(FIXTURES, entry.name, 'expected.json'), 'utf8')) as { cases: Expected[] };
      return expected.cases.map((testCase, index) => {
        const base = testCase.sameAsCase !== undefined ? expected.cases[testCase.sameAsCase]! : testCase;
        return { fixture: entry.name, index, testCase: { ...base, ...testCase } };
      });
    });
}

describe.each(loadCases())('$fixture case $index', ({ fixture, testCase }) => {
  it(`imports ${testCase.source} (${testCase.feed})`, async () => {
    const imported = await importCase(fixture, testCase);
    await checkCase(fixture, testCase, imported);
  });
});

it('imports a Cowork plugin zipped with its files at the archive root', async () => {
  const expected = JSON.parse(await readFile(join(FIXTURES, 'cowork-plugin', 'expected.json'), 'utf8')) as { cases: Expected[] };
  const imported = await importCase('cowork-plugin', expected.cases[0]!, 'root');
  await checkCase('cowork-plugin', expected.cases[0]!, imported);
});

it('imports MCP server configs pasted as text', async () => {
  const expected = JSON.parse(await readFile(join(FIXTURES, 'mcp-server', 'expected.json'), 'utf8')) as { cases: Expected[] };
  for (const testCase of expected.cases) await checkCase('mcp-server', testCase, await importCase('mcp-server', { ...testCase, feed: 'paste' }), true);
});

it('imports a single Archon workflow file, with the command it names', async () => {
  const expected = JSON.parse(await readFile(join(FIXTURES, 'archon-workflow', 'expected.json'), 'utf8')) as { cases: Expected[] };
  const testCase = { ...expected.cases[0]!, source: 'release-flow/.archon/workflows/announce.yaml', feed: 'file' as const };
  const imported = await importCase('archon-workflow', testCase);
  expect(imported.copy.entry).toBe('.archon/workflows/announce.yaml');
  await checkCase('archon-workflow', { ...testCase, source: 'release-flow' }, imported);
});

async function checkCase(fixture: string, expected: Expected, imported: Imported, pasted = false): Promise<void> {
  const { summary, result, market, copy } = imported;
  // Paths in a case are relative to its source; a file feed's to the fixture folder; a marketplace's to the market.
  const prefix = market && expected.choose ? `plugins/${expected.choose}/` : expected.feed === 'file' && expected.source.includes('/') ? `${posix.dirname(expected.source)}/` : '';
  const adapt = (path: string) => (pasted ? posix.basename(path) : path.startsWith(prefix) ? path.slice(prefix.length) : path);
  const names = <T extends { name: string }>(list: T[] | undefined) => (list ?? []).map((item) => item.name).sort();

  expect(summary.kind).toBe(expected.kind);
  expect(summary.name).toBe(expected.name);
  for (const key of ['description', 'version', 'author', 'license'] as const) {
    if (expected[key] !== undefined) expect(summary[key], key).toBe(expected[key]);
  }
  if (expected.choices && expected.choices.length > 0) {
    expect(market?.choices.map((choice) => ({ name: choice.name, supported: choice.supported }))).toEqual(
      expected.choices.map((choice) => ({ name: choice.name, supported: choice.supported })),
    );
    for (const choice of expected.choices.filter((item) => item.reason)) {
      expect(market?.choices.find((item) => item.name === choice.name)?.reason).toBe(choice.reason);
    }
  }

  // Agents: read from files, or derived into the baseline draft (Goose, Archon).
  const agentNames = new Set([...summary.agents.map((agent) => agent.name), ...summary.baseline.agents.map((agent) => agent.name)]);
  for (const agent of expected.agents ?? []) {
    expect(agentNames, `agent ${agent.name}`).toContain(agent.name);
    const read = summary.agents.find((item) => item.name === agent.name);
    if (read && agent.file) expect(read.file).toBe(adapt(agent.file));
  }
  // M9: a source with no agents gets none invented; the orchestrator does its work itself.
  if (expected.agents?.length === 0) expect(summary.baseline.agents).toEqual([]);
  expect(names(summary.skills)).toEqual(names(expected.skills));
  for (const skill of expected.skills ?? []) expect(summary.skills.find((item) => item.name === skill.name)?.file).toBe(adapt(skill.path));
  expect(names(summary.commands)).toEqual(names(expected.commands));

  expect(summary.mcpServers.map((item) => [item.server.name, item.server.type]).sort()).toEqual(
    (expected.mcpServers ?? []).map((server) => [server.name, server.type]).sort(),
  );
  for (const server of (expected.mcpServers ?? []).filter((item) => item.type === 'http')) {
    const found = summary.mcpServers.find((item) => item.server.name === server.name)?.server;
    expect(found?.type === 'http' ? found.url : null).toBe(server.target);
  }

  // Scripts: every one the fixture lists, by path and kind. Inline `!` shell is `inlineShell`, not `shellStep`.
  for (const script of expected.scripts ?? []) {
    const kind = script.kind === 'shellStep' && script.path.endsWith('.md') ? 'inlineShell' : script.kind;
    expect(summary.scripts.some((item) => item.kind === kind && item.path === adapt(script.path)), `${script.kind} ${script.path}`).toBe(true);
  }

  const keyNames = summary.keys.map((key) => key.name);
  for (const key of expected.keys ?? []) expect(keyNames, 'keys').toContain(key.proposedName);
  expect(summary.domains.map((domain) => domain.host).sort()).toEqual((expected.domains ?? []).map((domain) => domain.host).sort());

  const fields = (list: Array<{ id: string; type: string }>) => list.map((field) => `${field.id}:${field.type}`).sort();
  if (expected.inputs) expect(fields(summary.inputs)).toEqual(fields(expected.inputs));
  if (expected.setup) expect(fields(summary.setup)).toEqual(fields(expected.setup));
  for (const field of expected.setup ?? []) {
    const found = summary.setup.find((item) => item.id === field.id);
    if (field.options) expect(found?.options).toEqual(field.options);
    if (field.default !== undefined) expect(found?.default).toEqual(field.default);
  }
  const tools = (expected.requirements?.tools ?? []).filter((tool) => !(INFERRED_TOOLS[fixture] ?? []).includes(tool));
  expect(summary.requirements.tools).toEqual(expect.arrayContaining(tools));

  // Skips that the fixture holds itself (test-time files are checked in copy.test.ts). `.env.example` is copied blanked.
  const skipped = copy.skipped.map((item) => item.path);
  for (const skip of (expected.skipped ?? []).filter((item) => !item.reason.includes('test time') && item.path !== '.env.example')) {
    expect(skipped, 'skipped').toContain(skip.path);
  }
  for (const secret of expected.secretsRemoved ?? []) expect(copy.secretsRemoved.map((item) => item.name)).toContain(secret.proposedName);

  // Ordered sources (Archon nodes): one subagent per node, in order; an approval node gates the subagent after it (M6d).
  if (expected.steps && expected.steps.length > 0) {
    const names = summary.baseline.agents.map((agent) => agent.name);
    const gates = expected.steps.filter((step) => step.gate === 'approval').map((step) => step.id);
    expect(names).toEqual(expected.steps.map((step) => step.id).filter((id) => !gates.includes(id)));
    if (gates.length > 0) expect(summary.baseline.agents.some((agent) => agent.gate?.kind === 'approval')).toBe(true);
  }

  if (!result.ok) throw new Error(`${result.stage}: ${result.problems.join('\n')}`);
  const review = ImportReview.parse(result.review);
  expect(review.kind).toBe(expected.kind);
  expect(review.files.find((file) => file.path === 'suite.yaml')).toBeTruthy();
  expect(review.files.find((file) => file.path === 'CLAUDE.md')?.kind).toBe('generated');
  expect(review.mcpServers.map((server) => server.name).sort()).toEqual((expected.mcpServers ?? []).map((server) => server.name).sort());
  for (const key of expected.keys ?? []) expect(review.keys.map((item) => item.name)).toContain(key.proposedName);
  if (summary.hooks.length > 0) expect(review.notes.join('\n')).toContain('Claude Code and Codex');
}
