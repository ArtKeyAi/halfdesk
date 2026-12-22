import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCodexAdapter } from '@halfdesk/agents';
import type { ImportInfo } from '@halfdesk/types';
import { expect, it } from 'vitest';
import { createService } from '../../service';
import { defaultSettings, type SettingsStore } from '../../settings';

/**
 * One import of a blog-shaped agent project on Codex (GPT-6-Luna medium): the import agent gets the v2 draft schema
 * (actions, bundles, outputs) through import_submit, and the review must come back ready with code's proposals.
 * HALFDESK_DATA_DIR and HALFDESK_SUITES_DIR must point at scratch folders; the results go beside them.
 */

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error('Set HALFDESK_DATA_DIR and HALFDESK_SUITES_DIR to scratch folders.');
  return value;
};
const DATA = required('HALFDESK_DATA_DIR');
const SUITES = required('HALFDESK_SUITES_DIR');

const SOURCE: Record<string, string> = {
  'AGENTS.md': [
    '# Blog',
    '',
    'Each post lives in `posts/<slug>/`: research writes `<post>/01-serp.json`, write writes `<post>/03-draft.md`, then polish writes `<post>/post.md` and `<post>/meta.json`.',
    'Run `node helpers/blog-check.mjs <slug>` after polish. Publish with `node helpers/blog-publish.mjs push <slug>` only when the user asks.',
  ].join('\n'),
  '.claude/agents/research.md': '---\nname: research\ndescription: SERP research for one post.\n---\nRun it from the repo root (the folder above `<blog>`).\n- **TinyFish** (`search`, `fetch_content`) to check URLs.\n- **Exa** (`web_search_exa`) only when TinyFish fails.\nWrite `<post>/01-serp.json`.\n',
  '.claude/agents/write.md': '---\nname: write\ndescription: Writes the draft.\n---\nWrite `<post>/03-draft.md` from the research.\n',
  '.claude/agents/polish.md': '---\nname: polish\ndescription: Polishes the post.\n---\nSave `<post>/post.md` and `<post>/meta.json`.\n',
  'helpers/blog-check.mjs': 'console.log("ok");\n',
  'helpers/blog-publish.mjs': 'console.log("published");\n',
};

it('imports a blog-shaped project on Codex', async () => {
  const source = join(SUITES, '..', `blog-src-${Date.now().toString(36)}`);
  for (const [path, text] of Object.entries(SOURCE)) {
    mkdirSync(join(source, path, '..'), { recursive: true });
    writeFileSync(join(source, path), text);
  }
  let settings = defaultSettings();
  const store: SettingsStore = { get: () => settings, update: async (change) => (settings = change(settings)) };
  const service = createService({
    onShutdown: () => {},
    emit: () => {},
    dataDir: DATA,
    suitesDir: SUITES,
    settings: store,
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
    launchTerminal: async (command) => ({ started: false, command, error: 'live check' }),
    adapters: (context) => [createCodexAdapter(context('codex'))],
  });
  let id = 0;
  const call = async <T>(method: string, params: unknown): Promise<T> => {
    const response = await service.dispatch({ type: 'request', id: ++id, method, params });
    if (!response?.ok) throw new Error(response ? response.error.message : 'no response');
    return response.result as T;
  };
  try {
    let info = await call<ImportInfo>('imports.start', { intent: 'convert', source: { type: 'folder', path: source }, agentId: 'codex', model: 'gpt-6-luna@medium' });
    for (let i = 0; i < 900 && ['fetching', 'reading', 'importing', 'building'].includes(info.status); i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      info = await call<ImportInfo>('imports.get', { importId: info.id });
    }
    const manifest = info.status === 'ready' ? (await call<{ text: string }>('imports.file', { importId: info.id, path: 'suite.yaml' })).text : null;
    writeFileSync(
      join(DATA, '..', `results-import-codex-${new Date().toISOString().replace(/[:.]/g, '-')}.json`),
      JSON.stringify({ status: info.status, error: info.error, usage: info.usage, progress: info.progress, actions: info.review?.actions, mcpNeeds: info.review?.mcpNeeds, notes: info.review?.notes, manifest }, null, 1),
    );
    expect(info.error).toBeNull();
    expect(info.status).toBe('ready');
    expect(manifest).toContain('posts/{slug}');
    expect(info.review?.actions.map((action) => action.name)).toContain('blog-check');
  } finally {
    await service.closeAll();
  }
});
