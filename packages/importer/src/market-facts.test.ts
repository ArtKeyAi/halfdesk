import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MarketPermissions, MarketSuiteDetail } from '@halfdesk/types';
import { afterAll, describe, expect, it } from 'vitest';
import { packageFacts } from './market-facts';
import { cleanTemps, tempDir } from './test-helpers';

/**
 * What the marketplace server lists, read from the package (`packageFacts`) and checked with `MarketPermissions` as the
 * server's publish does. M10: `browser:` shows as a permission, and listings from before M10 still parse.
 */

afterAll(cleanTemps);

const sample = join(import.meta.dirname, '..', '..', 'suite', 'examples', 'sample');

describe('packageFacts', () => {
  it("lists browser: as a permission the server accepts, and an older listing without it still parses", async () => {
    const dir = await tempDir();
    cpSync(sample, dir, { recursive: true });
    writeFileSync(join(dir, 'suite.yaml'), ['name: Lister', 'version: 1.0.0', 'browser:', '  why: Posts your listings.', '  vision: true'].join('\n'));
    const facts = await packageFacts(dir);
    expect(facts.permissions.browser).toEqual({ why: 'Posts your listings.', vision: true });
    expect(MarketPermissions.safeParse(facts.permissions).success).toBe(true);

    writeFileSync(join(dir, 'suite.yaml'), ['name: Lister', 'version: 1.0.0'].join('\n'));
    const plain = await packageFacts(dir);
    expect('browser' in plain.permissions).toBe(false);
    // A listing stored before M10 has no browser field at all.
    const { browser: _browser, ...older } = facts.permissions;
    expect(MarketPermissions.safeParse(older).success).toBe(true);
    expect(MarketSuiteDetail.shape.permissions.safeParse(older).success).toBe(true);
  });

  it("carries the setup rules' findings for the admin page (M11)", async () => {
    const dir = await tempDir();
    cpSync(sample, dir, { recursive: true });
    writeFileSync(join(dir, 'suite.yaml'), ['name: Lister', 'version: 1.0.0', 'keys:', '  LISTER_TOKEN: { title: Token }'].join('\n'));
    const facts = await packageFacts(dir);
    expect(facts.setup).toEqual([
      expect.objectContaining({ severity: 'error', line: 4, message: 'LISTER_TOKEN belongs to no service, so it has no page to get it and no feature uses it.' }),
    ]);
  });
});
