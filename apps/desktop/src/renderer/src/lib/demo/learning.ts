import {
  CONSOLIDATE_WORDS,
  type ChatId,
  type ChatItem,
  type FileDiff,
  type LearningJob,
  type LearningSource,
  type PendingReview,
  type SuiteChange,
  type RuleChange,
  type RulesInfo,
  type RunInfo,
} from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: the learning loop and chat reviews (M6), in memory.
 * - Rules: SEO studio has six, the Weekly newsletter three. A feedback comment, or a gate rejected with a reason,
 *   starts a rule job on "the fast tier": it adds a rule, merges one that overlaps, or finds nothing lasting
 *   ("thanks"). Tidy rules runs a consolidation. Each change can be undone from the notice or History.
 * - Reviews: SEO studio's chat proposed a link-check step (waiting) and rewrote an agent two days ago (kept). The
 *   newsletter's chat changed a gated step, so its review carries a safety change.
 * - Worst case: 50 rules close to the 2,000-word mark, a consolidation working, a failed job, a long rule, and a
 *   review of 14 files with a whole rewrite, a binary file, a cut file and a refused Keep.
 */

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

interface Rules {
  rules: string[];
  notes: string[];
  jobs: LearningJob[];
}

interface Change {
  suiteId: string;
  record: SuiteChange;
  before: string[];
  after: string[];
}

interface Review {
  review: PendingReview;
  diff: FileDiff[];
  /** The words the user typed in the chat, and the agent's reply, for the transcript. */
  asked: string;
  reply: string;
}

const words = (lines: string[]) => lines.join(' ').split(/\s+/).filter(Boolean).length;
const rulesText = (rules: string[], notes: string[]) =>
  `# Rules\n\nLearned from your feedback. Every agent follows them.\n\n${rules.map((rule) => `- ${rule}`).join('\n')}${notes.length > 0 ? `\n\n${notes.join('\n')}` : ''}\n`;

