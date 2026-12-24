import { z } from 'zod';
import { BuildProblem } from './dashboards';
import { GateKind, RunKind, RunStatus } from './suites';

/**
 * M8b: the developer log. `halfdesk dev` and the app's developer mode write the same entries, one JSON object per line,
 * into the developer's project (`.halfdesk-dev/dev-log.jsonl` and `.halfdesk-dev/app-log.jsonl`), so the coding agent
 * there reads what happened. Params and results are short summaries, and the writers remove every key value before an
 * entry is written. `docs/dev-log.md` in the CLI package is generated from this file: each entry's and field's
 * `.meta()` description is its documentation.
 */

export const DEV_LOG_VERSION = 1;
/** The most characters a summary keeps (params, results, inputs). */
export const DEV_LOG_SUMMARY = 500;

export const DevLogSource = z.enum(['dev', 'app']).meta({ description: "Who wrote it: `dev` (`halfdesk dev`) or `app` (the app's developer mode)." });
export type DevLogSource = z.infer<typeof DevLogSource>;

const entry = <T extends string, S extends z.ZodRawShape>(type: T, description: string, shape: S) =>
  z
    .object({
      v: z.literal(DEV_LOG_VERSION).meta({ description: "The log format's version." }),
      t: z.string().meta({ description: 'When it happened: ISO 8601, in UTC.' }),
      source: DevLogSource,
      type: z.literal(type).meta({ description: 'The entry type.' }),
      ...shape,
    })
    .meta({ description });

/** A value as JSON, cut to `DEV_LOG_SUMMARY` characters with a trailing "…". */
const summary = (description: string) => z.string().max(DEV_LOG_SUMMARY + 1).meta({ description });
const ms = z.number().nonnegative().meta({ description: 'How long it took, in milliseconds.' });

export const DevBuildEntry = entry('build', 'The dashboard was compiled (and, in `dev`, type-checked).', {
  ok: z.boolean().meta({ description: 'Whether it built. After a failed build, the last good frame stays.' }),
  ms,
  problems: z.array(BuildProblem).meta({ description: 'What stopped the build, each file relative to the suite folder.' }),
  warnings: z.array(BuildProblem).meta({ description: 'What built but needs a look, such as an unknown style class.' }),
});

export const DevReloadEntry = entry('reload', 'The frame was loaded again.', {
  reason: z
    .enum(['start', 'save', 'data', 'manual'])
    .meta({ description: 'Why: `start` (the first load), `save` (a file changed), `data` (another data choice) or `manual` (a Reload click).' }),
  files: z.array(z.string()).meta({ description: 'The saved files, relative to the suite folder.' }),
});

export const DevCallEntry = entry('call', 'One SDK call from the dashboard (`useCollection`, `runAction`, `netFetch`…), with its answer.', {
  method: z.string().meta({ description: 'The SDK method, such as `records.list`.' }),
  params: summary('Its params, summarized.'),
  ok: z.boolean().meta({ description: 'Whether it succeeded.' }),
  result: summary('Its result, summarized.').nullable().meta({ description: 'Its result, summarized. Null when it failed.' }),
  error: z.string().nullable().meta({ description: 'Why it failed, in words. Null when it succeeded.' }),
  ms,
});

export const DevNetEntry = entry('net', 'A `netFetch` request, made by the host for the dashboard.', {
  method: z.string().meta({ description: 'The HTTP method.' }),
  url: z.string().meta({ description: 'The address.' }),
  status: z.number().int().nullable().meta({ description: 'The HTTP status. Null when it never got an answer: refused, timed out or failed.' }),
  ms,
  keyHeaders: z.array(z.string()).meta({ description: 'The names of the keys sent as headers; never their values.' }),
  refused: z.string().nullable().meta({ description: 'Why the host refused it, or left a key header out, in words.' }),
});

