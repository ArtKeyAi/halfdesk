import {
  marketApi,
  marketSubmitApi,
  type GateKind,
  type ImportInfo,
  type MarketCategory,
  type MarketHome,
  type MarketPermissions,
  type MarketPublisher,
  type MarketQuery,
  type MarketRelease,
  type MarketReview,
  type MarketSetup,
  type MarketSubmission,
  type MarketSuiteCard,
  type MarketSuiteDetail,
  type MarketUpdate,
  type PublisherBadge,
  type SubmissionListing,
  type SubmitParams,
  type SubmitPreview,
} from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: the marketplace (M8), in memory. Every answer goes through the contract's own schema, so the UI is
 * held to what the orchestrator will send.
 * - Demo: 15 synthetic suites from five publishers (official, verified and neither), with screenshots, permissions,
 *   releases and reviews. Weekly newsletter is installed at 1.0.0 with 1.1.0 listed, and SEO studio is installed and
 *   current. Product photos was sent for review and is still in review; sending stores a receipt the same way.
 * - Worst case: schema-limit names, taglines and handles, Arabic and Japanese text, emoji in reviews, 0 and 1,234,567
 *   installs, no ratings, no screenshots and eight, 40 permissions, an install refused for its signature and one that
 *   can't reach the server; the first home load fails until Retry; three sent suites (published, not accepted with a
 *   long reason, in review) and a preview that three problems stop.
 * - Empty: this build has no marketplace server.
 * Every name, person and URL is made up.
 */

type Method = keyof typeof marketApi | keyof typeof marketSubmitApi;
const contract = { ...marketApi, ...marketSubmitApi };

const day = 86_400_000;
const PAGE = 24;
const REVIEW_PAGE = 10;
const LONG_HANDLE = 'wisniewska-kowalczyk-ir-board-reports-pl';

