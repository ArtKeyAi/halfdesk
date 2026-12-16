import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLED_CATALOG } from '@halfdesk/types';
import { loadSuite } from './load';
import { serviceStates } from './setup-state';

const temps: string[] = [];

async function suiteWith(yaml: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'halfdesk-setup-'));
  temps.push(dir);
  await writeFile(join(dir, 'suite.yaml'), yaml);
  await writeFile(join(dir, 'AGENTS.md'), '# Posts\n\nWrite posts.\n');
  await mkdir(join(dir, 'scripts'));
  await writeFile(join(dir, 'scripts', 'check.mjs'), 'console.log("ok");\n');
  return dir;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const SETUP = `name: Posts
profile: [business, voice]
features:
  - id: publish
    title: Publish to your blog
    unlocks: Posts go live when you approve them.
    needs: [[wordpress, ghost]]
  - id: voice
    title: Read posts aloud
    needs: [elevenlabs]
    recommended: false
services:
  wordpress: { key: [WORDPRESS_URL, WORDPRESS_USER, WORDPRESS_APP_PASSWORD] }
  ghost: { key: [GHOST_URL, GHOST_ADMIN_API_KEY] }
  elevenlabs: { mcp: official, key: ELEVENLABS_API_KEY }
keys:
  GHOST_URL: { title: Ghost address, secret: false }
mcp:
  elevenlabs:
    tools:
      text_to_speech: { gate: { kind: money, label: Make a voice-over } }
parameters:
  postsPerWeek: { type: number, title: Posts a week, default: 2 }
setup:
  questions:
    - { ask: How often should I post?, choices: [1, 2, 3, 5], default: 2, saves: postsPerWeek }
    - { ask: Who signs the posts?, saves: byline }
  firstWin: { run: check, title: Check your site now }
actions:
  check: { run: scripts/check.mjs, needs: [wordpress] }
`;

describe('M11 setup in suite.yaml', () => {
  it('loads features, services, questions and the first win for the setup chat', async () => {
    const result = await loadSuite(await suiteWith(SETUP));
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const { declares, mcp } = result.suite;
    expect(declares.onboarding).toEqual({
      profile: ['business', 'voice'],
      features: [
        { id: 'publish', title: 'Publish to your blog', unlocks: 'Posts go live when you approve them.', needs: [['wordpress', 'ghost']], recommended: true },
        { id: 'voice', title: 'Read posts aloud', unlocks: null, needs: [['elevenlabs']], recommended: false },
      ],
      services: [
        { id: 'wordpress', title: null, mcp: false, cli: false, keys: ['WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD'], link: null, steps: [] },
        { id: 'ghost', title: null, mcp: false, cli: false, keys: ['GHOST_URL', 'GHOST_ADMIN_API_KEY'], link: null, steps: [] },
        { id: 'elevenlabs', title: null, mcp: true, cli: false, keys: ['ELEVENLABS_API_KEY'], link: null, steps: [] },
      ],
      questions: [
        { ask: 'How often should I post?', choices: [1, 2, 3, 5], default: 2, saves: 'postsPerWeek', into: 'parameter' },
        { ask: 'Who signs the posts?', choices: [], default: null, saves: 'byline', into: 'answer' },
      ],
      firstWin: { kind: 'action', id: 'check', title: 'Check your site now' },
    });
    // A service's keys are declared keys, asked for when first needed; `keys:` still gives a title.
    expect(declares.keys.find((key) => key.name === 'GHOST_URL')).toMatchObject({ title: 'Ghost address', required: false, secret: false, service: 'ghost' });
    expect(declares.keys.find((key) => key.name === 'WORDPRESS_APP_PASSWORD')).toMatchObject({ required: false, service: 'wordpress' });
    // Only the answer that isn't a parameter joins the setup fields agents see.
    expect(declares.setup.map((field) => field.id)).toEqual(['byline']);
    // `mcp: official` is an MCP need under the service's id, with the gates from `mcp:`, never required.
    expect(mcp).toEqual([
      { name: 'elevenlabs', title: null, why: null, required: false, tools: { text_to_speech: { gate: { kind: 'money', label: 'Make a voice-over', cost: null } } } },
    ]);
  });

  it("takes a service's command-line tool (cli: official), connected once the tool says it's signed in", async () => {
    const result = await loadSuite(await suiteWith('name: Ship\nfeatures:\n  - { id: prs, title: Open pull requests, needs: [github] }\nservices:\n  github: { cli: official }\n'));
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const onboarding = result.suite.declares.onboarding;
    expect(onboarding?.services).toEqual([{ id: 'github', title: null, mcp: false, cli: true, keys: [], link: null, steps: [] }]);
    expect(serviceStates(onboarding, [], BUNDLED_CATALOG)[0]).toMatchObject({ title: 'GitHub', via: null });
    expect(serviceStates(onboarding, [], BUNDLED_CATALOG, (command) => command === 'gh')[0]).toMatchObject({ via: 'cli' });
  });

  it('still loads the older map of setup fields', async () => {
    const result = await loadSuite(await suiteWith('name: Posts\nsetup:\n  site: { type: text, title: Site address, required: true }\n'));
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.suite.declares.setup.map((field) => [field.id, field.required])).toEqual([['site', true]]);
    expect(result.suite.declares.onboarding).toBeUndefined();
    // A broken older field is reported as itself, not as the newer form's unknown key.
    const broken = await loadSuite(await suiteWith('name: Posts\nsetup:\n  site: { type: txt }\n'));
    expect(broken.ok ? [] : broken.problems.map((problem) => problem.message)).toEqual([
      'setup.site.type: Invalid option: expected one of "text"|"longText"|"number"|"toggle"|"choice"',
    ]);
  });

  it('reports names that resolve to nothing and answers that do not fit', async () => {
    const yaml = `name: Posts
features:
  - { id: publish, title: Publish, needs: [wordpres] }
  - { id: publish, title: Again }
services:
  wordpress: { key: WORDPRESS_URL }
  ghost: { key: WORDPRESS_URL }
  youtube: { key: YOUTUBE_API_KEY }
mcp:
  youtube: { why: Uploads. }
parameters:
  tone: { type: choice, options: [plain, playful] }
setup:
  questions:
    - { ask: Which tone?, choices: [plain, loud], saves: tone }
    - { ask: Again?, saves: tone }
  firstWin: nothing-here
`;
    const result = await loadSuite(await suiteWith(yaml));
    expect(result.ok).toBe(false);
    const messages = result.ok ? [] : result.problems.map((problem) => problem.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        '"youtube" is both a service and an MCP server under mcp:. Give the service mcp: official, or rename one of them.',
        'WORDPRESS_URL is already the key of the service wordpress.',
        'There is already a feature "publish".',
        'There is no service "wordpres" under services:, MCP server "wordpres" under mcp:, or browser: for it.',
        'The parameter tone takes one of its options (plain, playful), so "loud" doesn\'t fit.',
        'Another question already saves "tone".',
        'There is no action or workflow "nothing-here" for the first win.',
      ]),
    );
  });

  it('refuses a service with neither mcp nor key, and a typo in the new setup', async () => {
    const result = await loadSuite(await suiteWith('name: Posts\nservices:\n  pexels: { title: Pexels }\nsetup:\n  questions: []\n  firstwin: check\n'));
    expect(result.ok).toBe(false);
    const messages = result.ok ? [] : result.problems.map((problem) => problem.message);
    expect(messages).toContain('services.pexels: A service connects with mcp: official, cli: official, a key, or more than one.');
    expect(messages).toContain('Unknown key "firstwin".');
  });
});
