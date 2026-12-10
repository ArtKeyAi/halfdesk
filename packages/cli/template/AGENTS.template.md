# __SUITE_NAME__: building a Halfdesk AI Suite

This project builds an AI Suite for Halfdesk, the desktop app that runs suites on the user's own agents. These
instructions are for you, the coding agent. The suite itself is `suite/`: that folder is what's validated, packed and
imported, and `suite/AGENTS.md` is its SOP (the instructions the suite's orchestrator follows at run time), not
instructions for you.

```
AGENTS.md, CLAUDE.md   for you (this file)
README.md              for people
package.json           the halfdesk CLI, and the npm scripts validate, dev and pack
.claude/, .agents/     the halfdesk-suite skill
suite/                 the AI Suite: suite.yaml, AGENTS.md (the SOP), scripts/, data/, dashboard/
.halfdesk-dev/        the dev log, the app's log and scratch files (git-ignored; never edit)
```

## Start here

1. If `node_modules/` is missing, run `npm install` (it installs the `halfdesk` CLI this project uses).
2. Read `suite/suite.yaml` and `suite/AGENTS.md`: what the suite keeps, what it can do, and how its runs work.
3. Before you change `suite.yaml`, read the keys you touch in `npx halfdesk docs reference`. Before you change the
   dashboard, read `npx halfdesk docs authoring` (the SDK, the kit, the page pattern and the style rules): a
   dashboard is the field's own product, not a generic admin page.
4. Run `npx halfdesk validate --json` once, so you start from green.

## The loop

Every command is non-interactive, takes `--json` (one JSON object on stdout) and ends with a stable exit code: 0 ok,
1 problems found, 2 wrong usage, 3 environment, 4 waiting for a person.

1. **Edit** `suite/`: `suite.yaml`, the scripts, the dashboard.
2. **Check:** `npx halfdesk validate --json`. Each problem has `file`, `line`, `message` and `fix`: apply the fix,
   then run it again until `counts.errors` is 0. `--no-dashboard` skips the slower dashboard checks while you work on
   `suite.yaml`.
3. **Run it:** `npx halfdesk dev --json` serves the dashboard on a local page with live reload, on the suite's sample
   data. It prints one line with the URL, then keeps running: start it in the background.
4. **Read the log:** `npx halfdesk log --errors --json` (everything: `npx halfdesk log --json`). Every SDK call,
   request, action, gate, error and console line of the page is there. Fix what it shows.
5. **Look:** `npx halfdesk screenshot --json` writes a PNG of a page (`--page <id>`, `--data worst` for long and odd
   values). Open the file and look at it.
6. **Fix** and go back to 1. One action without a page: `npx halfdesk run <action> --json`.

When the person tries it in the app (`npx halfdesk open`), read what they see with `npx halfdesk log --app --json`.

## Rules

- **Dashboard imports:** only `react`, `@halfdesk/dashboard` and relative files under `suite/dashboard/`. No npm
  packages and no Node APIs: the app's build refuses them.
- **Never edit the generated section** of `suite/AGENTS.md` (between `<!-- halfdesk:generated -->` and
  `<!-- /halfdesk:generated -->`): the app rewrites it from `suite.yaml`.
- **Keys never go in code or files.** A key belongs to a service under `services:` (a catalog id, such as `resend`,
  inherits its MCP sign-in, key page and steps; `npx halfdesk docs services` lists them). Scripts read it from the
  environment or through `scripts/lib/services.mjs`, and the dashboard names it in `netFetch`'s `keyHeaders`, with its
  host under `domains:`. In `dev` keys are placeholders unless the person writes `.halfdesk-dev/keys.env` themselves.
  Don't read or write that file.
- **Setup is declared, never drawn.** `profile`, `features` (each with one line it `unlocks` and the services it
  `needs`), `services` (`mcp: official` first when the catalog has it) and `setup.questions`: the app runs the setup
  chat from them. Never build an onboarding page in the dashboard, and keep every line the setup shows short.
- **Gates:** anything that spends money, publishes, sends or deletes gets a gate (`gate: { kind: money | publish |
  send | delete, label }`), and its keys are listed on that action alone. A quick action can't be gated.
- **Never approve a gate yourself.** A gated action waits for a person's click on the dev page or in the app. No
  command approves it; don't try to get around that.
- **Never run `npx halfdesk publish --yes`.** It sends the suite to the Halfdesk team for review in the author's name:
  the author runs it. You may run `publish` without `--yes` to see what it would send.
- **Data is synthetic.** Sample rows in `suite/data/` are made up; never put real people's data in the project.
- **Don't edit** `node_modules/`, `.halfdesk-dev/` or the skill's `references/` (copies of the CLI's docs).

## The safety model

The app enforces what `suite.yaml` declares; the person confirms it when they import the suite:

- **Gates** stop an action (or a subagent) until the person approves it, every time.
- **Keys** live in the person's keychain. A key reaches only what it's declared for, and a reserved key (on a gated
  action) only that action, after its gate.
- **Domains:** the dashboard's `netFetch` sends a key only to the hosts under `domains:`.
- **Changes that touch safety wait for a click:** in the app's developer mode, a save that adds a gate, a key, a
  domain or an MCP server, or changes an action's script, waits in the app's review. Dashboard, data, SOP and workflow
  edits apply at once.

## Done

The suite is done when:

- `npx halfdesk validate --json` reports no errors, and every warning is understood;
- `dev` shows every page without errors in `npx halfdesk log --errors --json`, on `demo`, `empty` and `worst` data;
- a screenshot of each page looks right;
- each action runs (`npx halfdesk run <action>` for an ungated one), and each gated one waits for a click;
- `README.md` says what the suite does.

## Docs

- `npx halfdesk docs`: everything in one file. One topic: `npx halfdesk docs reference` (suite.yaml), `authoring`
  (the dashboard SDK and kit), `guide` (your first suite), `cli` (the commands), `dev-log` (the log's entries),
  `examples` (worked examples).
- The skill in `.claude/skills/halfdesk-suite/` has the same docs in its `references/`.
