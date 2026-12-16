import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { copySource } from './copy';
import { detectSource } from './detect';
import { keyName } from './names';
import { readSource } from './read';
import { cleanTemps, tempDir } from './test-helpers';

/**
 * What code counts as an MCP need or a key, from the false positives the launch imports hit (2026-12):
 * last30days-skill got 5 MCP needs and 82 keys from prose, changelogs, tests and settings; career-ops 11 and 358;
 * claude-blog 2 and 18. The lines below are theirs.
 */

afterAll(cleanTemps);

async function read(files: Record<string, string>) {
  const dir = await tempDir();
  const source = join(dir, 'repo');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(source, path, '..'), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  const copy = await copySource({ type: 'folder', path: source }, join(dir, 'src'));
  const detected = await detectSource(join(dir, 'src'));
  if (!detected.ok) throw new Error(detected.message);
  return readSource(join(dir, 'src'), detected.detection, { name: 'repo', copy });
}

const skill = (body: string) => ['---', 'name: research', 'description: Research a topic.', '---', body].join('\n');

describe('MCP needs and keys code finds', async () => {
  const summary = await read({
    'AGENTS.md': '# Research\n\nFollow the research skill.\n',
    '.claude/skills/research/SKILL.md': skill('Search with `mcp__exa__web_search_exa`. MCP tools are named `mcp__server__tool`.'),
    // Prose in the instructions: a capitalized word before a backticked name is never a server.
    '.claude/skills/research/references/runbook.md': [
      'It changes only direct Perplexity Search API and Agent `web_search` requests, and needs a direct `PERPLEXITY_API_KEY`.',
      '- **Read every page.** Without `per_page` the API returns only the first 30 repos.',
      'Summary (`evidence_freshness`, `score`, `confidence`) comes first.',
    ].join('\n'),
    'CHANGELOG.md': 'Validate/escape YouTube `video_id` across VTT globbing (including Chromium `has_cross_site_ancestor`). Dropped `mcp__grok__search`.\n',
    'docs/solutions/floor.md': 'Asserting `report.topics == []`, a non-None `weak_signal`, and a warning. See `mcp__docs__lookup`.\n',
    'tests/test_preflight.py': '    result = _gate1(draft, live_tools=["mcp__nanobanana__gemini_generate_image"])\n',
    'tests/test_brightdata_env.py': 'import os\nassert os.environ.get("BRIGHTDATA_API_KEY")\nwith open(os.environ["DUMMY_PASS_CALLS"], "a") as f:\n    pass\n',
    '.github/scripts/update_star_history.py': 'import os\ntoken = os.environ.get("GH_TOKEN")\n',
    'tools/clis/hunter.js': 'const API_KEY = process.env.HUNTER_API_KEY\n',
    'tools/clis/linkedin-ads.js': "const TOKEN = process.env.LINKEDIN_ACCESS_TOKEN\nconst VERSION = process.env.LINKEDIN_API_VERSION || '202609'\n",
    'scripts/check-hidden-content.mjs': 'const annotate = process.env.GITHUB_ACTIONS === "true";\n',
    'plugins/h1b-sponsor/check.mjs': [
      '//      H1B_API_TOKEN  (optional; HTTP backend only, raises the rate limit).',
      '// const legacy = process.env.LEGACY_API_KEY;',
      'const token = process.env.H1B_API_TOKEN;',
    ].join('\n'),
    'lib/env.py': [
      'import os',
      '"""Reads os.environ.get("DOCSTRING_API_KEY") when set."""',
      'key = os.environ.get("XAI_API_KEY")',
      'raw = (os.environ.get("LAST30DAYS_ENGINE") or "auto").strip().lower()',
      'val = os.environ.get("LAST30DAYS_DEBUG", "")',
      'disp = os.environ.get("DISPLAY") or ""',
      'locale = os.environ.get("LC_ALL")',
      'summary = os.environ.get("GITHUB_STEP_SUMMARY")',
      'max_tokens = os.environ.get("CAREER_OPS_MAX_TOKENS")',
      '# token = os.environ.get("OLD_API_KEY")',
    ].join('\n'),
  });

  it('counts only `mcp__<server>__<tool>` names in the instructions: never prose, docs, changelogs, tests or placeholders', () => {
    expect(summary.mcpUses).toEqual([{ name: 'exa', tools: ['web_search_exa'], foundIn: ['.claude/skills/research/SKILL.md'], required: true }]);
  });

  it("counts only a secret's or sign-in's name the suite's own code reads: never tests, CI, settings, the system's or a comment", () => {
    expect(summary.keys.map((key) => key.name).sort()).toEqual(['H1B_API_TOKEN', 'HUNTER_API_KEY', 'LINKEDIN_ACCESS_TOKEN', 'XAI_API_KEY']);
    expect(summary.keys.every((key) => !key.required)).toBe(true);
  });

  it('keeps a variable name as the script spells it', () => {
    expect(keyName('LAST30DAYS_ENGINE')).toBe('LAST30DAYS_ENGINE');
    expect(keyName('H1B_API_TOKEN')).toBe('H1B_API_TOKEN');
    expect(keyName('trackerToken')).toBe('TRACKER_TOKEN');
  });
});
