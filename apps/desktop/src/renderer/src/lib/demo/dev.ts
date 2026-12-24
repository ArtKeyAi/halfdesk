import type { DevLogEntry, DevLogInput, DevStatus } from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';

/**
 * Development only: developer mode (M8b), in memory. Demo: the newsletter suite is on, with a short, realistic log and a
 * save waiting for a run's approval.
 * Worst: two suites on, one with a save waiting in the review for a very long reason, and a log of 400 entries with
 * long URLs, huge errors, non-Latin text and unbroken strings. Empty: available everywhere, on nowhere, no entries.
 * Turning it on pulls a save in, builds and reloads, as the orchestrator would.
 */

const FOLDER = 'C:\\Users\\you\\projects\\newsletter\\suite';
const LONG_FOLDER = `C:\\Users\\someone-with-a-very-long-name\\OneDrive - Fitzgerald Montgomery Logistik und Präzisionstechnik GmbH\\${'Projekte\\'.repeat(6)}suite`;

const stamp = (offset: number) => new Date(Date.now() - offset).toISOString();
const entry = (offset: number, input: DevLogInput): DevLogEntry => ({ v: 1, t: stamp(offset), source: 'app', ...input }) as DevLogEntry;

function demoLog(): DevLogEntry[] {
  return [
    entry(9 * 60_000, { type: 'pull', files: ['dashboard/pages/issues.tsx'], applied: true, waiting: null, run: null, error: null }),
    entry(9 * 60_000 - 900, { type: 'build', ok: true, ms: 840, problems: [], warnings: [] }),
    entry(9 * 60_000 - 1_000, { type: 'reload', reason: 'save', files: ['dashboard/pages/issues.tsx'] }),
    entry(8 * 60_000, { type: 'call', method: 'records.list', params: '{"collection":"issues","limit":50}', ok: true, result: '{"rows":[{"id":"2026-11-28","fields":{"title":"Cold brew at the office","status":"sent"}}],"next":null}', error: null, ms: 14 }),
    entry(8 * 60_000 - 200, { type: 'net', method: 'GET', url: 'https://api.buttondown.example/v1/subscribers?page=1', status: 200, ms: 312, keyHeaders: ['BUTTONDOWN_TOKEN'], refused: null }),
    entry(7 * 60_000, { type: 'console', level: 'log', message: 'issues page: 12 rows, 3 drafts' }),
    entry(6 * 60_000, { type: 'run', runId: 'run00042', kind: 'suite', workflow: 'weekly-issue', status: 'running', simulated: false }),
    entry(6 * 60_000 - 40_000, { type: 'gate', target: 'send', kind: 'send', label: 'Send the issue to 1,204 subscribers', state: 'waiting', runId: 'run00042' }),
    entry(4 * 60_000, { type: 'call', method: 'actions.run', params: '{"name":"check-links","inputs":{"issue":"2026-11-28"}}', ok: false, result: null, error: 'check-links exited with code 1: 2 links answer 404.', ms: 2_310 }),
    entry(4 * 60_000 - 10, { type: 'action', name: 'check-links', inputs: '{"issue":"2026-11-28"}', ok: false, exitCode: 1, ms: 2_300, summary: '2 of 14 links are broken', stderr: 'https://example.com/old-post → 404\nhttps://example.com/gone → 404', records: 0 }),
    entry(3 * 60_000, { type: 'pull', files: ['suite.yaml'], applied: false, waiting: 'Key headers to api.mailer.example (allowed)', run: null, error: null }),
    entry(2 * 60_000 + 5_000, { type: 'pull', files: ['agents/writer.md'], applied: false, waiting: 'Run 42 waits for your approval', run: 'run00042', error: null }),
    entry(2 * 60_000, { type: 'error', where: 'frame', message: "TypeError: Cannot read properties of undefined (reading 'title')", stack: "TypeError: Cannot read properties of undefined (reading 'title')\n    at IssueRow (pages/issues.tsx:42:18)\n    at renderWithHooks", file: null, line: null }),
    entry(60_000, { type: 'console', level: 'warn', message: 'A row without an id: skipped' }),
  ];
}