export function marketDemo(context: DemoContext, _handlers: Record<string, Handler>): Record<string, Handler> {
  const { sleep, mode } = context;
  const worst = mode === 'worst';
  const now = Date.now();

  const setup: MarketSetup = { serverUrl: mode === 'empty' ? null : 'https://market.halfdesk.example' };

  const publishers = new Map<string, MarketPublisher>();
  for (const publisher of publisherSeeds(worst, now)) publishers.set(publisher.handle, publisher);
  const suites = new Map<string, MarketSuiteDetail>();
  for (const seed of suiteSeeds(worst)) suites.set(seed.slug, detailOf(seed, publishers, now));
  for (const publisher of publishers.values()) publisher.suites = [...suites.values()].filter((s) => s.publisher.handle === publisher.handle).length;

  // Installed here, as the orchestrator records them. The worst case's investor update is the seeded suite with a source.
  const installed = new Map<string, { suiteId: string; version: string }>(
    worst
      ? [['quarterly-investor-update', { suiteId: 'wrst0001', version: '11.0.0' }]]
      : mode === 'demo'
        ? [
            ['weekly-newsletter', { suiteId: 'nwslttr1', version: '1.0.0' }],
            ['seo-studio', { suiteId: 'seostdo1', version: '2.3.0' }],
          ]
        : [],
  );
  const myRatings = new Map<string, { stars: number; text: string }>(mode === 'demo' ? [['seo-studio', { stars: 5, text: 'Keeps our blog on schedule without me chasing it.' }]] : []);
  const reviews = new Map<string, MarketReview[]>();
  for (const suite of suites.values()) reviews.set(suite.slug, reviewsFor(suite, worst, now));
  /** Installs started here, so an accepted review counts as installed. */
  const installing = new Map<string, string>();
  let homeLoads = 0;

  // Sent for review from here, as the orchestrator keeps them (one per suite, the last one).
  const longName = 'Wiśniewska-Kowalczyk quarterly investor update with board-approved figures';
  const receipt = (slug: string, status: 'pending' | 'approved' | 'rejected', daysAgo: number, reason: string | null = null) => ({
    id: hex(24, hashOf(slug)),
    status,
    slug,
    version: '1.0.0',
    reason,
    published: status === 'approved' ? { slug, version: '1.0.0', sha256: hex(64, hashOf(slug)) } : null,
    createdAt: now - daysAgo * day,
    decidedAt: status === 'pending' ? null : now - (daysAgo - 1) * day,
  });
  const sent = new Map<string, MarketSubmission>(
    worst
      ? [
          ['wrst0001', { suiteId: 'wrst0001', name: longName, receipt: receipt('wisniewska-kowalczyk-quarterly-investor-update-board-approved', 'rejected', 9, 'It sends the board pack to an address written into AGENTS.md, so anyone who installs it would mail their figures to you. Move the address into an input the user fills, add a send gate before the email step, and send it again. The screenshots also show a real client’s ledger: replace them with made-up figures. '.repeat(3).trim()) }],
          ['wrst0102', { suiteId: 'wrst0102', name: 'تقارير المبيعات الأسبوعية', receipt: receipt('weekly-sales-reports', 'approved', 20) }],
          ['wrst0103', { suiteId: 'wrst0103', name: 'A', receipt: receipt('a1', 'pending', 0) }],
        ]
      : mode === 'demo'
        ? [['photos01', { suiteId: 'photos01', name: 'Product photos', receipt: receipt('product-photos', 'pending', 2) }]]
        : [],
  );
  const listings = new Map<string, SubmissionListing>();
  let author = mode === 'demo' ? 'Sam Rivera' : '';
  const submissions = () => [...sent.values()].sort((a, b) => b.receipt.createdAt - a.receipt.createdAt);

  const checked = <M extends Method>(method: M, value: unknown) => contract[method].result.parse(value);
  const card = (suite: MarketSuiteDetail): MarketSuiteCard => ({
    slug: suite.slug,
    name: suite.name,
    tagline: suite.tagline,
    category: suite.category,
    publisher: suite.publisher,
    icon: suite.icon,
    version: suite.version,
    installs: suite.installs,
    rating: suite.rating,
    updatedAt: suite.updatedAt,
  });
  const listed = () => [...suites.values()];
  const byPopular = (a: MarketSuiteDetail, b: MarketSuiteDetail) => b.installs - a.installs;
  const byNew = (a: MarketSuiteDetail, b: MarketSuiteDetail) => b.updatedAt - a.updatedAt;
  const suiteOf = (slug: string) => {
    const suite = suites.get(slug);
    if (!suite) throw new Error(`The marketplace has no suite called ${slug}.`);
    return suite;
  };
  const needsServer = () => {
    if (!setup.serverUrl) throw new Error('The marketplace isn’t set up in this build.');
  };

  /** Installed suites whose listed version is newer, as the orchestrator works it out from the public index. */
  const updates = (): MarketUpdate[] =>
    [...installed].flatMap(([slug, record]) => {
      const suite = suites.get(slug);
      return suite && newer(suite.version, record.version) ? [{ suiteId: record.suiteId, slug, version: record.version, latest: suite.version }] : [];
    });

  // An accepted review: an install counts as installed at the listed version, and an update brings the suite up to it.
  context.tap((event) => {
    if (event.name !== 'imports.changed' || event.payload.status !== 'accepted' || !event.payload.suiteId) return;
    const suiteId = event.payload.suiteId;
    const slug = installing.get(event.payload.id) ?? [...installed].find(([, record]) => record.suiteId === suiteId && event.payload.updateOf === suiteId)?.[0];
    if (!slug) return;
    installing.delete(event.payload.id);
    installed.set(slug, { suiteId, version: suiteOf(slug).version });
    context.emit({ name: 'market.updates', payload: updates() });
  });

  const handlers: { [M in Method]: (params: never) => Promise<unknown> } = {
    'market.setup': async () => {
      await sleep(120);
      return checked('market.setup', setup);
    },
    'market.home': async () => {
      needsServer();
      await sleep(homeLoads === 0 ? 700 : 300);
      if (worst && homeLoads++ === 0) {
        throw new Error('Couldn’t reach the marketplace: connect ETIMEDOUT 203.0.113.7:443.');
      }
      homeLoads++;
      const all = listed();
      const categories = new Map<MarketCategory, number>();
      for (const suite of all) categories.set(suite.category, (categories.get(suite.category) ?? 0) + 1);
      const home: MarketHome = {
        featured: all.filter((s) => s.featured).map(card).slice(0, 12),
        official: all.filter((s) => s.publisher.badge === 'official').sort(byNew).map(card).slice(0, 12),
        newest: [...all].sort(byNew).map(card).slice(0, 12),
        popular: [...all].sort(byPopular).map(card).slice(0, 12),
        categories: [...categories].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count),
        totals: { suites: worst ? 1_204 : all.length, publishers: worst ? 311 : publishers.size },
      };
      return checked('market.home', home);
    },
    'market.search': async (query: MarketQuery) => {
      needsServer();
      await sleep(worst ? 600 : 250);
      const words = (query.q ?? '').toLocaleLowerCase().split(/\s+/).filter(Boolean);
      let found = listed().filter(
        (s) =>
          (!query.category || s.category === query.category) &&
          (!query.publisher || s.publisher.handle === query.publisher) &&
          (!query.badge || s.publisher.badge === query.badge) &&
          words.every((word) => `${s.name} ${s.tagline} ${s.publisher.name} ${s.description}`.toLocaleLowerCase().includes(word)),
      );
      const sort = query.sort ?? 'popular';
      found = found.sort(
        sort === 'popular'
          ? byPopular
          : sort === 'new'
            ? byNew
            : sort === 'rating'
              ? (a, b) => b.rating.average - a.rating.average || b.rating.count - a.rating.count
              : (a, b) => a.name.localeCompare(b.name),
      );
      // The worst case pages every 4, so "Show more" can be seen with few suites.
      const size = worst ? 4 : (query.limit ?? PAGE);
      const start = Number(query.cursor ?? 0);
      const page = found.slice(start, start + size);
      return checked('market.search', { suites: page.map(card), total: found.length, next: start + size < found.length ? String(start + size) : null });
    },
    'market.suite': async ({ slug }: { slug: string }) => {
      needsServer();
      await sleep(worst ? 800 : 300);
      const suite = suiteOf(slug);
      const record = installed.get(slug);
      return checked('market.suite', {
        suite,
        installed: record ? { suiteId: record.suiteId, slug, version: record.version } : null,
        myRating: myRatings.get(slug) ?? null,
      });
    },
    'market.reviews': async ({ slug, cursor }: { slug: string; cursor?: string }) => {
      await sleep(250);
      const all = reviews.get(slug) ?? [];
      const start = Number(cursor ?? 0);
      return checked('market.reviews', { reviews: all.slice(start, start + REVIEW_PAGE), next: start + REVIEW_PAGE < all.length ? String(start + REVIEW_PAGE) : null });
    },
    'market.publisher': async ({ handle }: { handle: string }) => {
      needsServer();
      await sleep(300);
      const publisher = publishers.get(handle);
      if (!publisher) throw new Error(`The marketplace has no publisher called ${handle}.`);
      return checked('market.publisher', { publisher, suites: listed().filter((s) => s.publisher.handle === handle).sort(byPopular).map(card) });
    },
    'market.media': async ({ id }: { id: string }) => {
      await sleep(worst ? 500 + (parseInt(id.slice(2, 6), 16) % 900) : 80 + (parseInt(id.slice(2, 4), 16) % 160));
      return checked('market.media', { dataUrl: mediaUrl(id) });
    },
    'market.install': async ({ slug }: { slug: string }) => {
      needsServer();
      const suite = suiteOf(slug);
      await sleep(worst ? 2200 : 1200);
      if (worst && slug === 'q3-board-pack') {
        throw new Error(
          `This package is signed by a key this app doesn’t trust (${suite.releases[0]!.signature.keyId}), so nothing was installed.`,
        );
      }
      if (worst && slug === 'contract-review-ar') {
        throw new Error('Couldn’t reach the marketplace: getaddrinfo ENOTFOUND market.halfdesk.example.');
      }
      if (installed.has(slug)) throw new Error(`${suite.name} is already installed here. Update it to get a newer version.`);
      // From here it's the import of a .dsuite file, with its hash check and review.
      const info = (await context.request('imports.start', {
        source: { type: 'file', path: `C:\\Users\\you\\AppData\\Roaming\\Halfdesk\\market\\${slug}-${suite.version}.dsuite` },
      })) as ImportInfo;
      installing.set(info.id, slug);
      return checked('market.install', info);
    },
    'market.updates': async () => {
      await sleep(200);
      return checked('market.updates', setup.serverUrl ? updates() : []);
    },
    'market.update': async ({ suiteId }: { suiteId: string }) => {
      needsServer();
      const update = updates().find((u) => u.suiteId === suiteId);
      if (!update) throw new Error('This suite has no newer version in the marketplace.');
      await sleep(1000);
      // The seeded suite's own update from source stands in for the merge with the user's changes.
      const info = (await context.request('imports.update', { suiteId })) as ImportInfo;
      return checked('market.update', info);
    },
    'market.rate': async ({ slug, stars, text }: { slug: string; stars: number; text: string }) => {
      await sleep(500);
      const suite = suiteOf(slug);
      if (!installed.has(slug)) throw new Error('Only a suite installed here can be rated.');
      if (worst && text.length > 1500) throw new Error('The server refused the review: it’s over its size limit. Shorten it and try again.');
      const before = myRatings.get(slug);
      myRatings.set(slug, { stars, text });
      const count = suite.rating.count + (before ? 0 : 1);
      const total = suite.rating.average * suite.rating.count - (before?.stars ?? 0) + stars;
      suite.rating = { average: Math.min(5, Math.round((total / count) * 10) / 10), count };
      const list = (reviews.get(slug) ?? []).filter((r) => r.id !== mineId(slug));
      reviews.set(slug, [{ id: mineId(slug), stars, text, version: installed.get(slug)!.version, createdAt: Date.now() }, ...list]);
      return checked('market.rate', suite.rating);
    },
    'market.submitPreview': async ({ suiteId }: { suiteId: string }) => {
      needsServer();
      await sleep(worst ? 1400 : 700);
      const last = sent.get(suiteId);
      const preview: SubmitPreview = {
        suiteId,
        name: last?.name ?? (worst ? longName : 'Product photos'),
        version: worst ? null : '1.0.1',
        slugSuggestion: last?.receipt.slug ?? (worst ? 'wisniewska-kowalczyk-quarterly-investor-update-board-approved' : 'product-photos'),
        description: worst
          ? 'Builds the quarterly investor update from the ledger, the board pack and last quarter’s letter. '.repeat(12).trim()
          : 'Plans the shots each product needs, retouches them to your shop’s style and uploads the finished set.',
        last: last ? (listings.get(suiteId) ?? null) : null,
        author: author,
        files: worst ? 4_812 : 38,
        bytes: worst ? 4_812_331 : 184_330,
        images: worst
          ? Array.from({ length: 14 }, (_, i) => `assets/screenshots/very-long-folder-name-for-every-client/board-pack-page-${i + 1}-final-approved.png`)
          : ['screenshots/home.png', 'screenshots/keywords.png', 'screenshots/post-review.png', 'docs/how-it-works.png', 'icon.png'],
        problems: worst
          ? [
              'suite.yaml has no version. Add one, like version: 1.0.0.',
              "Secrets found, so it can't be sent for review: context/notes.md (line 14, sk-proj-). Move each into a key and use the key instead.",
              'A .dsuite holds files up to 5 MB each, and 1 file is bigger: assets/board-pack-q3-final-approved.pdf.',
            ]
          : [],
      };
      return checked('market.submitPreview', preview);
    },
    'market.submit': async (params: SubmitParams) => {
      needsServer();
      await sleep(2400);
      const name = sent.get(params.suiteId)?.name ?? (worst ? longName : 'Product photos');
      const submission: MarketSubmission = {
        suiteId: params.suiteId,
        name,
        receipt: { id: hex(24, Date.now() % 100_000), status: 'pending', slug: params.slug, version: '1.0.1', reason: null, published: null, createdAt: Date.now(), decidedAt: null },
      };
      sent.set(params.suiteId, submission);
      listings.set(params.suiteId, { ...params, captions: params.screenshots.map((shot) => shot.caption), credits: params.credits ?? null, sourceUrl: params.sourceUrl ?? null });
      author = params.author.name;
      context.emit({ name: 'market.submissions', payload: submissions() });
      return checked('market.submit', submission);
    },
    'market.submissions': async ({ refresh }: { refresh?: boolean }) => {
      if (refresh) await sleep(300);
      return checked('market.submissions', submissions());
    },
  };

  return handlers as unknown as Record<string, Handler>;
}