export function learningDemo(context: DemoContext, previous: Record<string, Handler>): Record<string, Handler> {
  const { emit, sleep, fixture } = context;
  const now = Date.now();
  const worst = fixture === 'worst';
  const store = new Map<string, Rules>(fixture === 'demo' ? demoRules(now) : worst ? worstRules(now) : []);
  const changes: Change[] = [];
  const reviews = new Map<string, Review>(seedReviews(fixture, now).map((r) => [r.review.id, r]));
  let ids = 0;
  let refusedKeep = false;
  const nextId = (prefix: string) => `${prefix}${String(++ids).padStart(8 - prefix.length, '0')}`;

  const base = (method: string, params: unknown) => (previous[method] as (params: unknown) => Promise<unknown>)(params);
  const rulesOf = (suiteId: string): Rules => {
    let rules = store.get(suiteId);
    if (!rules) {
      rules = { rules: [], notes: [], jobs: [] };
      store.set(suiteId, rules);
    }
    return rules;
  };
  const info = (suiteId: string): RulesInfo => {
    const rules = rulesOf(suiteId);
    const active = rules.jobs.filter((job) => job.status === 'queued' || job.status === 'working');
    const ended = rules.jobs.filter((job) => job.status === 'done' || job.status === 'failed').slice(0, 5);
    return structuredClone({
      suiteId,
      rules: rules.rules,
      notes: rules.notes,
      words: words([...rules.rules, ...rules.notes]),
      consolidateAt: CONSOLIDATE_WORDS,
      jobs: [...active, ...ended],
    });
  };
  const send = (job: LearningJob) => emit({ name: 'learning.changed', payload: structuredClone(job) });

  /** A rule job or a consolidation, as the orchestrator queues it: one at a time per suite. */
  const start = (suiteId: string, kind: LearningJob['kind'], source: LearningSource, text: string | null, runId: string | null): LearningJob => {
    const rules = rulesOf(suiteId);
    const job: LearningJob = {
      id: nextId('lrn'),
      suiteId,
      kind,
      status: 'queued',
      source,
      runId,
      text,
      change: null,
      summary: null,
      changeId: null,
      error: null,
      queuedAt: Date.now(),
      endedAt: null,
    };
    rules.jobs.unshift(job);
    send(job);
    void (async () => {
      // Wait for the jobs queued before it.
      while (rules.jobs.some((other) => other !== job && other.queuedAt <= job.queuedAt && (other.status === 'queued' || other.status === 'working'))) {
        await sleep(300);
      }
      await sleep(500);
      job.status = 'working';
      send(job);
      await sleep(kind === 'consolidate' ? 3200 : 1800);
      const outcome = kind === 'consolidate' ? consolidate(rules.rules) : learn(rules.rules, text ?? '', worst);
      job.endedAt = Date.now();
      if ('error' in outcome) {
        job.status = 'failed';
        job.error = outcome.error;
      } else {
        job.status = 'done';
        job.change = outcome.change;
        job.summary = outcome.summary;
        if (outcome.change !== 'none') {
          const record: SuiteChange = {
            id: nextId('rch'),
            kind: kind === 'consolidate' ? 'consolidate' : 'rule',
            by: 'learned',
            summary: outcome.summary,
            request: text,
            files: [{ path: 'rules.md', change: 'modified' }],
            at: Date.now(),
            agentId: 'claude',
            tier: kind === 'consolidate' ? 'strong' : 'fast',
            usage: null,
            undone: false,
            canUndo: true,
          };
          changes.unshift({ suiteId, record, before: [...rules.rules], after: outcome.rules });
          rules.rules = outcome.rules;
          job.changeId = record.id;
          emit({ name: 'history.changed', payload: { suiteId } });
        }
      }
      send(job);
    })();
    return structuredClone(job);
  };

  const reviewOf = (reviewId: string): Review => {
    const found = reviews.get(reviewId);
    if (!found) throw new Error('That review was removed.');
    return found;
  };

  return {
    'rules.list': async ({ suiteId }: { suiteId: string }) => {
      await sleep(worst ? 400 : 150);
      return info(suiteId);
    },
    'rules.learn': async ({ suiteId, text }: { suiteId: string; text: string }) => {
      await sleep(150);
      return start(suiteId, 'rule', 'chat', text, null);
    },
    'rules.tidy': async ({ suiteId }: { suiteId: string }) => {
      await sleep(200);
      const rules = rulesOf(suiteId);
      if (rules.jobs.some((job) => job.kind === 'consolidate' && (job.status === 'queued' || job.status === 'working'))) {
        throw new Error('The rules are already being tidied.');
      }
      if (rules.rules.length === 0) throw new Error('There are no rules to tidy yet.');
      return start(suiteId, 'consolidate', 'tidy', null, null);
    },

    // Your words in feedback, and a gate rejected with a reason, start a rule job (decision 6).
    'runs.feedback': async (params: { runId: string; verdict: string; comment: string | null }) => {
      const run = (await base('runs.feedback', params)) as RunInfo;
      if (params.comment?.trim()) start(run.suiteId, 'rule', 'feedback', params.comment.trim(), run.id);
      return run;
    },
    'runs.decide': async (params: { runId: string; stepId: string; decision: 'approve' | 'reject'; comment?: string }) => {
      const run = (await base('runs.decide', params)) as RunInfo;
      if (params.decision === 'reject' && params.comment?.trim()) start(run.suiteId, 'rule', 'gate', params.comment.trim(), run.id);
      return run;
    },

    'suites.changes': async (params: { suiteId: string }) => {
      const earlier = ((await base('suites.changes', params).catch(() => [])) as SuiteChange[]) ?? [];
      const mine = changes.filter((c) => c.suiteId === params.suiteId).map((c) => structuredClone(c.record));
      return [...mine, ...earlier].sort((a, b) => b.at - a.at);
    },
    'suites.undoChange': async (params: { suiteId: string; changeId?: string }) => {
      const change = changes.find((c) => c.record.id === params.changeId);
      if (!change) return base('suites.undoChange', params);
      await sleep(400);
      if (change.record.undone) throw new Error('That change was already undone.');
      const rules = rulesOf(change.suiteId);
      if (JSON.stringify(rules.rules) !== JSON.stringify(change.after) && change.record.kind !== 'chat') {
        throw new Error('rules.md changed after this rule was learned, so undoing it would clash. Edit the rules list instead.');
      }
      if (change.record.kind !== 'chat') rules.rules = [...change.before];
      change.record = { ...change.record, undone: true, canUndo: false };
      emit({ name: 'history.changed', payload: { suiteId: change.suiteId } });
      return structuredClone(change.record);
    },

    // Added by the editor demo (8b): your own edit of the list (`suites.edit` with `rules.set`), and each change's
    // rules.md before and after. Null when the list is the same.
    'demo.rules.set': async ({ suiteId, rules: next, summary }: { suiteId: string; rules: string[]; summary?: string }) => {
      const rules = rulesOf(suiteId);
      if (JSON.stringify(rules.rules) === JSON.stringify(next)) return null;
      const record: SuiteChange = {
        id: nextId('rch'),
        kind: 'rules',
        by: 'you',
        summary: summary ?? `Edited the rules: ${next.length} ${next.length === 1 ? 'rule' : 'rules'}`,
        request: null,
        files: [{ path: 'rules.md', change: 'modified' }],
        at: Date.now(),
        agentId: null,
        tier: null,
        usage: null,
        undone: false,
        canUndo: true,
      };
      changes.unshift({ suiteId, record, before: [...rules.rules], after: [...next] });
      rules.rules = [...next];
      emit({ name: 'history.changed', payload: { suiteId } });
      return structuredClone(record);
    },
    'suites.changeDiff': async ({ changeId }: { suiteId: string; changeId: string }) => {
      await sleep(250);
      const change = changes.find((c) => c.record.id === changeId);
      if (!change) return [];
      if (change.record.kind === 'chat') {
        const kept = [...reviews.values()].find((r) => r.review.changeId === changeId);
        return structuredClone(kept?.diff ?? []);
      }
      const notes = rulesOf(change.suiteId).notes;
      const diff: FileDiff = { path: 'rules.md', change: 'modified', before: rulesText(change.before, notes), after: rulesText(change.after, notes), binary: false, truncated: false };
      return [diff];
    },

    'suites.reviews': async ({ suiteId }: { suiteId: string }) => {
      await sleep(worst ? 350 : 150);
      const list = [...reviews.values()].map((r) => r.review).filter((r) => r.suiteId === suiteId);
      const pending = list.filter((r) => r.state === 'pending').sort((a, b) => b.at - a.at);
      const decided = list.filter((r) => r.state !== 'pending').sort((a, b) => b.at - a.at);
      return structuredClone([...pending, ...decided]);
    },
    'suites.reviewDiff': async ({ reviewId }: { reviewId: string }) => {
      await sleep(worst ? 900 : 350);
      return structuredClone(reviewOf(reviewId).diff);
    },
    'suites.review': async ({ reviewId, keep }: { reviewId: string; keep: boolean }) => {
      await sleep(keep ? 600 : 300);
      const found = reviewOf(reviewId);
      if (found.review.state !== 'pending') throw new Error(`That edit was already ${found.review.state === 'kept' ? 'kept' : 'discarded'}.`);
      if (keep && worst && !refusedKeep) {
        refusedKeep = true;
        throw new Error(
          'suite.yaml changed since the chat made this edit (an editor save at 14:02), so Keep would overwrite the newer change. Discard this review and ask the chat again, or keep it once more to apply it on top.',
        );
      }
      const { review } = found;
      if (keep) {
        const record: SuiteChange = {
          id: nextId('rch'),
          kind: 'chat',
          by: 'chat',
          summary: review.summary,
          request: found.asked,
          files: review.files,
          at: Date.now(),
          agentId: 'claude',
          tier: null,
          usage: null,
          undone: false,
          canUndo: true,
        };
        changes.unshift({ suiteId: review.suiteId, record, before: [], after: [] });
        found.review = { ...review, state: 'kept', changeId: record.id };
      } else {
        found.review = { ...review, state: 'discarded' };
      }
      emit({ name: 'history.changed', payload: { suiteId: review.suiteId } });
      return structuredClone(found.review);
    },
  };
}