function worstLog(): DevLogEntry[] {
  const long = 'Unbrokenwordthatgoesonandonwithoutanyspaceatallsoitmustwrapsomewhere'.repeat(6);
  const url = `https://api.fitzgerald-montgomery-logistik-und-praezisionstechnik.example/v3/partners/search?query=${'kaltgetränke+'.repeat(20)}&page=999`;
  const kinds: Array<(i: number) => DevLogInput> = [
    (i) => ({ type: 'call', method: 'records.upsert', params: `{"collection":"backlinks","row":{"url":"${url}","note":"${'Notiz '.repeat(40)}"}}`.slice(0, 501), ok: i % 3 !== 0, result: i % 3 !== 0 ? `{"id":"${long}"}`.slice(0, 501) : null, error: i % 3 === 0 ? `records.upsert: ${'The field "anchor_text" must be at most 200 characters; '.repeat(8)}` : null, ms: 12_345.6 }),
    (i) => ({ type: 'net', method: i % 2 ? 'POST' : 'GET', url, status: i % 4 === 0 ? null : 503, ms: 30_000, keyHeaders: ['FITZGERALD_MONTGOMERY_PARTNER_CRM_PRODUCTION_TOKEN', 'DATAFORSEO_LOGIN'], refused: i % 4 === 0 ? `${new URL(url).host} isn't a confirmed domain, so no key is sent to it.` : null }),
    (i) => ({ type: 'gate', target: `send-localized-pitches-to-every-market-and-device-${i}`, kind: 'money', label: i % 2 ? null : 'Bezahle die Übersetzung aller Pitches in 14 Sprachen · ¥ 1,234,567', state: (['waiting', 'approved', 'rejected'] as const)[i % 3]!, runId: 'run99999' }),
    (i) => ({ type: 'action', name: 'send-localized-pitches-with-tracking-and-attachments', inputs: `{"markets":[${'"de-at",'.repeat(30)}"ja-jp"]}`.slice(0, 501), ok: i % 2 === 0, exitCode: i % 2 === 0 ? 0 : 137, ms: 600_000, summary: i % 2 === 0 ? '日本語のピッチを 14 件送信しました' : null, stderr: i % 2 === 0 ? null : `Killed\n${'Error: socket hang up at TLSSocket.onConnectEnd (node:_tls_wrap:1727:19)\n'.repeat(20)}`, records: 9_999 }),
    () => ({ type: 'run', runId: 'run99999', kind: 'suite', workflow: 'refresh-every-market-and-device-in-every-language-and-check-rankings', status: 'failed', simulated: false }),
    (i) => ({ type: 'pull', files: Array.from({ length: 60 }, (_, n) => `dashboard/pages/very/deep/folder/structure/component-${n}-${i}.tsx`), applied: i % 2 === 0, waiting: null, run: null, error: i % 2 === 0 ? null : `suite.yaml doesn't load as a Halfdesk suite, so the save wasn't pulled in and no agent was started. ${long}` }),
    () => ({ type: 'build', ok: false, ms: 59_999, problems: Array.from({ length: 40 }, (_, n) => ({ file: `dashboard/pages/${long.slice(0, 40)}-${n}.tsx`, line: n * 10, message: `Type 'string | undefined' is not assignable to type 'string'. ${'Very long explanation. '.repeat(6)}` })), warnings: [{ file: 'dashboard/app.tsx', line: null, message: 'Unknown class: bg-purple-500' }] }),
    () => ({ type: 'error', where: 'frame', message: `RangeError: Maximum call stack size exceeded ${long}`, stack: Array.from({ length: 200 }, (_, n) => `    at recurse (pages/rankings.tsx:${n}:1)`).join('\n'), file: 'dashboard/pages/rankings.tsx', line: 99_999 }),
    (i) => ({ type: 'console', level: (['debug', 'log', 'info', 'warn', 'error'] as const)[i % 5]!, message: `${'مرحبا بالعالم '.repeat(10)} ${long}`.slice(0, 501) }),
    () => ({ type: 'reload', reason: 'save', files: Array.from({ length: 30 }, (_, n) => `dashboard/${long.slice(0, 30)}-${n}.tsx`) }),
  ];
  return Array.from({ length: 400 }, (_, i) => entry((400 - i) * 30_000, kinds[i % kinds.length]!(i)));
}