// ---- Seeds ----

type Perms = 'blog' | 'newsletter' | 'shop' | 'sales' | 'books' | 'legal' | 'hr' | 'research' | 'eng' | 'ops' | 'none' | 'forty';

interface Seed {
  slug: string;
  name: string;
  tagline: string;
  category: MarketCategory;
  publisher: string;
  installs: number;
  rating: [average: number, count: number];
  /** Days since the latest release. */
  age: number;
  shots: number;
  icon: boolean;
  perms: Perms;
  /** Newest first. */
  releases: string[];
  featured?: boolean;
  credits?: { name: string; url: string };
  license?: string | null;
  changelog?: string;
  description?: string;
}

function publisherSeeds(worst: boolean, now: number): MarketPublisher[] {
  const make = (handle: string, name: string, badge: PublisherBadge | null, bio: string, extra: Partial<MarketPublisher> = {}): MarketPublisher => ({
    handle,
    name,
    badge,
    bio,
    url: null,
    github: null,
    avatar: null,
    suites: 0,
    joinedAt: now - 120 * day,
    ...extra,
  });
  const list = [
    make('halfdesk', 'Halfdesk', 'official', 'The suites we build and keep up to date ourselves. Each one is tested on Claude Code, Codex and Gemini before it ships.', {
      url: 'https://halfdesk.example',
      github: 'halfdesk',
      avatar: mediaId('avatar', 0),
      joinedAt: now - 200 * day,
    }),
    make('northwind-labs', 'Northwind Labs', 'verified', 'Revenue operations for small sales teams. We wrote these for our own sales team first.', {
      url: 'https://northwind-labs.example',
      github: 'northwind-labs',
      avatar: mediaId('avatar', 1),
    }),
    make('ada-okafor', 'Ada Okafor', 'verified', 'Chartered accountant in Lagos. I publish the bookkeeping suites I use with my own clients.', { github: 'adaokafor' }),
    make('fieldnotes', 'Fieldnotes Research', null, 'A two-person research studio. Literature reviews and market scans, done carefully.', { url: 'https://fieldnotes.example' }),
    make('tidewater', 'Tidewater Commerce', null, '', { avatar: mediaId('avatar', 4) }),
  ];
  if (!worst) return list;
  return [
    ...list,
    make(
      LONG_HANDLE,
      'Wiśniewska-Kowalczyk Advisory Partners — Investor Relations and Board Reporting'.slice(0, 80),
      'verified',
      'Board packs, investor updates and quarterly reporting for listed companies across Central Europe. '.repeat(6).slice(0, 500),
      { url: 'https://investor-relations.wisniewska-kowalczyk-advisory-partners.example/en/about-us/our-team-and-partners', github: 'wisniewska-kowalczyk-ir-board-reports' },
    ),
    make('dar-al-qanun', 'دار القانون للاستشارات', 'verified', 'مكتب محاماة في عمّان. ننشر الأدوات التي نستخدمها لمراجعة العقود التجارية.', { github: 'dar-al-qanun' }),
    make('kaikei-lab', '会計ラボ株式会社', null, '中小企業向けの月次決算と四半期レポートの自動化。'),
    make('j', 'J', null, ''),
  ];
}

