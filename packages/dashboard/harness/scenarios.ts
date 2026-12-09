import type {
  ChatItem,
  DashboardFile,
  DashboardSuite,
  GateState,
  InputField,
  InputValues,
  OutputFile,
  SuiteChange,
  RunInfo,
  RunStep,
  Schedule,
  Usage,
  WorkflowInfo,
} from '@halfdesk/types';
import { demoDocuments, worstDocuments } from './documents';
import {
  demoAgents,
  demoCollections,
  demoMessages,
  demoOutcomeFields,
  demoWorkflows,
  demoWorkflowStages,
  emptyCollections,
  outcomesStore,
  worstAgents,
  worstCollections,
  worstMessages,
  type CollectionStore,
  type Stage,
} from './records';

/**
 * Demo data for the harness: "demo" is a believable SEO suite mid-week, "worst" pushes every field to its extreme
 * (break-ui), "empty" is a suite that never ran, and "one" has one of everything (singular wording).
 */

export type ScenarioName = 'demo' | 'worst' | 'empty' | 'one';

export interface Scenario {
  suite: DashboardSuite;
  /** M6d: the fake orchestrator's stages for each workflow (`default` included). */
  stages: Record<string, Stage[]>;
  runs: RunInfo[];
  files: Map<string, string>;
  parameterValues: InputValues;
  changes: SuiteChange[];
  chat: { busy: boolean; items: ChatItem[] };
  /** M5b: the record collections, rows and history. */
  collections: CollectionStore[];
  /** M6: the outcome fields (`outcomes:`), the schedules and the learned rules. */
  outcomes: InputField[];
  schedules: Schedule[];
  rules: string[];
}

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const NOW = Date.now();

export const usage = (durationMs: number, costUsd: number | null, tokens = 0): Usage => ({
  inputTokens: tokens ? Math.round(tokens * 0.8) : null,
  outputTokens: tokens ? Math.round(tokens * 0.2) : null,
  costUsd,
  durationMs,
});

export function step(info: Pick<Stage, 'id' | 'title'>, partial: Partial<RunStep> = {}): RunStep {
  return { id: info.id, agent: info.id, title: info.title, status: 'pending', summary: null, error: null, usage: null, startedAt: null, endedAt: null, waitingFor: null, ...partial };
}

let next = 1;
export const runId = () => `run${String(next++).padStart(5, '0')}`;

export function run(partial: Partial<RunInfo> & Pick<RunInfo, 'number' | 'status' | 'startedAt'>): RunInfo {
  return {
    id: runId(),
    suiteId: 'pipe0001',
    kind: 'suite',
    agentId: 'claude',
    mode: 'acceptEdits',
    inputs: {},
    endedAt: null,
    steps: [],
    gates: [],
    requests: [],
    usage: usage(0, null),
    outputs: [],
    feedback: [],
    error: null,
    canResume: false,
    canUndo: false,
    ...partial,
  };
}

const out = (path: string, change: OutputFile['change'] = 'added', exists = true): OutputFile => ({ path, change, declared: true, exists });

// ---- Demo ------------------------------------------------------------------------------------

const demoSteps: Stage[] = [
  { id: 'research', agent: 'researcher', title: 'Research the topic and its search intent', gate: null, outputs: ['out/brief.md'] },
  { id: 'draft', agent: 'writer', title: 'Draft the post', gate: null, outputs: ['out/post.md', 'out/cover.svg'] },
  {
    id: 'publish',
    agent: 'publisher',
    title: 'Publish to the blog',
    gate: { kind: 'publish', label: 'Publish the post', cost: { amount: 0.1, currency: 'USD', per: 'post' } },
    outputs: ['out/published.json'],
  },
  // M6: turned off, so runs skip it and the kit doesn't list it.
  { id: 'social', agent: 'social', title: 'Write the social post', gate: null, outputs: ['out/social.txt'], enabled: false },
];

const demoInputs: InputField[] = [
  { id: 'topic', type: 'text', title: 'Topic', description: 'What the post is about.', required: true, default: null, options: [] },
  { id: 'tone', type: 'choice', title: 'Tone', description: null, required: false, default: 'Friendly', options: ['Friendly', 'Expert', 'Playful'] },
  { id: 'images', type: 'toggle', title: 'Make a cover image', description: 'Adds about $0.02 per run.', required: false, default: true, options: [] },
];

