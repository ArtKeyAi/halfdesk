---
name: halfdesk-suite
description: Build or change a Halfdesk AI Suite (suite.yaml, its actions and gates, its SOP and its React dashboard) with the halfdesk CLI. Use whenever the task touches a project with suite/suite.yaml, or asks for a new AI Suite, a dashboard page, an action, a workflow or a collection for Halfdesk.
---

# Building a Halfdesk AI Suite

## When to use it

The project has `suite/suite.yaml` (or `suite.yaml` at the top), or the task asks to make or change a Halfdesk AI
Suite: its `suite.yaml`, its scripts, its SOP (`suite/AGENTS.md`) or its dashboard (`suite/dashboard/`). The suite is
`suite/`; the files at the top are for building it.

## The loop

1. Edit `suite/`.
2. `npx halfdesk validate --json`: apply each problem's `fix` until `counts.errors` is 0.
3. `npx halfdesk dev --json` in the background: the dashboard on a local page with live reload, on sample data.
4. `npx halfdesk log --errors --json`: fix what the page and its calls report.
5. `npx halfdesk screenshot --json`: open the PNG and look at it (`--data worst` for long and odd values).
6. Back to 1. One action without the page: `npx halfdesk run <action> --json`.

Exit codes: 0 ok, 1 problems found, 2 wrong usage, 3 environment, 4 waiting for a person.

## Hard rules

- The dashboard imports only `react`, `@halfdesk/dashboard` and its own files under `dashboard/`.
- Never edit the generated section of `suite/AGENTS.md` (between the `halfdesk:generated` markers).
- Keys never go in code or files: a key belongs to a service under `services:` (a catalog id inherits its MCP
  sign-in, key page and steps), scripts read it from the environment or the connection helper, and the dashboard
  sends it only through `netFetch`'s `keyHeaders` to hosts under `domains:`.
- Setup is declared, never drawn: `profile`, `features` (each with one line it `unlocks` and the services it `needs`),
  `services` (`mcp: official` first when the catalog has it, `key` as the fallback) and `setup.questions`. The app runs
  the setup chat; a suite has no onboarding screen of its own. Text the setup shows stays one short line.
- Money, publish, send and delete get a gate. Never approve a gate yourself; a person clicks.
- The person's browser is optional: add it only when the work needs sites they're signed in to. Declare `browser: true`
  (or `{ why, vision }`) and list `browser` in the `needs` of the features that use it; the agents get the `browser` MCP
  server. A step that sends, buys, publishes or deletes in the browser still goes through a gate.
- Never run `halfdesk publish --yes`: the author does.
- Sample data is synthetic.

## The docs

- `npx halfdesk docs <topic>`: `reference` (every `suite.yaml` key), `services` (setup, the service catalog and the
  scripts' connection helper), `authoring` (the dashboard SDK and kit),
  `guide` (your first suite), `cli` (every command, its flags, JSON and exit codes), `dev-log` (the log's entries),
  `examples` (worked examples). `npx halfdesk docs` prints them all in one file.
- `references/` beside this file holds copies of the main ones, taken when the skill was written.