export function devDemo(context: DemoContext, _handlers: Record<string, Handler>): Record<string, Handler> {
  const { fixture, emit, sleep } = context;
  const worst = fixture === 'worst';
  const on = new Set(fixture === 'demo' ? ['nwslttr1'] : worst ? ['wrst0001', 'wrst0003'] : []);
  const logs = new Map<string, DevLogEntry[]>();
  const logOf = (suiteId: string) => {
    if (!logs.has(suiteId)) logs.set(suiteId, fixture === 'empty' ? [] : worst ? worstLog() : suiteId === 'nwslttr1' ? demoLog() : []);
    return logs.get(suiteId)!;
  };
  const folderOf = (suiteId: string) => (worst ? LONG_FOLDER : FOLDER.replace('newsletter', suiteId));
  const status = (suiteId: string): DevStatus => ({
    suiteId,
    available: true,
    on: on.has(suiteId),
    folder: folderOf(suiteId),
    logPath: `${folderOf(suiteId).replace(/\\suite$/, '')}\\.halfdesk-dev\\app-log.jsonl`,
    waiting:
      on.has(suiteId) && worst && suiteId === 'wrst0003'
        ? {
            importId: 'imp00wst',
            reason: `Gate on the action send-localized-pitches-with-tracking-and-attachments (money (Bezahle alles), 1234567 JPY); The new key FITZGERALD_MONTGOMERY_PARTNER_CRM_PRODUCTION_TOKEN; Key headers to api.fitzgerald-montgomery-logistik-und-praezisionstechnik.example (allowed); The new MCP server fitzgerald-montgomery-partner-crm-production`,
          }
        : null,
    held: on.has(suiteId) && !worst ? { runId: 'run00042', reason: 'Run 42 waits for your approval' } : null,
    pulling: false,
  });
  // No `halfdesk://` link reaches a browser: `halfdeskDemoDevLink(folder)` in the console shows the link's confirm.
  (globalThis as { halfdeskDemoDevLink?: (folder?: string) => void }).halfdeskDemoDevLink = (folder = worst ? LONG_FOLDER : FOLDER) =>
    emit({ name: 'dev.open', payload: { folder } });
  const add = (suiteId: string, input: DevLogInput) => {
    const item = entry(0, input);
    logOf(suiteId).push(item);
    emit({ name: 'dev.entry', payload: { suiteId, entry: item } });
  };

  return {
    'dev.status': async ({ suiteId }: { suiteId: string }) => status(suiteId),
    'dev.start': async ({ suiteId }: { suiteId: string }) => {
      await sleep(250);
      on.add(suiteId);
      emit({ name: 'dev.changed', payload: status(suiteId) });
      // As the orchestrator does: what was saved meanwhile comes in, builds and reloads.
      void (async () => {
        await sleep(600);
        add(suiteId, { type: 'pull', files: ['dashboard/pages/home.tsx'], applied: true, waiting: null, run: null, error: null });
        await sleep(700);
        add(suiteId, { type: 'build', ok: true, ms: 690, problems: [], warnings: [] });
        add(suiteId, { type: 'reload', reason: 'save', files: ['dashboard/pages/home.tsx'] });
      })();
      return status(suiteId);
    },
    'dev.stop': async ({ suiteId }: { suiteId: string }) => {
      await sleep(200);
      on.delete(suiteId);
      emit({ name: 'dev.changed', payload: status(suiteId) });
      return status(suiteId);
    },
    'dev.log': async ({ suiteId, types, tail = 200 }: { suiteId: string; types?: string[]; tail?: number }) => {
      await sleep(worst ? 600 : 150);
      const all = logOf(suiteId).filter((item) => !types?.length || types.includes(item.type));
      return { path: status(suiteId).logPath, entries: all.slice(-tail) };
    },
    'dev.show': async ({ suiteId }: { suiteId: string }) => {
      if (!on.has(suiteId)) throw new Error('Developer mode is off for this suite. Turn it on first (dev_start).');
      emit({ name: 'dev.show', payload: { suiteId } });
      return {};
    },
    'dev.frameLog': async () => ({}),
    'dev.openFolder': async ({ folder }: { folder: string }) => {
      await sleep(400);
      if (worst) throw new Error(`${folder} doesn't hold an AI Suite that loads (its suite.yaml), so it can't be opened in developer mode.`);
      on.add('nwslttr1');
      emit({ name: 'dev.changed', payload: status('nwslttr1') });
      return { suiteId: 'nwslttr1', import: null };
    },
  };
}
