import { MarketSlug } from '@halfdesk/types';

/**
 * A marketplace slug from a suite's name: lowercase letters, digits and dashes. The same rule as the app's Send for
 * review (`apps/orchestrator/src/market/submit.ts`), which a package can't import.
 */
export function slugFrom(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return MarketSlug.safeParse(slug).success ? slug : 'suite';
}