// ---- What a rule job decides, here by rule of thumb ----

type Learned = { rules: string[]; change: RuleChange; summary: string } | { error: string };

/** The user's words as one short rule: "from now on…" dropped, the first sentence, at most 300 characters. */
function ruleFrom(text: string): string {
  let rule = text.trim().replace(/^(from now on|remember( that)?|always remember|please)[,:]?\s*/i, '');
  rule = rule.split(/(?<=[.!?])\s/)[0] ?? rule;
  rule = rule.charAt(0).toUpperCase() + rule.slice(1);
  if (!/[.!?]$/.test(rule)) rule += '.';
  return rule.length > 300 ? `${rule.slice(0, 297).replace(/\s+\S*$/, '')}…` : rule;
}

const significant = (rule: string) => new Set(rule.toLowerCase().match(/[a-z]{4,}/g) ?? []);

function learn(current: string[], text: string, worst: boolean): Learned {
  if (worst && /fail/i.test(text)) {
    return { error: 'Claude subscription’s fast tier didn’t answer within 60 seconds. Your words are kept with the run; leave the feedback again to retry.' };
  }
  if (text.trim().length < 12 || /^(thanks|thank you|great|looks good|nice|ok|okay|perfect|good job)\b/i.test(text.trim())) {
    return { rules: current, change: 'none', summary: 'That reads as a reaction to this run, not a lasting preference.' };
  }
  const rule = worst
    ? `${ruleFrom(text).replace(/\.$/, '')}, and keep doing it in every market, for every post, newsletter issue and pitch, unless the brief for that run says otherwise in so many words.`.slice(0, 300)
    : ruleFrom(text);
  const words = significant(rule);
  const overlap = current.findIndex((existing) => {
    const other = significant(existing);
    const shared = [...words].filter((w) => other.has(w)).length;
    return shared >= 3 && shared / Math.max(1, Math.min(words.size, other.size)) >= 0.5;
  });
  if (overlap >= 0) {
    return { rules: current.map((r, i) => (i === overlap ? rule : r)), change: 'merged', summary: rule };
  }
  return { rules: [...current, rule], change: 'added', summary: rule };
}