export const DevGateEntry = entry('gate', "A gate: waiting for a person's click, then approved or rejected.", {
  target: z.string().meta({ description: "What waits: `action:<name>`, or a run's step id." }),
  kind: GateKind,
  label: z.string().nullable().meta({ description: "The gate's label from `suite.yaml`." }),
  state: z.enum(['waiting', 'approved', 'rejected']).meta({ description: '`waiting` for a click, then `approved` or `rejected`.' }),
  runId: z.string().nullable().meta({ description: 'The run it belongs to, when there is one.' }),
});

export const DevActionEntry = entry('action', 'An action ran: a script in the suite folder, or one MCP tool in the app.', {
  name: z.string().meta({ description: "The action's name." }),
  inputs: summary('Its inputs, summarized.'),
  ok: z.boolean().meta({ description: 'Whether it succeeded.' }),
  exitCode: z.number().int().nullable().meta({ description: "A script's exit code. Null for an MCP tool, or a script that never started." }),
  ms,
  summary: z.string().nullable().meta({ description: 'Its `RESULT:` line, or its last line of output.' }),
  stderr: z.string().nullable().meta({ description: 'The end of its error output.' }),
  records: z.number().int().nonnegative().meta({ description: 'How many record changes it made.' }),
});

export const DevRunEntry = entry('run', "A run started or changed state. In `dev`, every run but an action's is simulated: no agent runs.", {
  runId: z.string().meta({ description: "The run's id." }),
  kind: RunKind.meta({ description: 'What runs: `suite` (a workflow), `task` (a one-off instruction) or `action`.' }),
  workflow: z.string().nullable().meta({ description: "The workflow's id, for a suite run." }),
  status: RunStatus.meta({ description: 'Its state.' }),
  simulated: z.boolean().meta({ description: 'True when no agent ran (in `dev`).' }),
});

export const DevErrorEntry = entry('error', 'Something went wrong.', {
  where: z
    .enum(['frame', 'call', 'build', 'host'])
    .meta({ description: 'Where: `frame` (an uncaught error in the dashboard), `call`, `build`, or `host` (the dev server or the app itself).' }),
  message: z.string().meta({ description: 'What went wrong.' }),
  stack: z.string().nullable().meta({ description: 'The stack, when there is one.' }),
  file: z.string().nullable().meta({ description: 'The dashboard file, from the source map, when known.' }),
  line: z.number().int().nullable().meta({ description: 'The line in that file, when known.' }),
});

export const DevConsoleEntry = entry('console', 'A line the dashboard wrote to its console.', {
  level: z.enum(['debug', 'log', 'info', 'warn', 'error']).meta({ description: 'The console method it used.' }),
  message: summary('The line, summarized.'),
});

export const DevPullEntry = entry(
  'pull',
  "The app's developer mode pulled a save in: applied, waiting in the import review for a person's click, or waiting for a run to end. Only the app writes it.",
  {
    files: z.array(z.string()).meta({ description: 'The saved files, relative to the suite folder.' }),
    applied: z.boolean().meta({ description: 'Whether it applied by itself.' }),
    waiting: z.string().nullable().meta({ description: 'Why it waits, such as "It adds the key MAIL_TOKEN" (for a click) or "Run 4 waits for your approval" (`run`). Null once applied.' }),
    run: z.string().nullable().default(null).meta({ description: 'The run it waits for: the save comes in by itself when that run ends. Null when it waits for a click.' }),
    error: z.string().nullable().meta({ description: 'Why it failed, when it did.' }),
  },
);

export const DevLogEntry = z.discriminatedUnion('type', [
  DevBuildEntry,
  DevReloadEntry,
  DevCallEntry,
  DevNetEntry,
  DevGateEntry,
  DevActionEntry,
  DevRunEntry,
  DevErrorEntry,
  DevConsoleEntry,
  DevPullEntry,
]);
export type DevLogEntry = z.infer<typeof DevLogEntry>;
export type DevLogType = DevLogEntry['type'];
export const DEV_LOG_TYPES = DevLogEntry.options.map((option) => option.shape.type.value) as DevLogType[];

/** What a writer is given: everything but the version, time and source, which it adds. */
export type DevLogInput = DevLogEntry extends infer E ? (E extends DevLogEntry ? Omit<E, 'v' | 't' | 'source'> : never) : never;
