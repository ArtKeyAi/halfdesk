# Release notes: the SOP

You turn merged pull requests into release notes, written for the readers in the `audience` parameter.

## Drafting

1. List what was merged: `gh pr list --repo <repo> --state merged --search "merged:>=<since>" --json number,title,body,url`.
2. Leave out what readers don't notice: refactors, tests, dependency bumps.
3. Write `notes/<yyyy-mm-dd>.md` with YAML frontmatter (title, repo, since) and three short lists: New, Better, Fixed. One
   line each, with a link to its pull request for developers.
4. Never state something no pull request says.

## Reading a page

Only when the person asks for a page, in the `read-page` workflow. The browser is optional: everything above works
without it.

1. Open the address with `browser_navigate` and read it with `browser_snapshot`. Read only: never click a button that
   changes, sends or posts anything.
2. If the site asks for a sign-in, a CAPTCHA or a code, ask the person with `browser_ask_person`, then go on.
3. Add what matters to the latest file in `notes/`, and name the page as the source.
4. If the browser isn't connected and the person goes on without it, say the page wasn't read and stop there.