const demoParameters: InputField[] = [
  { id: 'voice', type: 'longText', title: 'Brand voice', description: 'How every post should sound.', required: true, default: null, options: [] },
  { id: 'perWeek', type: 'number', title: 'Posts per week', description: null, required: true, default: 2, options: [] },
  { id: 'audience', type: 'choice', title: 'Audience', description: null, required: false, default: null, options: ['Small businesses', 'Agencies', 'Developers'] },
  { id: 'links', type: 'toggle', title: 'Add internal links', description: 'Links two older posts from each new one.', required: false, default: true, options: [] },
];

const gate = (state: GateState['state'], decidedAt: number | null, comment: string | null = null, byDashboard = false): GateState => ({
  stepId: 'publish',
  spec: demoSteps[2]!.gate!,
  state,
  comment,
  decidedAt,
  byDashboard,
  estimate: { basis: 'sameVersion', runs: 6, costUsd: 0.0084, tokens: 3100, durationMs: 21_000 },
});

function doneSteps(start: number): RunStep[] {
  return [
    step(demoSteps[0]!, { status: 'done', summary: 'Found 6 angles; “local SEO for cafés” has the clearest intent.', usage: usage(48_000, 0.0213, 9400), startedAt: start, endedAt: start + 48_000 }),
    step(demoSteps[1]!, { status: 'done', summary: 'Wrote 1,140 words with three sections and a cover.', usage: usage(96_000, 0.0461, 21000), startedAt: start + 48_000, endedAt: start + 144_000 }),
    step(demoSteps[2]!, { status: 'done', summary: 'Published at /blog/local-seo-for-cafes.', usage: usage(19_000, 0.0079, 2900), startedAt: start + 150_000, endedAt: start + 169_000 }),
  ];
}

function backlinks(days: number, huge = false): string {
  const rows = Array.from({ length: days }, (_, index) => {
    const date = new Date(NOW - (days - 1 - index) * day);
    const key = date.toISOString().slice(0, 10);
    const base = huge ? 9_400_000 + index * 41_337 : 1180 + Math.round(index * 6.3 + Math.sin(index / 2) * 14);
    return { id: key, updatedAt: date.toISOString(), date: key, backlinks: base, lost: Math.max(0, Math.round(Math.cos(index) * 3 + 2)) };
  });
  return `${JSON.stringify(rows, null, 2)}\n`;
}

function sources(count: number, long = false): string {
  const domains = ['cafe-guide.co', 'localbiz.news', 'brewmag.com', 'seo-weekly.io', 'townhall.org', 'kaffee-blog.de', 'nordic-roasters.se'];
  const rows = Array.from({ length: count }, (_, index) => ({
    id: `src${index + 1}`,
    updatedAt: new Date(NOW - index * 7 * hour).toISOString(),
    domain: long && index === 0 ? 'a-very-long-subdomain-name-that-keeps-going.regional-coffee-and-hospitality-directory.example.com' : domains[index % domains.length]!,
    url: long && index === 1 ? `https://example.com/${'path-segment/'.repeat(14)}article` : `https://${domains[index % domains.length]}/posts/${index + 10}`,
    authority: long && index === 2 ? 9_999_999 : 18 + ((index * 17) % 70),
    status: index % 9 === 4 ? 'lost' : 'live',
  }));
  return `${JSON.stringify(rows, null, 2)}\n`;
}

const post = `# Local SEO for cafés: a practical guide

Most café owners don't need an agency. They need **three things** done well:

1. A complete Google Business Profile, with real photos.
2. Opening hours that are right everywhere, including holidays.
3. A handful of local sites that link back.

## Start with the profile

Fill in every field. Categories matter more than the description: pick *Café* first, then *Coffee shop*.

| Task | Time | Impact |
|---|---|---|
| Photos | 20 min | High |
| Hours | 5 min | High |
| Q&A | 15 min | Medium |

> Reviews are the strongest signal you control. Ask for them in person.

![Cover](cover.svg)
`;

