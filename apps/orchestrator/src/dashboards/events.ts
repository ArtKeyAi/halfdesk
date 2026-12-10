import { scrub } from '@halfdesk/host';
import type { DashboardFrameEvent, SuiteSummary } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import type { SecretsCache } from './secrets';

/**
 * The events a suite's dashboard frame gets (`dashboards.frame`), shaped from the orchestrator's own: its runs
 * (whole runs and the step agents' streams), its chat, and "fetch again" when the suite, its changes, its schedules
 * or its rules change. The host forwards each one into that suite's frame only. Every event is scrubbed of key
 * values first, in order per suite.
 */
export function createFrames(context: ServiceContext, secrets: SecretsCache) {
  const queues = new Map<string, Promise<void>>();

  function send(suiteId: string, event: DashboardFrameEvent): void {
    const next = (queues.get(suiteId) ?? Promise.resolve())
      .then(async () => {
        const clean = scrub(event, await secrets.forSuite(suiteId));
        context.emit({ name: 'dashboards.frame', payload: { suiteId, event: clean } });
      })
      .catch((error: unknown) => console.error(`[orchestrator] Couldn't send a dashboard event: ${(error as Error).message}`));
    queues.set(suiteId, next);
  }

  /** Listens until the returned function is called. `onSuites` also hears every suites list. */
  function forward(onSuites: (suites: SuiteSummary[]) => void): () => void {
    return context.on((event) => {
      switch (event.name) {
        case 'runs.event': {
          const { runId, suiteId, event: inner } = event.payload;
          send(suiteId, inner.type === 'run' ? { type: 'run', run: inner.run } : { type: 'step', runId, stepId: inner.stepId, event: inner.event });
          return;
        }
        case 'chat.event':
          if (event.payload.chatId !== 'app') send(event.payload.chatId, { type: 'chat', item: event.payload.item });
          return;
        case 'chat.busy':
          if (event.payload.chatId !== 'app') send(event.payload.chatId, { type: 'chatBusy', busy: event.payload.busy });
          return;
        case 'suites.changed':
          // A setup change (a key bound or unbound) comes with one: the next event reads the values again.
          secrets.invalidate();
          for (const suite of event.payload) send(suite.id, { type: 'changed', what: 'suite' });
          onSuites(event.payload);
          return;
        // M6. A change of any kind (an undo of a learned rule, a rules list edit) may change the rules too.
        case 'history.changed':
          send(event.payload.suiteId, { type: 'changed', what: 'changes' });
          send(event.payload.suiteId, { type: 'changed', what: 'rules' });
          return;
        case 'schedules.changed': {
          const { suiteId } = event.payload;
          if (suiteId) {
            send(suiteId, { type: 'changed', what: 'schedules' });
            return;
          }
          // Every schedule was paused or resumed: every suite's frame reads its schedules again.
          void context
            .call('suites.list', {})
            .then((suites) => suites.forEach((suite) => send(suite.id, { type: 'changed', what: 'schedules' })))
            .catch((error: unknown) => console.error(`[orchestrator] Couldn't list the suites: ${(error as Error).message}`));
          return;
        }
        // M11: the setup and its checklist: a service connected, a step answered.
        case 'services.changed':
          send(event.payload.suiteId, { type: 'changed', what: 'setup' });
          return;
        case 'keys.changed':
        case 'mcp.changed':
        // M12: the browser connected or not: "Connect your browser" comes and goes on the checklist.
        case 'browser.changed':
          void context
            .call('suites.list', {})
            .then((suites) => suites.forEach((suite) => send(suite.id, { type: 'changed', what: 'setup' })))
            .catch(() => {});
          return;
        case 'learning.changed':
          if (event.payload.status === 'done') send(event.payload.suiteId, { type: 'changed', what: 'rules' });
          return;
        // M6d: the folder watcher (task 1) says files changed: documents, bundles and file lists read them again.
        case 'files.changed':
          send(event.payload.suiteId, { type: 'files', paths: event.payload.paths });
          return;
        default:
          // Our own dashboards.* events come back here too; they're never forwarded again.
          return;
      }
    });
  }

  return {
    send,
    forward,
    /** Resolves once every event queued so far has been sent. */
    settled: () => Promise.all(queues.values()).then(() => {}),
  };
}

export type Frames = ReturnType<typeof createFrames>;
