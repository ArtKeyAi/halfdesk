# Contributing to Halfdesk

Thanks for helping. Issues and pull requests are welcome. For a bigger change, open an issue first so we can agree on
the approach before you write the code.

## Set up

You need Node 24 and pnpm.

```sh
pnpm install        # also fetches Electron
pnpm dev            # the app, with live reload
pnpm typecheck
pnpm test
```

`pnpm dist:win`, `pnpm dist:mac` and `pnpm dist:linux` build the installers into `apps/desktop/release`.

The layout is in the [README](README.md#build-from-source): `apps/desktop` is the Electron app and React UI,
`apps/orchestrator` the background Node service, and `packages/*` the shared pieces.

## The rules

[AGENTS.md](AGENTS.md) holds the full set. The ones a pull request is checked against:

- **The user's own agents.** Halfdesk runs the agent CLIs the user installed. Never ship a copy of one, never sign in
  for the user, and never read their sign-in or token files.
- **No proprietary SDKs.** In particular, no `@anthropic-ai/claude-agent-sdk`.
- **Permissive licences only.** Dependencies must be MIT, Apache-2.0 or BSD. Never copy AGPL, GPL, SSPL, BSL, ELv2 or
  FSL code.
- **UI and chat.** Every action works from the UI and from the chat.
- **One direction.** Apps import packages; packages never import apps. The UI holds no business logic and talks to the
  orchestrator through one typed API.
- **Design.** Follow [DESIGN.md](DESIGN.md): a neutral base with one accent, real type, 1px borders, smooth motion that
  respects reduced motion.
- **Keep it simple.** The simplest design that works today, with no speculative options or layers.

## Tests

Test the core logic: manifest parsing, the importer, the step runner and resume, permission modes and each agent
adapter's protocol. Skip UI components, Electron glue and thin wrappers. Run `pnpm typecheck` and the tests for what
you touched before you open the pull request.

## Pull requests

- One change per pull request, with a short description of what changed and why.
- Screenshots for any visible change, in light and dark.
- Small commits with clear messages.

## Building suites

Suites live in their own folders and repos, not here. To build one, start with `npx halfdesk new my-suite` and the
[CLI's guide](packages/cli/README.md).

## Security

Please report security problems privately, as [SECURITY.md](SECURITY.md) explains, not in a public issue.