function demo(): Scenario {
  const r15 = NOW - 4 * minute;
  const r14 = NOW - 6 * minute;
  const runs: RunInfo[] = [
    // M6: a scheduled run held after its first step until the agent's plan limit resets.
    run({
      number: 15,
      status: 'running',
      startedAt: r15,
      startedBy: 'schedule',
      inputs: { topic: 'Cold brew at home', tone: 'Friendly', images: true },
      held: { until: Math.ceil((NOW + 2 * hour) / (5 * minute)) * 5 * minute, agentId: 'claude', reason: 'Claude subscription’s 5-hour limit is used up' },
      steps: [
        step(demoSteps[0]!, { status: 'done', summary: 'Found 4 angles; “cold brew at home” has the clearest intent.', usage: usage(48_000, 0.0209, 9400), startedAt: r15, endedAt: r15 + 48_000 }),
        step(demoSteps[1]!),
        step(demoSteps[2]!),
      ],
      usage: usage(48_000, 0.0209, 9400),
      outputs: [out('out/brief.md', 'modified')],
    }),
    run({
      number: 14,
      status: 'waiting',
      startedAt: r14,
      inputs: { topic: 'Local SEO for cafés', tone: 'Friendly', images: true },
      steps: [
        step(demoSteps[0]!, { status: 'done', summary: 'Found 6 angles; “local SEO for cafés” has the clearest intent.', usage: usage(51_000, 0.0224, 9900), startedAt: r14, endedAt: r14 + 51_000 }),
        step(demoSteps[1]!, { status: 'done', summary: 'Wrote 1,180 words with three sections and a cover.', usage: usage(102_000, 0.0473, 22000), startedAt: r14 + 51_000, endedAt: r14 + 153_000 }),
        step(demoSteps[2]!, { status: 'waiting' }),
      ],
      gates: [gate('pending', null)],
      usage: usage(153_000, 0.0697, 31900),
      outputs: [out('out/brief.md'), out('out/post.md'), out('out/cover.svg')],
    }),
    run({
      number: 13,
      kind: 'task',
      status: 'completed',
      startedAt: NOW - 3 * hour,
      endedAt: NOW - 3 * hour + 140_000,
      startedBy: 'dashboard',
      task: { title: 'Find two topics and draft the stronger one', instruction: 'Find two topics we haven’t covered, then have the writer draft the stronger one.', agents: ['topic-finder', 'writer'], tier: null, maxTurns: 20 },
      messages: demoMessages(NOW - 3 * hour),
      messageCount: 6,
      agentsUsed: ['topic-finder', 'writer'],
      turns: { used: 2, limit: 20 },
      steps: [
        step({ id: 'task', title: 'Find two topics and draft the stronger one' }, { status: 'done', summary: 'Added two topics; drafted posts/opening-hours-that-rank.md.', usage: usage(140_000, 0.0312, 14000), startedAt: NOW - 3 * hour, endedAt: NOW - 3 * hour + 140_000 }),
      ],
      usage: usage(140_000, 0.0312, 14000),
      outputs: [out('posts/opening-hours-that-rank.md')],
    }),
    run({
      number: 12,
      status: 'completed',
      workflow: 'outreach',
      startedBy: 'dashboard',
      record: { collection: 'backlinks', id: 'https://coffee-review.example.com/best-of-2026' },
      startedAt: NOW - 26 * hour - 90_000,
      endedAt: NOW - 26 * hour,
      inputs: { url: 'https://coffee-review.example.com/best-of-2026' },
      outcome: { replied: true },
      steps: [
        step({ id: 'outreach', title: 'Writes a pitch' }, { status: 'done', summary: 'Wrote pitches/coffee-review.example.com.md.', usage: usage(40_000, 0.0062, 2100), startedAt: NOW - 26 * hour - 90_000, endedAt: NOW - 26 * hour - 50_000 }),
        step({ id: 'send', title: 'Send the pitch' }, { status: 'done', summary: 'Sent the pitch for https://coffee-review.example.com/best-of-2026.', usage: usage(1_200, null), startedAt: NOW - 26 * hour - 2_000, endedAt: NOW - 26 * hour }),
      ],
      gates: [{ stepId: 'send', spec: { kind: 'send', label: 'Send the pitch', cost: null }, state: 'approved', comment: null, decidedAt: NOW - 26 * hour - 3_000, byDashboard: false, estimate: null }],
      usage: usage(90_000, 0.0062, 2100),
      outputs: [out('pitches/coffee-review.example.com.md')],
    }),
    run({
      number: 11,
      // M6c: the post runs are the SEO example's Write post, so its home's cost per post has figures.
      workflow: 'write-post',
      status: 'completed',
      startedAt: NOW - 1 * day,
      endedAt: NOW - 1 * day + 169_000,
      inputs: { topic: 'Seasonal menus that rank', tone: 'Expert', images: true },
      steps: doneSteps(NOW - 1 * day),
      gates: [gate('approved', NOW - 1 * day + 150_000, null, true)],
      usage: usage(169_000, 0.0753, 33300),
      outputs: [out('out/post.md', 'modified'), out('out/cover.svg', 'modified'), out('out/social.txt'), out('out/published.json'), out('out/drafts/old-outline.md', 'deleted', false)],
      feedback: [{ verdict: 'approve', comment: 'Good structure. Shorter intro next time.', at: NOW - 20 * hour }],
      canUndo: false,
    }),
    run({
      number: 10,
      status: 'stopped',
      startedAt: NOW - 2 * day,
      endedAt: NOW - 2 * day + 160_000,
      inputs: { topic: 'Why your café needs a blog', tone: 'Playful', images: false },
      steps: [...doneSteps(NOW - 2 * day).slice(0, 2), step(demoSteps[2]!, { status: 'stopped' })],
      gates: [gate('rejected', NOW - 2 * day + 158_000, 'Too salesy, rewrite the intro.')],
      usage: usage(144_000, 0.0661, 30000),
      error: 'Rejected at “Publish to the blog”: Too salesy, rewrite the intro.',
      outputs: [out('out/post.md', 'modified')],
    }),
    run({
      number: 9,
      status: 'failed',
      startedAt: NOW - 3 * day,
      endedAt: NOW - 3 * day + 31_000,
      steps: [
        step(demoSteps[0]!, { status: 'failed', error: 'The search API answered 429: too many requests. Try again in a minute.', usage: usage(31_000, 0.0041, 1200), startedAt: NOW - 3 * day, endedAt: NOW - 3 * day + 31_000 }),
        step(demoSteps[1]!),
        step(demoSteps[2]!),
      ],
      usage: usage(31_000, 0.0041, 1200),
      error: 'Step “Research the topic and its search intent” failed.',
      canResume: true,
    }),
    run({ number: 8, status: 'stopped', startedAt: NOW - 4 * day, endedAt: NOW - 4 * day + 2_000, error: 'Stopped before the first step started.' }),
    run({
      number: 7,
      turns: { used: 2, limit: 20 },
      status: 'completed',
      startedAt: NOW - 5 * day,
      endedAt: NOW - 5 * day + 240_000,
      steps: [
        step({ id: 'researcher', title: 'researcher: find what cafés search for' }, { status: 'done', summary: 'Three clusters: hours, menus, reviews.', usage: usage(60_000, null), startedAt: NOW - 5 * day, endedAt: NOW - 5 * day + 60_000 }),
        step({ id: 'writer', title: 'writer: draft the post' }, { status: 'done', summary: 'Draft ready.', usage: usage(120_000, null), startedAt: NOW - 5 * day + 60_000, endedAt: NOW - 5 * day + 180_000 }),
      ],
      usage: usage(240_000, null),
      outputs: [out('out/post.md', 'modified')],
    }),
    ...Array.from({ length: 6 }, (_, index) =>
      run({
        number: 6 - index,
        workflow: 'write-post',
        status: index === 2 ? 'undone' : 'completed',
        startedAt: NOW - (6 + index * 1.6) * day,
        endedAt: NOW - (6 + index * 1.6) * day + 150_000 + index * 9_000,
        steps: doneSteps(NOW - (6 + index * 1.6) * day),
        gates: [gate('approved', NOW - (6 + index * 1.6) * day + 140_000)],
        usage: usage(150_000 + index * 9_000, 0.061 + index * 0.004, 30000),
        outputs: [out('out/post.md', 'modified')],
      }),
    ),
  ];

  const defaultWorkflow: WorkflowInfo = {
    id: 'default',
    title: 'Run the SOP',
    description: null,
    inputs: demoInputs,
    instructions: null,
    agents: ['researcher', 'writer', 'publisher'],
    maxTurns: 20,
    tier: null,
    model: null,
  };
  const outreachRun = runs.find((r) => r.number === 12)!;
  const outcomes = outcomesStore([
    { runId: outreachRun.id, workflow: 'outreach', record: 'backlinks/https://coffee-review.example.com/best-of-2026', values: { replied: true }, at: NOW - 20 * hour },
  ]);

  return {
    collections: [...demoCollections({ outreach: outreachRun.id, ranks: [], failed: runs.find((r) => r.status === 'failed')?.id }), outcomes],
    outcomes: demoOutcomeFields,
    schedules: demoSchedules(runs),
    rules: [
      'Keep intros under 60 words.',
      'Never pitch the same site twice in one month.',
      'Use “café”, not “coffee shop”, in titles.',
      'Link two older posts from every new one.',
    ],
    stages: { default: demoSteps, ...demoWorkflowStages },
    suite: {
      id: 'pipe0001',
      name: 'SEO content engine',
      description: 'Finds topics, writes posts in your voice, publishes them and tracks the backlinks they earn.',
      state: 'waiting',
      mode: 'acceptEdits',
      needsSetup: false,
      inputs: demoInputs,
      parameters: demoParameters,
      keys: ['SEO_API_KEY', 'BLOG_TOKEN'],
      workflows: demoWorkflows(defaultWorkflow),
      agents: demoAgents,
      collections: [],
    },
    runs,
    files: new Map([
      ['suite.yaml', 'name: SEO content engine\n'],
      ['AGENTS.md', '# SEO content engine\n'],
      ['preferences.md', '---\nvoice: Warm and practical\n---\n'],
      ['out/brief.md', '# Brief\n\nSearch intent: cafés want more walk-ins from maps.\n'],
      ['out/post.md', post],
      ['out/cover.svg', ''],
      ['out/social.txt', 'New on the blog: Local SEO for cafés, a practical guide. Three things that bring in walk-ins.\n#localseo #cafes'],
      ['out/published.json', '{ "url": "https://example.com/blog/local-seo-for-cafes" }\n'],
      ['data/backlinks.json', backlinks(30)],
      ['data/backlink-sources.json', sources(18)],
      ['data/topics.json', '[]\n'],
      ['scripts/check-backlinks.py', 'print("Checked 214 backlinks")\n'],
      ...demoDocuments(),
    ]),
    parameterValues: { voice: 'Warm and practical. Short sentences, no jargon, one clear tip per section.', perWeek: 2, audience: 'Small businesses', links: true },
    changes: [
      {
        id: 'chg00003',
        kind: 'parameters',
        summary: 'Posts now use the warmer voice and add two internal links each.',
        request: 'Brand voice, Add internal links',
        files: [{ path: 'preferences.md', change: 'modified' }, { path: 'agents/writer.md', change: 'modified' }],
        at: NOW - 2 * hour,
        agentId: 'claude',
        tier: 'fast',
        usage: usage(41_000, 0.0123),
        undone: false,
        canUndo: true,
      },
      {
        id: 'chg00002',
        kind: 'dashboard',
        summary: 'Added a Backlinks page with a chart and a table of linking sites.',
        request: 'Add a page that tracks backlinks from data/backlinks.json',
        files: [{ path: 'dashboard/pages/Backlinks.tsx', change: 'added' }, { path: 'dashboard/App.tsx', change: 'modified' }],
        at: NOW - 1 * day,
        agentId: 'claude',
        tier: 'standard',
        usage: usage(130_000, 0.2104),
        undone: false,
        canUndo: false,
      },
      {
        id: 'chg00001',
        kind: 'create',
        summary: 'Created the dashboard, four parameters and the preferences.',
        request: null,
        files: [{ path: 'dashboard/App.tsx', change: 'added' }, { path: 'preferences.md', change: 'added' }, { path: 'rules.md', change: 'added' }],
        at: NOW - 6 * day,
        agentId: 'claude',
        tier: 'standard',
        usage: usage(210_000, 0.3311),
        undone: false,
        canUndo: false,
      },
    ],
    chat: {
      busy: false,
      items: [
        { type: 'user', id: 'u1', text: 'Which of last week’s posts earned the most backlinks?', at: NOW - 40 * minute },
        { type: 'agent', event: { type: 'tool', id: 't1', name: 'Read', kind: 'read', title: 'Reading data/backlinks.json', status: 'done' }, at: NOW - 39 * minute },
        {
          type: 'agent',
          event: {
            type: 'text',
            delta:
              '**“Seasonal menus that rank”** earned the most: 9 new referring domains, 4 of them local news sites. The café blog post is close behind with 6.\n\nWant me to pitch two more local sites for it?',
          },
          at: NOW - 39 * minute,
        },
        { type: 'agent', event: { type: 'turnEnd', status: 'completed', error: null }, at: NOW - 39 * minute },
      ],
    },
  };
}

