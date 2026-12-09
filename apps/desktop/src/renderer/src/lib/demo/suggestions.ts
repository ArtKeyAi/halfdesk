import type { AgentEvent, ChangedPath, ChatItem, DashboardInfo, FileDiff, SuiteChange, RouteInfo, Suggestion } from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: suggested dashboard updates (M6b), in memory.
 * - Demo: Weekly newsletter (the Created one) has three waiting (a Subscribers page, a Replies column, a goal line), one accepted and
 *   one discarded. Accept takes a moment (the rebuild and type check), records a `suggestion` change with Undo and
 *   bumps the build; Discard is quick; Adjust in chat ("About the suggestion …" in the chat) revises it: `revising` for
 *   a few seconds, then the next revision with a new draft build.
 * - Worst case, on “J” (which already stacks three notices): five waiting, with a title and a why near the contract's limits, a draft
 *   that throws in the frame, one whose Accept is refused as outdated, one being adjusted, and a one-letter one; plus
 *   one of each decided state.
 * Wraps everything registered before it: `dashboards.mount` gains `suggestionId`, and `suites.changes`,
 * `suites.undoChange` and `dashboards.get` overlay what accepting changed.
 */

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

interface Entry {
  suggestion: Suggestion;
  /** The draft reports an error in the frame (worst case). */
  throws?: boolean;
  /** Accept finds the dashboard changed under it (worst case). */
  outdatedOnAccept?: boolean;
}