function suiteSeeds(worst: boolean): Seed[] {
  const seeds: Seed[] = [
    { slug: 'seo-studio', name: 'SEO studio', tagline: 'Finds topics with search demand, writes the posts in your voice and pitches them for links.', category: 'marketing', publisher: 'halfdesk', installs: 18_240, rating: [4.7, 312], age: 3, shots: 4, icon: true, perms: 'blog', releases: ['2.3.0', '2.2.1', '2.2.0', '2.1.0', '2.0.0'], featured: true, license: 'Apache-2.0' },
    { slug: 'weekly-newsletter', name: 'Weekly newsletter', tagline: 'Turns the week’s changelog and posts into a newsletter draft, then schedules it once you approve.', category: 'content', publisher: 'halfdesk', installs: 9_812, rating: [4.5, 141], age: 1, shots: 3, icon: false, perms: 'newsletter', releases: ['1.1.0', '1.0.0'], license: 'Apache-2.0' },
    { slug: 'product-photos', name: 'Product photos', tagline: 'Plans the shots each product needs, retouches them to your shop’s style and uploads the finished set.', category: 'ecommerce', publisher: 'halfdesk', installs: 6_405, rating: [4.4, 88], age: 12, shots: 2, icon: true, perms: 'shop', releases: ['1.4.2', '1.4.1', '1.4.0'], license: 'Apache-2.0' },
    { slug: 'contract-review', name: 'Contract review', tagline: 'Reads a contract against your playbook, marks the clauses that differ and drafts the redlines.', category: 'legal', publisher: 'halfdesk', installs: 4_120, rating: [4.8, 64], age: 6, shots: 3, icon: true, perms: 'legal', releases: ['1.2.0', '1.1.0', '1.0.0'], featured: true, license: 'Apache-2.0' },
    { slug: 'hiring-loop', name: 'Hiring loop', tagline: 'Screens applications against the role, books interviews and keeps every candidate’s notes in one place.', category: 'hr', publisher: 'halfdesk', installs: 2_210, rating: [4.2, 37], age: 21, shots: 2, icon: false, perms: 'hr', releases: ['1.0.3', '1.0.2', '1.0.0'], license: 'Apache-2.0' },
    { slug: 'postmortem-writer', name: 'Postmortem writer', tagline: 'Gathers the timeline from your incident channel and alerts, and drafts a blameless postmortem.', category: 'engineering', publisher: 'halfdesk', installs: 1_538, rating: [4.6, 22], age: 34, shots: 1, icon: true, perms: 'eng', releases: ['0.9.0'], license: 'Apache-2.0' },
    { slug: 'outbound-prospecting', name: 'Outbound prospecting', tagline: 'Finds companies that fit your best customers, researches each one and drafts a first email for you to send.', category: 'sales', publisher: 'northwind-labs', installs: 7_730, rating: [4.3, 119], age: 4, shots: 4, icon: true, perms: 'sales', releases: ['3.0.1', '3.0.0', '2.5.0'], featured: true, license: 'MIT' },
    { slug: 'deal-desk', name: 'Deal desk', tagline: 'Builds quotes from your price book, routes discounts for approval and sends the signed order to billing.', category: 'sales', publisher: 'northwind-labs', installs: 2_904, rating: [4.0, 41], age: 9, shots: 2, icon: false, perms: 'sales', releases: ['1.3.0', '1.2.0'], license: 'MIT' },
    { slug: 'month-end-close', name: 'Month-end close', tagline: 'Reconciles the bank feeds, flags what doesn’t match and prepares the journal entries for your review.', category: 'accounting', publisher: 'ada-okafor', installs: 3_377, rating: [4.9, 58], age: 2, shots: 3, icon: true, perms: 'books', releases: ['2.0.0', '1.8.0', '1.7.2'], featured: true, license: 'MIT' },
    { slug: 'vat-returns', name: 'VAT returns', tagline: 'Prepares each quarter’s VAT return from your ledger and holds it for you to file.', category: 'accounting', publisher: 'ada-okafor', installs: 1_120, rating: [4.7, 19], age: 40, shots: 1, icon: false, perms: 'books', releases: ['1.1.0', '1.0.0'], license: 'MIT' },
    { slug: 'cash-forecast', name: 'Cash forecast', tagline: 'A rolling 13-week cash forecast from your invoices and bills, updated every Monday.', category: 'finance', publisher: 'ada-okafor', installs: 846, rating: [4.4, 12], age: 15, shots: 2, icon: true, perms: 'books', releases: ['1.0.1', '1.0.0'], license: 'MIT' },
    { slug: 'literature-review', name: 'Literature review', tagline: 'Searches the papers on a question, reads the relevant ones and writes a review with every claim cited.', category: 'research', publisher: 'fieldnotes', installs: 2_045, rating: [4.6, 33], age: 7, shots: 2, icon: true, perms: 'research', releases: ['1.2.0', '1.1.0'], credits: { name: 'Open Research Kit, by the Paperweight collective', url: 'https://github.com/paperweight-collective/open-research-kit' }, license: 'BSD-3-Clause' },
    { slug: 'market-scan', name: 'Market scan', tagline: 'Maps the companies in a market, their pricing and positioning, into one comparison you can keep current.', category: 'research', publisher: 'fieldnotes', installs: 990, rating: [0, 0], age: 0, shots: 0, icon: false, perms: 'research', releases: ['0.1.0'], license: null },
    { slug: 'listing-writer', name: 'Listing writer', tagline: 'Writes and refreshes product listings for your shop, in your brand voice, with the right keywords.', category: 'ecommerce', publisher: 'tidewater', installs: 4_480, rating: [3.9, 76], age: 18, shots: 2, icon: true, perms: 'shop', releases: ['2.1.0', '2.0.0', '1.9.0'], license: 'MIT' },
    { slug: 'ops-weekly', name: 'Ops weekly', tagline: 'Collects the week’s orders, returns and stock levels into one report, with what needs attention first.', category: 'operations', publisher: 'tidewater', installs: 1_302, rating: [4.1, 15], age: 26, shots: 1, icon: false, perms: 'ops', releases: ['1.0.0'], license: 'MIT' },
  ];
  if (!worst) return seeds;
  return [
    ...seeds,
    {
      slug: 'quarterly-investor-update',
      name: 'Wiśniewska-Kowalczyk quarterly investor update with board-approved figures, v12',
      tagline: 'Collects the quarter’s figures from the ledger, the CRM and the board minutes, reconciles them, drafts the letter and sends it to every investor on the list.'.slice(0, 140),
      category: 'finance',
      publisher: LONG_HANDLE,
      installs: 1_234_567,
      rating: [4.95, 1_234_567],
      age: 0,
      shots: 8,
      icon: false,
      perms: 'forty',
      releases: Array.from({ length: 20 }, (_, i) => `${12 - Math.floor(i / 4)}.${3 - (i % 4)}.0`),
      featured: true,
      credits: {
        name: 'Board Reporting Toolkit, originally by the Central European Investor Relations Working Group'.slice(0, 100),
        url: 'https://github.com/ceir-working-group/board-reporting-toolkit-with-a-very-long-repository-name',
      },
      license: 'LicenseRef-Wisniewska-Kowalczyk-Advisory-Partners-Commercial-Use-With-Attribution-2026',
    },
    { slug: 'contract-review-ar', name: 'مراجعة العقود التجارية', tagline: 'يقرأ العقد مقابل دليل مكتبك، ويحدد البنود المختلفة، ويقترح التعديلات قبل التوقيع.', category: 'legal', publisher: 'dar-al-qanun', installs: 312, rating: [4.2, 9], age: 5, shots: 1, icon: false, perms: 'legal', releases: ['1.0.0'], featured: true, license: 'MIT' },
    { slug: 'kessan-report', name: '四半期決算レポート作成', tagline: '会計データから四半期の決算レポートを作成し、取締役会用の資料にまとめます。', category: 'accounting', publisher: 'kaikei-lab', installs: 87, rating: [5, 1], age: 30, shots: 0, icon: false, perms: 'books', releases: ['0.2.0', '0.1.0'], license: null },
    { slug: 'q3-board-pack', name: 'Q3 board pack', tagline: 'Its package fails the signature check on install.', category: 'finance', publisher: 'j', installs: 0, rating: [0, 0], age: 400, shots: 0, icon: false, perms: 'none', releases: ['1.0.0'], license: null },
    { slug: 'x', name: 'X', tagline: 'A', category: 'other', publisher: 'j', installs: 1, rating: [1, 1], age: 1, shots: 0, icon: false, perms: 'none', releases: ['0.0.1'], license: null },
  ];
}