// ---- Worst case (break-ui) ------------------------------------------------------------------

function worst(): Scenario {
  const base = demo();
  const longTitle = 'Recherche approfondie des intentions de recherche locales pour les cafés indépendants et les torréfacteurs artisanaux';
  const steps: Stage[] = [
    { ...demoSteps[0]!, title: longTitle },
    { ...demoSteps[1]!, title: '投稿の下書きを作成し、画像とメタデータを準備する（長いステップ名）' },
    { ...demoSteps[2]!, title: 'انشر المقال على المدونة', gate: { kind: 'money', label: 'Pay the image licence for the cover and the three inline photographs', cost: { amount: 12345.6789, currency: 'EUR', per: 'per licence bundle' } } },
  ];
  const runs: RunInfo[] = Array.from({ length: 200 }, (_, index) => {
    const number = 9999 - index;
    const started = NOW - index * 5 * hour - 40 * day * (index === 199 ? 1 : 0);
    const status = (['completed', 'failed', 'stopped', 'completed', 'undone', 'completed'] as const)[index % 6]!;
    return run({
      number,
      kind: index % 7 === 1 ? 'task' : index % 7 === 2 ? 'action' : 'suite',
      status: index === 0 ? 'running' : status,
      startedAt: started,
      endedAt: index === 0 ? null : started + (index === 3 ? 41 * day : 4 * hour + index * 1000),
      ...(index === 3 ? { startedAt: NOW - 45 * day, endedAt: NOW - 4 * day } : {}),
      steps:
        index % 7 === 1
          ? [step({ id: 'task', title: '🔎 Find 40 topics across 12 markets, translate them to 9 languages and rank them by difficulty, volume and fit' }, { status: 'done', summary: 'x'.repeat(300) })]
          : index % 7 === 2
            ? [step({ id: 'action', title: 'check-backlinks-and-referring-domains-across-every-market-and-language' }, { status: 'done', summary: 'Checked 1,234,567 backlinks.' })]
            : steps.map((info, i) =>
                step(info, {
                  status: index === 0 ? (i === 0 ? 'done' : i === 1 ? 'running' : 'pending') : status === 'failed' && i === 0 ? 'failed' : 'done',
                  startedAt: index === 0 && i === 1 ? NOW - 3 * hour : started,
                  error: status === 'failed' && i === 0 ? `Error: ${'ECONNRESET socket hang up while fetching https://api.example.com/v1/really/long/endpoint?query=café '.repeat(4)}` : null,
                  summary: i === 0 ? 'Une très longue synthèse sans espaces: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' : null,
                  usage: usage(41 * day, 12345.6789, 9_876_543_210),
                }),
              ),
      usage: usage(41 * day + 3 * hour, index % 5 === 0 ? 12345.6789 : 0.00012, 9_876_543_210),
      outputs: Array.from({ length: index === 0 ? 0 : 30 }, (_, i) =>
        out(i === 0 ? 'out/post.md' : i === 1 ? 'out/cover.svg' : `out/${'deeply/nested/'.repeat(i % 4)}file-with-a-rather-long-name-number-${i}.${['csv', 'bin', 'txt', 'zip'][i % 4]}`, i % 9 === 0 ? 'deleted' : 'added', i % 9 !== 0 || i === 0),
      ),
      feedback: index === 1 ? Array.from({ length: 7 }, (_, i) => ({ verdict: (['approve', 'reject', 'comment'] as const)[i % 3]!, comment: i === 6 ? 'Ein sehr langer Kommentar '.repeat(20) : null, at: NOW - i * hour })) : [],
      error: status === 'failed' ? 'Step failed. '.repeat(30) : null,
      canUndo: index === 1,
    });
  });
  runs[0] = { ...runs[0]!, kind: 'suite', turns: { used: 2, limit: 20 }, steps: runs[0]!.steps.slice(0, 2) };
  // M6: held with no reset time, caught while its second step still reads `running` (it must not look like it works).
  runs[4] = {
    ...runs[4]!,
    status: 'running',
    endedAt: null,
    startedBy: 'schedule',
    held: { until: null, agentId: 'claude', reason: 'Claude subscription’s usage limit is reached, and it gave no time for the reset.' },
    steps: runs[4]!.steps.map((s, i) => ({ ...s, status: i === 0 ? 'done' : i === 1 ? 'running' : 'pending', summary: i === 0 ? s.summary : null, usage: i === 0 ? s.usage : null })),
    outputs: [],
  };
  runs[1] = {
    ...runs[1]!,
    task: { title: runs[1]!.steps[0]!.title, instruction: 'x'.repeat(2000), agents: worstAgents.map((agent) => agent.name), tier: null, maxTurns: 100 },
    messages: worstMessages(NOW - 2 * day),
    messageCount: 1234,
    agentsUsed: worstAgents.slice(0, 8).map((agent) => agent.name),
    turns: { used: 100, limit: 100 },
  };

  return {
    ...base,
    collections: [...worstCollections(), outcomesStore([])],
    schedules: worstSchedules(),
    rules: Array.from({ length: 50 }, (_, i) => (i === 0 ? `${'Always write in a calm, practical voice and never promise results you cannot show. '.repeat(6)}` : i % 7 === 3 ? 'コーヒーではなくカフェと書く。' : `Rule ${i + 1}: keep it short.`)),
    suite: {
      ...base.suite,
      agents: worstAgents,
      workflows: [
        ...base.suite.workflows!,
        { ...base.suite.workflows!.at(-1)!, id: 'a-workflow-with-a-long-id', title: 'Un flux de travail au nom extrêmement long qui ne tient pas sur une seule ligne', description: 'Hint '.repeat(60), agents: worstAgents.map((agent) => agent.name) },
      ],
      name: 'Suite de contenu SEO multilingue avec un nom extrêmement long qui ne tient sur aucune ligne 🚀 — édition 2026',
      description: `${'A description that keeps going and going, '.repeat(8)}end.`,
      inputs: [
        ...demoInputs,
        { id: 'brief', type: 'longText', title: 'A long label for a long-text input that explains in detail what the agent should consider', description: 'Hint '.repeat(30), required: true, default: null, options: [] },
      ],
      parameters: [
        ...demoParameters,
        { id: 'markets', type: 'choice', title: 'Market', description: null, required: true, default: null, options: ['日本', 'Deutschland', 'المملكة العربية السعودية', 'United Kingdom of Great Britain and Northern Ireland'] },
      ],
    },
    runs,
    files: new Map([...base.files, ['data/backlinks.json', backlinks(365, true)], ['data/backlink-sources.json', sources(120, true)], ...worstDocuments()]),
    parameterValues: { voice: 'x'.repeat(2000), perWeek: 9_999_999, audience: 'Developers', links: false },
    changes: Array.from({ length: 40 }, (_, i) => ({
      ...base.changes[i % 3]!,
      id: `chg${String(i).padStart(5, '0')}`,
      summary: i === 0 ? 'Rewrote '.repeat(40) : base.changes[i % 3]!.summary,
      undone: i % 4 === 3,
      canUndo: i === 0,
      at: NOW - i * day,
    })),
    chat: {
      busy: true,
      items: [
        { type: 'user', id: 'u1', text: `${'Please check every backlink and summarise. '.repeat(12)}`, at: NOW - minute },
        { type: 'agent', event: { type: 'text', delta: `${'Checking the sources one by one. '.repeat(60)}` }, at: NOW },
        { type: 'agent', event: { type: 'tool', id: 't9', name: 'WebFetch', kind: 'fetch', title: `Fetching https://example.com/${'very-long-path/'.repeat(10)}`, status: 'running' }, at: NOW },
      ],
    },
  };
}