export function suggestionsDemo(context: DemoContext, previous: Record<string, Handler>): Record<string, Handler> {
  const { emit, sleep, fixture } = context;
  const worst = fixture === 'worst';
  const now = Date.now();
  const entries = seeds(fixture, now);
  const changes: Array<{ suiteId: string; record: SuiteChange }> = seededChanges(entries);
  // The build an accept or an undo made, per suite, laid over the dashboards demo's own.
  const builds = new Map<string, { buildId: string; builtAt: number }>();
  let counter = 0;

  const base = <T>(method: string, params: unknown) => (previous[method] as (params: unknown) => Promise<T>)(params);
  const find = (suggestionId: string): Entry => {
    const entry = entries.find((e) => e.suggestion.id === suggestionId);
    if (!entry) throw new Error('That suggestion is no longer listed.');
    return entry;
  };
  const update = (entry: Entry, patch: Partial<Suggestion>): Suggestion => {
    entry.suggestion = { ...entry.suggestion, ...patch, updatedAt: Date.now() };
    emit({ name: 'suggestions.changed', payload: { suiteId: entry.suggestion.suiteId } });
    return structuredClone(entry.suggestion);
  };
  const waiting = (entry: Entry) => {
    if (entry.suggestion.state !== 'pending') throw new Error(`This suggestion was already ${decidedWord[entry.suggestion.state]}.`);
  };

  const dashboardInfo = async (suiteId: string): Promise<DashboardInfo> => {
    const info = await base<DashboardInfo>('dashboards.get', { suiteId });
    const bumped = builds.get(suiteId);
    return bumped && (info.builtAt ?? 0) <= bumped.builtAt ? { ...info, buildId: bumped.buildId, builtAt: bumped.builtAt } : info;
  };
  const rebuild = async (suiteId: string) => {
    builds.set(suiteId, { buildId: `sg${++counter}`, builtAt: Date.now() });
    emit({ name: 'dashboards.changed', payload: await dashboardInfo(suiteId) });
    emit({ name: 'dashboards.frame', payload: { suiteId, event: { type: 'changed', what: 'changes' } } });
  };

  const revise = (entry: Entry, ms: number) => {
    const suiteId = entry.suggestion.suiteId;
    setTimeout(() => {
      if (entry.suggestion.state !== 'pending' || !entry.suggestion.revising) return;
      const revision = entry.suggestion.revision + 1;
      update(entry, { revising: false, revision, buildId: `${entry.suggestion.id}r${revision}` });
      emit({ name: 'history.changed', payload: { suiteId } });
    }, ms);
  };
  // Worst case: one is already being adjusted when the app opens.
  for (const entry of entries) if (entry.suggestion.revising) revise(entry, 15_000);

  return {
    'suggestions.list': async ({ suiteId }: { suiteId: string }) => {
      await sleep(worst ? 500 : 150);
      const mine = entries.filter((e) => e.suggestion.suiteId === suiteId).map((e) => e.suggestion);
      const pending = mine.filter((s) => s.state === 'pending').sort((a, b) => a.createdAt - b.createdAt);
      const decided = mine.filter((s) => s.state !== 'pending').sort((a, b) => b.updatedAt - a.updatedAt);
      return structuredClone([...pending, ...decided]);
    },
    'suggestions.diff': async ({ suggestionId }: { suggestionId: string }) => {
      await sleep(worst ? 900 : 250);
      return find(suggestionId).suggestion.files.map(diffOf);
    },
    'suggestions.accept': async ({ suggestionId }: { suggestionId: string }) => {
      const entry = find(suggestionId);
      waiting(entry);
      if (entry.suggestion.revising) throw new Error('It’s being adjusted. Accept it once the new draft is ready.');
      // The rebuild and type check.
      await sleep(worst ? 2400 : 1200);
      const { suiteId } = entry.suggestion;
      if (entry.outdatedOnAccept) {
        const why =
          'The dashboard changed since this was drafted, so it wasn’t applied: dashboard/App.tsx and dashboard/pages/outreach.tsx were edited after it. A fresh draft follows if it’s still worth it.';
        update(entry, { state: 'outdated', error: why });
        throw new Error(why);
      }
      const record = acceptedChange(entry.suggestion, `chsg${String(++counter).padStart(4, '0')}`, Date.now());
      changes.unshift({ suiteId, record });
      const result = update(entry, { state: 'accepted', changeId: record.id });
      await rebuild(suiteId);
      emit({ name: 'history.changed', payload: { suiteId } });
      return result;
    },
    'suggestions.discard': async ({ suggestionId }: { suggestionId: string }) => {
      const entry = find(suggestionId);
      waiting(entry);
      await sleep(300);
      return update(entry, { state: 'discarded', revising: false });
    },
    // The host says the draft broke in the frame: it's dropped, and its signals may queue again (orchestrator side).
    'suggestions.fail': async ({ suggestionId, error }: { suggestionId: string; error: string }) => {
      const entry = find(suggestionId);
      waiting(entry);
      await sleep(150);
      return update(entry, { state: 'failed', revising: false, error });
    },
    'suggestions.revise': async ({ suggestionId }: { suggestionId: string; request: string }) => {
      const entry = find(suggestionId);
      waiting(entry);
      if (entry.suggestion.revising) throw new Error('It’s already being adjusted. Wait for that draft, then ask again.');
      await sleep(400);
      const result = update(entry, { revising: true });
      revise(entry, worst ? 6000 : 3500);
      return result;
    },

    'dashboards.mount': async (params: { suiteId: string; suggestionId?: string }) => {
      if (!params.suggestionId) return base('dashboards.mount', params);
      const entry = find(params.suggestionId);
      await sleep(120);
      const url = new URL('/src/dashboards/demo-frame.htm', window.location.origin);
      url.searchParams.set('suite', params.suiteId);
      url.searchParams.set('suggestion', params.suggestionId);
      // The stand-in frame reports an error 1.5 s after it loads with `#worst`: only the draft that throws gets it.
      return { url: `${url.toString()}${entry.throws ? '#worst' : ''}` };
    },
    'dashboards.get': async ({ suiteId }: { suiteId: string }) => dashboardInfo(suiteId),

    'suites.changes': async (params: { suiteId: string }) => {
      const earlier = ((await base<SuiteChange[]>('suites.changes', params).catch(() => [])) ?? []) as SuiteChange[];
      const mine = changes.filter((c) => c.suiteId === params.suiteId).map((c) => structuredClone(c.record));
      return [...mine, ...earlier].sort((a, b) => b.at - a.at);
    },
    'suites.undoChange': async (params: { suiteId: string; changeId?: string }) => {
      const change = changes.find((c) => c.record.id === params.changeId);
      if (!change) return base('suites.undoChange', params);
      await sleep(500);
      if (change.record.undone) throw new Error('That change was already undone.');
      change.record = { ...change.record, undone: true, canUndo: false };
      await rebuild(change.suiteId);
      emit({ name: 'history.changed', payload: { suiteId: change.suiteId } });
      return structuredClone(change.record);
    },
  };
}

