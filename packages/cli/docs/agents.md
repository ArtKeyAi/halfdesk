# How a coding agent works with the halfdesk kit

Most AI Suites are built by a person directing a coding agent (Claude Code, Codex, OpenCode, Antigravity). Everything
in the kit is made for that agent to read and operate: the project tells it what to do, every command answers in JSON
with a fix, and the dev page writes a log it can read.

## What the agent reads

- **`AGENTS.md`** at the project's top (and `CLAUDE.md`, which points to it): the loop, the commands, the rules, the
  safety model and what "done" means. `halfdesk new` writes it.
- **The `halfdesk-suite` skill** in `.claude/skills/` and `.agents/skills/`: the same loop and rules, short, with copies
  of the reference docs in `references/`. `halfdesk skill add` adds or updates it.
- **The docs:** `halfdesk docs` prints everything in one file (`llms-full.txt`); `halfdesk docs <topic>` prints one
  part: `reference`, `services`, `authoring`, `guide`, `cli`, `dev-log`, `agents` or `examples`. `--path` gives the file instead.

The suite's own `suite/AGENTS.md` is not for the coding agent: it's the suite's SOP, which the suite's orchestrator
follows when the suite runs in the app.

## The contract every command keeps

- **Non-interactive.** Nothing waits for input.
- **`--json`** prints one JSON object on stdout: `ok`, `command` and the command's fields (`halfdesk docs cli` lists
  them). `dev` prints one line once it's ready, then keeps running.
- **A failure** that isn't a finding is `{ ok: false, command, error: { code, message, fix } }`.
- **A finding** (from `validate`, `pack` and `publish`) is `{ severity, check, file, line, column, message, fix }`:
  `file` is relative to the suite folder, and `fix` is always a sentence that says what to change.
- **Exit codes:** `0` ok, `1` problems found, `2` wrong usage, `3` environment (no suite, no browser, a port in use,
  a missing tool), `4` waiting for a person (a gate, or `publish` without `--yes`).

## The loop

1. Edit `suite/`.
2. `halfdesk validate --json`: apply each problem's `fix`, again until `counts.errors` is 0. `--no-dashboard` is
   faster while only `suite.yaml` changes.
3. `halfdesk dev --json`, in the background: the dashboard on a local page, live, on the suite's sample data
   (`--data empty` or `worst` for the hard cases).
4. `halfdesk log --errors --json`: what failed on the page (frame errors, failed calls and actions, refused
   requests, failed builds). Without `--errors`, everything; `--type`, `--since` and `--tail` narrow it.
5. `halfdesk screenshot --json`: a PNG of a page; open it and look.
6. Fix, and go back to 1. `halfdesk run <action> --json` runs one ungated action without the page.

When the person tries the suite in the app (`halfdesk open`, developer mode), the app writes what they see to
`.halfdesk-dev/app-log.jsonl`: `halfdesk log --app --json` reads it.

## What an agent never does

- **Approve a gate.** A gated action waits for a person's click on the dev page or in the app. No command approves
  one, and the agent doesn't look for a way around it. (On the dev page this is a convention, not enforcement: a local
  page can't tell a click from a script. The app's gates are the real ones.)
- **Run `halfdesk publish --yes`.** It sends the suite to the Halfdesk team for review, in the author's name. The
  agent may run `publish` without `--yes` to show what would be sent.
- **Write a key's value anywhere.** Keys are declared in `suite.yaml` and read from the environment. In `dev` each key
  is a placeholder unless the person writes `.halfdesk-dev/keys.env`. A coding agent can read that file, so a
  person who keeps real keys there accepts that; the agent never reads or writes it.
- **Edit the generated section** of `suite/AGENTS.md`, `node_modules/`, `.halfdesk-dev/` or the skill's
  `references/`.
