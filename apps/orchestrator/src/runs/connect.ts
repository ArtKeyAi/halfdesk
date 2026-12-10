import type { RunRecord } from '@halfdesk/suite';
import { BUNDLED_CATALOG, connectNames, type ConnectNeed, type RequirementItem } from '@halfdesk/types';
import { serviceOf, serviceStates } from '../services/state';
import { readOnboarding } from '../services/store';
import { missingRefusal, requirementsFor } from '../suites/requirements';
import { syncWaiting, type Live, type RunKit } from './kit';

/**
 * M11 just in time: a run that needs something the user can connect on the spot (a service, a key, an MCP sign-in, and
 * M12 the person's browser) waits for it instead of failing. The run reads "Waiting for ElevenLabs", the app shows the
 * connect card in a popup with a notification (`attention`'s `connect` item), and once it's connected the run goes on
 * by itself. Anything else that's missing (a tool, a file) still fails the run, as before.
 */

export type ConnectResult = 'ready' | 'stopped' | { refusal: string };

/** What the connect card fixes on the spot. */
export const connectable = (item: Pick<RequirementItem, 'kind'>): boolean => item.kind === 'key' || item.kind === 'mcp' || item.kind === 'browser';

/** How often a wait looks again without an event (a key added from another app, a sign-in that expired). */
const RECHECK_MS = 15_000;
/** The events after which a wait looks again at what's connected. */
const RECHECK_ON = new Set(['suites.changed', 'mcp.changed', 'keys.changed', 'browser.changed', 'services.changed']);

/** M12: the browser's title reads in a sentence: "Waiting for your browser", "Studio needs your browser to continue". */
const needOf = (item: RequirementItem): ConnectNeed =>
  item.kind === 'browser'
    ? { id: item.id, kind: 'browser', name: item.name, title: 'your browser', why: item.why }
    : { id: item.id, kind: item.kind === 'key' ? 'key' : 'mcp', name: item.name, title: item.title, why: item.why };

/**
 * What the run is missing now: the requirements it can't go without, plus `also` (an action's `needs`: services or keys,
 * which the suite may list as optional) unless they're connected or set to "Run without it". A service's MCP need and
 * keys count as one need, met by either. Null when the suite doesn't load (the run fails on that by itself).
 */
async function missingFor(kit: RunKit, record: RunRecord, also: readonly string[]): Promise<{ needs: ConnectNeed[]; refusal: string | null } | null> {
  const checked = await requirementsFor(kit.context, kit.entry(record.suiteId), kit.connect);
  if (!checked) return null;
  const onboarding = checked.suite.declares.onboarding;
  const states = serviceStates(onboarding, checked.items, kit.context.catalog?.() ?? BUNDLED_CATALOG);
  // A service set to Later isn't waited for when it's only wanted (an action's needs, a script's ask): it goes on without.
  const later = new Set(readOnboarding(kit.dataDir, record.suiteId).later);
  const needs: ConnectNeed[] = [];
  const add = (need: ConnectNeed) => needs.some((item) => item.id === need.id) || needs.push(need);
  const service = (id: string) => {
    const state = states.find((item) => item.service.id === id);
    if (state && !state.via) add({ id: `service:${id}`, kind: 'service', name: id, title: state.title, why: null });
  };
  const either = (item: RequirementItem) => {
    const owner = serviceOf(onboarding, item.id);
    if (owner) service(owner);
    else add(needOf(item));
  };
  const missing = checked.items.filter((item) => item.state === 'missing');
  for (const item of missing.filter(connectable)) either(item);
  for (const name of also) {
    if (later.has(name)) continue;
    if (states.some((state) => state.service.id === name)) service(name);
    const item = checked.items.find((candidate) => candidate.id === `key:${name}`);
    if (item && (item.state === 'missing' || item.state === 'warning')) either(item);
  }
  return { needs, refusal: missingRefusal(missing.filter((item) => !connectable(item))) };
}

/**
 * Waits, when it has to, until everything the run needs that the user can connect is connected: `ready` at once when
 * nothing is missing, `stopped` when the run is stopped meanwhile, or a refusal when something else is missing. Waits
 * side by side in one run share one (the run waits for the suite's connections, not per call). `before`: the gate or
 * action it waits in front of, for the card.
 */
export async function connectFirst(kit: RunKit, record: RunRecord, state: Live, options: { before?: string; also?: readonly string[] } = {}): Promise<ConnectResult> {
  const also = options.also ?? [];
  const now = await missingFor(kit, record, also);
  if (!now) return 'ready';
  if (now.refusal) return { refusal: now.refusal };
  if (now.needs.length === 0) return 'ready';
  state.connecting ??= waitFor(kit, record, state, now.needs, also, options.before ?? null);
  return state.connecting;
}

function waitFor(kit: RunKit, record: RunRecord, state: Live, needs: ConnectNeed[], also: readonly string[], before: string | null): Promise<ConnectResult> {
  record.connect = { needs, since: kit.now(), before };
  kit.changed(record);
  syncWaiting(kit, record, state);
  const { signal } = state.abort;
  return new Promise<ConnectResult>((resolve) => {
    let checking = false;
    let again = false;
    let ended = false;
    const end = (result: ConnectResult) => {
      if (ended) return;
      ended = true;
      off();
      clearInterval(timer);
      signal.removeEventListener('abort', onAbort);
      state.connecting = null;
      // On shutdown the record keeps its wait, so the next start says what it was waiting for.
      if (!state.closing) {
        delete record.connect;
        kit.changed(record);
        syncWaiting(kit, record, state);
      }
      resolve(result);
    };
    const check = async () => {
      if (checking) {
        again = true;
        return;
      }
      checking = true;
      try {
        do {
          again = false;
          const now = await missingFor(kit, record, also).catch(() => null);
          if (ended || signal.aborted || !now) continue;
          if (now.refusal) return end({ refusal: now.refusal });
          if (now.needs.length === 0) return end('ready');
          if (record.connect && JSON.stringify(now.needs) !== JSON.stringify(record.connect.needs)) {
            record.connect = { ...record.connect, needs: now.needs };
            kit.changed(record);
          }
        } while (again && !ended);
      } finally {
        checking = false;
      }
    };
    const off = kit.context.on((event) => {
      if (RECHECK_ON.has(event.name)) void check();
    });
    const timer = setInterval(() => void check(), RECHECK_MS);
    timer.unref?.();
    const onAbort = () => end('stopped');
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * What an agent hears when its call waits for a connection: the user was asked, it must not work around it, and calling
 * again with the same arguments picks the call up. Null when the run waits for nothing to be connected.
 */
export function connectWaitText(record: Pick<RunRecord, 'connect'>): string | null {
  if (!record.connect) return null;
  const { needs } = record.connect;
  // The agent hears about the person's browser, not its own.
  const names = connectNames(needs.map((need) => (need.kind === 'browser' ? { title: 'their browser' } : need)));
  const other = needs.every((need) => need.kind === 'browser') ? 'another way' : 'another service';
  return `Waiting for the user to connect ${names}: Halfdesk asked them. Don't work around it or use ${other}. Call again with the same arguments; it goes on once it's connected.`;
}
