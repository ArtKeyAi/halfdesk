# Your first AI Suite

An AI Suite is a folder Halfdesk imports and runs: a `suite.yaml` (what it keeps and what it can do), an `AGENTS.md`
(the SOP its orchestrator agent follows), scripts for its actions, and a React dashboard that is the suite's own app.
This guide goes from nothing to a suite running in the app, with the `halfdesk` CLI. Every step works the same when a
coding agent (Claude Code, Codex, OpenCode, Antigravity) does it for you: tell it what you want, and the project's
`AGENTS.md` teaches it the rest.

## What you need

- **Node.js 22.12 or newer.**
- **Halfdesk**, for the last steps (trying the suite in the app). Everything before works without it.
- **Edge or Chrome**, for `halfdesk screenshot` (Edge comes with Windows).

## 1. Make the project

```sh
npx halfdesk new leads-desk
cd leads-desk
```

`new` writes the project and runs `npm install`, which puts the CLI in the project:

```
leads-desk/
  AGENTS.md, CLAUDE.md     instructions for a coding agent
  README.md                for people
  package.json             the halfdesk CLI
  tsconfig.json, .vscode/  types and suite.yaml completion in your editor
  .claude/, .agents/       the halfdesk-suite skill, for every coding agent
  suite/                   the AI Suite: what's validated, packed and imported
    suite.yaml             a leads collection, two actions, one workflow
    AGENTS.md              the suite's SOP (for its orchestrator, not for you or your coding agent)
    scripts/               the actions' scripts
    data/leads/            sample leads (made up)
    dashboard/             App.tsx and pages/Home.tsx
```

Everything above `suite/` is for building the suite; only `suite/` goes into the app. `--example seo` (or `sales`,
`blog`, `sample`) starts from a worked example instead.

## 2. Look at it

```sh
npx halfdesk dev
```

Open the address it prints. The dashboard is the starter's sales pipeline, on the sample leads, in the app's own frame
runtime, compiled exactly as the app compiles it. In the bar above it:

- **Data** switches between `demo` (the suite's own sample data), `empty` (no rows) and `worst` (long names, huge
  numbers, right-to-left text): every page must hold up in all three.
- **Score leads** runs a quick script action and shows its result.
- **Send follow-up** (on a qualified lead) is gated: it waits in an approval sheet until you click Approve.
- **Qualify new leads** starts a workflow. In `dev` no agent runs: the run is simulated, so you can see how the page
  shows it.

`dev` works on a copy in `.halfdesk-dev/work/`, so nothing you click changes `suite/`. Everything the page does is
logged to `.halfdesk-dev/dev-log.jsonl`.

## 3. Change it

Add where a lead came from. In `suite/suite.yaml`, under `collections.leads.fields`:

```yaml
      source: { type: choice, title: Source, options: [referral, website, event] }
```

Then show it in `suite/dashboard/pages/Home.tsx`, in the table's `fields`:

```tsx
fields={['company', 'contact', 'stage', 'source', 'value', 'score']}
```

The page reloads as you save. Now check it the way the app will:

```sh
npx halfdesk validate
```

A mistake comes back with its file, line and fix. For example, `type: choise` gives:

```
suite.yaml:23  error  manifest  collections.leads.fields.source.type: Invalid option: expected one of "text"|"longText"|…
  Fix: Set collections.leads.fields.source.type to one of: text, longText, number, toggle, choice.
```

`npx halfdesk docs reference` describes every key `suite.yaml` takes.

## 4. Connect a service

People set your suite up in one short chat that the app runs: it reads their website, asks which features they want,
connects the services those features need, and asks a few preferences. You don't draw any of it; `suite.yaml` says
what to ask. The starter already does:

```yaml
features:
  - id: follow-ups
    title: Send follow-ups
    unlocks: Follow-ups go out from your address once you approve them.
    needs: [resend]

services:
  resend: { mcp: official, key: RESEND_API_KEY }
```

`resend` is in the service catalog (`npx halfdesk docs services` lists it), so the connect card already has
everything: **Sign in with Resend** (its official MCP server) first, and **Use an API key instead** with the exact key
page, short steps and a check that the key works. A service outside the catalog gives its own `title`, `link` (the
exact page where people make the key) and `steps`.

A key never goes in a file. The script reads it through the connection helper the starter ships,
`suite/scripts/lib/services.mjs`, which works whichever way the person connected:

