/**
 * A tiny cache of what the dashboard fetched, one entry per resource ("suite", "file:data/x.json"…). Each entry
 * names the topics that make it stale; the host's `changed` events (and the SDK's own writes) refetch those. While
 * an entry refetches it keeps its data, so nothing flashes. No data library: this is all the frame needs.
 */

/**
 * What makes a resource stale. `records:<collection>` is one collection's rows and history (M5b); `schedules` and
 * `rules` are M6's; `setup` is M11's (the setup chat's progress and what's left).
 */
export type Topic = 'suite' | 'parameters' | 'changes' | 'files' | 'estimate' | 'chat' | 'schedules' | 'rules' | 'setup' | `records:${string}`;

export interface ResourceState<T> {
  /** The latest data, kept while it refetches. */
  data: T | undefined;
  /** Why the latest fetch failed. */
  error: string | null;
  /** True until the first answer (data or error). */
  loading: boolean;
}

type Entry = {
  state: ResourceState<unknown>;
  fetch: () => Promise<unknown>;
  topics: readonly Topic[];
  listeners: Set<() => void>;
  /** Bumped per fetch, so only the latest answer lands. */
  seq: number;
  inflight: boolean;
  /** Something changed while a fetch was on its way: fetch again once it lands. */
  again: boolean;
};

const initial: ResourceState<never> = { data: undefined, error: null, loading: true };

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createStore() {
  const entries = new Map<string, Entry>();

  const notify = (entry: Entry) => {
    for (const listener of entry.listeners) listener();
  };

  const run = (entry: Entry) => {
    if (entry.inflight) {
      entry.again = true;
      return;
    }
    const seq = ++entry.seq;
    entry.inflight = true;
    entry.again = false;
    entry.fetch().then(
      (data) => {
        // Changed while on its way: this answer may be older than what an event already put here.
        if (seq !== entry.seq || entry.again) return;
        entry.state = { data, error: null, loading: false };
      },
      (error: unknown) => {
        if (seq !== entry.seq || entry.again) return;
        entry.state = { data: entry.state.data, error: errorMessage(error), loading: false };
      },
    ).finally(() => {
      if (seq !== entry.seq) return;
      entry.inflight = false;
      notify(entry);
      if (entry.again) run(entry);
    });
  };

  return {
    /** The entry's state, the same object until it changes (for `useSyncExternalStore`). */
    read<T>(key: string): ResourceState<T> {
      return (entries.get(key)?.state ?? initial) as ResourceState<T>;
    },

    /** Registers a resource and fetches it the first time. Later calls with the same key reuse it. */
    use(key: string, fetch: () => Promise<unknown>, topics: readonly Topic[]) {
      let entry = entries.get(key);
      if (!entry) {
        entry = { state: initial, fetch, topics, listeners: new Set(), seq: 0, inflight: false, again: false };
        entries.set(key, entry);
        run(entry);
      }
      return entry;
    },

    subscribe(key: string, listener: () => void): () => void {
      const entry = entries.get(key);
      if (!entry) return () => {};
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },

    refresh(key: string) {
      const entry = entries.get(key);
      if (entry) run(entry);
    },

    /** Refetches every resource that depends on `topic`. */
    invalidate(topic: Topic) {
      for (const entry of entries.values()) {
        if (entry.topics.includes(topic)) run(entry);
      }
    },

    /** Replaces a resource's data at once (an event or a call's answer said what it is now). */
    update<T>(key: string, change: (data: T | undefined) => T | undefined) {
      const entry = entries.get(key);
      if (!entry) return;
      const data = change(entry.state.data as T | undefined);
      if (data === entry.state.data) return;
      entry.state = { data, error: null, loading: entry.state.loading && data === undefined };
      if (entry.inflight) entry.again = true;
      notify(entry);
    },
  };
}

export type Store = ReturnType<typeof createStore>;
