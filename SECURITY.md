# Security policy

## Reporting a problem

Please report security problems privately through
[GitHub's vulnerability reporting](https://github.com/ArtKeyAi/halfdesk/security/advisories/new), not in a public
issue, discussion or pull request.

Include what you can:

- what the problem is and what an attacker could do with it;
- the steps to reproduce it, or a proof of concept;
- the Halfdesk version and your operating system;
- the agent involved, if any (Claude Code, Codex, Antigravity, OpenCode or another).

We'll confirm we received it, keep you posted while we fix it, and credit you in the advisory unless you'd rather not
be named.

## What's in scope

- The Halfdesk desktop app and its background service (this repository).
- The suite format and how the app installs, imports and runs suites: gates, the MCP proxy, sandboxed dashboards,
  package signatures.
- The `halfdesk` CLI.
- The update and marketplace service at `api.halfdesk.io`.

A problem in a third-party agent CLI, MCP server or AI provider belongs with its maker. Tell us too if Halfdesk makes it
worse.

## Supported versions

Security fixes go into the latest release. Halfdesk updates itself, so keep it current.
