import { describe, expect, it } from 'vitest';
import { BUNDLED_CATALOG, fillTemplate, newerCatalog, ServiceCatalog, templateNames } from './catalog';

describe('the service catalog', () => {
  it('ships a catalog that parses, with unique ids and templates that name its own fields', () => {
    const catalog = ServiceCatalog.parse(BUNDLED_CATALOG);
    const ids = catalog.services.map((service) => service.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const service of catalog.services) {
      const fields = service.key?.fields ?? [];
      const plain = new Set(fields.filter((field) => !field.secret).map((field) => field.env));
      const all = new Set(fields.map((field) => field.env));
      // A link only ever holds a non-secret value (a site address): a link is opened in the browser.
      for (const name of templateNames(service.key?.link ?? '')) expect(plain.has(name), `${service.id}: link {{${name}}}`).toBe(true);
      const check = service.key?.check;
      const checkText = check ? [check.url, ...Object.values(check.headers), check.basic?.user ?? '', check.basic?.password ?? ''].join(' ') : '';
      for (const name of templateNames(checkText)) expect(all.has(name), `${service.id}: check {{${name}}}`).toBe(true);
      expect(service.mcp !== null || service.key !== null, `${service.id} connects some way`).toBe(true);
    }
  });

  it('fills a link template and keeps the later catalog', () => {
    const link = '{{WORDPRESS_URL}}/wp-admin/profile.php#application-passwords-section';
    expect(fillTemplate(link, { WORDPRESS_URL: 'https://example.com/' })).toBe('https://example.com/wp-admin/profile.php#application-passwords-section');
    expect(fillTemplate(link, {})).toBeNull();
    const later = { ...BUNDLED_CATALOG, updated: '2099-01-01' };
    expect(newerCatalog(BUNDLED_CATALOG, later)).toBe(later);
    expect(newerCatalog(later, BUNDLED_CATALOG)).toBe(later);
    expect(newerCatalog(BUNDLED_CATALOG, null)).toBe(BUNDLED_CATALOG);
  });
});