function detailOf(seed: Seed, publishers: Map<string, MarketPublisher>, now: number): MarketSuiteDetail {
  const publisher = publishers.get(seed.publisher)!;
  const releases: MarketRelease[] = seed.releases.map((version, i) => ({
    version,
    publishedAt: now - (seed.age + i * 23) * day - 3_600_000,
    changelog: i === 0 && seed.changelog !== undefined ? seed.changelog : changelogFor(seed, version, i),
    bytes: 120_000 + ((seed.slug.length * 7919 + i * 104_729) % 900_000),
    sha256: hex(64, seed.slug.length * 31 + i),
    signature: { keyId: seed.slug === 'q3-board-pack' ? '0badc0de0badc0de' : '3e7a90c1d2b4f658', signature: `${base64(64, seed.slug.length + i).slice(0, 86)}==` },
  }));
  return {
    slug: seed.slug,
    name: seed.name,
    tagline: seed.tagline,
    category: seed.category,
    publisher: { handle: publisher.handle, name: publisher.name, badge: publisher.badge },
    icon: seed.icon ? mediaId('icon', hashOf(seed.slug)) : null,
    version: seed.releases[0]!,
    installs: seed.installs,
    rating: { average: Math.min(5, seed.rating[0]), count: seed.rating[1] },
    updatedAt: releases[0]!.publishedAt,
    description: seed.description ?? descriptionFor(seed),
    screenshots: Array.from({ length: seed.shots }, (_, i) => ({ id: mediaId('shot', hashOf(seed.slug) * 10 + i), caption: captionFor(seed, i) })),
    permissions: permissionsFor(seed.perms),
    releases,
    credits: seed.credits ?? null,
    license: seed.license === undefined ? 'MIT' : seed.license,
    sourceUrl: seed.publisher === 'tidewater' || seed.publisher === 'j' ? null : `https://github.com/${publisher.github ?? publisher.handle}/${seed.slug}`.slice(0, 300),
    featured: seed.featured ?? false,
  };
}