const decidedWord: Record<Suggestion['state'], string> = {
  pending: 'waiting',
  accepted: 'accepted',
  discarded: 'discarded',
  outdated: 'set aside as out of date',
  failed: 'dropped',
};

/** The chat's record cards: one `suggestion` item per seeded suggestion of this suite (`chat.ts` adds them on open). */
export function suggestionChat(chatId: string, fixture: DemoContext['fixture']): ChatItem[] {
  return seeds(fixture, Date.now())
    .filter((e) => e.suggestion.suiteId === chatId)
    .sort((a, b) => a.suggestion.createdAt - b.suggestion.createdAt)
    .map(({ suggestion }): ChatItem => ({ type: 'suggestion', suggestionId: suggestion.id, suiteId: suggestion.suiteId, at: suggestion.createdAt }));
}

/**
 * The chat agent's side of Adjust in chat: a message that starts “About the suggestion “…”:” revises that suggestion
 * through `suggestions.revise`, as the real chat agent does with its `suggestions_revise` tool. `chat.ts` picks it.
 */
export async function adjustReply(
  s: { chat: { id: string }; agent: (event: AgentEvent) => void; stream: (text: string) => Promise<void>; pause: (ms: number) => Promise<void>; context: DemoContext },
  text: string,
): Promise<void> {
  const { chat, agent, stream, pause, context } = s;
  const tool = (status: 'running' | 'done' | 'failed'): AgentEvent => ({
    type: 'tool',
    id: 'sg-revise',
    name: 'mcp__halfdesk__suggestions_revise',
    kind: 'other',
    title: 'suggestions_revise',
    status,
  });
  await pause(350);
  agent({ type: 'started', sessionId: 'c0ffee12', model: 'claude-haiku-4-5' });
  await stream('I’ll redraft the suggested update the way you asked.');
  agent(tool('running'));
  await pause(300);
  const title = /About the suggestion “([^”]+)”/.exec(text)?.[1];
  const request = text.replace(/^About the suggestion “[^”]+”:\s*/, '').trim() || text;
  let revision: number | null = null;
  try {
    const list = (await context.request('suggestions.list', { suiteId: chat.id })) as Suggestion[];
    const target = list.find((item) => item.state === 'pending' && item.title === title) ?? list.find((item) => item.state === 'pending');
    if (target) revision = ((await context.request('suggestions.revise', { suggestionId: target.id, request })) as Suggestion).revision + 1;
  } catch (error) {
    agent(tool('failed'));
    await stream(`\n\nI couldn’t revise it: ${error instanceof Error ? error.message : String(error)}`);
    agent({ type: 'turnEnd', status: 'completed', error: null });
    return;
  }
  agent(tool(revision ? 'done' : 'failed'));
  await stream(
    revision
      ? `\n\nIt’s being redrafted now. The dashboard switches to revision ${revision} when it’s ready, and the bar keeps Accept and Discard.`
      : '\n\nThere’s no suggested update waiting on this dashboard right now.',
  );
  agent({ type: 'usage', inputTokens: 14_210, outputTokens: 388, costUsd: 0.0041 });
  agent({ type: 'turnEnd', status: 'completed', error: null });
}

