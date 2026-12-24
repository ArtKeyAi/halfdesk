<!-- Generated from packages/types/src/devlog.ts by `pnpm --filter @halfdesk/cli run docs`. Edit the schema, not this file. -->

# The developer log

`halfdesk dev` and the app's developer mode write what happens to a log in your project, one JSON object per line, so your coding agent reads what you'd see:

- `.halfdesk-dev/dev-log.jsonl`: written by `halfdesk dev` (`source: "dev"`). Read it with `halfdesk log`.
- `.halfdesk-dev/app-log.jsonl`: written by the app's developer mode (`source: "app"`). Read it with `halfdesk log --app`.

`.halfdesk-dev/` sits at the top of the project, beside `package.json` (for a suite with no project around it, in the suite folder). An import never takes it into a suite, and a project from `halfdesk new` keeps it out of git. Each log keeps its last 5,000 lines.

- **No key values, ever.** Writers replace every key's value before a line is written; `net` entries name the keys sent, never their values.
- **Summaries:** params, results, inputs and console lines are JSON cut to 500 characters, ending in "…" when cut.
- **Every field is always there:** a value that is missing is null.
- **Version:** this is format 1, in every entry's `v`.

## Every entry

- **`v`** · `1`  
  The log format's version.
- **`t`** · text  
  When it happened: ISO 8601, in UTC.
- **`source`** · one of `dev` or `app`  
  Who wrote it: `dev` (`halfdesk dev`) or `app` (the app's developer mode).
- **`type`** · one of `build`, `reload`, `call`, `net`, `gate`, `action`, `run`, `error`, `console` or `pull`  
  The entry type: one of the sections below.

## Entry types

[`build`](#build) · [`reload`](#reload) · [`call`](#call) · [`net`](#net) · [`gate`](#gate) · [`action`](#action) · [`run`](#run) · [`error`](#error) · [`console`](#console) · [`pull`](#pull)

### `build`

The dashboard was compiled (and, in `dev`, type-checked).

- **`ok`** · true or false  
  Whether it built. After a failed build, the last good frame stays.
- **`ms`** · number  
  How long it took, in milliseconds.
- **`problems`** · list of `{ file, line, message }`  
  What stopped the build, each file relative to the suite folder.
- **`warnings`** · list of `{ file, line, message }`  
  What built but needs a look, such as an unknown style class.

### `reload`

The frame was loaded again.

- **`reason`** · one of `start`, `save`, `data` or `manual`  
  Why: `start` (the first load), `save` (a file changed), `data` (another data choice) or `manual` (a Reload click).
- **`files`** · list of text  
  The saved files, relative to the suite folder.

### `call`

One SDK call from the dashboard (`useCollection`, `runAction`, `netFetch`…), with its answer.

- **`method`** · text  
  The SDK method, such as `records.list`.
- **`params`** · text  
  Its params, summarized.
- **`ok`** · true or false  
  Whether it succeeded.
- **`result`** · text, or null  
  Its result, summarized. Null when it failed.
- **`error`** · text or null  
  Why it failed, in words. Null when it succeeded.
- **`ms`** · number  
  How long it took, in milliseconds.

### `net`

A `netFetch` request, made by the host for the dashboard.

- **`method`** · text  
  The HTTP method.
- **`url`** · text  
  The address.
- **`status`** · whole number, or null  
  The HTTP status. Null when it never got an answer: refused, timed out or failed.
- **`ms`** · number  
  How long it took, in milliseconds.
- **`keyHeaders`** · list of text  
  The names of the keys sent as headers; never their values.
- **`refused`** · text or null  
  Why the host refused it, or left a key header out, in words.

### `gate`

A gate: waiting for a person's click, then approved or rejected.

- **`target`** · text  
  What waits: `action:<name>`, or a run's step id.
- **`kind`** · one of `approval`, `money`, `publish`, `send` or `delete`  
  What a gate guards: `approval` (a plain check), `money` (it spends money), `publish`, `send` or `delete`.
- **`label`** · text or null  
  The gate's label from `suite.yaml`.
- **`state`** · one of `waiting`, `approved` or `rejected`  
  `waiting` for a click, then `approved` or `rejected`.
- **`runId`** · text or null  
  The run it belongs to, when there is one.

### `action`

An action ran: a script in the suite folder, or one MCP tool in the app.

- **`name`** · text  
  The action's name.
- **`inputs`** · text  
  Its inputs, summarized.
- **`ok`** · true or false  
  Whether it succeeded.
- **`exitCode`** · whole number, or null  
  A script's exit code. Null for an MCP tool, or a script that never started.
- **`ms`** · number  
  How long it took, in milliseconds.
- **`summary`** · text or null  
  Its `RESULT:` line, or its last line of output.
- **`stderr`** · text or null  
  The end of its error output.
- **`records`** · whole number  
  How many record changes it made.

### `run`

A run started or changed state. In `dev`, every run but an action's is simulated: no agent runs.

- **`runId`** · text  
  The run's id.
- **`kind`** · one of `suite`, `task` or `action`  
  What runs: `suite` (a workflow), `task` (a one-off instruction) or `action`.
- **`workflow`** · text or null  
  The workflow's id, for a suite run.
- **`status`** · one of `running`, `waiting`, `stopped`, `failed`, `completed` or `undone`  
  Its state.
- **`simulated`** · true or false  
  True when no agent ran (in `dev`).

### `error`

Something went wrong.

- **`where`** · one of `frame`, `call`, `build` or `host`  
  Where: `frame` (an uncaught error in the dashboard), `call`, `build`, or `host` (the dev server or the app itself).
- **`message`** · text  
  What went wrong.
- **`stack`** · text or null  
  The stack, when there is one.
- **`file`** · text or null  
  The dashboard file, from the source map, when known.
- **`line`** · whole number, or null  
  The line in that file, when known.

### `console`

A line the dashboard wrote to its console.

- **`level`** · one of `debug`, `log`, `info`, `warn` or `error`  
  The console method it used.
- **`message`** · text  
  The line, summarized.

### `pull`

The app's developer mode pulled a save in: applied, waiting in the import review for a person's click, or waiting for a run to end. Only the app writes it.

- **`files`** · list of text  
  The saved files, relative to the suite folder.
- **`applied`** · true or false  
  Whether it applied by itself.
- **`waiting`** · text or null  
  Why it waits, such as "It adds the key MAIL_TOKEN" (for a click) or "Run 4 waits for your approval" (`run`). Null once applied.
- **`run`** · text or null  
  The run it waits for: the save comes in by itself when that run ends. Null when it waits for a click.
- **`error`** · text or null  
  Why it failed, when it did.