function descriptionFor(seed: Seed): string {
  if (seed.slug === 'quarterly-investor-update') {
    return [
      '## What it does',
      '',
      'Every quarter it pulls the ledger, the CRM deals and the board minutes, reconciles the figures against the approved budget, and drafts the investor letter with charts. '.repeat(6),
      '',
      'A path that never breaks: `C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\OneDrive - Uniwersytet Jagielloński w Krakowie\\Dokumenty\\Halfdesk\\reports\\q3-2026-final-approved-by-the-board.xlsx`',
      '',
      '<script>alert("raw HTML is never rendered")</script> <b>not bold</b> <img src="https://example.com/track.png">',
      '',
      '| Figure | Source | Checked against | Tolerance |',
      '| --- | --- | --- | --- |',
      ...Array.from({ length: 6 }, (_, i) => `| Revenue line ${i + 1} | ledger.accounts.revenue.subledger_${i} | Board-approved budget 2026, revision ${i + 3} | ±0.5% |`),
      '',
      '- [x] Reconcile the ledger',
      '- [ ] Send the letter',
      '',
      '```yaml',
      'schedule: "0 9 1 */3 *"',
      'recipients: investors@wisniewska-kowalczyk-advisory-partners.example',
      '```',
      '',
      'Emoji in the text 📈✅, a link to [the toolkit](https://github.com/ceir-working-group/board-reporting-toolkit-with-a-very-long-repository-name) and an [unsafe link](javascript:alert(1)).',
    ].join('\n');
  }
  if (seed.slug === 'contract-review-ar') {
    return '## ما الذي يفعله\n\nيقرأ كل عقد مقابل دليل المكتب، ويحدد البنود التي تختلف عنه، ويقترح صياغة بديلة.\n\n- يعمل على ملفات PDF و Word\n- لا يرسل أي شيء دون موافقتك';
  }
  if (seed.slug === 'kessan-report') return '## できること\n\n会計ソフトのデータを読み込み、四半期の決算レポートを作成します。';
  if (seed.slug === 'x' || seed.slug === 'q3-board-pack') return '';
  return [
    `${seed.name} runs on your own agents, with a dashboard made for the work and an SOP you can read and change.`,
    '',
    '## How it works',
    '',
    '1. **Set up once.** Connect the services it needs, and tell it about your work in Context.',
    '2. **Run it, or let it run.** Start it from its dashboard, or put it on a schedule.',
    '3. **Approve what matters.** Anything that spends, publishes, sends or deletes waits for you.',
    '',
    '## What you get',
    '',
    `- A dashboard made for ${seed.category === 'hr' ? 'HR' : seed.category} work, with the pages you’d expect`,
    '- Every run kept in History, with one-click undo',
    '- Rules it learns from your feedback, which you can read and change',
    '',
    '> Built and tested on Claude Code, Codex and Gemini. It works on any of them.',
  ].join('\n');
}

function changelogFor(seed: Seed, version: string, index: number): string {
  if (seed.slug === 'quarterly-investor-update' && index === 0) {
    return `${'- Reconciles the CRM deals against the board-approved budget before the letter is drafted, and says which lines differ.\n'.repeat(12)}- A very long token: ${'reconciliation_'.repeat(20)}`;
  }
  if (index === seed.releases.length - 1) return 'First release.';
  const notes = [
    ['- The dashboard’s home shows what needs you first.', '- Faster first run: setup asks for everything at once.', '- Fixed: a schedule set for Monday could run on Sunday in some time zones.'],
    ['- New action: **Export to CSV**.', '- Approval cards now say what will be sent, and to whom.'],
    ['- Fixed a crash when a source file was empty.'],
  ];
  return notes[(index + version.length) % notes.length]!.join('\n');
}

function captionFor(seed: Seed, index: number): string {
  if (seed.slug === 'quarterly-investor-update') {
    return index % 2 === 0
      ? `Page ${index + 1}: the reconciliation view, with every figure checked against the board-approved budget and its source in the ledger`.slice(0, 140)
      : '';
  }
  return ['The home page, with what needs you first', 'Reviewing a draft before it goes out', 'History, with one-click undo', 'Settings and schedules'][index] ?? '';
}