// ---- Seeds ----

const route = (extra: Partial<RouteInfo> = {}): RouteInfo => ({
  agentId: 'claude',
  model: 'sonnet',
  modelLabel: 'Sonnet',
  role: 'code',
  reason: 'your default agent',
  movedFrom: null,
  pinned: false,
  ...extra,
});

const file = (path: string, change: ChangedPath['change'] = 'modified'): ChangedPath => ({ path, change });

function suggestion(id: string, suiteId: string, createdAt: number, fields: Partial<Suggestion> & Pick<Suggestion, 'title' | 'why'>): Suggestion {
  return {
    id,
    suiteId,
    saves: 'data',
    signals: [],
    state: 'pending',
    revision: 1,
    revising: false,
    files: [],
    buildId: `${id}r1`,
    route: route(),
    createdAt,
    updatedAt: createdAt,
    changeId: null,
    error: null,
    ...fields,
  };
}

function seeds(fixture: DemoContext['fixture'], now: number): Entry[] {
  if (fixture === 'demo') return demoSeeds(now);
  if (fixture === 'worst') return worstSeeds(now);
  return [];
}

function demoSeeds(now: number): Entry[] {
  const p = 'nwslttr1';
  return [
    {
      suggestion: suggestion('sgnws004', p, now - 2 * day, {
        title: 'Send test button on each draft',
        why: 'You sent a test email from the chat before 3 of the last 4 issues. A Send test button on the draft saves the round trip.',
        saves: 'time',
        state: 'discarded',
        updatedAt: now - 2 * day + 20 * minute,
        signals: [{ key: 'manual:chat:2c91e0', kind: 'manual', summary: 'The same request in the chat 3 times in 14 days', evidence: ['“Send me a test of the draft” · 9 days ago', '“Send a test to my inbox” · 4 days ago', '“Test email please” · 2 days ago'] }],
        files: [file('dashboard/pages/draft.tsx')],
      }),
    },
    {
      suggestion: suggestion('sgnws003', p, now - 22 * hour, {
        title: 'Best send day on Open rates',
        why: 'Nine issues now carry their send day and open rate. A small comparison by weekday shows which day your readers open most.',
        state: 'accepted',
        changeId: 'chsug003',
        updatedAt: now - 20 * hour,
        signals: [{ key: 'outcome:openRate', kind: 'outcome', summary: 'The outcome “Open rate” has 9 values and no page shows it by day', evidence: ['9 runs recorded an open rate', 'dashboard/pages/open-rates.tsx charts it by issue only'] }],
        files: [file('dashboard/pages/open-rates.tsx'), file('dashboard/components/weekday-bars.tsx', 'added')],
      }),
    },
    {
      suggestion: suggestion('sgnws001', p, now - 40 * minute, {
        title: 'Subscribers page',
        why: 'Your suite now keeps a subscribers list, but no page shows it. A table with each reader’s status and source saves opening the data folder.',
        signals: [{ key: 'shape:collection:subscribers', kind: 'shape', summary: 'New collection Subscribers isn’t on any page', evidence: ['suite.yaml declares collections.subscribers (email, status, source)', 'No file under dashboard/ names “subscribers”'] }],
        files: [file('dashboard/pages/subscribers.tsx', 'added'), file('dashboard/App.tsx')],
      }),
    },
    {
      suggestion: suggestion('sgnws002', p, now - 12 * minute, {
        title: 'Replies column on Issues',
        why: 'You counted replies by hand on 4 issues in the last two weeks. A Replies column, filled from each issue’s inbox, shows them without opening each run.',
        saves: 'clicks',
        route: route({ agentId: 'codex', model: 'gpt-6-sol@medium', modelLabel: 'GPT-6 Sol', reason: 'moved from Claude subscription (weekly 96%)', movedFrom: 'claude' }),
        signals: [{ key: 'manual:task:8f2a1c', kind: 'manual', summary: 'The same task by hand 4 times in 14 days', evidence: ['“Count the replies to issue 41” · 12 days ago', '“How many replies did issue 42 get?” · 8 days ago', '“Count replies for 43” · 5 days ago', '“Replies to issue 44?” · yesterday'] }],
        files: [file('dashboard/pages/issues.tsx'), file('dashboard/components/replies-cell.tsx', 'added')],
      }),
    },
    {
      suggestion: suggestion('sgnws005', p, now - 3 * minute, {
        title: 'Open rate goal on the Overview',
        why: 'You asked the chat whether the last issue beat 40% three times this month. A goal line on the Overview answers it at a glance.',
        signals: [{ key: 'feedback:open-rate-goal', kind: 'feedback', summary: 'The same point in your feedback three times', evidence: ['Rule “Aim for a 40% open rate” merged twice'] }],
        files: [file('dashboard/pages/overview.tsx')],
      }),
    },
  ];
}

