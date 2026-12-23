import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { listFiles } from './files';
import { cleanTemps, importCase, tempDir } from './test-helpers';

afterAll(cleanTemps);

it("writes each agent's native files with rulesync, without touching the canonical files or the cwd", async () => {
  // A decoy rulesync config in the cwd would make generate a dry run (runtime.md A) if it were read.
  const cwd = await tempDir();
  await writeFile(join(cwd, 'rulesync.jsonc'), '{ "dryRun": true }\n');
  await mkdir(join(cwd, '.rulesync'));
  const before = await listFiles(cwd);
  const previous = process.cwd();
  process.chdir(cwd);
  let imported;
  try {
    imported = await importCase('claude-plugin', { source: 'changelog-kit', feed: 'folder' });
  } finally {
    process.chdir(previous);
  }
  if (!imported.result.ok) throw new Error(imported.result.problems.join('\n'));
  const stage = join(imported.dir, 'stage');
  const files = await listFiles(stage);

  for (const agent of ['drafter', 'checker']) {
    for (const path of [`.claude/agents/${agent}.md`, `.codex/agents/${agent}.toml`, `.opencode/agents/${agent}.md`, `.agents/agents/${agent}.md`]) {
      expect(files, path).toContain(path);
    }
  }
  expect(await readFile(join(stage, '.claude/agents/drafter.md'), 'utf8')).toContain('model: haiku');
  expect(await readFile(join(stage, '.codex/agents/checker.toml'), 'utf8')).toContain('sandbox_mode = "read-only"');
  expect(await readFile(join(stage, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
  // Claude Code's MCP file is the canonical one: rulesync never rewrites it.
  const mcp = JSON.parse(await readFile(join(stage, '.mcp.json'), 'utf8'));
  expect(mcp.mcpServers.notes.args).toEqual(['${CLAUDE_PLUGIN_ROOT}/scripts/notes-server.mjs']);
  // No hooks for any agent (the runner passes them), no servers for Codex (the session's own would clash with them),
  // no rules copy, and no rulesync source left behind.
  for (const path of ['.codex/config.toml', '.codex/hooks.json', '.claude/settings.json', '.agents/hooks.json', '.opencode/plugins/rulesync-hooks.js']) {
    expect(files).not.toContain(path);
  }
  expect(files.some((path) => path.startsWith('.rulesync/'))).toBe(false);
  expect(existsSync(`${stage}.rs`)).toBe(false);
  expect(await listFiles(cwd)).toEqual(before);
  expect(imported.result.review.files.filter((file) => file.kind === 'generated').length).toBeGreaterThan(10);
});