function permissionsFor(kind: Perms): MarketPermissions {
  const gate = (k: GateKind, what: string) => ({ kind: k, what });
  const key = (name: string, purpose: string | null) => ({ name, purpose });
  const base: MarketPermissions = { keys: [], domains: [], mcpServers: [], gates: [], actions: [], requirements: [], minTier: null };
  switch (kind) {
    case 'blog':
      return {
        ...base,
        keys: [key('DATAFORSEO_LOGIN', 'Looks up search volumes and rankings.'), key('BLOG_TOKEN', 'Publishes approved posts to your blog.')],
        domains: ['api.dataforseo.com', 'blog.example.com'],
        mcpServers: ['dataforseo'],
        gates: [gate('publish', 'Publish a post to the blog'), gate('send', 'Send a link pitch by email'), gate('money', 'Buy a keyword report')],
        actions: ['Check rankings', 'Find topics', 'Publish post'],
        minTier: 'standard',
      };
    case 'newsletter':
      return {
        ...base,
        keys: [key('GITHUB_TOKEN', 'Reads the changelog for “What’s new”.'), key('BUTTONDOWN_API_KEY', 'Schedules the issue.')],
        domains: ['api.github.com', 'api.buttondown.email'],
        gates: [gate('send', 'Schedule the issue for every subscriber')],
        actions: ['Draft issue', 'Schedule issue'],
      };
    case 'shop':
      return {
        ...base,
        keys: [key('SHOPIFY_ADMIN_TOKEN', 'Reads products and updates listings and images.')],
        domains: ['*.myshopify.com'],
        mcpServers: ['shopify'],
        gates: [gate('publish', 'Update a live product listing'), gate('delete', 'Remove an old product image')],
        actions: ['Plan shots', 'Retouch', 'Upload'],
        requirements: ['ImageMagick'],
      };
    case 'sales':
      return {
        ...base,
        keys: [key('HUBSPOT_TOKEN', 'Reads and updates contacts and deals.'), key('APOLLO_API_KEY', null)],
        domains: ['api.hubapi.com', 'api.apollo.io'],
        mcpServers: ['hubspot', 'gmail'],
        gates: [gate('send', 'Send an email to a prospect'), gate('approval', 'Add a company to your deals'), gate('money', 'Buy contact credits')],
        actions: ['Find prospects', 'Research company', 'Draft email'],
        minTier: 'strong',
      };
    case 'books':
      return {
        ...base,
        keys: [key('XERO_CLIENT_SECRET', 'Reads the ledger and bank feeds.')],
        domains: ['api.xero.com'],
        mcpServers: ['xero'],
        gates: [gate('approval', 'Post journal entries to the ledger')],
        actions: ['Reconcile', 'Prepare entries', 'Export report'],
        requirements: ['Python 3.11'],
      };
    case 'legal':
      return { ...base, gates: [gate('send', 'Send redlines to the other side')], actions: ['Review contract', 'Draft redlines'], minTier: 'strong' };
    case 'hr':
      return {
        ...base,
        keys: [key('GREENHOUSE_API_KEY', 'Reads applications and books interviews.')],
        domains: ['harvest.greenhouse.io'],
        mcpServers: ['google-calendar'],
        gates: [gate('send', 'Send an interview invitation'), gate('send', 'Send a rejection')],
        actions: ['Screen applications', 'Book interview'],
      };
    case 'research':
      return { ...base, domains: ['api.semanticscholar.org', 'export.arxiv.org'], actions: ['Search papers', 'Write review'], requirements: ['Python 3.11', 'pandoc'] };
    case 'eng':
      return { ...base, keys: [key('SLACK_BOT_TOKEN', 'Reads the incident channel.')], mcpServers: ['slack', 'pagerduty'], actions: ['Draft postmortem'] };
    case 'ops':
      return { ...base, keys: [key('SHOPIFY_ADMIN_TOKEN', 'Reads orders, returns and stock.')], domains: ['*.myshopify.com'], actions: ['Build report'] };
    case 'none':
      return base;
    case 'forty':
      return {
        keys: Array.from({ length: 10 }, (_, i) =>
          key(
            `NORTHWIND_INDUSTRIES_HOLDINGS_ENTERPRISE_ANALYTICS_WAREHOUSE_READ_${i}`,
            i % 3 === 0 ? null : `Reads the ${['ledger', 'CRM deals', 'board minutes'][i % 3]} for region ${i + 1}, from the read-only replica in Frankfurt that rotates quarterly.`,
          ),
        ),
        domains: Array.from({ length: 10 }, (_, i) => `reporting-warehouse-replica-${i}.eu-central-1.northwind-industries-holdings.example`),
        mcpServers: Array.from({ length: 5 }, (_, i) => `northwind-warehouse-reporting-with-row-level-security-${i}`),
        gates: [
          gate('money', 'Buy a market data snapshot for the quarter, charged to the advisory account'),
          gate('publish', 'Publish the letter on the investor relations site'),
          gate('send', 'Send the letter to every investor on the list'),
          gate('send', 'Send the board pack to the board'),
          gate('delete', 'Delete last quarter’s drafts'),
          gate('approval', 'Post the reconciliation adjustments'),
          gate('approval', 'A'),
          gate('money', 'Pay the translation agency for the German and Polish versions'),
        ],
        actions: ['Reconcile', 'Draft letter', 'Build charts', 'Translate', 'Send'],
        requirements: ['Python 3.11', 'LibreOffice (headless) for the PDF export of every board pack and investor letter'],
        minTier: 'strong',
      };
  }
}

const reviewTexts = [
  'Saves me most of a morning every week. The approval step before anything goes out is what sold me.',
  'Good, but the first run asked for a lot of setup. Worth it once it’s done.',
  '',
  'Does exactly what it says. I changed two rules in its context and it picked them up on the next run.',
  'Would love a way to run it on just one item.',
  'Solid.',
];

function reviewsFor(suite: MarketSuiteDetail, worst: boolean, now: number): MarketReview[] {
  const count = Math.min(suite.rating.count, worst ? 34 : 23);
  return Array.from({ length: count }, (_, i) => {
    let text = reviewTexts[(i + suite.slug.length) % reviewTexts.length]!;
    if (worst && i === 0) text = 'رائع جدًا! وفّر علينا ساعات من العمل كل ربع سنة. 👏🎉';
    if (worst && i === 1) text = 'This is the longest review anyone has written, and it keeps going with details about every single step of the quarterly close. '.repeat(16).slice(0, 2000);
    if (worst && i === 2) text = `https://investor-relations.wisniewska-kowalczyk-advisory-partners.example/${'reports/'.repeat(30)}q3.pdf`;
    if (worst && i === 3) text = '素晴らしい 🙌\n\nLine breaks\nare kept.';
    const stars = Math.max(1, Math.min(5, Math.round(suite.rating.average + ((i % 3) - 1) * (i % 4 === 0 ? 2 : 0.6))));
    return {
      id: hex(24, hashOf(suite.slug) + i * 7),
      stars,
      text,
      version: suite.releases[Math.min(i % 3, suite.releases.length - 1)]!.version,
      createdAt: now - (i * 2 + 1) * day - i * 3_600_000,
    };
  });
}