/** Near the contract's limits (a title of at most 120 characters, a why of at most 600). */
const longTitle =
  'Reconciliation workspace for the 14 finance exports, with each backlink prospect’s outreach thread, reply and follow-up';
const longWhy =
  'You opened the outreach folder and the reconciliation table one after the other 23 times in 14 days, and asked the chat for the reply state of a prospect 11 times. One page with both would save those trips and show where outreach stalls: each prospect with its market, its owner, the last message in its thread, whether it replied, when the follow-up is due and which of the 14 finance exports it ties to, sortable by any of them, with the prospects whose follow-up is overdue first and a filter for the markets you work in this week.';

function worstSeeds(now: number): Entry[] {
  const p = 'wrst0003';
  const longPath = 'dashboard/components/wisniewska-kowalczyk/quarterly-investor-update/board-approved-figures/reconciliation-table.tsx';
  const many = Array.from({ length: 23 }, (_, i) => file(i % 4 === 0 ? longPath.replace('.tsx', `-${i}.tsx`) : `dashboard/pages/market-${i}.tsx`, i % 5 === 0 ? 'deleted' : i % 2 ? 'added' : 'modified'));
  return [
    // Decided, newest change first in the list.
    { suggestion: suggestion('sgwst006', p, now - 9 * day, { title: longTitle, why: longWhy, state: 'accepted', changeId: 'chsgw006', updatedAt: now - 8 * day, files: many }) },
    { suggestion: suggestion('sgwst007', p, now - 7 * day, { title: 'Prospect owner column', why: 'J.', state: 'discarded', updatedAt: now - 6 * day, files: [file('dashboard/pages/prospects.tsx')] }) },
    {
      suggestion: suggestion('sgwst008', p, now - 5 * day, {
        title: 'Reply rate by market',
        why: 'Replies now carry a market. A chart by market shows where outreach works.',
        state: 'outdated',
        updatedAt: now - 4 * day,
        error: 'The dashboard changed since this was drafted: dashboard/App.tsx clashed in a three-way merge.',
        files: [file('dashboard/pages/markets.tsx', 'added'), file('dashboard/App.tsx')],
      }),
    },
    {
      suggestion: suggestion('sgwst009', p, now - 3 * day, {
        title: 'Follow-up calendar',
        why: 'Follow-ups are due on 41 prospects. A calendar shows the week ahead.',
        state: 'failed',
        updatedAt: now - 3 * day + hour,
        error: "TypeError: Cannot read properties of undefined (reading 'map') at FollowUps (dashboard/pages/follow-ups.tsx:18:22)",
        files: [file('dashboard/pages/follow-ups.tsx', 'added')],
      }),
    },
    // Waiting, oldest first.
    {
      suggestion: suggestion('sgwst001', p, now - 6 * hour, {
        title: longTitle,
        why: longWhy,
        saves: 'clicks',
        revision: 2,
        route: route({ agentId: 'opencode', model: 'openrouter/nousresearch/nousresearch-hermes-4-405b-instruct:free', modelLabel: 'Hermes 4 405B Instruct, free', reason: 'moved from Claude subscription (weekly 100%), then the cheapest free model with tool calls', movedFrom: 'claude' }),
        signals: Array.from({ length: 6 }, (_, i) => ({ key: `manual:task:${i}a`, kind: 'manual' as const, summary: `Repeated by hand ${i + 3} times in 14 days`, evidence: ['Opened outreach/ then the reconciliation table'] })),
        files: many,
      }),
    },
    {
      suggestion: suggestion('sgwst002', p, now - 4 * hour, {
        title: 'Keyword gaps by market',
        why: 'Rankings now record a market. A gap table by market shows where competitors rank and you don’t.',
        files: [file('dashboard/pages/keyword-gaps.tsx', 'added'), file('dashboard/App.tsx')],
      }),
      throws: true,
    },
    {
      suggestion: suggestion('sgwst003', p, now - 3 * hour, {
        title: 'Replies column on Outreach',
        why: 'You checked replies by hand on 6 threads this week. A Replies column shows them in the table.',
        saves: 'clicks',
        files: [file('dashboard/pages/outreach.tsx')],
      }),
      outdatedOnAccept: true,
    },
    {
      suggestion: suggestion('sgwst004', p, now - 2 * hour, {
        title: '競合のバックリンクを週ごとに比較するページ',
        why: '41の市場で競合のバックリンクが毎週記録されていますが、比較できるページがありません。週ごとの差分を表で示します。',
        revision: 3,
        revising: true,
        files: [file('dashboard/pages/競合比較.tsx', 'added'), file('dashboard/App.tsx')],
      }),
    },
    { suggestion: suggestion('sgwst005', p, now - 30 * minute, { title: 'J', why: 'J.', saves: 'time', files: [file('dashboard/App.tsx')] }) },
  ];
}

