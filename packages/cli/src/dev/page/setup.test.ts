import { join } from 'node:path';
import { loadSuite, type Suite } from '@halfdesk/suite';
import { describe, expect, it } from 'vitest';
import { devSetup } from '../host';
import { setupHtml } from './setup';

const EXAMPLES = join(import.meta.dirname, '..', '..', '..', '..', 'suite', 'examples');

/** The preview's text for an example, with some of its features turned on, as a person would. */
async function preview(example: string, { on = [], platform = 'win32' }: { on?: string[]; platform?: NodeJS.Platform } = {}) {
  const loaded = await loadSuite(join(EXAMPLES, example));
  if (!loaded.ok) throw new Error(loaded.problems.map((problem) => problem.message).join(' '));
  const suite: Suite = loaded.suite;
  const onboarding = suite.declares.onboarding!;
  for (const feature of onboarding.features) if (on.includes(feature.id)) feature.recommended = true;
  const html = setupHtml({ name: suite.name, onboarding, setup: devSetup(suite, new Set()), browser: !!suite.declares.browser, problems: [], platform });
  return html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

describe('the setup preview', () => {
  it("shows the browser's card only when a picked feature needs the browser", async () => {
    const off = await preview('release-notes');
    expect(off).toContain('In your browser, optional');
    expect(off).not.toContain('Add the Halfdesk extension');
    expect(off).toContain('Asked when first needed (features that start off): your browser.');

    const picked = await preview('release-notes', { on: ['private-pages'] });
    expect(picked).toContain('Release notes works in your browser, signed in as you');
    expect(picked).toContain('Add the Halfdesk extension');
    expect(picked).not.toContain('Asked when first needed');
  });

  it("never mentions a person's browser for a suite without browser:", async () => {
    expect(await preview('sales')).not.toMatch(/your browser/i);
  });

  it('says a key page is missing only for a service outside the catalog', async () => {
    expect(await preview('sales')).not.toContain('No key page');
  });

  it("shows a service's command-line tool: its installer, or its install page where it has none", async () => {
    const windows = await preview('release-notes');
    expect(windows).toContain('Install GitHub CLI');
    expect(windows).toContain('gh auth login');
    expect(await preview('release-notes', { platform: 'linux' })).toContain('How to install GitHub CLI');
  });
});