// ---- Values ----

const mineId = (slug: string) => hex(24, hashOf(slug) + 999);

function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash % 100_000;
}

/** Deterministic lowercase hex of a given length. */
function hex(length: number, seed: number): string {
  let out = '';
  let n = seed + 1;
  while (out.length < length) {
    n = (Math.imul(n, 2654435761) + 0x9e3779b9) >>> 0;
    out += n.toString(16).padStart(8, '0');
  }
  return out.slice(0, length);
}

function base64(bytes: number, seed: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const chars = Math.ceil((bytes * 4) / 3);
  const digits = hex(chars * 2, seed);
  let out = '';
  for (let i = 0; i < chars; i++) out += alphabet[parseInt(digits.slice(i * 2, i * 2 + 2), 16) % 64];
  return bytes === 32 ? `${out.slice(0, 43)}=` : out;
}

/** A media id: 32 hex, with its kind in the first two characters, so `mediaUrl` knows what to draw. */
function mediaId(kind: 'icon' | 'shot' | 'avatar', seed: number): string {
  const tag = kind === 'icon' ? 'a1' : kind === 'shot' ? 'b2' : 'c3';
  return `${tag}${hex(30, seed)}.png`;
}

function newer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! > pb[i]!;
  return false;
}

function bump(version: string): string {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch! + 1}`;
}

// ---- Images (SVG stand-ins for the server's PNGs) ----

const tiles = ['#2F4A3A', '#3A4152', '#5A3B2E', '#2E4A55', '#4A4030', '#3B3B3B', '#24443F', '#523A3A'];

function mediaUrl(id: string): string {
  const seed = parseInt(id.slice(2, 10), 16);
  const svg = id.startsWith('a1') ? iconSvg(seed) : id.startsWith('c3') ? avatarSvg(seed) : shotSvg(seed);
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function iconSvg(seed: number): string {
  const fill = tiles[seed % tiles.length];
  const glyphs = [
    '<path d="M18 44l10-10 8 6 12-14" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>',
    '<rect x="18" y="18" width="28" height="28" rx="4" fill="none" stroke="#fff" stroke-width="5"/><path d="M24 32h16" stroke="#fff" stroke-width="5" stroke-linecap="round"/>',
    '<circle cx="32" cy="30" r="10" fill="none" stroke="#fff" stroke-width="5"/><path d="M20 48h24" stroke="#fff" stroke-width="5" stroke-linecap="round"/>',
    '<path d="M20 22h24M20 32h24M20 42h14" stroke="#fff" stroke-width="5" stroke-linecap="round"/>',
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${fill}"/>${glyphs[seed % glyphs.length]}</svg>`;
}

function avatarSvg(seed: number): string {
  const fill = ['#262626', '#2E4A55', '#4A4030', '#3A4152', '#5A3B2E'][seed % 5];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${fill}"/><path d="M16 46l16-28 16 28z" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/></svg>`;
}

/** A light app window: a sidebar, a header, three figures, a chart and a table. */
function shotSvg(seed: number): string {
  const accent = tiles[seed % tiles.length];
  const bars = Array.from({ length: 12 }, (_, i) => {
    const h = 40 + ((seed >> (i % 16)) % 7) * 18 + ((i * 37 + seed) % 50);
    return `<rect x="${330 + i * 72}" y="${560 - h}" width="40" height="${h}" rx="3" fill="${i === 11 ? accent : '#D4D4D4'}"/>`;
  }).join('');
  const rows = Array.from({ length: 6 }, (_, i) => {
    const y = 616 + i * 30;
    return `<rect x="300" y="${y}" width="${180 + ((seed + i * 13) % 120)}" height="10" rx="5" fill="#C8C8C8"/><rect x="760" y="${y}" width="90" height="10" rx="5" fill="#E0E0E0"/><rect x="1060" y="${y}" width="${60 + ((seed + i) % 50)}" height="10" rx="5" fill="#E0E0E0"/>`;
  }).join('');
  const nav = Array.from({ length: 6 }, (_, i) => `<rect x="36" y="${120 + i * 40}" width="${110 + ((i * 29 + seed) % 60)}" height="12" rx="6" fill="${i === seed % 6 ? '#8A8A8A' : '#D0D0D0'}"/>`).join('');
  const figures = Array.from({ length: 3 }, (_, i) => {
    const x = 300 + i * 320;
    return `<rect x="${x}" y="112" width="296" height="120" rx="10" fill="#FFF" stroke="#E5E5E5" stroke-width="2"/><rect x="${x + 24}" y="140" width="110" height="10" rx="5" fill="#D0D0D0"/><rect x="${x + 24}" y="172" width="${120 + ((seed + i * 41) % 90)}" height="26" rx="6" fill="#3A3A3A"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#FFF"/><rect width="260" height="800" fill="#F7F7F7"/><rect x="260" width="1" height="800" fill="#E5E5E5"/><rect x="36" y="40" width="28" height="28" rx="6" fill="${accent}"/><rect x="76" y="48" width="120" height="12" rx="6" fill="#9A9A9A"/>${nav}<rect x="300" y="44" width="260" height="20" rx="8" fill="#2A2A2A"/><rect x="1100" y="36" width="140" height="36" rx="8" fill="#171717"/>${figures}<rect x="300" y="264" width="936" height="320" rx="10" fill="#FFF" stroke="#E5E5E5" stroke-width="2"/>${bars}${rows}</svg>`;
}