function acceptedChange(s: Suggestion, id: string, at: number): SuiteChange {
  return {
    id,
    kind: 'suggestion',
    by: 'you',
    summary: `Accepted the suggested update “${s.title}”.`,
    request: null,
    files: s.files,
    at,
    agentId: s.route?.agentId ?? null,
    tier: null,
    modelLabel: s.route?.modelLabel ?? null,
    usage: { inputTokens: 96_400, outputTokens: 7_120, costUsd: 0.21, durationMs: 2 * minute + 40_000 },
    undone: false,
    canUndo: true,
  };
}

function seededChanges(entries: Entry[]): Array<{ suiteId: string; record: SuiteChange }> {
  return entries
    .filter((e) => e.suggestion.state === 'accepted' && e.suggestion.changeId)
    .map(({ suggestion: s }) => ({ suiteId: s.suiteId, record: acceptedChange(s, s.changeId!, s.updatedAt) }));
}

function diffOf(changed: ChangedPath): FileDiff {
  const name = changed.path.split('/').pop()!.replace(/\.tsx$/, '');
  const before = changed.change === 'added' ? null : sourceOf(name, false);
  const after = changed.change === 'deleted' ? null : sourceOf(name, true);
  return { path: changed.path, change: changed.change, before, after, binary: false, truncated: false };
}

function sourceOf(name: string, drafted: boolean): string {
  return [
    "import { RecordTable, Suggested } from '@halfdesk/dashboard';",
    '',
    `export function ${name.replace(/[^A-Za-z0-9]/g, '') || 'Page'}() {`,
    '  return (',
    '    <>',
    "      <RecordTable collection=\"issues\" columns={['title', 'sent', 'openRate']} />",
    ...(drafted ? ['      <Suggested>', "        <RecordTable collection=\"subscribers\" columns={['email', 'status', 'source']} />", '      </Suggested>'] : []),
    '    </>',
    '  );',
    '}',
  ].join('\n');
}