// ---- Empty ------------------------------------------------------------------------------------

function empty(): Scenario {
  const base = demo();
  return {
    stages: base.stages,
    suite: { ...base.suite, name: 'New suite', description: null, state: 'idle', parameters: [], keys: [], workflows: base.suite.workflows!.slice(0, 1), agents: [] },
    collections: emptyCollections(),
    outcomes: demoOutcomeFields,
    schedules: [],
    rules: [],
    runs: [],
    files: new Map([['suite.yaml', 'name: New suite\n']]),
    parameterValues: {},
    changes: [],
    chat: { busy: false, items: [] },
  };
}

function one(): Scenario {
  const base = demo();
  const only = base.runs.find((r) => r.number === 11)!;
  return {
    ...base,
    suite: { ...base.suite, state: 'idle', parameters: base.suite.parameters.slice(0, 1) },
    runs: [{ ...only, outputs: only.outputs.slice(0, 1), feedback: only.feedback.slice(0, 1) }],
    schedules: base.schedules.slice(0, 1),
    rules: base.rules.slice(0, 1),
    changes: [{ ...base.changes[0]!, files: base.changes[0]!.files.slice(0, 1) }],
  };
}

// ---- Schedules (M6) ---------------------------------------------------------------------------

function schedule(partial: Partial<Schedule> & Pick<Schedule, 'id' | 'title' | 'cron' | 'target'>): Schedule {
  return {
    suiteId: 'pipe0001',
    timezone: 'Europe/Berlin',
    on: true,
    preApproved: false,
    preApprovalPaused: false,
    createdBy: 'you',
    proposal: null,
    createdAt: NOW - 10 * day,
    nextFireAt: null,
    lastFireAt: null,
    lastRunId: null,
    problem: null,
    events: [],
    ...partial,
  };
}

