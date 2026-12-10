import type { ChatRef, RecordRow, RunInfo, SuiteDetail } from '@halfdesk/types';
import type { Call } from './tools';

/**
 * M9 @mentions: what each reference the user attached is, as an app note for the turn. A small text file goes with its
 * contents, a record with its fields, a run with its status and outputs; each cut short so a note stays small.
 */

/** A mentioned text file's contents go with the note up to this size; a bigger one goes by its path. */
export const INLINE_TEXT_LIMIT = 20_000;
/** A record's fields or a run's details, as JSON, are cut here. */
const JSON_LIMIT = 4_000;

const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}… (cut short)` : text);
const json = (value: unknown) => cut(JSON.stringify(value, null, 1), JSON_LIMIT);

async function refNote(call: Call, ref: ChatRef): Promise<string> {
  if (ref.type === 'suite') {
    const suite = (await call('suites.get', { suiteId: ref.suiteId })) as SuiteDetail;
    return `The user mentioned the suite "${suite.name}" (id ${suite.id}, folder ${suite.folder}).`;
  }
  if (ref.type === 'file') {
    const suite = (await call('suites.get', { suiteId: ref.suiteId })) as SuiteDetail;
    const file = (await call('suites.readFile', { suiteId: ref.suiteId, path: ref.path })) as { path: string; text: string; size: number; readOnly: string | null };
    const where = `the file ${file.path} of the suite "${suite.name}" (id ${suite.id}; in its folder ${suite.folder})`;
    const binary = file.readOnly === 'A binary file.';
    if (binary || file.size > INLINE_TEXT_LIMIT || !file.text) return `The user mentioned ${where}.`;
    return `The user mentioned ${where}. Its contents:\n\`\`\`\n${file.text}\n\`\`\``;
  }
  if (ref.type === 'record') {
    const row = (await call('records.get', { suiteId: ref.suiteId, collection: ref.collection, id: ref.id })) as RecordRow;
    return `The user mentioned the row "${row.id}" of the collection ${ref.collection} (suite ${ref.suiteId}). Its fields:\n${json(row.fields)}`;
  }
  const run = (await call('runs.get', { runId: ref.runId })) as RunInfo;
  const details = {
    status: run.status,
    workflow: run.workflow ?? null,
    task: run.task?.title ?? null,
    steps: run.steps.map((step) => ({ title: step.title, status: step.status, summary: step.summary, error: step.error })),
    outputs: run.outputs.map((output) => output.path),
    error: run.error,
  };
  return `The user mentioned run ${run.number} (id ${run.id}) of the suite ${run.suiteId}:\n${json(details)}`;
}

/** One app note per reference; one that can't be read says so instead. */
export function refNotes(call: Call, refs: readonly ChatRef[]): Promise<string[]> {
  return Promise.all(
    refs.map((ref) => refNote(call, ref).catch((error: unknown) => `The user mentioned ${ref.label || ref.type}, but it couldn't be read: ${(error as Error).message}`)),
  );
}
