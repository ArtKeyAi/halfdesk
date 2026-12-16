import { describe, expect, it } from 'vitest';
import { BUNDLED_CATALOG, CatalogCli, fillTemplate, newerCatalog, ServiceCatalog, templateNames } from './catalog';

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
      expect(service.mcp !== null || service.key !== null || service.cli !== undefined, `${service.id} connects some way`).toBe(true);
    }
    // One service per command-line tool: the tool's state is shared by every suite that uses it.
    const commands = catalog.services.flatMap((service) => (service.cli ? [service.cli.command] : []));
    expect(new Set(commands).size).toBe(commands.length);
  });

  it("refuses a CLI argument that could hide a second command, and a broken account pattern", () => {
    const cli = BUNDLED_CATALOG.services.find((service) => service.id === 'github')!.cli!;
    expect(CatalogCli.safeParse(cli).success).toBe(true);
    expect(CatalogCli.safeParse({ ...cli, signIn: { args: ['login', "x'; rm -rf ~"] } }).success).toBe(false);
    expect(CatalogCli.safeParse({ ...cli, signIn: { args: ['$(whoami)'] } }).success).toBe(false);
    expect(CatalogCli.safeParse({ ...cli, status: { args: ['auth', 'status'], account: '(unclosed' } }).success).toBe(false);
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