/** The next time the clock reads `h:m`, today or tomorrow. */
function nextAt(h: number, m = 0): number {
  const at = new Date(NOW);
  at.setHours(h, m, 0, 0);
  return at.getTime() > NOW ? at.getTime() : at.getTime() + day;
}

function demoSchedules(runs: RunInfo[]): Schedule[] {
  const ranked = runs.find((r) => r.number === 11)!;
  return [
    schedule({
      id: 'sch00001',
      title: 'Check rankings',
      cron: '0 7 * * *',
      target: { workflow: 'track-rankings', inputs: { day: 1 }, record: null },
      nextFireAt: nextAt(7),
      lastFireAt: NOW - 1 * day,
      lastRunId: ranked.id,
      events: [{ at: NOW - 1 * day, kind: 'fired', runId: ranked.id, count: null, reason: null }],
    }),
    schedule({
      id: 'sch00002',
      title: 'Check views every day',
      cron: '0 9 * * *',
      target: { workflow: 'check-views', inputs: {}, record: null },
      on: false,
      createdBy: 'dashboard',
      proposal: 'pending',
      createdAt: NOW - 5 * minute,
    }),
    schedule({
      id: 'sch00003',
      title: 'Pitch a backlink on Mondays',
      cron: '30 10 * * 1',
      target: { workflow: 'outreach', inputs: { url: 'https://blog.example.net/brewing-tips' }, record: null },
      on: false,
      createdBy: 'dashboard',
      events: [{ at: NOW - 3 * day, kind: 'failed', runId: null, count: null, reason: 'SEND_TOKEN isn’t set up yet.' }],
    }),
  ];
}