```js
import { connect } from './lib/services.mjs';

const resend = await connect('resend', { wait: false });
if (resend?.via === 'mcp') {
  // Signed in: call one of Resend's MCP tools through Halfdesk, with resend.call(tool, args).
} else if (resend?.via === 'key') {
  // A key: call Resend's API with resend.keys.RESEND_API_KEY.
}
```

With `wait: true` (the default), the app pauses the run, asks the person to connect it in a popup with a notification,
and carries on once they have. In `dev`, nothing is connected until you write `RESEND_API_KEY=…` into
`.halfdesk-dev/keys.env` yourself (it's git-ignored; a coding agent in the project can read it). The **Setup** link in
the dev bar shows the setup chat people will get.

To keep a key from everything but one gated action, list it under that action's `keys:`: only that action gets it,
after its gate is approved. The dashboard reaches an API through `netFetch`, naming the key in `keyHeaders`; the key's
value never enters the dashboard, and it's sent only to hosts listed under `domains:`.

## 5. Check it all

```sh
npx halfdesk validate                     # suite.yaml, files, scripts, setup, gates, keys, secrets, the dashboard, the package
npx halfdesk log --errors                 # what failed on the dev page
npx halfdesk screenshot --data worst      # a PNG of the home page, with the hardest data
npx halfdesk run score-leads              # one ungated action, without the page
```

It's ready when `validate` has no errors, the log has none on `demo`, `empty` and `worst`, and the screenshots look
right.

## 6. Open it in the app

```sh
npx halfdesk open
```

Halfdesk asks you to confirm, then imports `suite/` through its review, where you see its keys, domains, gates and
scripts before anything runs. Then developer mode is on:

- each save in `suite/` is pulled in, and the dashboard reloads;
- a save that adds a gate, a key, a domain or an MCP server, or changes an action's script, waits in the review for
  your click;
- the Developer panel shows the dashboard's calls, requests, gates and errors, and the app writes the same entries to
  `.halfdesk-dev/app-log.jsonl` (`npx halfdesk log --app`), so your coding agent sees what you see.

## 7. Share it

```sh
npx halfdesk pack
```

writes `leads-desk-0.1.0.dsuite`, the app's own export format: every file with its hash, no data and no keys. Anyone
can import it in Halfdesk (Import → a file).

To list it on the marketplace, send it for review:

```sh
npx halfdesk publish --tagline "A small sales pipeline" --category sales --author "Your name"
```

It checks everything and shows what it would send: the suite without its data, context, `rules.md` or
`preferences.md`, the listing and any `--screenshot`s. Run it again with `--yes` to send it. The Halfdesk team checks
every suite before it's listed, the same queue as the app's Send for review; add `--email` if you'd like a reply.

## With a coding agent

Open the project in your agent and say what you want: "Add a page for won deals with a chart of value by month", "Add
an action that imports leads from a CSV". The agent reads `AGENTS.md` and the `halfdesk-suite` skill, then works in a
loop: edit, `validate --json`, `dev`, `log --errors --json`, `screenshot`, fix. Every command answers in JSON with a
fix the agent can apply.

Two things it never does on its own: approve a gate (a gated action waits for your click, in `dev` and in the app),
and publish (`publish --yes` sends the suite in your name, so you run it).

## If it needs your browser (optional)

Most suites never need this. For one that works on websites where you're signed in (a marketplace, a supplier portal), add
`browser: true` to `suite.yaml`. Its agents can then use your own Chrome, Edge or Brave through Halfdesk's browser extension,
in a tab group named after the suite, with nothing to approve per click.

- List `browser` in the `needs` of the features that use it. People are asked to connect their browser only when they
  pick one, and can always choose Later. Setup walks them through it once: add the extension, then a test.
- `npx halfdesk dev` shows that step in **Setup**, in the dev bar.
- `npx halfdesk new <folder> --example release-notes` starts from a suite whose browser feature is off by default.
- `npx halfdesk docs reference` has the details (`browser`), and `npx halfdesk docs authoring` how to keep sending,
  buying and publishing behind a gate.

## Next

- `npx halfdesk docs authoring`: the dashboard SDK, the kit and how a dashboard should look.
- `npx halfdesk docs reference`: every `suite.yaml` key.
- `npx halfdesk docs examples`: the worked examples, and what each shows.
- `npx halfdesk docs cli`: every command, its flags, JSON and exit codes.