function consolidate(current: string[]): Learned {
  const seen = new Set<string>();
  const kept = current.filter((rule) => {
    const key = [...significant(rule)].sort().slice(0, 4).join(' ');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const shorter = kept.map((rule) => rule.replace(/, and keep doing it in every market.*$/, '.'));
  if (words(shorter) >= words(current)) return { rules: current, change: 'none', summary: 'The rules are already as short as they can be: nothing changed.' };
  return { rules: shorter, change: 'replaced', summary: `Tidied ${current.length} rules into ${shorter.length}, ${words(current) - words(shorter)} words shorter.` };
}

// ---- Seeds ----

const job = (id: string, suiteId: string, at: number, extra: Partial<LearningJob>): LearningJob => ({
  id,
  suiteId,
  kind: 'rule',
  status: 'done',
  source: 'feedback',
  runId: null,
  text: null,
  change: null,
  summary: null,
  changeId: null,
  error: null,
  queuedAt: at,
  endedAt: at + 20_000,
  ...extra,
});

function demoRules(now: number): Array<[string, Rules]> {
  return [
    [
      'seostdo1',
      {
        rules: [
          'Keep posts under 900 words unless the topic needs a table.',
          'End every post with a one-line summary.',
          'Pitch emails stay under 120 words and name the post in the first line.',
          'Never pitch the same site twice in a month.',
          'Give metric units first, with imperial in brackets.',
          'Link to at most three of our own posts per article.',
        ],
        notes: ['The house style guide lives in AGENTS.md.'],
        jobs: [
          job('lrnseed1', 'seostdo1', now - 2 * day, {
            text: 'The pitch was too long. Keep pitches under 120 words and say which post it is right away.',
            change: 'added',
            summary: 'Pitch emails stay under 120 words and name the post in the first line.',
            runId: 'seos0008',
          }),
        ],
      },
    ],
    [
      'nwslttr1',
      {
        rules: ['Subject lines stay under 50 characters.', 'Open with the story, not with news about us.', 'One call to action per issue.'],
        notes: [],
        jobs: [],
      },
    ],
  ];
}

function worstRules(now: number): Array<[string, Rules]> {
  const long =
    'When a post mentions a competitor by name, link to their page with rel="nofollow", never quote their prices, and add the date the comparison was checked, written out in full in the market’s own language and date format, for example 26. November 2026 in Germany.';
  const rules = Array.from({ length: 50 }, (_, i) =>
    i === 7 ? long : i === 12 ? 'J.' : i === 20 ? '見出しは二十文字以内にする。' : `Rule ${i + 1}: in the ${['DACH', 'Nordic', 'Benelux'][i % 3]} market, keep the anchor text under six words and match the post’s main keyword, with the local spelling.`,
  );
  return [
    [
      'wrst0006',
      {
        rules,
        notes: ['Hand-written: do not edit the glossary section below.', '## Glossary (kept as it is)'],
        jobs: [
          job('lrnwrst1', 'wrst0006', now - 30_000, { kind: 'consolidate', status: 'working', source: 'size', endedAt: null }),
          job('lrnwrst2', 'wrst0006', now - 3 * hour, {
            status: 'failed',
            text: 'Stop it.',
            error: 'OpenAI subscription’s fast tier returned a list that wasn’t one rule per line (line 14 had 1,284 characters), so nothing changed. Your words are kept with the run.',
          }),
        ],
      },
    ],
  ];
}

const yamlBefore = `name: SEO studio
description: Finds topics, writes and publishes posts, pitches them to backlinks and tracks rankings.

inputs:
  topic: { type: text, title: Topic, required: true, default: Cold brew for beginners }

steps:
  - agent: writer
    outputs: [posts/draft.md]
  - agent: editor
    tier: fast
  - agent: publisher
    tier: fast
    gate: { kind: publish, label: Publish a post to the blog }
    outputs: [posts/published.md]

workflows:
  outreach:
    title: Pitch a backlink
    steps:
      - agent: outreach
        tier: fast
      - script: send
        gate: { kind: send, label: Send the pitch }
`;

const yamlAfter = yamlBefore.replace(
  `  - agent: editor
    tier: fast
`,
  `  - agent: editor
    tier: fast
  - agent: link-checker
    tier: fast
    outputs: [posts/links.md]
`,
);

const linkChecker = `---
description: Checks every link in a draft before it's published.
tier: fast
---

Open posts/draft.md and check each link:
- it answers with 200, after redirects;
- it isn't a link to a competitor's shop;
- its anchor text says where it goes.

Write what you found to posts/links.md, one line per link. Don't change the draft.
`;

const editorBefore = `---
description: Checks drafts for accuracy and tone.
tier: fast
---

Read posts/draft.md. Fix facts you can check, keep the tone friendly, and cut anything that repeats.
`;
const editorAfter = `---
description: Checks drafts for accuracy, tone and British spelling.
tier: fast
---

Read posts/draft.md. Fix facts you can check, keep the tone friendly, and cut anything that repeats.
Use British spelling throughout (colour, organise, flavour), and flag any US form you leave in a quote.
`;

const publishBefore = `---
description: Publishes the issue to the mailing list.
tier: fast
---

Send out/draft.md to the mailing list with the subject line from out/ideas.md.
`;
const publishAfter = `---
description: Publishes the issue to the mailing list and the web archive.
tier: fast
---

Send out/draft.md to the mailing list. Keep the subject line under 40 characters.
Then add the issue to the web archive at /archive, with the same title.
`;

function seedReviews(fixture: DemoContext['fixture'], now: number): Review[] {
  if (fixture === 'demo') {
    return [
      {
        review: {
          id: 'rvw00001',
          suiteId: 'seostdo1',
          source: 'edit',
          summary: 'Add a link check before the post is published',
          files: [
            { path: 'suite.yaml', change: 'modified' },
            { path: 'agents/link-checker.md', change: 'added' },
          ],
          at: now - 20 * minute,
          state: 'pending',
          changeId: null,
          safety: [],
        },
        diff: [
          { path: 'suite.yaml', change: 'modified', before: yamlBefore, after: yamlAfter, binary: false, truncated: false },
          { path: 'agents/link-checker.md', change: 'added', before: null, after: linkChecker, binary: false, truncated: false },
        ],
        asked: 'Add a step that checks every link in the post before it’s published.',
        reply: 'I added a link-check step after the editor, with its own agent. Nothing changes until you keep it.',
      },
      {
        review: {
          id: 'rvw00002',
          suiteId: 'seostdo1',
          source: 'sweep',
          summary: 'The chat rewrote the editor’s instructions',
          files: [{ path: 'agents/editor.md', change: 'modified' }],
          at: now - 2 * day,
          state: 'kept',
          changeId: 'rch00090',
          safety: [],
        },
        diff: [{ path: 'agents/editor.md', change: 'modified', before: editorBefore, after: editorAfter, binary: false, truncated: false }],
        asked: 'Make the editor stricter about British spelling.',
        reply: 'I changed agents/editor.md so the editor checks British spelling and flags US forms.',
      },
      {
        review: {
          id: 'rvw00011',
          suiteId: 'nwslttr1',
          source: 'job',
          summary: 'Shorter subject lines, and each issue goes to the web archive too',
          files: [
            { path: 'agents/publish.md', change: 'modified' },
            { path: 'suite.yaml', change: 'modified' },
          ],
          at: now - 35 * minute,
          state: 'pending',
          changeId: null,
          safety: [
            {
              what: 'Gate on the step publish',
              before: 'Publishes: “Publish the issue to 1,240 subscribers”, $0.10',
              after: 'Publishes: “Publish the issue to 1,240 subscribers and the web archive”, $0.10',
            },
          ],
        },
        diff: [
          { path: 'agents/publish.md', change: 'modified', before: publishBefore, after: publishAfter, binary: false, truncated: false },
          {
            path: 'suite.yaml',
            change: 'modified',
            before: 'steps:\n  - agent: publish\n    gate: { kind: publish, label: Publish the issue to 1,240 subscribers, cost: { amount: 0.1, currency: USD } }\n',
            after: 'steps:\n  - agent: publish\n    gate: { kind: publish, label: Publish the issue to 1,240 subscribers and the web archive, cost: { amount: 0.1, currency: USD } }\n',
            binary: false,
            truncated: false,
          },
        ],
        asked: 'Make the subject lines shorter, and publish each issue to the web archive too.',
        reply: 'Done in two files. Publishing to the archive widens the publish gate, so that part still waits for your confirm in the app.',
      },
    ];
  }
  if (fixture !== 'worst') return [];
  const rewriteBefore = Array.from({ length: 400 }, (_, i) => `const line${i} = computeTheOldWay(${i}, 'market-${i % 41}');`).join('\n');
  const rewriteAfter = Array.from({ length: 420 }, (_, i) => `export const row${i} = await fetchRankings({ market: ${i % 41}, device: '${['desktop', 'mobile', 'tablet'][i % 3]}' });`).join('\n');
  const files: FileDiff[] = [
    { path: 'scripts/rank-tracker-for-all-markets-and-devices.mjs', change: 'modified', before: rewriteBefore, after: rewriteAfter, binary: false, truncated: false },
    { path: 'dashboard/assets/logo-fitzgerald-montgomery.png', change: 'added', before: null, after: null, binary: true, truncated: false },
    { path: 'data/exports/very-large-export.json', change: 'modified', before: '{\n  "rows": [\n    1,\n    2\n  ]\n}', after: '{\n  "rows": [\n    1,\n    2,\n    3\n  ]\n}', binary: false, truncated: true },
    { path: 'agents/übersetzer-für-fachbegriffe.md', change: 'deleted', before: '---\ndescription: Übersetzt Fachbegriffe.\n---\n\nÜbersetze jeden Fachbegriff mit dem Glossar.\n', after: null, binary: false, truncated: false },
    ...Array.from({ length: 10 }, (_, i): FileDiff => ({
      path: `research/competitor-backlink-gap-analyst-for-dach-and-nordic-markets/notes-${i}.md`,
      change: 'added',
      before: null,
      after: `# Notes ${i}\n\n${'A very long line without any spaces that keeps going and going '.repeat(4).replace(/ /g, '-')}\n`,
      binary: false,
      truncated: false,
    })),
  ];
  return [
    {
      review: {
        id: 'rvwwrst1',
        suiteId: 'wrst0006',
        source: 'sweep',
        summary:
          'The chat agent rewrote the rank tracker for every market and device, replaced the logo, deleted the German glossary agent and wrote ten research notes, all in one turn, while you were asking it about something else',
        files: files.map((f) => ({ path: f.path, change: f.change })),
        at: now - 4 * minute,
        state: 'pending',
        changeId: null,
        safety: [
          { what: 'Gate on the script scripts/rank-tracker-for-all-markets-and-devices.mjs', before: null, after: 'Spends money: “Buy rank data for 41 markets”, $12,345.68 per market per month' },
          { what: 'Key headers to api.rank-data-provider-for-enterprise-customers.example', before: null, after: 'RANK_DATA_TOKEN' },
          { what: 'Reserved key SINK_TOKEN', before: 'Only the publisher', after: 'The publisher and the rank tracker' },
        ],
      },
      diff: files,
      asked: 'Why did the rankings drop in the Nordics?',
      reply: 'I looked into it and rewrote the tracker while I was there. Everything I changed waits for your review.',
    },
  ];
}

/** The chat transcript around the seeded reviews, so each suite chat opens on its review cards. */
export function reviewChat(chatId: ChatId, fixture: DemoContext['fixture']): ChatItem[] {
  return seedReviews(fixture, Date.now())
    .filter((r) => r.review.suiteId === chatId)
    .sort((a, b) => a.review.at - b.review.at)
    .flatMap(({ review, asked, reply }): ChatItem[] => [
      { type: 'user', id: `u-${review.id}`, text: asked, at: review.at - 40_000 },
      { type: 'agent', event: { type: 'text', delta: reply }, at: review.at - 2_000 },
      { type: 'review', reviewId: review.id, at: review.at },
      { type: 'agent', event: { type: 'turnEnd', status: 'completed', error: null }, at: review.at + 500 },
    ]);
}