/** Long titles, custom crons, one that never fires, one that can't, declined and missed, and 40 of them. */
function worstSchedules(): Schedule[] {
  const kinds: Schedule['events'][number]['kind'][] = ['fired', 'missed', 'skipped', 'failed', 'held'];
  return Array.from({ length: 40 }, (_, i) =>
    schedule({
      id: `sch${String(i).padStart(5, '0')}`,
      title:
        i === 0
          ? 'Vérifier chaque matin les vues de tous les articles locaux et régionaux avant la réunion hebdomadaire de l’équipe'
          : i === 1
            ? '毎朝のランキング確認'
            : `Schedule ${i + 1}`,
      cron: i === 2 ? '0 0 31 2 *' : i % 6 === 5 ? '*/7 3-5 1,15 * 1-5' : i % 3 === 0 ? '0 9 * * 1-5' : '15 * * * *',
      target: { workflow: i % 5 === 4 ? 'track-rankings' : 'check-views', inputs: {}, record: null },
      // A proposal, waiting or declined, is always off.
      on: i % 5 !== 4 && i !== 6 && i !== 8,
      createdBy: i % 2 || i === 6 || i === 8 ? 'dashboard' : 'you',
      proposal: i === 6 ? 'pending' : i === 8 ? 'declined' : null,
      nextFireAt: i === 2 ? null : NOW + (i + 1) * 3 * hour,
      problem: i === 3 ? `${'The workflow “track-rankings” no longer loads: suite.yaml line 42. '.repeat(3)}` : null,
      events: [{ at: NOW - i * hour, kind: kinds[i % 5]!, runId: null, count: i % 5 === 1 ? 1234 : null, reason: i % 5 === 3 ? 'x'.repeat(400) : i % 5 === 2 ? 'Run 9999 is still waiting for you.' : null }],
    }),
  );
}

export function scenario(name: ScenarioName): Scenario {
  return name === 'worst' ? worst() : name === 'empty' ? empty() : name === 'one' ? one() : demo();
}

export function fileList(files: Map<string, string>): DashboardFile[] {
  return [...files].map(([path, text], index) => ({ path, size: new TextEncoder().encode(text).length, modifiedAt: NOW - index * hour }));
}
