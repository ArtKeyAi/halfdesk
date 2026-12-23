import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DOC_TOPICS } from '../assets';
import { writeDocs } from './write';

const dist = mkdtempSync(join(tmpdir(), 'halfdesk-docs-'));
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe('writeDocs', () => {
  it('writes examples.md, llms.txt and llms-full.txt with every topic', async () => {
    // What the build copies first: the examples and the topic files (agents.md left out, as before it's written).
    cpSync(join(import.meta.dirname, '..', '..', '..', 'suite', 'examples'), join(dist, 'examples'), { recursive: true });
    mkdirSync(join(dist, 'docs'));
    for (const [topic, file] of Object.entries(DOC_TOPICS)) {
      if (topic !== 'agents' && topic !== 'examples') writeFileSync(join(dist, 'docs', file), `# The ${topic} topic\n`);
    }
    await writeDocs(dist);

    const examples = readFileSync(join(dist, 'docs', 'examples.md'), 'utf8');
    for (const name of ['## Blog studio', '## Sales desk', '## Sample suite', '## SEO studio', '`--example sample-coordinator`', '`publish` (gated: publish)', '- **Dashboard:** yes', '## Release notes', '- **Services:** `github` (its command-line tool)', '- **Browser:** optional']) {
      expect(examples).toContain(name);
    }

    const index = readFileSync(join(dist, 'llms.txt'), 'utf8');
    expect(index).toMatch(/^# halfdesk\n\n> .+\n/);
    expect(index).toContain('\n## Docs\n');
    expect(index).toContain('\n## Optional\n');
    for (const file of Object.values(DOC_TOPICS)) expect(index).toContain(`](docs/${file}): `);
    expect(index).toContain('](examples/seo/suite.yaml): ');

    const full = readFileSync(join(dist, 'llms-full.txt'), 'utf8');
    const starts = Object.values(DOC_TOPICS).map((file) => full.indexOf(`<!-- file: docs/${file} `));
    expect(starts.every((start) => start >= 0)).toBe(true);
    expect(full.indexOf('docs/agents.md')).toBeLessThan(full.indexOf('docs/reference.md'));
    expect(full).toContain("(docs/agents.md isn't in this build.)");
    expect(full).toContain('# The reference topic');
    expect(full).toContain('## SEO studio');
  });
});
