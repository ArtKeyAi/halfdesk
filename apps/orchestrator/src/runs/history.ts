import type { RunRecord, StepResult } from '@halfdesk/suite';
import { connectNames, type RunMessage } from '@halfdesk/types';
import { appendMessage, lastWriteAt, readMessages, readResults, readRuns, saveRun } from './files';

/**
 * The runs the app knows, read from disk once and kept in memory: the records, their step results and messages. A run
 * left `running` by an app that closed is stopped when it's first read, unless the usage guard held it (M6). M6e QA: it
 * stopped going when the app closed (`endedAt`, stamped at shutdown, else its last write), so the closed time never
 * counts; a run that goes on waiting (at a gate, or held) counts it as a pause.
 */
export function createHistory({ dataDir, suiteIds, now }: { dataDir: string; suiteIds: () => string[]; now: () => number }) {
  const records = new Map<string, Map<string, RunRecord>>();
  const results = new Map<string, Map<string, StepResult>>();
  const messages = new Map<string, RunMessage[]>();

  function runsOf(suiteId: string): Map<string, RunRecord> {
    let runs = records.get(suiteId);
    if (!runs) {
      runs = new Map();
      for (const record of readRuns(dataDir, suiteId)) {
        if (record.status === 'running' || record.status === 'waiting') {
          const left = record.endedAt ?? lastWriteAt(dataDir, suiteId, record.id) ?? now();
          // M6: a run the usage guard held stays `running`; the scheduler continues it. A gate's wait survives too.
          if (record.status === 'running' && !record.held) Object.assign(record, { status: 'stopped', error: 'The app closed during this run.', endedAt: left });
          // M11: a wait to connect something ends with the app; the run can be resumed, and waits again if it must.
          else if (record.connect) {
            const error = `The app closed while it waited for ${connectNames(record.connect.needs)}.`;
            Object.assign(record, { status: 'stopped', error, endedAt: left });
            delete record.connect;
          } else Object.assign(record, { pausedMs: (record.pausedMs ?? 0) + Math.max(0, now() - left), endedAt: null });
          saveRun(dataDir, record);
        }
        runs.set(record.id, record);
      }
      records.set(suiteId, runs);
    }
    return runs;
  }

  function latest(suiteId: string): RunRecord | null {
    let found: RunRecord | null = null;
    for (const record of runsOf(suiteId).values()) if (!found || record.number > found.number) found = record;
    return found;
  }

  /** A task's or free workflow's messages, oldest first (M5b). */
  function messagesOf(record: RunRecord): RunMessage[] {
    let found = messages.get(record.id);
    if (!found) {
      found = readMessages(dataDir, record.suiteId, record.id);
      messages.set(record.id, found);
    }
    return found;
  }

  return {
    runsOf,
    latest,
    /** Every run read so far, of every suite. */
    loaded: (): RunRecord[] => [...records.values()].flatMap((runs) => [...runs.values()]),
    findRun(runId: string): RunRecord {
      for (const suiteId of suiteIds()) {
        const record = runsOf(suiteId).get(runId);
        if (record) return record;
      }
      throw new Error('That run is no longer in the app.');
    },
    resultsOf(record: RunRecord): Map<string, StepResult> {
      let found = results.get(record.id);
      if (!found) {
        found = readResults(dataDir, record.suiteId, record.id);
        results.set(record.id, found);
      }
      return found;
    },
    messagesOf,
    addMessage(record: RunRecord, message: RunMessage): void {
      appendMessage(dataDir, record.suiteId, record.id, message);
      messagesOf(record).push(message);
    },
    /**
     * M6d: estimates average whole finished runs (`runs/view.ts`), so a step's result adds nothing here. Kept until
     * `step.ts` stops calling it.
     */
    addSample(_suiteId: string, _result: StepResult): void {},
  };
}

export type History = ReturnType<typeof createHistory>;
