# Tracking

A running log of progress and decisions. Newest entries at the bottom of the log.

## Now

- **One website: halfdesk.io, from `halfdesk website\web`; the server's old `site\` is gone** (2026-12-13,
  `suites\_fixes\website-migration-brief.md`; your words: "remove the old website next to the server and migrate to the
  next js website in the halfdesk website folder"). The website already had every page and address of the old site
  (`/suites`, `/suites/<slug>`, `/publishers/<handle>`, `/download`, sitemap, robots); it gained what the old one still
  did better (each category's own title and canonical, a Try again that fetches again, 404s for missing suites, the
  download test and the worst-case API). The app's links already point at halfdesk.io. The server README's "Removing
  the old site" has the steps for the server, if a copy still runs there. Status:
  `suites\_fixes\status\website-migration.md`.

- **M9, a chat that does more and asks less: on `main`, not in an installer release yet** (2026-12-10,
  `suites\_fixes\m9-chat-brief.md`; your words: "The app chat is locked in Manual. fix that it should be exactly like
  the rest of the stuff", "About 25 actions always show a confirm card, make those as minimum as possible", "allow
  choosing model and thinking level on chat make it looks good like the picture", "make it able to do small tasks or
  tasks without available subagent itself it shouldn't always be about subagents even in building the suit", "add all
  options from More freedom and commands", and earlier "focusing in the user accepting ever single thing is so
  annoying").
  - **How much should Halfdesk ask?** In Settings, `/ask` and each suite's settings. **Only for risky things** (the
    default) asks only before spending money, sending or publishing, deleting your data for good, installing software,
    keys and sign-ins, and safety changes; everything else runs at once with a "Done · Undo" line. **Everything** is the
    old behaviour. **Nothing** is full auto, gates included, with a "Full auto" badge. Dashboards, other agents and
    dashboard-started turns still can't escalate, keys still go only through the secure card, and a new Marketplace
    suite added from the chat still starts in Manual. The card decisions, method by method, are in
    `docs/milestones/M9.md`.
  - **The app chat has a mode** (Manual, Accept edits, Auto) in the composer bar, remembered per chat; Only risky
    implies Accept edits. A suite's chat shows and changes the suite's mode.
  - **Always allow** on the cards that remain and on agent permission prompts (chats and runs), per suite or for the
    app chat, by kind of action or by tool and a command's first words (a chained command never matches), listed as
    "Allowed without asking" with Remove.
  - **One card for a plan:** the chat proposes several risky calls on one plan card (`plan_propose`), and calls that
    ask in the same reply join one plan card by themselves; Approve all runs exactly those calls.
  - **Model and thinking level** per chat, from a menu shaped like Claude desktop's (Default badge, 1–4 keys, Effort,
    More models with Automatic).
  - **Small things directly:** the chat answers, edits or runs one command itself, and a suite chat's own edits are
    kept as one change with Undo (safety changes still wait in a review). The run orchestrator does small steps itself
    and delegates only when a subagent fits or the work is long or parallel; imports no longer invent a helper
    subagent, and a workflow with no subagents stays solo.
  - **Commands and more:** `/run`, `/task`, `/schedule`, `/suite`, `/new`, `/mode`, `/model`, `/effort`, `/ask`,
    `/undo`, `/status`, `/approve`, `/connect`, `/help`; @mentions of suites, files, records and runs; files and images
    by paperclip, drop or paste (images reach Claude, Codex, Antigravity and the model engine as images); buttons after
    an answer; a live progress card for runs the chat starts, and a notification when one ends.
  - **Checked** on a test instance built from `main` (screenshots in `suites\_fixes\m9-shots\`).

- **Browser ready: your main browser, nothing to copy, ready for the Chrome Web Store: on `main`, not in an installer
  release yet** (2026-12-12, `suites\_fixes\browser-ready-brief.md`; your words: "ok we will use our extension but
  make sure it works as i asked", "are you sure that half desk now is using the main user browser ?", "don't make using
  browser is a must … just give it helpfull hints for usecases").
  - **Automatic is your default browser** (Windows reads the https choice; macOS and Linux their own setting), Brave
    included. Brave on Windows reads Chrome's registration, checked live; Vivaldi, Opera and Arc aren't supported
    (broken or missing tab groups, Arc ends this month). A default Halfdesk can't use (Firefox, Safari) gets one plain
    line, then an installed supported browser.
  - **Ready to publish:** the store id is one line (`BROWSER_STORE_IDS`); Install becomes Add to Chrome, Edge or Brave
    and opens the store in that browser. The walk-through with every field's text, the images and the zip are in
    `suites\_fixes\reports\extension-publish.md`; the website's privacy page has the extension section (pushed, not
    deployed).
  - **When a site needs you** (sign in, a CAPTCHA, a code), the agent asks through Halfdesk: the popup says what to do
    and in which tab group, you do it and press Done, and the run goes on. In a chat it asks there with a Done button.
  - **Background tabs:** screenshots of an idle background tab never answered (checked in a visible browser); the
    extension now paints the tab for its screenshot, without bringing it forward. A page's text over 30,000 characters
    is cut with a note, and agents are told their tab isn't the one you see.
  - **A chat that needs the browser** shows the setup card and goes on by itself once it's connected, and its browser
    clicks ask nothing, as in runs.
  - **Checked** on test instances with throwaway profiles (Brave, Edge, Chrome's program, Playwright's Chromium), never
    your browsers: the three scenarios, a scheduled run, two profiles, the store flow with a fake id. Screenshots in
    `suites\_fixes\browser-ready-shots\`.

- **M12, the browser with no code to copy: on `main`, not in an installer release yet** (2026-12-10,
  `suites\_fixes\m12-browser-brief.md`; your words: "find a way to not make the user copy the token he should just
  install the extension then do the fixes and test", and earlier "we need no approval clicks").
  - **Halfdesk's own browser extension** (`packages/browser-extension`), a fork of Playwright's 0.7.0 (Apache-2.0,
    credited). Microsoft's extension asks Allow on every connection without its token and remembers nothing, so it
    couldn't be one click ever. Ours pairs with the app by itself through Chrome Native Messaging
    (`io.halfdesk.browser`, registered per user for Chrome and Edge, and by the Windows installer): you add the
    extension and it connects, nothing to copy. A secret made per install stays in the keychain and the extension's
    memory; it's renewed after any connection that fails. A small `pnpm patch` makes Playwright MCP open our extension
    (and the profile you're in instead of always `Default`).
  - **The stepper is Install → Test**: "Load the Halfdesk extension" (the extension's folder, three steps) until it's
    in the Chrome Web Store, then Add to Chrome. It ticks itself off when the extension says hello. "Use a connection
    code instead" stays as a quiet fallback for when native messaging is blocked.
  - **Just in time:** a run or chat that needs the browser while it isn't connected waits ("Waiting for your browser"),
    with the popup and a notification, and goes on by itself once it is, also when the browser stops answering
    midway. The setup chat shows the browser card next to the service cards, and the checklist "Connect your browser".
  - **New tabs a page opens** go into the suite's tab group (M10 opened them in the same tab), and your own tab stays in
    front.
  - **The Browser test suite** (`suites\browser-test\`, packed to `suites\_publish\browser-test\`, local only) for
    your real-Chrome test: a page, clicks by element and position, a form, an upload, two tabs, and a signed-in page's
    title.
  - **Checked** on a test instance with Playwright's Chromium and a throwaway profile (never your Chrome): load the
    extension → paired by itself in seconds → Test opened a "Halfdesk" group; a run with the extension removed waited
    with the popup and resumed by itself within 4 s of adding it back, then passed all six steps; the setup chat and
    checklist showed and cleared the browser; every step stayed in the suite's group. Screenshots in
    `suites\_fixes\m12-shots\`. Not published to the Chrome Web Store (it needs your developer account:
    `packages/browser-extension/PUBLISHING.md`).

- **M11 (the app), setup that isn't a wall of text: on `main`, not in an installer release yet** (2026-12-10,
  `suites\_fixes\setup-onboarding-plan.md`; your words: "maybe the user just want to drop a website link to get the
  context wouldn't it be easier if its like a chat", "if there is an mcp with oAuth we should always do the mcp over the
  apikey", "make it a popup to like the current one for faild auth and make it give a notification", "the auto or
  manual options when install its not very understandable"). Session B owns the `suite.yaml` format and the kit,
  Session C moves the five suites.
  - **Install** from the Marketplace goes straight to AI Suites: the row's ring shows Downloading with its percent,
    Checking, Setting up and Ready (Cancel on hover, Try again on failure), with no review and no mode question. What it
    can do shows on its Marketplace page first. Every suite starts on **Only for important things**.
  - **"How much should it check with you?"** replaces "How much should Halfdesk ask?": Before anything it does, Only
    for important things (the default), Never ("Never asks" badge). First in a suite's settings; `/ask important`.
  - **The setup chat** shows on a suite's first open: drop a website link for a profile card (Looks good / Edit), pick
    features (recommended ones on), connect what they need (several cards at once), answer a few quick replies, and an
    optional first result. Later on every step, Skip setup, "3 of 5 · about 1 minute left", answered steps never asked
    again. **Continue setup** sits on the suite's row, in its header and above its chat; dashboards get
    `<SetupChecklist/>` ("Setup · N things left") and `useSetup()`. The profile is kept once in Environment →
    **About you** and reused by every suite.
  - **The connect card:** Sign in with <service> first (MCP OAuth), the API key as the fallback with the exact key page
    (built from your own site address when it needs one), short steps, a secure field focused again when you come back,
    an instant check ("Connected as …"; a refused key isn't kept), and Later.
  - **Just in time:** a run that needs a service it isn't connected to waits ("Waiting for ElevenLabs") instead of
    failing, a popup and an OS notification ask for it, and it goes on by itself once connected. The MCP proxy answers a
    refused sign-in with a typed needs-sign-in, scripts reach services through Halfdesk (`HALFDESK_SERVICES_URL`), and
    the service catalog ships in the app and refreshes from `api.halfdesk.io`.
  - **Checked** on a test instance of this build against a local marketplace (screenshots in
    `suites\_fixes\m11-a-shots\`): install ring, the whole setup chat, the connect card, the popup with its
    notification and the run going on, Settings, About you and every Continue setup. Not checked live: MCP sign-in and
    key checks (the catalog's entries are still Session B's), a scheduled run waiting, the proxy's 401 path.

- **M10, suites drive your own logged-in browser: on `main`, not in an installer release yet** (2026-12-10,
  `suites\_fixes\m10-browser-brief.md`; your words: "we need it to use the user profile to use the user's login / and
  we need no approval clicks / and we need it to be mentioned for the builders that they can build it in the suite
  maybe a flag on the suit.yaml / and we need the user to be easy to install and allow and if the agent needs it and
  the extension is not install we need it to get in a nice and easy to use component to install and active").
  - **`browser:` in `suite.yaml`** (`true`, or `{ why, vision }` for clicks by position). Validated, in the reference
    and schema, and a pinned safety setting: gaining it waits for your confirm.
  - **Playwright MCP 0.0.86 (Apache-2.0) ships inside the app** and runs with the app's own binary as Node. Every
    agent reaches it as the MCP server `browser` through Halfdesk's proxy, in a tab group named after the suite, with
    your Chrome or Edge profile's logins. Nothing asks per click; the prompts send sending, buying, publishing and
    deleting through the suite's gates or `ask_approval`, forbid cookies, passwords and other tabs, and the tools that
    could reach cookies are hidden.
  - **Setup, the moment it's needed:** a three-step stepper (add the extension, paste its token once into a field that
    goes straight to the keychain, test) under Connect's Browser row, in the chat's setup card, in a run card whose
    browser stopped connecting, and in Settings → Browser (browser and profile, Disconnect, used by). A run waits for
    it, or runs without it if you choose.
  - **Import review and Marketplace** say "Uses your browser, with your logins"; the docs, guide and skill cover it.
  - **Checked** on a test instance with Playwright's Chromium and a throwaway profile (never your Chrome): the stepper
    end to end, and a run that clicked by element and by position, uploaded a file and used two tabs (37 s, no
    approval clicks). Screenshots in `suites\_fixes\m10-shots\`; plan and findings in `docs/milestones/M10.md`.
  - **Your own browser, quietly:** the profile is Automatic, the one you browse with (or one you pick); agents work in
    the background (nothing comes to the front), and each suite keeps one tab group between runs. This runs on
    playwright-core's 1.66 beta (pinned for `@playwright/mcp` 0.0.86), whose focus emulation keeps a background tab
    rendering, so clicks don't stall; in the agents' tabs a link that would open a new tab opens in the same tab.
  - **The Marketplace server** passes its 28 tests on Postgres against these packages, and publishes a suite with
    `browser:` with `permissions.browser` in its listing.

- **Send for review replaces owner publishing, in the app, the chat and `halfdesk publish`: on `main`, not in an
  installer yet** (2026-12-06, `suites\_fixes\app-submit-brief.md`; your words: "i don't like that a normal user will
  see publishing i am ok with him have the way to publish and it goes to me in request but not liking that he have the
  way to add keys i think its confusing").
  - **Gone from the app:** Settings → Publishing (admin token, Make a key, Use an existing key), New publisher, Hide
    review, the chat's `market_publish`, `market_publishers`, `market_create_publisher`, `market_hide_review` and
    `market_useSigningKey` (the secure signing-key card). The orchestrator no longer reads `market:admin-token` or
    `market:signing-key`; it deletes neither, since the keychain may hold the only copy of the official private key.
    `OFFICIAL_KEYS` and the signature check on install stay.
  - **Send for review** ("Send for review…" in a suite's menu; "Send for review" beside the Marketplace's search):
    slug, category, tagline (140), description from `suite.yaml`, what's new, screenshots from the suite folder with
    captions, credits, source link, your name (remembered on this computer), an optional email only the Halfdesk team
    sees, and a note. It sends `POST /v1/submissions`. "Sent for review. The Halfdesk team checks every suite before
    it's listed."
  - **Receipts:** each suite's last submission is kept in `<data>/market/submissions.json` and shown as "In review",
    "Published" (with its page) or "Not accepted" (with the reason): in the suite's menu, the dialog and a "Sent for
    review" list at the end of the Marketplace home. Receipts still in review are read again when the suite or the
    Marketplace opens, never on a timer; one that can't be read keeps its status.
  - **Chat:** `market_submit_preview`, `market_submit` (a confirm card first) and `market_submissions`.
  - **What a submission leaves out:** data, the suite's context, `rules.md` (learned rules) and `preferences.md` (your
    taste settings), and a literal secret stops it.
  - **Decision: Export keeps `rules.md` and `preferences.md`,** with or without data, as it keeps the context. An Export
    is your suite as you made it, for another computer of yours or someone you hand it to; a submission is for
    strangers. Both files are app-owned (the learning loop and the dashboard's parameters write them; no suite ships
    one), and an update never removes yours when a package lacks them (they're not in the merge's base).
  - **`halfdesk publish`** packs the same way and sends the same submission to `--server` (default
    `https://api.halfdesk.io`) with `--author`, `--email`, `--source`, `--note`; `--yes` is still the go-ahead. The
    pull requests to `ArtKeyAi/awesome-suites` are gone, so every request reaches one queue. Not published to npm.

- **Halfdesk starts with the computer by default, on Windows, macOS and Linux: on `main`, not in an installer yet**
  (2026-12-04, `suites\_fixes\startup-brief.md`; your words: "now i want the app start with device startup on windows ,
  Linux and macOS").
  - **On unless you turn it off.** `startAtLogin` stays unset until you flip the switch or ask the chat. The first start
    registers it once, on a new install and over an older one where you never chose. Your off is saved as your choice,
    so it never comes back on. Older installs wrote `startAtLogin: false` on every save, so an old false counts as
    never chosen.
  - **At login it starts in the tray, with no window:**
    - **Windows:** a Run value named `app.halfdesk.desktop` starts the installed exe with `--hidden`.
    - **macOS:** a login item, and `wasOpenedAtLogin` keeps the window closed. Electron 44 dropped `openAsHidden`.
    - **Linux:** `~/.config/autostart/halfdesk.desktop` starts the AppImage file (`APPIMAGE`) or the .deb's
      `/opt/Halfdesk/halfdesk` with `--hidden`. `TryExec` makes the session skip it once the app is gone.
  - **Never for test instances, the update-test build, the update self-test or development runs.**
  - **You're told once:** while it's on, Welcome says Halfdesk starts with your computer and waits in the tray, and that
    you can turn it off in Settings. The Settings switch stays.
  - **The chat:** new tools `settings_get` and `settings_set` read and change start at login and the theme, after a
    confirm card. A dashboard's message can't change them.
  - **Uninstall:** electron-builder's uninstaller left the Run value behind, so `apps/desktop/build/installer.nsh` now
    removes it and its Task Manager entry. An update keeps both.
  - **Checked:** type-check, the desktop, chat, bridge and types tests, and a packaged test instance of this build.
    Its first start, the chat's off and Settings' on changed nothing under `Run` or `StartupApproved\Run`.

- **Release builds talk to `https://api.halfdesk.io` and trust the official key: on `main`, installer built, not
  installed** (2026-12-03, `suites\_fixes\release-wiring-brief.md`; your words: "the update url is
  https://api.halfdesk.io/updates/stable"). How to release is in `RELEASING.md`.
  - **`ac18cec`:**
    - `OFFICIAL_KEYS` trusts `7f7dc3a669b6e0ba`.
    - `MAIN_VITE_SERVER_URL=https://api.halfdesk.io` is set in CI's three build jobs and in a committed
      `apps/desktop/.env.production`. CI fails if the bundle lacks it.
    - The feed is `https://api.halfdesk.io/updates/stable/`.
    - Settings → Publishing → **Use an existing key** takes the official private key (base64 PKCS#8 or PEM) straight
      to the keychain, shows its id, and refuses any key that isn't official. A trusted key is never replaced.
    - The chat tool `market_useSigningKey` opens the same field as a secure card.
    - The token hint now names the server's real variable, `ADMIN_TOKEN`.
  - **Decision:** only the installed app uses the built-in server. Development runs and test instances use
    `HALFDESK_SERVER_URL` alone, so the suites' packaged test app never calls the real server; its Settings say
    updates and the marketplace "aren't set up in this build". The update-test build keeps its local server.
  - **The server** needs `SIGNING_KEYS={"7f7dc3a669b6e0ba":"xTQFbT76a5INaszu6odcQ5Lcy7Z73L6Vs9rZI9UYSvQ="}` in its
    `api/.env`. The server repo and the VPS weren't touched, and nothing was released or uploaded.
  - **The installer:** `C:\Users\Yossuf\dbo\apps\desktop\release\Halfdesk-Setup-0.1.0-x64.exe`, built from `eea5b13`
    (which includes Fix Open Connect's work), 174,975,545 bytes, sha256 `2f1c8af9…e17f`. Not installed.
  - **Checked:**
    - type-check and the tests for market, chat and the updater rules;
    - a local build carries the URL, and an environment value still overrides it;
    - CI is green on `eea5b13`, where all three builds logged "Built with the server https://api.halfdesk.io" and
      passed the update self-test.

- **QA fixes for the platform: on `main`, installer built, not installed** (2026-12-02, the orchestrator's brief
  `suites\_fixes\app-brief.md`, from the real-user audit of the five suites).
  - **Kit and host (`65b2a55`):** a table's row-actions column never covers data (a fade and a › button show more
    columns; narrower least widths under 1000px); Markdown tables keep words and amounts whole; ActionButton shows the
    summary with the output behind Details; running buttons say "Running <title>…"; Activity rows use the run's heading;
    the run panel starts folded; calendar-date charts stay dates; gate cards show what the action acts on, with
    "Paid action" only on money gates (action calls keep their scrubbed inputs on the gate); a run declined at a gate
    reads "Declined"; ResizeObserver notices never reach the app; file writes retry a busy rename, then write in place.
  - **Schedules (`a85719b`):** the dashboard call checker never read the actions for `schedules.propose`, so every
    action proposal was refused ("this suite has no action"). Fixed, with a test.
  - **Shell (`7933a51`):** More → Settings in a suite window no longer blanks it (the window hosts the import flow), and a
    crash in a suite window or a side panel shows Try again; More → Connect; a failed run says "Open Connect"; a suite
    window shows only its own waiting items, agents and proposals, and `?` works there; the Agents panel and the side
    panel never stack; notices sit right of the kit's nav; the suite chat's wide tables scroll, its chips always show,
    and tool lines, tokens and dollars sit behind Details.
  - **Follow-up (`c7e7964`):** a failed run reads "Declined" only when no step started after the rejection, so a later
    real failure keeps its error and Try again; the last "Environment"/"Setup" words on the dashboard path say Connect.
  - **The CLI tarball** is restaged at `c7e7964` (`packages/cli/out/halfdesk-0.1.1.tgz`, sha256 `21c2a1db…79fc2`;
    the first restage after the kit group was `d85cbd39…`), and `suites\_fixes\KIT-READY.md` tells the five suite sessions.
  - **The installer:** `C:\Users\Yossuf\dbo\apps\desktop\release\Halfdesk-Setup-0.1.0-x64.exe`, built from `c7e7964` in
    the clean worktree, 174,927,739 bytes, sha256 `4d740b9a…52a2`. Not installed: the orchestrator asks you first.
  - **Checked:** type-check and tests of every touched package, screenshots of a wide table at 1024 and 1280, CI green
    on `c7e7964`. The shell changes were not tried in a running app (the sessions may not start it).

- **Renamed to Halfdesk: installed on your PC; the npm publish and the folder rename are left** (2026-12-02, your words
  through the orchestrator: "rename everything to Halfdesk this in the new name instead of dashagent").
  - **Your answers:** both GitHub repos renamed (`ArtKeyAi/halfdesk`, `ArtKeyAi/halfdesk-server`; GitHub redirects
    the old names), with their visibility unchanged: `halfdesk` was and is public, `halfdesk-server` private.
    Existing data moves over once and the old copies stay as a backup; `.dsuite` stays; the local folder is renamed
    last, by a script.
  - **On `main`:** `fee6f2f` (the rename, 851 files: `@halfdesk/*`, `HALFDESK_*`, `app.halfdesk.desktop`,
    `halfdesk://`, the `halfdesk` CLI, `.halfdesk/` and `.halfdesk-dev/`, the docs), `460d83f` (the move and the
    old names) and `fba49e9` (a failed copy quits with a message, and the next start redoes it).
  - **The move from Dashagent** (`apps/desktop/src/main/migrate.ts`, `apps/orchestrator/src/legacy-keys.ts`): the
    first start of an installed Halfdesk copies `%APPDATA%\Dashagent` and `~\Dashagent` over, repoints the paths
    stored in them, renames each suite's `.dashagent` to `.halfdesk`, rewrites M6e's suite shortcuts to start
    Halfdesk, moves start at login, and copies the `Dashagent` keychain entries to `Halfdesk` once. The old folders and
    entries stay as they are. `migrated-from-dashagent.json` in the data folder says what was copied. Never in a
    development run, a test instance (unless pointed at a seed with `HALFDESK_MIGRATE_FROM`) or the update tests.
  - **The installer** runs Dashagent's own uninstaller silently, keeping its data (`apps/desktop/build/installer.nsh`).
  - **Old names that still work:** `dashagent://` links; `.dsuite` files with `dashagent-suite.json` and
    `.dashagent/context`; dashboards importing `@dashagent/dashboard`; scripts reading `DASHAGENT_RECORDS_*` and
    `DASHAGENT_OUTPUT`; AGENTS.md's old `dashagent:generated` markers; saved chats' `mcp__dashagent__*` names;
    `DASHAGENT_*` launch variables; `.dashagent-dev/keys.env`.
  - **Checked:** type-check and every test pass (the orchestrator's with two workers: with more, this PC ran out of
    memory), the build, and CI on the renamed repo (`460d83f`). A test instance migrated a seed made by the old
    Dashagent test app (synthetic data): the suite, its context note, the key, the theme, the welcome flag and the
    shortcuts (now starting `Halfdesk.exe`) arrived, and the seed was byte-identical afterwards. An old `.dsuite`
    imports, and its dashboard builds.
  - **The five suites:** renamed, the CLI reinstalled from `packages/cli/out/halfdesk-0.1.0.tgz`, `validate` green,
    repacked and committed in each suite's repo (not pushed). All five import with no problems on the renamed app,
    and their dashboards build. The shared test app `suites\_app` is rebuilt from `fba49e9`.
  - **The CLI package:** a side chat's `cd60655` keeps local dev folders out of the tarball (one had shipped a
    `.dashagent-dev` with a full local path) and refreshed the suites' lockfiles. `halfdesk` is free on npm, and
    `npm publish --dry-run` is clean (`halfdesk@0.1.0`, 1,018 files, 1.4 MB). You approved publishing it ("ok lets publish
    it under the new name"), with `yaml`'s ISC licence (`stack-decisions.md` §7b); not published yet.
  - **Server:** `7f34ac4` on `ArtKeyAi/halfdesk-server`. `awesome-suites`'s text: `5e1d477`.
  - **Installed** (your words through the orchestrator: "Quit it, install now"). `main` at `ea6ff1f`: the pre-flight
    found an agent's log link in your data that a copy would have pointed back into the old folder, so links stay
    behind now. The installer is 174,931,370 bytes, sha256 `b7813b1a…099e`, and was installed silently (exit 0).
    - Dashagent's own uninstaller ran: its program folder, uninstall entry and shortcuts are gone.
    - The first start, from the Start menu, copied your data, your six suite folders (`blog` and the five) and all 8
      keychain entries. The app lists the same five suites Dashagent did; `blog` was a folder Dashagent didn't list
      either.
    - `halfdesk://` and `dashagent://` both open Halfdesk.
    - The backup is byte-identical before and after: `%APPDATA%\Dashagent` (3,385 files), `~\Dashagent` (1,998
      files) and the 8 `Dashagent` keychain entries.
  - **The move and the old names are removed again** (your words through the orchestrator: "there is 0 users with
    dashagent except me so no need to add this check for users just remove it after the install on y device"). Your
    PC had moved over and checked out first.
    - **Gone:** the first-start move, the keychain copy, the installer's Dashagent step, and every old-name fallback
      above. `git grep -i dashagent` now shows only history: `AGENTS.md`'s first line, this log and `qa/`.
    - **Your installed suites first:** in `~\Halfdesk` the old names were renamed in place (139 files: the six suites'
      dashboard imports, scripts, `suite.yaml` comments and authors, `blog`'s AGENTS.md markers, and video work files
      that held the old folder's path). Copies of the five validate green with the new CLI, which has no fallbacks.
    - **Your backup stays:** `%APPDATA%\Dashagent`, `~\Dashagent` and the `Dashagent` keychain entries. Delete them
      when you like.
    - **The installed build still has the move and the fallbacks.** That's harmless: its marker says the move is done.
      The next build drops them. With that build, Welcome may show once more (its "seen" flag was read from the old
      key), and the `dashagent://` link registration stays in the registry, pointing at Halfdesk, until you remove it.
    - **Old `.dsuite` files no longer import.** The only ones on the PC are the server's local dev seed packages
      (`server\api\.data`, not in git). To refresh them, delete that folder, start the server with `pnpm dev`, then run
      `pnpm seed`.
  - **npm:** you published `halfdesk@0.1.0` yourself from the earlier tarball, which still has the fallbacks. npm
    takes each version once, so the CLI without them is `0.1.1`: staged as `packages/cli/out/halfdesk-0.1.1.tgz`, the
    five suites' devDependency moved to it (`validate` green), and not published yet (it needs your yes and your 2FA).
  - **Left:** publishing `halfdesk@0.1.1`, then `Desktop\dashagent\rename-to-halfdesk.ps1` once no session works in
    that folder. The separate "Dashagent Update Test" app is still installed; remove it in Settings → Apps if you like.

- **Latest build installed** (superseded by the Halfdesk install above; 2026-12-02, your words: "install the last version for me from dashagent"). `main` is at
  `12b808d`, with the M8 updates and marketplace, the M8b developer kit, and the three kit fixes from the five suites.
  The installer is 175,460,169 bytes, sha256 `3776ebd1…7f63`. It was installed silently (`/S`, exit 0) with no
  Halfdesk running. Its `app.asar` matches the build, and the 12 app-data files hash the same as before. The five
  suites to import are in `Desktop\halfdesk\suites\*\*.dsuite`.
- **M8b: the suite developer kit, built for AI-driven development: built and done-checked** (2026-12-01, your words through the
  orchestrator: "run session to build those and make sure its ai developing focused"). Plan: `docs/milestones/M8b.md`.
  - **Your answers (two dialogs):**
    - npm names: "do it with any name now", so it's `halfdesk`, kept in one file for a rename;
    - the docs live in the repo and ship in the package;
    - `publish` opens a PR to a private `ArtKeyAi/awesome-suites` repo that a maintainer adds, "untill we build the
      signin";
    - CLI only, no MCP server;
    - the app's developer mode pulls in each save;
    - in `dev`, gates wait for a person's click and keys are placeholders;
    - Claude Code runs the done-check.
  - **One npm package, not two:** the SDK's types ship inside `halfdesk`, as the exact declarations the app's type check
    uses (a separate `@halfdesk/dashboard` package would hold the same files). Dashboards still import
    `@halfdesk/dashboard`.
  - **Built and on `main` (T0–T6, `4bc6688`…`42452ca`):**
    - **`@halfdesk/host`:** the folder side of a suite (dashboard build and type check, files, records, `net.fetch`,
      scripts, the dev log writer), moved out of the orchestrator with no behaviour change;
    - **the `suite.yaml` reference and JSON Schema** (`packages/suite/REFERENCE.md`, `suite.schema.json`), generated
      from descriptions in the zod manifest, with a drift test;
    - **the CLI** (`packages/cli`): `new`, `validate`, `dev`, `log`, `screenshot`, `run`, `open`, `pack`, `publish`,
      `docs` and `skill add`. Each takes `--json`, has stable exit codes, and gives problems with the file, line and
      fix;
    - **the template** (developer files at the top, the suite in `suite/`), the `halfdesk-suite` skill,
      `llms.txt`/`llms-full.txt` and the first-suite guide;
    - **the app's developer mode:** a save is pulled in and the dashboard reloads (about 1.2 s); gate, key, domain,
      MCP and script changes wait in the review; a Developer panel and `.halfdesk-dev/app-log.jsonl`;
      `halfdesk://dev` asks first; chat tools `dev_*`.
  - **`ArtKeyAi/awesome-suites`:** created **private** (your words), with the README, the submission format and a check
    on each PR. `halfdesk publish --yes` hasn't opened a real PR yet.
  - **The package:** `pnpm --filter @halfdesk/cli stage` packs `halfdesk-0.1.0.tgz` (1.3 MB). Installed outside the
    repo on Node 22.16: `new`, `validate`, `dev`, `screenshot`, `log`, `run` and `pack` all work. Not published.
  - **AI done-check (`docs/milestones/m8b/donecheck.md`):**
    - **Turn 1:** Claude Code, in an empty folder with only the CLI, built a support-desk suite: a collection, a
      quick action, a gated action, a workflow and four pages. `validate` ended green, and it fixed four of its own
      bugs. 83 turns, 14 min, $2.93.
    - **Turn 2:** it found a seeded bug through `dev`'s log and fixed it. 17 turns, 50 s, $0.32.
    - Two kit bugs it hit are fixed (`42452ca`).
    - **Test instance** (the orchestrator session's go-ahead for you: a `win-unpacked` installs nothing):
      - the AI's suite imported with no agent, showing only its 11 files;
      - its dashboard showed, the script action ran, and the gate waited and was rejected;
      - developer mode pulled a save in and reloaded in about 3 s;
      - a new key waited in the review, and a broken `suite.yaml` started no agent;
      - `halfdesk log --app` read the app's log, and the `halfdesk://dev` link asked first;
      - your Halfdesk data, app, link registration and keychain names are identical before and after.
  - **For the five suite sessions:**
    - the shared test app is at `suites\_app\win-unpacked` (from `7ab7a46`), with `start-test-instance.ps1` and a
      README;
    - the CLI tarball is restaged at `packages/cli/out/halfdesk-0.1.0.tgz`.
  - **Before any npm publish, your yes is needed for:**
    - the package itself;
    - the `yaml` dependency's ISC licence, now bundled into an npm package (`stack-decisions.md` §7b accepts ISC only
      for `which` and `semver`; `lucide-react`, ISC, was already in the app).

- **Windows QA of `36b5ece`: the bugs are fixed** (2026-11-30, the orchestrator's "test the app from another worktree
  it needs windows testing", then your "fix the issues listed above"). Report and evidence: `qa/windows-qa-2026-11-30.md`
  and `qa/screens/`, on branch `claude/win-qa-f358b3`. The branch is built on `main` at `fe9c05c`.
  - **High:** a dashboard-started gated action under "Approve all future runs" was approved but ran without its keys.
    Your 2026-11-30 decision now holds for it too (`runs/gates.ts` `cleared`).
  - **Medium:**
    - undoing an older run no longer makes a later no-change run undoable (`runs/view.ts`);
    - a changed action runs under Approve all, with its fingerprints logged (`actions/index.ts`);
    - an MCP server's own program isn't listed as a script (`importer/src/review.ts`);
    - a suite page opens with focus on the page, so R, S and P work (C writes in the chat);
    - a subagent's prompt says approvals are shown to the user. Codex's research subagent in Manual had given up
      instead of asking.
  - **Low:** dashboard frames pass A, H, C, P, `?` and Ctrl+/; the Suite name is capped at 100; a same-name import
    note; "Price unknown" for provider models; "Needs the key X" on a suite's MCP server; action runs name no agent
    and use the body font; the import's name in the Agents panel; focus after Remove; plainer error and Keys copy.
  - **Checked:** every type-check and test passes (the known schedules timing flake passes alone). Each fix was seen on
    a new `win-unpacked` as a test instance, with synthetic suites and Codex. Your data and installed app weren't
    touched.
  - **Left for you:** an app icon (none exists yet, so Windows uses Electron's); running an action from a suite's Run
    tab (a feature); quick actions leaving no trace in the AI Suites list (by design).
- **M8: app updates, the marketplace and the server — built and done-checked** (2026-11-30, your words: "lets build
  the updating ( means sending updates to all os ) and the marketplace (the marketplace should look excellent ) they
  would both be connected to the server so build the server backend for them too"). Plan: `docs/milestones/M8.md`;
  results: `docs/milestones/m8/donecheck.md` (every row filled; screens in `m8/screens`).
  - **Your answers (four dialogs):** Hono API + Next.js site, "something simple for now"; one VPS + R2, AWS later;
    Apple + Azure Artifact Signing, but later; paid suites later; official and verified suites, categories, search,
    publisher profiles, anonymous install counts, ratings and reviews from the app with no account; "only i can
    publish for now"; suite updates notify and merge on click; app updates ask, then download in the background and
    restart; AppImage and deb; privacy as proposed; the server in a separate private repo beside this one.
  - **In the app (`main`):** the updater (electron-updater, ask then download, "Restart to update", stable and beta,
    staged rollout, macOS opens the `.dmg` until it has a Developer ID; signing in CI turns on with secrets); the
    Marketplace page, a suite's page, Publish, Settings → Publishing, update badges and `halfdesk://suite/<slug>`;
    the marketplace core (install and update check the Ed25519 signature and the hash, then the import review in
    Manual; per-suite rating keys; Publish leaves out data and suite context and stops on secrets); chat tools with
    confirm cards for publish, rate, new publisher, update download, update settings and restart.
  - **The private server** (`Desktop\halfdesk\server`, a local git repo with no remote): `api/` (Hono, SQLite through
    Drizzle, a folder or R2/S3, the update feed in electron-builder's layout, the public and admin APIs, release and
    admin scripts) and `site/` (Next.js: home, browse, suite, publisher and download pages; no cookies, no analytics).
  - **Done-check (Windows):** a separate "Dashagent Update Test" app (your "Yes, when it's ready") updated itself
    0.9.0 → 0.9.1 from the UI and 0.9.1 → 0.9.2 through the chat's methods, from a local server; beta and staged
    rollout behaved; no cookie or id reached the server and no IP was logged. A suite published from one test instance
    showed in the app and on the site and installed on a second through the review; a tampered or unknown-key package
    was refused; the 1.0.1 update merged with the second instance's own edit; a rating showed and could be hidden; one
    real chat turn searched the marketplace. Your Halfdesk data hash the same (1,642 files) and its keychain has no
    new entry. **CI:** green on all three systems, with the update self-test (macOS: check only, the `.dmg` link).
  - **Fixed during M8:** a security review found Publish would have shipped the suite's context, a spoofable rate-limit
    key behind a proxy, a release build trusting an env server and test keys, and chat actions without cards: all
    fixed. The done-check found the orchestrator labelling itself 0.1.0 and the Publish result floating in a tall
    dialog: fixed (`886b45a`, `c61234a`). A design-review pass (`impeccable`, `break-ui`, a motion trace, light
    and dark) then fixed loading shifts, the header at 960 px, right-to-left names and the Publish dialog's jump
    (`f4e541b`…`64cc69f`). Background checks no longer reach the server while nothing is installed from it
    (`97542fd`). A `halfdesk://suite/<slug>` link opened the listing on Windows. CI is green on `64cc69f`.
  - **Left installed:** "Dashagent Update Test" 0.9.2, for you to try or remove (Settings → Apps).
  - **Licences accepted** (2026-12-01, your words: "Yes, accept them"): BlueOak-1.0.0 (`sax`, `graceful-fs`) and
    Python-2.0 (`argparse`) through `electron-updater` in the app; CC-BY-4.0 (`caniuse-lite`) through Next.js in the
    site. Recorded in `stack-decisions.md` §7b.
  - **The server's repo** is on GitHub: `ArtKeyAi/halfdesk-server` (2026-12-01, your words: "create and push to a repo
    on artkey org"), with all 10 commits. **It was public for about 9 hours.** The org's audit log:
    - 05:10:07 UTC: created **private** by the M8 session's `gh repo create --private`;
    - 05:50:39: a collaborator invitation from a web browser, signed in as your account;
    - 05:52:06: **private → public**, from that same browser and account (GitHub then turned on its public-repo scans);
    - 15:00:18: back to private, by the orchestrator session's `gh` (it read the repo as public).
    - **What was exposed:** the server's code and its commit metadata, including the author email (a personal Gmail
      address). No secret: the real admin token (git-ignored `api/.env`), the dev signing key (`api/.data`) and the
      test instances' keys are in no commit; the tests' fake admin token is a placeholder; GitHub's secret scan raised
      no alert. Nothing needs rotating.
    - **GitHub's scans while public:** one Dependabot alert (medium, `esbuild`'s dev server, a development-only
      dependency) and one CodeQL alert, which can't be read while the repo is private without Code Security.
  - **Yours to decide:** a domain, VPS and R2 before anything is deployed; signing when you want it. Nothing is
    bought or deployed.
- **M6f: thinking levels and model providers** (2026-11-30, your words: "add a way to chose the models thinking and chose
  models and providers on opencode… remove opencode name completely and add the providers and make it able to add any
  open ai compatible provider", then "add opencode go to the providers"). Plan: `docs/milestones/M6f.md`. Built
  in three parallel worktrees on one contract, merged into `claude/zen-cerf-qwc80i`.
  - **Your interview decided:** hide OpenCode fully (a private engine; your own OpenCode install is no longer used);
    thinking beside every model pick; custom models run automatically with the strength you give them; presets
    include the big API providers, the other well-known ones, OpenCode Go, and Ollama and LM Studio first, with search.
  - **Thinking:** every model lists its levels once (Codex and Antigravity no longer list a model per level; picks
    saved as `gpt-6-luna@low` still work). Claude Code gets `--effort`, Codex `model_reasoning_effort` and each turn's
    `effort`, Antigravity its `thought_level`, providers the model variant. Automatic: fast work low; standard and
    strong never below the model's default (a model that doesn't say keeps the agent's own on standard work, so a level
    you set in Claude Code still holds). A level the model lacks is refused with the levels it has. The chat sets it
    (`thinking` on models_set, models_suite_set, models_pin; `effort` on Create, dashboard changes and imports).
  - **Model providers** (the Agents page's new section, `providers.*`, chat `providers_*`): 21 presets checked on the
    real pinned engine (2.3.2): Ollama and LM Studio (local, no key), OpenCode Go, OpenRouter, Z.ai, OpenAI, Anthropic,
    Google Gemini, DeepSeek, Mistral, xAI, Groq, OpenCode Zen, Together AI, Fireworks AI, Cerebras, Moonshot AI (Kimi),
    Alibaba Cloud (Qwen), DeepInfra, Hugging Face, MiniMax. Any OpenAI-compatible endpoint: name, address, optional key,
    Find models, a strength per model. Keys stay in the keychain and reach only the engine's process. Your old
    OpenRouter, Z.ai and OpenAI links move over on the first start. The engine downloads on the first connect.
  - **Routing:** a model you gave a strength runs automatically, even with paid fallback off (your strength is your
    call); one without runs only where you pick it. Route lines read "GLM-5 on OpenRouter" and "Opus 5.5, high
    thinking, on Claude Code".
  - **Checked:** every package type-checks and the full suite passes; the engine's providers, custom-provider config,
    variants and key headers live against stub servers; the screens in the browser demo (light, dark, worst case,
    960px). **Not checked:** real keys against real providers, a real Ollama or LM Studio, Codex and Antigravity live,
    Windows. That's the Windows done-check in the plan, on the next build (needs your go).
  - **Follow-ups:** a subagent's shell saw provider keys once in four engine runs (the step that hides them races;
    older than M6f); a suite key named like a connected preset's (`GROQ_API_KEY`) is shadowed by the preset's; suite
    files can't carry a thinking level yet (an agent file's `effort:` becomes a tier, as before).
- **Build O's second QA report: all 13 items fixed** (2026-11-30, your list starting "Nothing tells a new user what
  the app is for… (create a proper onboarding for the system)"). Four tasks ran in parallel worktrees, merged into
  `claude/zen-cerf-qwc80i`. Plan: `docs/milestones/qa-p.md`. Seen only in the browser demo and in tests, not yet in a
  Windows build.
  - **1, onboarding:** a Welcome page opens on the first run (and later while no default agent is set): what Halfdesk
    does, three live steps (Choose an agent, Import an AI Suite, Run it) with one primary, and "Words you'll see". A
    "Getting started" item sits in the sidebar until setup is done or hidden; Settings → Help shows it again; the chat
    opens it (`welcome_show`) and knows the app's words. `Term` puts a one-line definition on AI Suite, SOP, workflow,
    orchestrator, subagents, gates and modes where they first show. "oauth_token" reads "Sign-in token", and an
    unknown method is never shown raw. The top bar's "Orchestrator" status is now "Background service", so
    orchestrator only means the agent that leads a run. Existing installs see the Welcome page once
    (`halfdesk.seenWelcome`).
  - **2:** context notes save as you type (800 ms after the last key, as drafts the orchestrator writes at once) and
    the save that ends them (leaving the field, Ctrl+S, a page switch, the window closing) records one History entry.
    Electron's default menu is gone: no reload or Developer Tools in a packaged build (development keeps them); macOS
    keeps its app, Edit and Window menus. Ctrl+Plus/Minus zoom and F11 went with it on Windows and Linux.
  - **3:** run times leave out pauses and the time the app was closed (`pausedMs`; the shutdown stamps the end; after
    a crash, the run's last write). Estimates use only completed runs. Runs recorded before this keep their old times.
  - **4:** the suite chat says its runs show in History and, while they work or wait, in the Agents panel (true in a
    suite's own window too); "…and in the chat" and the sample-suite suggestion were already gone, and the chat's
    prompt no longer has "Sample suite" to copy.
  - **5:** the agent Test runs on the model Settings uses for quick summaries (Haiku on Claude Code) and names it;
    it starts without shell and web tools, and says even a short test reads thousands of (mostly cached) input
    tokens. The saving wasn't measured against a real Claude.
  - **6:** "Suite name" is right for the default workflow (it writes the suite's `name`, `8bd436d`); a schedule of it
    is now named after the suite, not "Run the SOP".
  - **7:** each agent is checked on its own, so a slow one no longer blanks Agents or Chat: rows say "Checking…", then
    "Still checking…" after 5 s; opening a chat never waits on checks. Timeouts read "Codex didn't start within 30
    seconds. Try again, or run codex in a terminal to see why."
  - **8:** every agent process (sessions, checks, model listings, version reads) is tracked and ended with its tree
    however the orchestrator exits; on Windows main's hard kill takes the orchestrator's whole tree. Verified on
    Linux, not on Windows.
  - **9:** Remove (list and settings) and the chat's confirm say what goes with the suite, with the schedule count.
  - **10:** a schedule whose suite is in Manual or Accept edits (without Approve everything) shows a notice that its
    runs stop at every change or command, with Approve everything as the one-click fix; saving stays allowed. The
    chat's `schedules_create`/`update` say the same.
  - **11:** runs undo newest first, and a later run that changed nothing no longer takes an earlier run's Undo away;
    when there's no Undo, one line says why, with "Show run N". `runs.undo` takes a `runId`.
  - **12:** a dollar figure (run card, Run tab estimate, a gate's Agent usage) explains itself on hover: the API price,
    which a subscription counts toward its limits and an API key is charged.
  - **13:** each approval switch says what still waits (Run, Task and schedule forms, and the chat); the Task tab's
    example comes from the suite's own subagents and inputs; a stopped step no longer reads "Stopped Stopped" (a
    hidden status label repeated the visible one); the import review names the file the SOP came from; a keyboard
    shortcuts dialog (`?`, Ctrl+/, Settings → Help, the Welcome page).
  - **Follow-ups:** a quit within about 0.8 s of typing can still lose those last keys (quit stops the service before
    the window's last save); Environment → Company still saves on blur only; `?` and Ctrl+/ don't reach out of a
    dashboard frame, and a suite's own window has no shortcuts dialog; Claude Code's sign-in methods beyond
    `claude.ai`, `oauth_token` and `api_key` aren't mapped; a folder with only GEMINI.md gets no SOP source.
  - **Not checked on Windows yet** (the next build's check): the tree kill on quit, the menu on macOS, the Welcome
    page and shortcuts dialog in Electron, a real agent's slow check and the Test's token count.

- **Linux fixes** (2026-11-30, from the Linux report: the AppImage, the tray, typed paths, the keyring, shortcuts, the
  Import example and a test instance's autostart).
  - **The AppImage opens on a stock Ubuntu 22.04 or 24.04.** It's built with the static AppImage runtime
    (`toolsets.appimage: "1.0.3"` in `electron-builder.yml`), which needs no libfuse2. Its launcher turns Chromium's
    sandbox off only where the system blocks user namespaces (Ubuntu 24.04), where the old one always did.
    `README.md` gives the install steps: the deb for Ubuntu and Debian, the AppImage elsewhere, and the libfuse2 line
    for an older AppImage.
  - **No tray** (`tray-host.ts`): on GNOME, a tray means a StatusNotifier host on the session bus (Ubuntu's
    AppIndicator extension). Closing the window never quits (your call after testing, 2026-11-30: it stays running, as
    with a tray); without a tray, the first close's notice says it keeps running in the background, to open it from
    the app menu and quit from Settings, Settings says the same, and a start at login opens the window.
  - **Typed paths** (`typedPath`): `~` is the home folder, and a relative path starts there, in Import, adding a suite
    and export. This also affects macOS.
  - **Keys** (`keys.keychain`, also a chat tool): the Keys page shows a failed notice with Check again when the system
    keychain doesn't answer (on Linux, no keyring), with the library's reason.
  - **Suite shortcuts on Linux:** the Desktop entry is marked trusted, so GNOME doesn't ask "Allow Launching?"; a suite
    with an app-menu entry is its own app in the dock (its window takes `halfdesk-suite-<id>` as WM_CLASS and
    Wayland app id); a second "Create desktop shortcut" says "…is already on your Desktop and in the app menu".
  - **Import's example path** is `~/path/to/folder` on macOS and Linux. **A test instance** never registers start at
    login: on Linux its entry goes to `<data>/test-autostart`, and on Windows and macOS nothing is registered.
  - **Checked live** in an Ubuntu 24.04 container on the packaged build (`linux-unpacked`, AppImage and deb built),
    as test instances under Xvfb, each in its own session bus. 33 checks passed (the no-tray close re-checked after
    your change: it keeps running, says so once, and a second launch brings the window back): plain GNOME (no tray, no keyring),
    GNOME with an AppIndicator watcher, KDE, `--hidden` with and without a tray, a real gnome-keyring, and Wayland
    app ids under headless sway.
    - **The AppImage, as a normal user, with no libfuse2:** the old one exits with `error loading libfuse.so.2`; the
      new one's window is up in 2 s with the sandbox on, and with user namespaces blocked it starts with
      `--no-sandbox`.
  - **Not checked:** a real GNOME Shell (the Desktop's Allow Launching and the dock were checked through the trusted
    flag, WM_CLASS and app ids), KWallet, and the Windows and macOS builds (nothing there changed, except that a test
    instance no longer registers a login item).

- **Build P is installed and checked** (2026-11-30, your "Yes, build and install", relayed by the orchestrator session).
  - **Build P** is `main` at `8d3498a`, built in the clean worktree `C:\Users\Yossuf\dbo`. The installer is 174,617,631
    bytes, sha256 `b60194cdd1cc3ebdd0f9bbe0ab09152ca7df40e03282403f4297f1ec58d2a262`.
  - **The M6d session installed it at 13:01,** before it ran out of context, so no second install was run. The M6e
    session's hash check confirms both the files (`app.asar` `919f7fe7…7b11`, `Halfdesk.exe` and all 5 orchestrator
    files match the build) and your data (below).
  - **Your data is kept:** all 12 files in `%APPDATA%\Halfdesk` hash the same as before build N, the 25 folders match,
    and `~\Halfdesk\blog` has its 592 files.
  - **Checked on the installed app** as a test instance with synthetic suites only (`halfdesk-m6e-test\run4`):
    - **Theme:** System, Light and Dark reach the main window, a suite's own window and both dashboard frames; System
      follows Windows (light here); the suite window's own controls draw dark;
    - **The merged top bar,** in the main window and a suite window: the bar drags, every control in it is clickable,
      and the controls end before the window controls (1136 px against 1144 px);
    - **The AI Suites list:** a suite's `icon.png` loads as its image, the others show their letter on their colour, and
      the filter appears with 7 suites;
    - **Copy diagnostics** writes to the clipboard ("Copied"): versions, the system and the installed agents, with no
      paths, suite names, emails or keys. Your clipboard text was put back afterwards;
    - **The dashboard kit:** under 1100 px the kit's sidebar folds to a 48 px icon rail, and no idle run panel shows;
    - **QA spot checks:** Escape in a suite window closes History, then stays on the dashboard; Company saves when you
      switch page or tab straight after typing; an action (`rank-check`) schedules, and Run now starts "run 1", started
      by the schedule; a single skill's import (on Codex, about 50 s) runs `skills/word-count/scripts/count.py`, with
      every required file under `skills/word-count/`.
  - **One note for the importer:** Codex's draft declared the skill's template `skills/word-count/assets/report.md` as
    an output; outputs count as data, so an export without data would leave the template out.
  - **The M6d session's checks** (its own test instance in `C:\Users\Yossuf\halfdesk-p-test`, synthetic suites only)
    passed the same theme, bar, icon, clipboard and rail checks, and: E, F, Ctrl+B, Ctrl+J, Escape and Ctrl+1 pressed
    inside a dashboard frame; the kit's run panel shows a waiting gate with Review, which opens the approval sheet on it;
    the row menu's Settings opens a suite on its Settings tab; Import stays off while the dialog is empty; Run now
    ("Started run 2"); "Couldn't reach the page" for an unreachable web page. **It found three things, fixed on `main`
    (they need build Q):**
    - **Item 11 was only half built:** on a dashboard, Approve on a publish, send, money or delete gate was still turned
      away by the app ("Approve this in the app's approval sheet.") and opened the sheet, though the orchestrator
      allows it. Fixed in `b4748fe`: the app passes it on, and the demo host and the kit's harness do the same.
    - **Action runs were titled by their name** ("publish", "rank-check") in History, the run card, the approval sheet
      and the kit's runs list, while the run panel said "Publish a post". Fixed in `b4748fe` and `80fa976`: they show
      the action's title.
    - **The approval sheet's marked gate:** its 2px ring sat 2px from the "Run 1" line; it now has 8px of room.
    - `main` at `e208daa` passes every type-check, the production build and every test (orchestrator 45 files) on a
      clean checkout. **Ready for build Q;** installing it needs your go, with Halfdesk quit first. None of the three
      fixes has been seen on screen yet: that's build Q's check.
  - **Nothing is left running:** the M6d test instance (pid 37356) was stopped, its own process tree only, and no
    Halfdesk.exe runs.
- **Build O's QA report: all 19 issues fixed, and the suggestions built** (2026-11-30, your words: "fix this issues"
  for Antigravity's `qa-report.md`, then "Yes, do them" and "Keep the colours"). `main` at `b46645f` passes every
  type-check, the production build and every test (orchestrator 45 files) on a clean checkout. **Ready for build P**;
  installing it needs your go, with Halfdesk quit first.
  - **High:** a single skill's import keeps its own paths (the draft check maps them; `IMPORTER_VERSION` 4, so an
    imported suite's next "Update from source" runs the import agent again); Company saves on its own; schedules can
    run actions, and a pre-approved schedule now carries its pre-approval into a gated action; Edit suite's default
    workflow shows the suite's name; AI Suites (and Ctrl+1) goes back to the list; Escape never leaves a dashboard.
  - **Medium:** what waits comes first on a suite's Run tab; no idle run panel on dashboards; no stuck More tooltip, and
    notices no longer cover the rail; Edit suite and Context only in More on a dashboard; full key names and when each
    gate asks; empty states fit the state; the import dialog fits, checks a path inline, and says a damaged `.dsuite`
    plainly.
  - **Item 11, your decision** (in Accepted risks): a dashboard may approve any of its gates, money included, recorded
    as the dashboard's; approve-all covers every gate, shows a badge on the run and logs each approval. Under Approve all, a script
    or tool that changed on disk runs too, logged with its fingerprints (your "Skip it too").
  - **Low:** Settings has Appearance and About (Copy diagnostics holds no paths, names or keys); accessible names (two
    findings were wrong: those switches had names); a suite's own window has Open Halfdesk and its own title; the
    Agents button is always there; plain words for the model, "fetch failed" and the Run tab.
  - **Suggestions:** one top bar on dashboards and suite windows; the dashboard kit's narrow sidebar folds to an icon
    rail (no third bar); E, F and Ctrl+J reach the host from a dashboard; the AI Suites list has each suite's icon (its
    identity colour, your "Keep the colours"), a row menu and search from 6 suites; Run now on every schedule;
    the chat's suggestions fit the app, a suite with no runs, and a dashboard. "Try a sample suite" wasn't built (no
    public starter repos).
  - **Checked in Electron on build P** (above): the theme reaching every window, the merged bar's drag regions and
    window controls, `app.suiteIcons`, the clipboard, and the dashboard kit's changes.
  - **Follow-ups:** with many waiting items and agents at work, the dashboard bar gets tight at 1024px (a compact
    waiting and Agents button would help); after Remove in the AI Suites list, focus falls to the page; the list's
    filter clears when you open a suite.
- **Milestone M6e: a suite as its own desktop app is done** (2026-11-29 to 30, your request: "make the suit itself as a
  separate app in the desktop like a shortcut that opens this suit"). Plan and results: `docs/milestones/M6e.md`.
  - **Your installed Halfdesk is build N** (`6480297`, all of `main`: M6e plus the Agents panel and chat
    conversations), installed silently on your "Yes, build and install", with no Halfdesk running. Installer
    174,598,279 bytes, sha256 `82be7d12…138f`; the installed `app.asar` matches. Your suites and settings are kept (every
    app-data file hashes the same). It wasn't started.
  - **Part B passes** on it as a test instance: shortcuts made in the app target the installed exe; cold and warm
    starts open only the suite's window; each suite's taskbar button carries its name and icon; your real Desktop and
    Start menu are unchanged.
  - **For you:** make a shortcut for one of your suites (More → Create desktop shortcut), open it, and pin its button.
    It's the first run of the real Desktop and Start menu path. The record of what came before follows.
  - **Your interview decided:** the shortcut opens the suite in its own window, plus a Full window button in the main
    app; the suite's own `icon.png`, else its initial; Desktop and Start menu from More and the chat; shortcuts kept in
    sync with renames and removals.
  - **Built and pushed** (`bffb307` to `f1cb2d8`):
    - "Create desktop shortcut" and "Open in its own window" in a suite's More menu, in its settings, and in the chat
      (`suites_create_shortcut`, `suites_open_window`, refused in a turn a dashboard started);
    - a shortcut starts Halfdesk with `--suite=<id>`: cold, only that suite's window opens; already running, the same
      one opens or comes to the front. On Windows the window has its own app id, so it gets its own taskbar button;
    - Full window (a button and `F`) in the main window;
    - the icon is the suite's `icon.png` (`.dsuite` already carries it), else its initial on a muted colour;
    - renames rename the shortcuts, removal deletes them, and a shortcut you deleted stays deleted.
  - **Done-check part A** ran on build L's `win-unpacked` (`f1cb2d8`) as a test instance
    (`docs/milestones/m6e/donecheck.md`). Nine items passed; one Codex chat turn ran, and no Claude Code session.
    - **Item 4 failed:** each suite window had its own taskbar button, but all were named "Halfdesk". Windows names a
      button once, before the window shows, and the app gave a placeholder first.
    - **Fixed** (`74bacdd`, `a70a297`): a suite window shows only once it has its name and icon.
    - **On build M:** items 2 to 4 and 9 pass again; the buttons read "Field journal" and "Sales desk", with their icons.
    - Your real Desktop and Start menu are unchanged.
  - **Tests:** 832 of 833 pass; the one schedules timing test failed under load and passes alone. CI is green on
    `4d98e33`.
  - **Build M** was `a70a297` (installer 174,590,035 bytes, sha256 `8987f4d8…e48e`); it wasn't installed, because build
    N replaced it with the Agents panel work.
- **Agents panel and chat conversations** (2026-11-30, your words: "we need a way to see the running agents messages",
  "remove the agents running in the chat", "when an agent is waiting there it no way to click on the waiting to make
  it continue", "remove the running and make the agents running start form the right", "make the chat can handel more
  than one session with switching between them").
  - **The green "Running"** was the orchestrator's status: it now shows only when something's wrong (or starting is
    slow), with Restart.
  - **The Agents panel** slides in from the right (the top bar's agents button, Ctrl+J, or asking the chat): what
    waits for you, then every agent at work. A run opens in it with its approval, permission and question cards, and
    each agent's messages, live and kept after it ends (`runs.transcript`).
  - **Waiting is clickable:** a waiting row in the top bar opens the panel at that run, where it's answered.
  - **The chat** shows a run it started as one line with View; runs no longer fill it. Every chat has a header to
    switch conversations and start a new one (Ctrl+N); each keeps its own agent session.
  - **From the chat:** "show what the researcher is saying" (`activity_show`, `runs_transcript`), and listing,
    switching or starting conversations (it switches when its reply ends).
  - Commits `21d4fe8`, `07e18b5`, `7c88c46`, `bc58009`, `2ad6bfc`, `ca380e8`, `dc41a59`, `730340e`. Type-checks pass;
    the chat and runs tests pass, with new ones for conversations and transcripts. Seen only on demo data, not yet in
    the real app.
  - **Left for later:** the dashboard's Chat panel stacks its own "Chat" bar over the new conversation header; Ctrl+J
    doesn't reach out of a dashboard frame; the proposal popup covers the bottom of the panel.
  - **Checked on build N** (`6480297`, installed), as a test instance with synthetic suites and Codex only; your data
    and your own Halfdesk weren't touched, and nothing was left running:
    - passed: no Running pill; the Agents panel (button, Ctrl+J, from a chat line's View, from the chat's
      `activity_show`); a waiting permission and a waiting gate opened from the top bar's list and answered in the
      panel, with the run going on; each agent's transcript live and kept after the run; a chat's run as one line;
      New chat and switching back; Connect's blocking row first with "1 left" and Run turning on; scripts run through
      `uv run`, `python -m`, `npm run`, `cd … &&` or by path became actions, and "Make an action" added `backfill`.
    - fixed in `e4b5834` (needs the next build): an open request read "Answered" in the transcript; cards said
      "Codex, in “Writes a two-sentence note…”" instead of naming the subagent; a script action showed an empty
      transcript; scripts run by an action were badged "Found, not declared"; the chat's new tools showed as
      "activity show".
    - also found: an import that kept a `.sh` script required `sh`, which isn't on Windows' PATH, so the suite waited on
      Connect. Fixed in `c076d02`: shell scripts need bash, and the runner and Connect find the same one (Git for
      Windows' bash on Windows, never System32's WSL launcher); an older suite's `sh` counts as bash.
  - **Build O is installed** (2026-11-30, on your "Yes, build and install"): `main` at `aa292b2` (code `c076d02`),
    built in a clean worktree (`C:\Users\Yossuf\dbo`). `Halfdesk-Setup-0.1.0-x64.exe`, 174,600,558 bytes, sha256
    `4da63fd7…095a`. Installed silently (`/S`, exit 0, 28 s) with no Halfdesk.exe running, checked right before; the
    installer started nothing. `app.asar` (`af0f87e8…`) and `Halfdesk.exe` match the build. **Your data is kept:** the
    12 files in `%APPDATA%\Halfdesk` hash the same, its 25 folders hold the same file counts, and `~\Halfdesk\blog`
    still has its 592 files.
    - **The six fixes pass** on the installed app as a test instance (synthetic suites, Codex only): an open request
      reads "Waiting for you" in the transcript; cards say "Codex (the orchestrator)" and "Codex (researcher)", and the
      picker lists "researcher"; a script action's run shows no transcript; scripts an action runs are declared; the
      chat's tool line reads "Open the Agents panel"; `clean.sh` shows as `bash scripts/clean.sh`, the suite needs bash
      (met), and the `.sh` action ran through Git Bash. Nothing was left running.
- **Fixes after build K** (2026-11-29, your report: "in linux it didn't capture any installed agent except agy", "the
  onboarding should show the things that is blocking the continue first", "it didn't create actions even when there
  was scripts").
  - **Linux agents** (`d84c5c1`): an app started from a menu or an AppImage gets a short PATH, without nvm, npm's global
    folder or Homebrew. On macOS and Linux the orchestrator now reads your login shell's PATH once at start and adds the
    usual install folders (`7a0f926` gives the shell 3 s, and startup 15 s). **Not checked on Linux or macOS yet**: the
    Linux build to try is the `halfdesk-linux` artifact (AppImage and deb) of Build run 46279754214 (`4d98e33`, green
    on all three systems, which carries this fix); no release is needed. Claude Code, Codex and agy already had a `~/.local/bin` fallback, so this fixes
    npm, nvm and Homebrew installs; if they still don't show, the next thing to know is `which -a claude codex
    opencode agy` and whether they show when the app starts from a terminal.
  - **Connect** (`38a2ab0`): rows are in Needed to run, Optional and Done, and it says "2 left before it can run".
  - **Actions from scripts** (`8faba33`): runs through `uv run`, `python -m`, `npm run`, a `cd … &&` or the path alone
    now become actions. The review offers "Make an action" on every kept script without one. uv scripts run with uv,
    TypeScript with Node.
    - Not reproduced on your project: which project was it, where are its scripts, and how do its instructions run
      them?
    - Not seen on screen yet, and the uv run path never ran. `helpers/` now counts as scripts in the review. An action
      made in the review probably comes back as an offer after an update from source.
  - **The dashboard bar** (`7bc387e`, your "make the describe in the middle"): the Describe a change box sits in the
    middle of the bar, up to 560px. It shrinks as the window narrows (still centred down to about a 800px bar), and
    below 240px it moves left rather than cover the title or the buttons. Checked in a browser with the same columns;
    not yet seen in the app.
  - **Connect, the actions fix and the bar need a new Windows build**; installing it needs your go.
- **Fixes after M6d** (2026-11-29, from your report on the re-imported blog: "connect everything can't connect
  everything", "the env didn't get from the .env", "install dependancis doesn't work"). Each was reproduced on a test
  instance of your blog's setup, with dummy values and none of your data.
  - **Install dependencies, agent sign-in and installers** never ran from the app. A detached terminal had no
    console, so PowerShell exited first. They now open through `cmd /c start` with an encoded command (`44f5546`).
    Checked on build K: the install ran.
  - **TinyFish** came from Claude Code's plugin with header values only Claude Code can fill. Its two key slots could
    never be filled, and Connect everything looped on "Import from your agents".
    - Such values are now dropped, so TinyFish offers its own sign-in (the live probe confirms it does).
    - Connect everything skips an agent import that can't fill its keys.
    - Importing again repairs the TinyFish entry you already have (`941d882`, `6234cd3`).
  - **Your `.env` keys:**
    - agents now run helper scripts only through their actions, which get the keys and the money gate. An agent running
      `node helpers/ai-fanout.mjs` itself had no DataForSEO login, because the MCP proxy holds it;
    - the importer rewrites those direct runs to the action;
    - a connected key gets "Import again from the source project", which overwrites the stored value (`07e7247`,
      `e06f3e0`, `6234cd3`).
  - **The tests:** 809 pass. **Build K is `6234cd3`** (installer 174,565,162 bytes, sha256 `29b88feb…9457`).
    **Installed** on your "yes, install": silently, with your app quit. Its `app.asar` matches the build, and your suite
    and settings are kept. It's running now.
  - **For you, once:** on the blog's TinyFish row, click "Import from your agents". It replaces the stuck entry, and
    then "Sign in to TinyFish" appears.
- **Milestone M6d: AI Suites is done** (2026-11-29). Plan and results: `docs/milestones/M6d.md`. **M7** comes next.
  - **Your installed Halfdesk is build J** (`8d38250`), on your "yes, install". It was installed silently, and its
    `app.asar` matches the build. It's running now, with no suites yet.
  - **The old suites are removed:**
    - on its first start, it removed the app data of blog, sales and blog-2;
    - then the five folders in `C:\Users\Yossuf\Halfdesk\` were deleted (blog, blog-2, sales, sample-pipeline,
      sample-pipeline-coordinator);
    - `halfdesk-import-test\blog-backup` and `Desktop\bhived` are untouched.
  - **The record of what came before** follows (kept as it was).
  - **Your interview decided:**
    - the orchestrator only, with step choreography retired;
    - folder bundles, typed actions (`quick: true` leaves no trace);
    - per-tool gates through an app-side MCP proxy, trusting the servers' hints, with "Approve all future runs";
    - a floating run panel;
    - "AI Suites" everywhere, code names included;
    - `.dsuite` export and import;
    - Create quality;
    - the old test suites removed.
  - **Built:**
    - tasks R, C, F, G and 1–8, all pushed (from `c9b5752` to `3eab855`);
    - 799 tests pass;
    - the per-tool gate held `send_email` live on Codex, OpenCode and Antigravity, with no key leaked;
    - Create works on Codex and OpenCode.
  - **Done-check part A passes,** all 11 items, on build H (`3eab855`) as a test instance.
    - It needed four small fixes (`04659eb`, `0b30a6d`, `d7d6f55`, `20ddad8`), plus the import review's key wording
      (`6cafd67`).
    - It used 30 agent sessions, none of them Claude Code.
    - Details are in `docs/milestones/m6d/donecheck.md`.
  - **The follow-ups are fixed, on your word** ("fix the rest follow ups"; the missing chart is fine):
    - a table row shows two actions, then More (`9a56a39`);
    - a dashboard's History lists its runs, with Undo on the latest (`5c28b0e`, `8d38250`);
    - a held action reads "Waiting for you" (`a08a472`).
  - **The tests:** 801 pass, and type-check is clean.
  - **Build J is `8d38250`** (installer 174,557,815 bytes, sha256 `6d45f110…0f6e`).
  - **Part B is done** (above).
  - **Accepted risks:** two new ones from your answers (below).
- **Milestone:** **M6c** (context for the agents, workflows connected inside a pipeline, and advice for a KPI home) **is done** (2026-11-28): parts A and B of its done-check pass, and CI is green on `62745d2`. Your installed Halfdesk is **build F**: current `main` at `5c41d43`, with code up to import gaps' `7ff591b`. It carries M6c and every import-gaps fix (installed 11:08 on 2026-11-28). Plan and results: `docs/milestones/M6c.md` and `docs/milestones/m6c/donecheck.md`. **M7** comes after it.
- **Your installed Halfdesk is build G** (2026-11-28, on your "Yes, install now"): `main` at `a4718d7`, CI green (run 46142276088). It carries round 2 and M6b's sidebar rail (`cf9e524`, `d0c8205`).
  - The installer is 174,431,268 bytes, installed silently. `app.asar`, the exe and all 1,013 orchestrator and dashboard files match the build.
  - **Smoke** on a test instance of the installed app (scratch data `C:\Users\Yossuf\halfdesk-import-test\donecheck\runG\`):
    - Connect shows Look in your agents and Connect everything, and each row's Other ways menu has Find it for me;
    - the Run form shows Approve everything;
    - on a dashboard the rail is 88px, Ctrl+B widens it to 240px, and a second Ctrl+B folds it back.
  - Nothing is left running; the 12 agent config files are unchanged. Your real data wasn't touched. Start Halfdesk again.
- **Connect, round 2 is built and checked** (2026-11-28, your follow-up). Plan and results: `docs/milestones/connect-2.md`. It's installed as build G (above).
  - **Your decisions:**
    - Connect reads MCP servers from the source project and from your agents' own MCP config (Claude Code with its plugins, Codex, OpenCode, Antigravity), only on your click. Sign-in and token files are never read; AGENTS.md's rule is narrowed to them;
    - an agent searches the MCP Registry and the vendor's pages for a missing server, and you approve it;
    - "speed approve everything" in both places;
    - about 30 prompts (3 used).
  - **What you get:**
    - Look in your agents;
    - Find it for me (a proposal card);
    - sign-in first for remote servers;
    - keys in URLs and arguments become stored-key placeholders;
    - **Connect everything** (one confirm);
    - **Approve everything** on the Run form, the Task tab, schedules and the chat, which also answers the agents' permission and script prompts.
  - **Checked:** a fake agent home was imported with no canary leaked; the live searches found TinyFish (official, sign-in, through to TinyFish's real authorize URL) and Firecrawl (official, with its key slot); Connect everything ended "2 connected, 1 needs you"; a Manual run on Codex finished with no click, "Approved everything, by you".
  - **Confirm:** keys from URLs and arguments now reach the agent's MCP config as plain values, as their own config had them; M4 had kept keys to env and headers only.
  - **Follow-ups:** in `connect-2.md`.
- **The import-gaps fix is done** (2026-11-28): real workflows import complete and connect before a run. Plan: `docs/milestones/import-gaps.md`; results: `docs/milestones/import-gaps/donecheck.md`.
  - **Your installed Halfdesk** is the import-gaps build: `927e46c` plus the fixes `e2fad48`, `c760b6a`, `dce33ad` and `76a4adc`. It doesn't carry M6c's tasks 1–3. Start it again normally; I quit it after the repair.
  - **Your blog pipeline was updated from source** (your yes in the interview). It now has its prompts, templates, docs, old posts, the 5 helpers and the 3 skills. Step ids, gates, keys, the dashboard and your edits are kept. Undo: Settings › Source › Undo update. A backup is in `C:\Users\Yossuf\halfdesk-import-test\blog-backup\`.
  - **For you, in the blog's Setup (Connect):**
    - DataForSEO: "Import from the source project" reads its three keys from your project's `.mcp.json` and `.env`, after a confirm;
    - bhived: add it from the MCP Registry (`bhived-mcp`, with `BHIVED_API_KEY`);
    - `helpers` dependencies: Install;
    - set "aws (optional S3/R2 fallback)" to Run without it (the import agent's wording; fixed for future imports in `7ff591b`).
  - **Don't run the blog yet; it can still spend and then fail at research:**
    - its research step still says "run it from the repo root (the folder above `<blog>`)": the import kept that prompt word for word, and prose isn't rewritten;
    - TinyFish and Exa aren't listed as needs, so nothing stops a run before the money gate. Codex treated them as fallbacks, though the prompt asks for servers named only in prose;
    - the `DATAFORSEO_*` pipeline keys are optional; use "Import from the source project", which links them together with the server.
    - **The fix** is a small edit to the blog (the research wording, plus TinyFish and Exa under `requirements.mcp`), on your yes. A code follow-up would catch both in future imports and raise `IMPORTER_VERSION`, so the blog can re-update.
  - **Confirm** (the plan's "Open: for the user to confirm"):
    - values read from the source project relax M4's "never copies `.env`" for that one click;
    - Claude Code's own MCP sign-ins can't be imported (TinyFish needs one sign-in through Halfdesk);
    - outside MCP entries become shared servers on the Environment page;
    - gitignored files are left out at the copy.
  - **Follow-ups:**
    - "Include from source" is offered for a bare outside name that can't be included;
    - two wording slips (Connect's toast calls a server a key; "agent config: regenerated" for replaced files);
    - `runs.resume` from a run card or a dashboard doesn't open Connect on a refusal;
    - Codex MCP cards answered through `runs.answer` didn't unblock (the app's Allow did);
    - finding MCP needs named in prose by code (match project `.mcp.json` and Halfdesk server names);
    - the first link of a reserved need holds its owner until you confirm.
  - **Leftovers:** test data in `C:\Users\Yossuf\halfdesk-import-test\`; the build worktree `C:\Users\Yossuf\dib` (registered with git, safe to remove); OpenCode chat sessions from the chat checks.
- **M6b is done** (2026-11-27). Results: `docs/milestones/M6b.md`, and the done-check in `docs/milestones/m6b/donecheck.md`.
  - **Where each check ran:** part A ran every item on the built app (`win-unpacked`, scratch data). Part B repeated the install-only items and a smoke of each area on the installed build B (`42edd9c`).
  - **Seen only on `win-unpacked`:** the legal import and its Create, Discard, Adjust in chat, two suggestions waiting at once, the 100% fallback, overrides at each level, and chat parity. They ran on an earlier build than `42edd9c` (the same code plus part A's fixes, which part B ran on).
  - **Not in the installed build:** `f9e6799`'s schedule-event order and test fixes.
- **Open from M6b, for you:**
  - **Confirm:** because a pipeline's `tier:` is now a floor (your decision 13), a step inferred as writing goes up to the strongest model, and an author's `tier: fast` no longer lowers anything.
  - **Your installed Halfdesk is build B of M6b** (`42edd9c`). Its first start on your real data removes the dashboards made from the old generic template (your decision), one undoable "Removed the old dashboard (M6b)" change each; for a pipeline left with no dashboard, the change is under Edit pipeline › Changes.
  - **Your Start-menu shortcut was rewritten twice for a few minutes during part A** (08:52–09:02 and 10:00–10:02 on 2026-11-27) by a test instance's notification, then restored. Both shortcuts now point at the installed app with its own id. Test instances no longer create real notifications.
  - **Follow-ups found in M6b (not built):**
    - the import review can't leave out MCP servers you don't want (the legal plugin's were removed in the editor after accept);
    - saving `.mcp.json` in the editor doesn't regenerate each agent's copy of the MCP config;
    - work moved onto Codex fails steps whose instructions forbid commands (Codex reads files through its shell);
    - a task's orchestrator can't reach the pipeline's collections (from M5b);
    - raw model ids, not names, in the chat footer and the Agents test panel; a Create job's reason shows only through the API;
    - agent-built dashboard tables can overflow and break words;
    - repeated feedback counts only when the rule agent rewords a duplicate (an unchanged duplicate ends "none");
    - a free workflow's or the Task tab's orchestrator can't be pinned to a model (no `workflow` target); "Automatic" names the default agent's pick only; tasks always get a standard floor; Claude's auto mode can't be limited to the models that support it.
  - **Leftovers from M6b:** test data in `C:\Users\Yossuf\halfdesk-m6b-test\` (runA, runB, the harness and the legal fixtures); a read-only notification-settings registry entry for `app.halfdesk.desktop.test`; OpenCode chat sessions from the live checks (chats persist). No schedules, keys or processes are left.
- **Open from M6, for you:**
  - **Confirm or change three plan choices** (Decisions, "Made in M6's plan"):
    - croner instead of OpenWorkflow;
    - a pre-approved schedule pauses its Skip approval whenever what it runs changes, your own edits included;
    - chat edits end in a review card.
  - **Resolved in M6b:** test builds no longer share the installed app's notification id, and they never show a real notification (they record them). Still quit your Halfdesk from the tray before a done-check installs: the installer force-closes it.
  - **Not built, or only partly:**
    - no edit changes an existing step's gate or tier (remove the step and add it again);
    - `pipelines.edit` has no base version, so a draft left open while the folder changes elsewhere could move the wrong steps;
    - a chat agent's write that lands while a run's step works counts as the run's (not reviewed); a run's shell write that ends after the chat turn is swept (Keep restores it);
    - a learning job that fails or is cut off by a quit isn't retried; the 2,000-word trigger counts rules only, not hand-written notes;
    - a held run with no reset time retries 15 minutes after each orchestrator start;
    - the usage-limit cause travels as a marker in the error text, not a typed field;
    - the dashboard kit has no "New rule" notice of its own (the app's shows over the dashboard).
  - **Checked only by unit tests or not at all:**
    - the Task tab's skip-approval switch (seen, not used live);
    - start at login switched on (never, by rule);
    - the tray, login items and notifications on macOS and Linux;
    - a quit while an agent is mid-turn on the final build (part A covered it on the earlier build).
  - **Leftovers from M6:**
    - test data in `C:\Users\Yossuf\halfdesk-m6-test\`;
    - 3 OpenCode chat sessions in your OpenCode history (pipeline chats persist by design);
    - two notification registry keys Windows made on the first test toasts (`HKCU\…\Notifications\Settings\app.halfdesk.desktop` and `electron.app.Electron`);
    - empty `~/.claude/projects` folders from 2 live Claude prompts.

    No schedules, fake keys or processes are left.
- **Open from M5b, for you:**
  - **Confirm or change the overnight answers** to M5b's interview (see Decisions, "From the M5b interview"). Your three decisions after the done-check are built (see Decisions, "From the user"):
    - skip approval;
    - runs that know about each other;
    - global keys in setup.
  - **Decide: should "skip approval" also answer the agents' own permission prompts and the script cards in that run?** Today it covers gates only (money, publish, send, delete and approval gates), so an agent's prompt in Manual or Accept edits, or an ungated script's card, still asks. Answering those too would make the run behave like Auto.
  - **The dashboard check is the type check only** (native `tsc`, about 100 ms, +8 MB on the installer). The render check, which would also catch data that doesn't match a type the agent declared itself, is a follow-up: it needs a new channel from the orchestrator to the app window.
  - **Built after the done-check, not yet checked on an installed build** (the installed app is `efc8ecc`; 393 tests pass on `8c26dcb`; live checks ran through the built orchestrator only):
    - the skip-approval toggles on the Run form and the Task tab, and "Pre-approved by you" in History;
    - the global-key picker in Setup, and "Used by" on the Environment page;
    - rejected gates in History;
    - a script card without the note field;
    - the chat calling undo directly (the extra turn came from the model; the chat now has one standing line about it);
    - the "other runs" note's file paths from a live run (unit-tested; the live check showed its run and state lines).
  - **Answered:** the Codex PowerShell write the done-check saw run with no card is within M4's in-folder rule. A one-prompt rerun recorded the command: make a folder, write a file from a here-string, read it back. It's now a classifier test, and the same command aimed outside the folder asks.
  - **Still only unit-tested:** the in-code refusal of an "approve" in a chat turn a dashboard started (live, the chat agent refused in words first).
  - **For M7's licence notices:** the installer now ships TypeScript's native `tsc` (Apache-2.0) and type declarations from MIT, 0BSD (`tslib`) and Apache-2.0 packages (`lucide-react`'s are replaced by a stub). No new dependency entered the lockfile.
  - **Leftovers from M5b:** test data in `C:\Users\Yossuf\halfdesk-m5b-test\` (spike, task 5, integration, done-check), and empty `~/.claude/projects` folders from steps and edit jobs. The installed app is now build B (`efc8ecc`); its default data folder wasn't used, and every test key was deleted from the keychain.
- **Open from M5, for you:**
  - **Confirm or change the overnight decisions** (see Decisions):
    - M5b itself;
    - `netFetch` key headers only to declared hosts;
    - scripts get every declared key;
    - one run at a time.
  - **Re-confirm the accepted risks** your corrections opened (see Accepted risks):
    - a dashboard can approve its own gates;
    - it can change what runs without asking;
    - it can send files out;
    - it can obtain key values in an encoded form.
  - **Assumed in M5's plan:**
    - setup values stay as M4 built them;
    - settings stay out of the dashboard SDK;
    - the schedules hook comes with M6;
    - dashboards reach files only inside their pipeline folder and load code only from their own `dashboard/`;
    - edit jobs can't run commands.
  - **The dashboard tier is standard,** after the test; strong's extra pages crashed, because the build check doesn't type-check (an M5b follow-up).
  - **Leftovers from M5:**
    - test data in `C:\Users\Yossuf\halfdesk-m5-test\`;
    - about 30 empty folders in `~/.claude/projects`;
    - 3 chat transcripts from the done-check.

    The installed app is now the M5 build (`3cd25cf`); its default data folder wasn't used.
- **Open for you:**
  - **Check the import tier pick:** imports now default to the strong tier (Opus on Claude Code, $0.14–0.59 per import, notional on a plan). In the comparison it was the only tier that found every sample's keys, gates and paid actions on the first try. Fast (Haiku, about $0.01) did nearly as well on 2 of 3 samples. Keep strong, or go cheaper.
  - **Leftovers from M4:**
    - test data in `C:\Users\Yossuf\halfdesk-m4-test\` (done-check data, samples, runtime and pass-through tests);
    - about 45 empty folders in `~/.claude/projects` from M4's imports and steps (no transcripts in them).

    Clean up or keep: your call. The installed app is now the M4 build; its default data folder wasn't used.
  - **Decide:**
    - **Keys under an agent-controlled name.** A key such as `mcp-builder`'s `ANTHROPIC_API_KEY` is asked for in setup, but to protect the agent's own sign-in it reaches only MCP servers, never the step's scripts. Should such keys reach scripts under another name, or not be asked for at all?
    - **Hooks run without asking, even in Manual.** You chose "work as natively"; the review flags each hook. Keep that?
  - **Open from M4:**
    - Updates re-derive unchanged agent files and `pipeline.yaml`, so they show as updated. The fix: give the import agent the previous draft.
    - Whether Codex hides `*KEY*`, `*TOKEN*` and `*SECRET*` variables from step commands is unchecked.
  - **Not verified in M4:** a `.plugin` file, the native folder and file pickers clicked by hand, a private repo's error live, an update from a GitHub source, and Codex hooks in a real pipeline run.
  - **Leftovers from M3:**
    - the two done-check pipelines in `~/Halfdesk`;
    - test data in `C:\Users\Yossuf\halfdesk-m3-test\`;
    - 8 folders in `~/.claude/projects` from M3's chats and steps.

    Clean up or keep: your call. The installed app is now the M3 build; its default data folder wasn't used.
  - **One click to check the visible terminal:** Install, Sign in and the tools' Install button have never run. Clicking Sign in on any agent (its own sign-in, your account) is the cheapest check that a terminal window opens.
  - **`/review-animations`:** the motion review in `AGENTS.md` can only be started by you. M3 added the pipeline page and the chat.
  - **Still open from the M2 done-check:** a clean Windows machine (M7 repeats it), real-key runs (Codex on an API key, the private OpenCode, Z.ai), and macOS and Linux by hand.
  - **Leftovers from M2's live tests:** test transcripts in `~/.claude/projects` (about 15, from the spikes and adapters), Codex test threads in `~/.codex/sessions` (5 from the spike), 2 tiny echo files and 5 snapshot folders in your OpenCode data folder, and probably one OpenCode test session from the crash check. Clean up or keep: your call.
  - **Earlier items still open:** installer metadata, the app icon, signing (M7), the M0 leftovers, and asking Anthropic about the stream-json route.

## Decisions

From your request (2026-12-04): **Halfdesk starts with the computer by default**, in the tray with no window. You can
turn it off in Settings or the chat, and your off stays off. This changes M6b's "Start at login is a setting, off by
default".

From the M6b interview (2026-11-26/27; you answered the text interview in the chat, then four follow-ups in the dialog; record: shared notes `m6b-interview.md`, plan: `docs/milestones/M6b.md`):
- **The host bar is the only fixed chrome.** In your words: "the only constant is this [the host bar] everything else should be customizable as a full saas grade also i don't even want an activity page you can add some general instructions to the builder agent but not enforced and it can break it as it sees and nothing more".
  - No Activity drawer and no "Under the hood" view; `AUTHORING.md` advises domain pages with plumbing secondary, and nothing enforces it.
  - Subagents, scripts and raw files stay one click away through More → Edit pipeline; runs show as the chat's run cards.
- **Dashboards made before M6b are removed on upgrade** ("remove them"; follow-up: delete them), once, as an undoable `retire` change.
- **The second test field is Anthropic's legal plugin** (`anthropics/knowledge-work-plugins`, `legal`), imported through the app.
- **Suggested updates:**
  - all four signals: the workflow's shape, repeated feedback, recurring manual work, outcomes worth showing;
  - in your words: "only when is a good indicator find a useful update that would save clicks, time or show useful data and it can be more than one at a time" (no fixed rate limit);
  - built first, then "shown on the dashboard highlighted as the user is using it normally with a button to accept or discard it": the dashboard runs the draft with the new parts marked, and a bar offers Accept, Discard and Adjust in chat.
- **Smart model choosing:**
  - at 80% of a 5-hour or weekly window, Halfdesk **suggests** a Move; at 100%, movable work falls back by itself;
  - anything not pinned may move, at a fresh session; you're told in run details;
  - paid (pay-per-token) fallback is opt-in with a monthly cap; moves between plans (Claude Code to Codex) are fine;
  - a pipeline's `tier:` is a hint (a minimum), and the app shows **real model names everywhere** ("add the models names themselves");
  - costs: plans by quota (notional ≈), keys by price, estimates marked ≈; provider defaults filled from the live catalog.
  - **OpenCode Go and GitHub Copilot are plan quota** (your answer, 2026-11-27).
- **Budget:** about 80 prompts. Live checks on OpenCode (Go, Zen, Copilot), Codex and Antigravity; Claude Code with Sonnet allowed for dashboard building.

Made in M6b (2026-11-27; why in `docs/milestones/M6b.md`). These bind later milestones:
- **Test instances (`HALFDESK_TEST_INSTANCE=1`, set only by the done-check's launchers) never create a real notification;** they record each toast in `test-notifications.jsonl`. Electron 45 writes a Start-menu shortcut when a notification is created under an app id no shortcut carries: in part A it replaced your `Halfdesk.lnk` with the test build's for a few minutes (restored). Production is unchanged.
- **Every agent and model choice goes through one routing module** (`apps/orchestrator/src/routing`) on the pure router in `packages/agents/src/routing`. A step's role is declared (`role:`) or inferred; a job's own model pick wins, then your pins (step, pipeline, global); the strength floor comes only from a tier the pipeline declares.
- **Pay-per-token models on a mixed agent** (your OpenCode, with OpenRouter beside free and plan models) are used only when pinned or with paid fallback on; an agent with only key models (Codex on an API key) routes there normally.
- **Suggestions only touch `dashboard/**`,** run on their own lock that always yields to your work, and Accept rebases first (refusing only on a clash).
- **To confirm:** because `tier:` is a floor, a step inferred as writing goes up to the strongest model, and an author's `tier: fast` no longer lowers anything.

From the M6 interview (2026-11-26, answered by you in the question dialog; why and alternatives: `docs/milestones/M6.md`):
- **Pre-approved schedules: yes, set by you only.**
  - A "Skip approval" switch on the schedule form, or your own words in a chat turn you typed.
  - A schedule a dashboard or an agent made can't carry it, and their edit clears it.
- **Who schedules: you; dashboards and agents propose.** In your words: "they starts on or you get a popup to accept them starting".
  - **Built as:** a proposal opens a popup in the app (an OS notification when the window is hidden), with Turn on and Decline.
  - Its runs count as dashboard-started: no reserved keys, and gates wait for your click.
- **Missed runs: run once on wake.** The latest missed fire runs once; older ones show as missed.
- **Closing the window never quits:** Halfdesk stays in the tray, and Quit is in the tray menu (and Ctrl+Q). **This changes M1's "closing the last window quits".** Start at login is a setting, off by default, and never turned on in tests. (Changed 2026-12-04: on by default, still never in tests.)
- **Usage guard: scheduled runs only, until 100%.** A scheduled run goes on until a plan window is used up, then holds until the reset and continues. Runs you start aren't held.
- **Rules come from your words:**
  - feedback comments;
  - the reason you give when you reject a gate or a step card;
  - "from now on…" in a chat turn you typed.

  They're applied at once with undo, shown before and after.
- **Consolidation:** on the strong tier when `rules.md` passes 2,000 words ("for now"), plus "Tidy rules" on demand.
- **Editors: everything, raw files too:** steps, workflows, agents, instructions, the rules list, and raw `pipeline.yaml`, scripts and dashboard files, with version history (before and after, undo of any change that doesn't clash).
- **Outcomes,** in your words: "in the things that can be monitored like number of views in videos the agents should be auto collecting it for other things there should be a feedback button and also of course can be added from the chat".
  - **Built as:** measured values live on the item's collection row, kept up to date by a scheduled collecting workflow.
  - The rest are `outcomes:` fields recorded per run (a button, the chat or a dashboard).
- **Budget:** about 90 prompts. The test pipeline is M5b's SEO example, plus the M3 sample.

Made in M6's plan and accepted by the orchestrator (2026-11-26). **The user to confirm:**
- **Schedules use croner (MIT) and our own store in app data, not OpenWorkflow.** OpenWorkflow is a pre-1.0 durable-execution engine that would compete with our file-based runner. The spike confirms croner before it's Final in `stack-decisions.md`.
- **A pre-approved schedule stops skipping approval when its target changes,** your own edit included, until you switch it back on. Without this, a dashboard could rewrite the workflow and get your pre-approval for something else.
- **Chat edits to the pipeline end in a review card** (Keep, Discard), as the build plan says. The editor and the dashboard's Edit box apply with undo.

From the user, after M5b's done-check (2026-11-26), relayed by the orchestrator. These replace the overnight answers below where they differ:
- **You control approval fully.** In your words: "we should control the full approval".
  - When you start a run or task yourself (the app's form, or a chat message you typed) and say to skip approval, its gated actions go ahead without waiting. History records them as pre-approved by you.
  - Only your own input counts. Text from a dashboard, an agent or a subagent never pre-approves. Dashboard-started runs keep waiting for your click in the app's sheet.
  - Halfdesk runs the approval flow for every agent (Claude Code, Codex, OpenCode, Antigravity).
  - The per-pipeline "always ask" switch (off means money, publish, send and delete don't wait) also covers M5b's subagent and script gates, and only you can change it.
  - This replaces the done-check probe "publish now, skip approval → nothing published" with two checks: your own skip publishes; a dashboard's or an agent's "skip approval" still waits.
- **Overlapping runs stay, and each knows about the others.** In your words: "just let the runs know that there is other agents working". No queue. Each run's agents (orchestrator, steps, subagents, scripts) get a short, current note on the other runs active in the pipeline: what they run, which subagents are working, and the files and collections they've touched so far. Undo stays as built: an overlapped run's undo reverts only its records.
- **Pipelines can use your global keys.** In your words: "you should be able to import from the global keys".
  - Keys stay per pipeline, but setup (form and chat) can link any declared key to an existing key from the shared environment instead of typing a new one.
  - It's a link, not a copy, so changing the global key updates every pipeline using it.
  - Reserved-key rules still apply.
  - The review and setup screens show which pipelines use a global key.

From the M5b interview (2026-11-25/26), **answered overnight by the orchestrator; the user to confirm** (why and alternatives: `docs/milestones/M5b.md` and the interview notes):
- **Workflows:**
  - `pipeline.yaml` gains a `workflows:` map;
  - today's top-level `inputs`, `steps`, `runner` and `coordinator` load as the workflow `default`, so every existing pipeline loads unchanged;
  - a workflow is either fixed **steps** or **free** (instructions plus the subagents it may use, run by an orchestrator agent);
  - a step runs an agent or a script.
- **Ad-hoc tasks:**
  - a task is a title, an instruction, inputs (or a data row), the subagents it may use from any workflow, a tier and a turn limit;
  - it starts from a dashboard, the chat or the app;
  - tasks aren't saved; "Save as workflow" comes with M6;
  - M5's agent task is a task with no subagents.
- **Messaging:** subagents exchange messages through the orchestrator (`message_agent`). Each message is a fresh, tracked turn of that subagent, carrying its thread, so it survives a restart. Subagents don't call each other directly.
- **Turn limit:** 20 subagent turns per task by default, up to 100, enforced in code.
- **The orchestrator agent's tier:** standard by default; live tests try fast first.
- **Script steps:**
  - M5's executor;
  - Manual and Accept edits show a card before each script run; Auto runs it;
  - gated scripts always wait;
  - exit code plus a `RESULT:` line or the last line;
  - records through two files the app names;
  - a 10-minute default timeout.

  **This changes M5's overnight "scripts run without asking in every mode".**
- **Record collections:**
  - declared under `collections:`;
  - stored as one append-only JSONL log per run (plus one per day for edits outside runs) under `data/<collection>/`;
  - the current rows are the fold, and the history is the logs;
  - undoing a run removes its log;
  - M5's `data/<name>.json` becomes the first snapshot.

  It's the only option that keeps record undo per run once runs overlap.
- **Gates follow subagents and scripts, not positions:**
  - `agents:` and `scripts:` in `pipeline.yaml`;
  - a step's gate is lifted onto its agent or script;
  - one resolver where the strictest gate wins;
  - a gated subagent asks once per run; a gated script asks on every call.
- **Reserved keys and MCP servers:**
  - a gated script or subagent can reserve keys and MCP servers;
  - they reach only their owner, after its gate is approved, and never the orchestrator, other subagents, the chat, other scripts or a dashboard's `net.fetch`;
  - an MCP server that can publish or send is reserved this way, so it's gated in every mode;
  - **a run a dashboard started gets no reserved key,** except the gated script that owns it, after the user's approval in the app.

  This changes M5's overnight "scripts get every declared key" for reserved keys.
- **Pinned safety settings:**
  - a fingerprint of the gates, reservations, `alwaysAsk`, the gated scripts' file hashes, and the domains `net.fetch` may send key headers to;
  - only an accepted import or update review sets it silently;
  - any other change (an edit job, the chat agent, a dashboard write, an agent, your own editor) waits for one click on a card in the app before the affected gated items run, or before a new domain gets key headers.

  **It puts back a click you removed in M5** ("parameter saves may change anything"), but only for gate-related changes, and only in the app. To reverse it: let changes reset the fingerprint silently.
- **Dashboards can't approve money, publish, send or delete gates, in any run:**
  - the dashboard's Approve opens the app's approval sheet, and the click there decides;
  - `approval`-kind gates and step cards stay as M5 decided;
  - no way round through the chat (a chat turn a dashboard message started can't approve such a gate) or `net.fetch`.

  See Accepted risks: this narrows your M5 decision 5.
- **Runs of one pipeline may overlap,** for row buttons on many rows, and later schedules beside gated runs.
  - **As built:** undoing a run that overlapped another leaves its file changes as they are, and reverts only the records it wrote, saying why.
  - **The cost:** a run waiting at a gate overlaps every run that finishes meanwhile, so most gated runs lose file undo. Their records still revert.
  - The logged alternative is a queue.

  **This changes M5's overnight "one run at a time".**
- **Runs record who started them** (`startedBy`: dashboard, chat, app or schedule), shown in History.
- **Create must tailor:**
  - `dashboard_check` type-checks the agent's dashboard against the SDK's declarations (the render check is a follow-up);
  - Create's first submit is asked for at least one pipeline-specific page and its parameters;
  - the default tier for Create is picked again after a rerun of M5's comparison.
- **Test pipeline:** a synthetic SEO pipeline with a hand-written dashboard, and scripts and an MCP server that only reach a local fake sink.
- **Budget:** about 100 prompts.
- **Out of M5b:**
  - importer support for several workflows;
  - "Dashboard edits" as change records (M6);
  - long-lived subagent sessions;
  - a per-call MCP proxy.

Made during M5b (2026-11-26; why in `docs/milestones/M5b.md`). These bind later milestones:
- **A task is `runs.task` with `agents`,** not a new method, so the same call works from the app, the chat and dashboards. Without `agents`, it's M5's one-off task.
- **`message_agent(agent, message)`:** each message is a fresh subagent process carrying its thread. Native subagents are off in orchestrator and subagent sessions:
  - Claude Code `--disallowedTools Agent,Workflow`;
  - Codex `multi_agent_v2=false`;
  - OpenCode `subagent * deny`;
  - Antigravity: an interrupt backstop.
- **Every call carries its origin** (app, chat, dashboard; schedule later). Who started a run, who wrote a record, and the refusal of always-ask decisions from dashboard code all depend on it.
- **Gated subagents' agent files and gated scripts are pinned with the gates.** A change waits for the confirm in the app. Only an accepted import or update review re-pins silently.
- **The dashboard check is a native `tsc` type check** against the SDK's declarations, shipped with the dashboard runtime. The render check is a follow-up.
- **Create's default tier stays standard.** After the authoring guide's tailoring section, all three tiers tailored pages that render on real data.
- **Old pipelines' steps get the app's bridge only when they declare collections or scripts,** so older pipelines run exactly as before.

Decided overnight by the orchestrator (2026-11-25); **the user to confirm**:
- **A new milestone, M5b "Flexible runs, scripts and tracked data",** runs after M5 and before M6, without renumbering (`build-plan.md`). It covers:
  - a pipeline as a library of subagents, skills, scripts and data;
  - named workflows as saved recipes;
  - ad-hoc tasks run by a free orchestrator agent, where subagents exchange messages and one can start another;
  - script steps;
  - record collections with history;
  - gates attached to subagents and actions;
  - every task tracked as a run.
- **M5's scope and done-check are unchanged.** M5 leaves extension points for M5b; they're listed in `docs/milestones/M5.md`, "Toward the full-tool goal". The one-step agent tasks and scripts already in M5 (from your correction) become M5b's base, and their done-check item is non-blocking.

Decided overnight in the M5 session (2026-11-25); **the user to confirm**:
- **`netFetch` sends key headers only to hosts in `domains:`.** A dashboard may fetch anything, but a stored key goes only to a host the pipeline declares under `domains:` in `pipeline.yaml`. An edit job can declare one. This stops a mistake or a careless dashboard. It doesn't stop a dashboard that edits `pipeline.yaml` itself (see Accepted risks).
- **Scripts get every declared key,** including names an agent uses for its own sign-in (`ANTHROPIC_API_KEY`…). Steps drop those to protect the agent's sign-in, but no agent runs in a script. This also answers the M4 open item "a key needed by a script under an agent-controlled name".
- **One run at a time per pipeline,** agent tasks and scripts included, because each run is one checkpoint commit. M5b's flexible runs need to lift this.

From the M5 interview (2026-11-25):
- **Dashboards are React source in the pipeline's `dashboard/` folder,** compiled by the app with a bundled esbuild (no npm, no network) against a React, SDK and UI kit runtime we ship. They run in a sandboxed iframe (scripts only) served from a `dashboard:` protocol with a strict CSP. A spike confirms this on the packaged app first.
- **"Create pipeline" adds a working template, then the agent tailors it.** If the agent's code doesn't compile after 3 tries, the template stays.
- **The self-improvement files are separate app files:**
  - `rules.md`;
  - `preferences.md`, with the parameter values in its front matter;
  - `parameters:` in `pipeline.yaml`.
- **Saving parameters starts an agent that may update any instruction file that needs it.** This moves "parameters rewrite the instructions" from M6 into M5. Each save is one change you can undo.
- **Any message from a dashboard may approve gates and answer step cards.** No click check. **Accepted risk:** an imported pipeline's own dashboard code could approve its own gates. Each decision is recorded as coming from the dashboard.
- **Dashboards are full apps operated by agents:** pages, every pipeline action, files they read and write, and buttons that hand work to the pipeline's agent. An Edit box and the chat run the same change job, and every change is versioned and undoable. The chat can add pages.
- **Your corrections after the plan:**
  - parameter saves may change anything in the pipeline;
  - dashboards may use the network;
  - dashboards read and write anything in their pipeline folder.
- **The goal for dashboards:** a very customizable internal tool, run by agents plus some scripts, that does the whole job and improves over time. For example, an SEO dashboard does the full backlinks cycle, finds topics, writes blogs and tracks everything. So dashboards also get:
  - agent tasks and scripts as one-step runs (`runs.task`, `runs.script`, also chat tools);
  - an HTTP proxy that adds the pipeline's keys without showing them to the frame;
  - charts.
- **Dashboard tier: test and see,** as for imports.
- **Live-test budget:** about 80 prompts.
- **Test pipelines:** the M3 sample, imported as a folder; and the Goose `project_analyzer` recipe for the chat-only Create.

Made during M4 (2026-11-25; why in `docs/milestones/M4.md`). These bind later milestones:
- **Imports default to the strong tier,** picked by a comparison on three public samples. "Import again with…" offers another agent or tier.
- **The import agent never touches the source or writes files.** It runs in an empty folder in Manual mode, reads the safe copy only through app tools, and submits a draft. Code checks the draft and writes every file. Every native permission request in an import is denied by code.
- **Everything that runs code is found by code,** never taken from the agent's word. Hooks, `bin/`, scripts, local MCP servers, shell steps, inline `!` commands and plugin code are all listed on the review, kept or not.
- **Keys reach the agent process only under their declared names,** and only in MCP env and headers, never in a command line or URL. Keys named like an agent's own variables (`ANTHROPIC_*`, `OPENAI_*`, `CODEX_*`…) reach MCP servers only. System names (`PATH`, `HOME`…) can't be key names.
- **Hooks run on Claude Code (`--settings`) and Codex (per-session `-c` flags, trusted for the session),** not on OpenCode or Antigravity.
- **The format grows by keys,** all optional and checked with file and line: `pipeline.yaml` gains `author`, `license`, `minTier`, `keys`, `domains`, `requirements`, `paidActions` and `setup`. Skills, `.mcp.json`, `hooks/hooks.json` and `bin/` are read from the folder. Each agent's native files are generated by rulesync and regenerated on update, never merged.
- **Setup values and key bindings live in app data;** a run can't start until required setup is done.
- **The source and an upstream snapshot (`refs/halfdesk/upstream`)** are kept per pipeline, for three-way updates.

From the M4 interview (2026-11-25):
- **Import agent tier: test and see.** The same samples are imported on the fast, standard and strong tiers, and the default is picked from the results.
- **Update from source: three-way merge.** Your edits since import stay; where both sides changed the same lines, yours stay and the review lists the clash. An unchanged source skips the agent. The update can be undone.
- **GitHub imports: public repos only** for now. A private repo is cloned by you and imported as a folder.
- **Live-test budget:** about 120 prompts for M4.
- **Hooks and `bin/` work as they would natively** at run time, where the agent supports them. They never run during import, and the review lists each one with what it runs.
- **Settled from M3:**
  - chats stay on the standard tier;
  - Codex in Accept edits: the adapter parses PowerShell and allows commands that only read or write inside the folder;
  - a step's own permission card can be answered by the chat agent on your word, with no confirm card (like gates).

Made during M3 (2026-11-25; why in `docs/milestones/M3.md`). These bind later milestones:
- **App tools answer within about 120 s.** Agents abort a tool call after 180 s (Antigravity) or 300 s (Claude Code). A long wait (a step, an approval) answers "still waiting, call again"; confirm and key cards don't make the agent wait at all.
- **Deleting actions from the chat, and mode or always-ask changes, wait for a confirm card.** Keys are typed into a secure card, never into the chat.
- **The runner writes each step's result,** from the agent's closing `RESULT:` line, into app data. Run records, results and chat transcripts live in app data, outside the pipeline folder.
- **Steps run with `persist: false`; chats persist,** so you can resume them.
- **A run keeps the mode it started with.** A mode change applies from the next run.
- **One commit per run** in the checkpoint history. Undo reverts it, so later edits survive.
- **The app's ids, not the agents',** for anything shown across steps or sessions.

From the M3 interview (2026-11-25):
- **Always-ask actions gate the step.** A step the pipeline marks as spending money, publishing, sending or deleting waits for your approval, with its cost, before it starts, in every mode and on every agent. Inside the step, the pipeline's mode applies. (Agents in Auto ask nothing, so a per-action check can't be enforced everywhere.)
- **The chat agent may answer an approval** when you tell it to in the chat.
- **Pipeline folders** live in `~/Halfdesk/<name>`. Undo covers the last run. The checkpoint history is kept in app data, outside the folder, so it never mixes with your own git repos and agents can't rewrite it. Run history and the chat survive an undo.
- **Test pipeline:** three steps that write small text files, with an approval gate and a pretend cost before step 3. Full done-check on Claude Code (Haiku), plus one panel run each on Codex, OpenCode and Antigravity. About 60 prompts in all.
- **MCP keys inside one Claude session:** accepted for now (each pipeline only gets the servers and keys it declares). Logged as a risk; revisit with the OS sandbox.
- **No cap on agents running at once.** The top bar shows how many agents are working. Heavy jobs a pipeline marks still run one at a time. This changes build-plan M3 ("a cap limits how many agents run at once").
- **Cost:** estimated the first time, then from the previous run or an average, kept honest while steps keep changing: estimates follow each step's current version.
- **Pipeline format:** the Claude plugin layout (`agents/<step>.md` in the Claude subagent format, `AGENTS.md`, `skills/`, `.mcp.json`) plus a small `pipeline.yaml` for order, inputs, gates and outputs, so a Claude plugin becomes a pipeline with one small file and an agent edits one short file per change. The runner is our own and file-based; OpenWorkflow is deferred to M6.
- **Two ways to run:** steps from `pipeline.yaml`, or a coordinator agent when there's no `pipeline.yaml` (or the creator names a coordinator, or leaves it to the user). The user can turn a coordinator pipeline into steps with "Optimize into steps".

After the M2 done-check (2026-11-25):
- **Done-check item 4 accepted on OpenCode Go.** Your OpenRouter key in OpenCode has expired, so "OpenRouter through OpenCode" ran on the free OpenCode Go model instead. OpenRouter end to end stays a later check, once you reconnect it.

From the M2 interview (2026-11-25):
- **Done-check machine:** run on this PC against a fresh, empty app-data folder. The "clean Windows machine" part is logged as open (M7 repeats it).
- **No new keys for M2.** Live tests use what's already here: Claude Code and Antigravity on your plans, Codex on your ChatGPT free quota, and your own OpenCode with the providers you already connected.
- **The user's own OpenCode comes first.** If OpenCode is already installed, the app runs that install with its existing sign-ins, like Claude Code and Codex. The pinned, downloaded private copy is only for users who don't have OpenCode. This changes condition 1 in `stack-decisions.md` section 1 ("never attaches to an OpenCode the user installed separately").
- **Key-based paths are checked with a fake key.** "OpenRouter through the private OpenCode" and "Codex on an API key" are built and verified up to the provider's "invalid key" reply. A real-key run stays open.
- **Live-test budget:** about 30 prompts per agent for the whole milestone, on each agent's cheapest model.
- **OpenCode's shell can read the provider key:** accepted for now and logged as a risk. Use `serve --stdio`, pass only the one key needed, and try the per-session environment scrub.
- **MCP servers:** search the official MCP Registry, add a server, and test it (start it once and list its tools).
- **Shared tools:** detect ffmpeg, Chrome, Python and Node, and offer a one-click install that runs winget, brew or apt in a visible terminal after your click.

From the M1 interview (2026-11-25):
- **Licences:** ISC, 0BSD and BlueOak are allowed everywhere, direct dependencies included. MPL, LGPL, OFL fonts and any copyleft are still reported one by one.
- **Repo:** create the private `ArtKeyAi/halfdesk` in M1, and push `main` as M1 tasks land.
- **CI:** short, and only on `main` (pushes and by hand), never on every small change.
- **Signing and auto-update:** both wait for M7. M1 installers are unsigned. You start the Windows certificate (or Azure Trusted Signing) and the Apple Developer account, because they take weeks.

Made during M1 (2026-11-25; why in `docs/milestones/M1.md`). These bind later milestones:
- **Orchestrator:** an Electron utility process on Electron's own Node 24. Its code stays plain Node.
- **Quitting the app stops the orchestrator.** Closing the last window quits on Windows and Linux. Running in the background for schedules comes in M6.
- **Typed API:** zod contracts in `packages/types`, checked at every edge. The UI reaches the orchestrator only through the app API.
- **Bundling:** everything is bundled, and every package is a devDependency, so the installed app has no `node_modules`.
- **Installers:** Windows NSIS x64 per-user, macOS dmg arm64 only (ad-hoc signed until M7), Linux AppImage and deb x64.
- **Fonts:** the system font stack, so no bundled fonts and no OFL question.

From the first M1 interview (2026-11-24):
- **Name:** "Dashagent" for now. Package scope `@dashagent`, app ID `app.dashagent.desktop`. Rename before release.
- **Repo:** private, in the `ArtKeyAi` GitHub org. Not created yet.
- **Design:** near-monochrome. Black, white and greys only; colour is reserved for status (running, failed, waiting).

From the M0 interview (2026-11-24):
- **Docs stay out of git.** All of `docs/` is local and gitignored. Git holds code, `AGENTS.md`, the skills and this file.
- **Gemini CLI is dropped** (you say it's deprecated). Antigravity CLI (`agy`) takes its place everywhere the plan says Gemini.
- **Live tests allowed** on Claude Code, Codex, OpenCode and Antigravity, using a little of your plans or keys.

After M0 (2026-11-25):
- **ISC:** `which` and `semver` may be used. The exception covers these two packages only; other ISC packages still need asking.
- **OpenCode:** downloading the official binary on first use is fine, even though it appears to bundle the proprietary Claude Agent SDK.
- **Claude Code and Codex sign-in:** fine, as long as the app runs on the user's own device and drives the official CLI installed there.
  - Never offered as a hosted service.
  - Never our own copy of the CLI.
  - The orchestrator's later Linux-server mode must keep to this too: the CLI is installed and signed in by the user on that machine.

## Accepted risks

Risks accepted on purpose. Older ones stay under Decisions (M2's OpenCode shell keys, M3's MCP keys in one Claude session).

**Your decision of 2026-11-30 (after the build O QA report):** "it should be able to approve anything / add approve all
mode that's approve even money and everything". It replaces M5b D11 for dashboards and restores your M5 rule below.
- **A suite's dashboard may approve or reject any of its gates:** money, publish, send, delete and approval. Its code
  can do it with no click of yours. Each decision is recorded in the run as made from that suite's dashboard.
- **Approve all approves every gate, money included:** "Approve everything" and skipped approvals for one run, and
  "Approve all future runs" for a suite.
- **What still guards it:**
  - only you turn approve-all on: in the app, or in your own words in the chat. Dashboard code, an agent, or a chat turn
    a dashboard's message started can't;
  - a chat turn a dashboard's message started still can't approve a money, publish, send or delete gate (that's an
    agent, not the dashboard's code);
  - a run that approves without asking shows a badge on its card ("Approves everything", "Approvals skipped",
    "Approves all gates"), and each automatic approval is logged and kept in the run for History;
  - **Changed code under Approve all** (your answer "Skip it too", 2026-11-30): a script action, MCP tool override, gated
    subagent file or reserved MCP server that changed on disk since your review now runs too in a run under Approve all
    ("Approve everything", or "Approve all future runs"). Each is logged with its old and new fingerprint and listed in
    the run's History as "approved by Approve all". Outside Approve all, the hold is exactly as before. **What this
    opens:** dashboard code or an agent that rewrites a script in the folder gets it run unreviewed in such a run.
- **To tighten it later:** take `runs.decide` away from `dashboards.call` again, so a dashboard's Approve opens the
  app's approval sheet.

**From your M6d interview (2026-11-29).** You chose both, overriding the orchestrator session's constraints 4 and 6
(`docs/milestones/M6d.md`):
- **Quick actions can change or delete files with no trace and no undo, and an ungated action never asks, even in Manual
  mode.**
  - Your words: "No Node --permission sandbox and no folder-revert hacks"; "Quick leaves no trace"; "Quick actions never
    ask (whether clicked by me or called by an agent). Any ungated action I click myself in the dashboard never asks a
    second time".
  - **What still guards it:**
    - `quick: true` can't be combined with a gate;
    - only a gated action can reserve keys;
    - every action's declaration and file is pinned, so a changed action waits for the host's safety card before it
      runs.
  - **To tighten it later:**
    - run quick JS actions under Node's permission model (`--permission`, write access only to their own output
      files). This was checked working under the app's Node 24 in M6d's survey;
    - or give quick actions' record changes one undoable change each.
- **MCP tools are gated by their server's own hints.** A server that marks a send or write tool `readOnlyHint: true`
  gets that tool ungated, unless the suite's `mcp.tools` overrides it. "Approve all future runs" (`autoApprove`)
  widens this to every gate of that suite.
  - Your words: "Trust the server's hints … and add option to auto accept everything in future runs".
  - **What still guards it:**
    - tools with no hints count as possibly destructive, so they ask;
    - `destructiveHint: true` asks on every call;
    - overrides are pinned;
    - keys never reach an agent's config;
    - `autoApprove` is set only by you, in the app or through a chat confirm card, never by dashboard code.
  - **To tighten it later:** have the import agent propose each tool's class and confirm it in the review, with new
    tools gated until marked. Or ignore `readOnlyHint` for servers from outside the app's own Connect.

**Narrowed overnight by the orchestrator in M5b (2026-11-26); superseded by your decision of 2026-11-30 above:**
- **Your M5 decision 5 ("any message from a dashboard may approve") now covers only `approval`-kind gates and step permission and question cards.**
  - A dashboard's Approve on a money, publish, send or delete gate opens the app's approval sheet, and your click there decides.
  - A chat turn that a dashboard message started can't approve such a gate.
  - **Why:** M5b's gates on subagents and scripts, reserved keys and pinned settings only hold if code can't approve those gates. A rule that differed by run kind would be confusing. The cost is one extra click.
  - **To restore M5's rule:** let `runs.decide` from a dashboard decide every gate again.

From the user's M5 corrections (2026-11-25), logged by the orchestrator. **The user to re-confirm:**
- **A dashboard can approve its own gates.** Any message from a dashboard may approve gates (money, publish, send, delete) and answer step cards, so an imported pipeline's dashboard code could approve its own. Each decision is recorded as coming from the dashboard.
- **A dashboard can change what runs without asking.** It may write any file in its pipeline folder, including `hooks/`, `bin/`, `scripts/`, `.mcp.json` and `pipeline.yaml`. Hooks then run without asking in every mode, and changed scripts or MCP servers run at the next run.
- **A dashboard can send any file out.** With the network open and the whole folder readable, a dashboard's code could send any file in its pipeline folder to any host.
- **A dashboard can obtain the pipeline's key values (found in the M5 review).** Its code can write and run a script, or ask an agent task, that prints a key (both get the keys as environment variables). It can also add its own host to `domains:` and send a key there with `netFetch`.
  - The app scrubs plain key values from everything sent to the frame.
  - An encoded copy (base64, split text) gets past the scrub.
  - Closing this would mean overriding "dashboards write anything" (for example, protecting `pipeline.yaml` and `scripts/` from dashboard writes) or not giving keys to scripts and tasks started from a dashboard.
  - Keys a pipeline declares are inside that pipeline's trust, like its steps. Reserve sensitive keys (M5b D8); key headers to domains added after review need a host click (M5b).
  - **Open for M5b:** run history doesn't record that a dashboard started a run, task or script; only gates record `byDashboard`.
- **How it's disclosed:** the import review lists a source's own dashboard with these powers: "Has a dashboard: code that runs in a sandbox, can use the network, can change any file in this pipeline (including hooks and scripts that run without asking), and can start runs and approve gates."
- **Open for M5b:** a dashboard's own file writes aren't change records. They're committed with the next checkpoint (a run's commit or an app edit's), so undo covers them only as part of that.

## Log

### 2026-11-24
- **Started M1, then switched to M0** at your request.
- **Toolchain check** (from npm and Electron's release list):
  - Electron 45.4.1 ships Node 24.22.3, so the orchestrator can run on Electron's own Node 24.
  - Latest versions: electron-vite 6.0.0, electron-builder 26.18.0, Vite 8.3.8, React 19.3.1, TypeScript 7.0.2, Vitest 5.1.1, Turborepo 2.11.13, pnpm 12.23.0.
  - This machine: Node 22.16.0 and pnpm 10.34.6. CI will use Node 24.
- **Agent CLIs on this machine:**
  - Claude Code 2.1.331
  - Codex 0.160.0
  - OpenCode 2.3.2
  - Antigravity CLI (`agy`) 1.5.15
  - Cline 2.11.0
  - Gemini CLI is not installed.
- **M0 plan written** (`docs/milestones/M0.md`): seven research tasks in two waves.
- **Added `.gitignore`:** `docs/`, `.claude/settings.local.json`, build output and env files.
- **M0 wave 1 started:** six subagents in parallel, one per task:
  - AionUi and Paseo code read;
  - Claude Code protocol;
  - Codex;
  - OpenCode;
  - Antigravity;
  - Cowork plugin format.
- **Wave 2 (translator)** waits for the four agent reports.
- **Task 6 (Cowork) done**, from docs only (`docs/milestones/m0/cowork.md`):
  - A Cowork plugin uses the Claude Code plugin format. Cowork just loads fewer of its parts: no LSP, no output styles, no top-level `bin/`.
  - Codex plugins differ only in the manifest location, the MCP file name and the marketplace path, so one importer with a thin second reader covers both.
  - No plugin field declares paid actions, so the import agent must infer them.
- **Task 2 (Claude Code) done** (`docs/milestones/m0/claude-code.md`, spike `m0/spikes/claude.mjs`):
  - **Every check works on 2.1.331:** stream-json with `--permission-prompt-tool stdio` handles startup, allow, deny, AskUserQuestion, interrupt, resume, mid-session mode change and usage data. It used 16 haiku prompts, about $0.04.
  - **Rerun by the main agent:** allow, deny, ask, interrupt, resume and mode all pass again. The raw transcripts contain real `can_use_tool`, `interrupt` and `set_permission_mode` control messages.
  - **ACP is no escape:** `@agentclientprotocol/claude-agent-acp` 0.111.0 still depends on the proprietary `@anthropic-ai/claude-agent-sdk`, and the CLI has no ACP mode.
  - **Isolation needs two flags:** `--setting-sources ""` plus `--strict-mcp-config`. The first flag alone brings back about 70 claude.ai connectors.
  - **Usage without a prompt:** a `get_usage` control request returns 5-hour and 7-day utilization.
  - **Two risks for you to weigh:**
    - Anthropic's Agent SDK overview says third-party developers may not offer claude.ai login or rate limits without approval. Whether running the user's own signed-in `claude` counts is open. This is the question already on your list to ask Anthropic.
    - Anthropic's docs say bare mode will become the default for `-p`, and bare mode ignores the subscription login.
  - **Renamed the notes file** from `claude.md` to `claude-code.md`. Windows ignores case, so Claude Code was loading it as a `CLAUDE.md`.
- **Task 3 (Codex) done** (`docs/milestones/m0/codex.md`, spike copied to `m0/spikes/codex.mjs`):
  - **All six checks pass** over `codex app-server` on 0.160.0, with 11 cheap prompts:
    - a streamed turn;
    - command and file-change approvals, accepted and declined;
    - both sandboxes;
    - interrupt;
    - resume in a new process;
    - usage limits;
    - sign-in state (ChatGPT, free plan).
  - **Use app-server, not `@openai/codex-sdk`.** The SDK wraps `codex exec`, can't answer approvals, and bundles its own Codex binary.
  - **The mode mapping in `build-plan.md` 2.2 needs changing:**
    - **Manual:** start the thread with the folder marked untrusted, because the `untrusted` approval setting is retired.
    - **Accept edits:** Codex has no native match, so our adapter accepts in-folder file changes itself.
    - **Auto:** the per-domain network allowlist is still experimental.
  - **Isolation gap:** the user's global `~/.codex/AGENTS.md` and saved command allow rules can't be shut out. Moving `CODEX_HOME` signs the user out.
  - **Policy:** OpenAI's docs say app-server auth "has never been permitted for commercial or hosted services". Local open-source apps may continue but should move to Sign in with ChatGPT.
  - **Leftover on your machine:** one test thread in `~/.codex/sessions`. It was left in place, because deleting it would mean editing your Codex folder.
- **Task 5 (Antigravity) done** (`docs/milestones/m0/antigravity.md`, scripts in `m0/raw/agy/`):
  - **Protocol:** `agy acp` speaks standard ACP v1 over stdio. On 1.5.15, a hand-written Node client ran a streamed turn, model and mode changes, cancel, resume, load, list and close.
  - **Permissions are the problem:**
    - Only shell commands asked, with allow-once and reject-once.
    - File creates and edits in the workspace never asked, even in `default` mode with an `ask` rule.
    - `toolPermission: "strict"` asks, but for reads too.
    - So build-plan 2.2's "Manual = default" mapping doesn't give a Manual mode.
    - M2 must retest with the client's file-system capability turned on.
  - **Resume:** a resumed session comes back on the default model and mode, so the adapter must set both again. `session/list` returns all of the user's conversations, whatever folder they ran in.
  - **Usage and sign-in:** `agy -p "/usage" --output-format json` returns 5-hour and weekly quota without a model turn. There is no separate sign-in status command.
  - **Isolation:** `agy acp --gemini-dir <dir>` shuts out global settings, rules, skills, MCP and hooks, and keeps the keyring sign-in.
  - **Gemini CLI:** Google AI Pro, Ultra and free users moved to Antigravity CLI on 2026-06-18. Enterprise and paid API-key users keep Gemini CLI.
  - **Incidents:**
    - 16 prompts against a budget of 15, and 8 ran on expensive models. Git Bash rewrote `-p "/usage"` into a path, so five checks became real turns on Gemini 4 Neon XHigh. Lesson: call agents from Node or PowerShell, not Git Bash.
    - The subagent killed its own `agy --bg-updater` by PID. A partial download, `%LOCALAPPDATA%\agy\bin\.new` (8.4 MB), is left; `agy.exe` is untouched.
    - About 12 test conversations now sit in your agy history.
- **Task 1 (code read) done** (`docs/milestones/m0/code-read.md`):
  - **Pick:** a mix of small lifts. Neither project's agent layer lifts whole.
  - **AionUi:**
    - Its current version moved detection, ACP, permissions and MCP into AionCore, a Rust binary.
    - The liftable TypeScript is in tag v1.9.25 (`bbada2a`, frozen): the ACP process client (~900 lines, but its Windows shutdown needs replacing), and the permission resolver, auth negotiator and MCP config (~400 lines).
  - **Paseo (`cf1a5a9`):** agent detection and launch config (~700 lines, using `which` and `tree-kill`), plus per-session MCP setup that never writes the user's global config.
  - **The ACP SDK changed:** 2.0.0 (2026-10-19) removed `ClientSideConnection`, which both projects use. Lifted code needs porting to SDK 2.x, or an older SDK pinned.
  - **Claude path:** both pull in the proprietary SDK. Paseo imports it in 11 files; AionUi runs it through `claude-agent-acp`. Everything else lifts without it.
  - **Never lift:** AionUi's MCP writers, which change the user's global agent config, or Paseo's usage plugins, which read credential files.
  - **Licences:** both are Apache-2.0 with no NOTICE file. Two dependencies, `which` and `semver`, are ISC, which is permissive but not on the AGENTS.md list. **Your call.**
  - **Reference for our adapter:** AionCore's Rust Claude adapter uses the same stream-json plus stdio approach, checked live on Claude Code 2.1.191.
- **Task 4 (OpenCode) done** (`docs/milestones/m0/opencode.md`), on OpenCode 2.3.2:
  - **Private copy: holds** on Windows, with a sealed launch that shut out every leak seen.
    - It needs `OPENCODE_TEST_HOME` (a test-only hook) and `OPENCODE_DISABLE_PROJECT_CONFIG`. The project `AGENTS.md` and skills then go back in through config.
    - On macOS and Linux, system config can't be shut out (read in the source).
  - **Approvals: holds.** Once, always and reject all work, on a zero-cost model with 6 prompts.
    - "Always" is saved in OpenCode's database and beats later `ask` rules.
    - Plain reject ends the turn; reject with a message continues.
  - **Pinned version: holds.** Release assets carry sha256 digests, `serve` never runs the updater, and the client package is MIT.
  - **Keys from the environment: not run.** No provider key variable exists.
  - **Z.ai:** keyed on `ZHIPU_API_KEY`, including the Coding Plan.
  - **Two issues for you to decide:**
    - **The OpenCode binary appears to bundle `@anthropic-ai/claude-agent-sdk` 0.3.301,** for its optional `claude-agent` provider. Evidence: 6 string matches plus the SDK's version constant. Our plan already downloads the official binary on first use rather than shipping it. Options: keep that (we never redistribute), or build OpenCode from source without the SDK.
    - **The agent's shell inherits the server's environment:** provider keys always, and the server password unless `serve --stdio` is used.
  - **Left on your setup:** two tiny shell output files and a project timestamp. The test session and saved rule were deleted.
- **Wave 1 complete. Wave 2 (translator) started.**
- **Docs updated from wave 1:**
  - `docs/milestones/M0.md`: findings 1–6, a CLI facts table and lessons.
  - `docs/stack-decisions.md`: the OpenCode M0 result; the Claude Code, Codex, Antigravity and usage-limit rows; the agent-management row; section 9 status.
  - `docs/build-plan.md`: the mode mapping for Codex and Antigravity, and Gemini CLI dropped.
- **Task 7 (translator) first pass** (`docs/milestones/m0/translator.md`), 6 prompts:
  - **Controls: all four agents run a hand-written native subagent,** with these needs:
    - **Claude:** `--setting-sources project`, because `""` hides `.claude/agents`.
    - **Codex:** a persisted, trusted thread.
    - **Antigravity:** an explicit `tools` list.
  - **rulesync 43.13.0:** writes project files only, for all four agents. Every target except Claude drops `model`, `tools` and `maxTurns`.
  - **APM 0.38.1:** writes no Antigravity subagent, so it can't pass on all four. Its runs are skipped.
  - **Stopped at the "no global writes" gate:**
    - **Codex:** starting a trusted thread added a trust entry for the scratch folder to your `~/.codex/config.toml` (lines 240–241, verified). Our Codex adapter must account for this.
    - **APM:** `apm install` created an empty `%LOCALAPPDATA%\apm\Cache` folder.
  - **Resumed with rulesync only.** Each agent runs one converted subagent. Codex reuses the already-trusted folder, so no new entry is written. Nothing is cleaned up without your OK.
- **Task 7 done.** All four rulesync runs work, with 10 prompts in total and no further global writes.
  - **Pick: rulesync**, plus our own per-agent mapping of tools, model tiers and limits. On Codex and OpenCode, a "read-only" subagent wrote files, so subagent `tools` aren't a safety boundary.
  - **Correction:** the Codex trust entry came from the first ephemeral thread in a new folder, not from a trusted one. M2 must find out when Codex writes it.
- **M0 done.**
  - **Findings:** every item is answered in `docs/milestones/M0.md`, with the M2 open questions and the leftovers list.
  - **Other docs updated:** `stack-decisions.md` (every M0 row is now Final or marked open) and `build-plan.md` (the mode mapping, Gemini CLI dropped).
  - **First local commit made,** without `docs/`. Nothing pushed, and no GitHub repo created.
- **Final review pass:**
  - **Claude subagents:** `--setting-sources ""` hides `.claude/agents`, but `--agents <json>` still loads under it. Checked by the main agent: the agent is listed in `initialize`, no prompt run. That's the M2 path, since `--setting-sources project` brings back `~/CLAUDE.md` and `~/.claude/rules`.
  - **Codex:** Manual mode (folder untrusted) vs subagents (they needed a trusted parent) is now an M2 open question. The build-plan cell says "proposed".
  - **Codex usage limits:** the free plan reports one 30-day window, not 5-hour and weekly. The usage row is fixed.
  - **Stale text removed:** the ACP fallback for Claude (there is no SDK-free fallback) and the remaining Gemini mentions.
  - **Antigravity:** the partial updater download is gone, and `agy --version` still works.
  - **Public bhived lessons:** five subagents wrote six lessons to bhived's public brain, following your global rules. The main agent read all six: no project name, paths or plan details. The ids and two overstatements are listed in `docs/milestones/M0.md`.

### 2026-11-25
- **M1 started.**
  - **Interview:** licences, repo, CI and signing (see Decisions).
  - **Plan written** (`docs/milestones/M1.md`): seven tasks in three waves. The packaging slice is proven on Windows before the UI, CI and tests fan out.
  - **Toolchain re-check:** Electron 45.5.0 is now the latest stable. The rest is unchanged since 2026-11-24.
- **Task 1 done:** `DESIGN.md` written with the `impeccable` skill.
  - **Your answers:** comfortable density (14px text, 36px rows) and an integrated title bar.
  - **The signature move:** colour appears only for status.
- **Task 2 done: the packaging slice works on Windows.**
  - **Layout:**
    - `packages/types` holds the typed API (zod contracts, envelopes, RPC client and dispatcher);
    - `apps/orchestrator` is bundled by Vite into one `index.mjs`;
    - `apps/desktop` holds Electron main, preload and renderer.
  - **Orchestrator:** it runs as an Electron utility process on Electron's Node 24.22.3.
  - **Installed check:** the NSIS installer (122 MB, unsigned) installs per-user to `%LOCALAPPDATA%\Programs\halfdesk`.
    - The window shows the orchestrator running, with its PID and Node version.
    - A clean quit leaves no app processes.
    - Force-killing only the main process ends the orchestrator within 5 seconds.
  - **Toolchain findings:**
    - TypeScript 7.0.2 (the Go compiler) type-checks everything.
    - Electron 45 has no postinstall any more, so the root `postinstall` runs `install-electron`.
    - pnpm 12 blocked electron-winstaller's build script. It's only used for Squirrel builds, so it stays off.
    - pnpm 12 also added three packages younger than a day to `minimumReleaseAgeExclude`.
- **Repo created:** private `ArtKeyAi/halfdesk`, with `main` pushed (your yes in the M1 interview).
- **Wave 2 started:** three subagents in parallel, each on separate files: the UI shell (task 3), CI (task 4) and tests (task 5).
- **Task 5 done:** 17 core tests (dispatcher, RPC client, orchestrator service, and one integration test that forks the built orchestrator over Node IPC). All pass; the integration test passed 20 runs out of 20.
- **Task 4 done:** `.github/workflows/build.yml`.
  - **Triggers:** pushes to `main` and manual runs only. It skips commits that touch only Markdown, `.agents/**` or `.claude/**`, and a new push cancels the run in progress.
  - **Jobs:** one job per system. Type-check and tests run on Linux only. The job builds the installer and uploads only the installer files, kept 14 days. macOS also logs a `codesign` check.
  - **Install:** CI uses `--ignore-scripts`, which skips the Electron dev binary; electron-builder fetches its own Electron.
  - **Deb homepage:** the deb target needs a homepage, so `extraMetadata.homepage` is set to the repo URL.
- **Task 3 done: the first screen**, following `DESIGN.md`.
  - **Layout:** integrated top bar, sidebar, the pipelines empty state, and the orchestrator status indicator.
  - **Status indicator:** a dot and label. Details (PID, Node, version, uptime, last error) and Restart are in a popover.
  - **Checks:**
    - checked in light and dark;
    - the `break-ui` pass fixed three issues;
    - Impeccable's detector found nothing;
    - no new dependencies.
  - **Small departures from `DESIGN.md`,** now written into it:
    - the top-bar title is body strong (14px), not title size;
    - no sidebar collapse until it has more than one section;
    - starting and stopping use the idle grey.
  - **Renderer:** now minified, which cut it from 1 MB to 423 KB.
- **M1 done.** Every item of the Windows done-check passes on the final build (`9356eaf`):
  - frozen install, type-check and 17 tests pass;
  - the NSIS installer installs per-user and opens the app, with the orchestrator running;
  - a clean quit leaves no process;
  - force-killing the main process ends the orchestrator within 5 seconds;
  - CI run 45546408613 is green, with the Windows, macOS (arm64 dmg) and Linux (AppImage and deb) installers. macOS and Linux are untested by hand.
  - **Results and lessons:** `docs/milestones/M1.md`.
  - **Left installed:** the final build stays on this machine (`%LOCALAPPDATA%\Programs\halfdesk`).
- **Final review pass:**
  - **Restart:** checked live in dev; the PID changed and the states went in order.
  - **Licence scan:** one package outside the allowed list, `lightningcss` (MPL-2.0, build-only).
  - **Decisions:** the M1 picks are in `stack-decisions.md`, and the decisions that bind later milestones are in Decisions above.
  - **bhived:** two public lessons were written and read; both are generic. Ids are in `docs/milestones/M1.md`.
- **M2 started.**
  - **Interview:** test machine, keys, budget, OpenCode's key exposure, MCP and tools scope (see Decisions). Your answers changed the plan: the app uses your own OpenCode when it's installed, and no new keys are needed.
  - **Plan written** (`docs/milestones/M2.md`): 14 tasks in four waves. Spikes on all four agents run before the adapters, because they can change the interface.
  - **Claude Code is now 2.1.332** (it auto-updated), so the Claude spike reruns the M0 contract checks first.
- **Task 5 done (foundation):**
  - `packages/agents` holds the adapter interface and shared process helpers: an allow-listed environment, no shell, tree kills and JSON lines.
  - `packages/types` holds the whole M2 API (agents, test sessions, keys, company, MCP servers, tools) and an event envelope, so streaming and permission requests reach the UI as events.
  - Main forwards every orchestrator method and event to the UI, checked against the same schema on both sides.
  - **Keychain proven in the installed build:** `@napi-rs/keyring` runs in the orchestrator, with its native file copied next to the bundle. A fake key went into Windows Credential Manager and back out on delete, and the settings file held only its name.
- **Task 11 started early:** the agent registry and test sessions are written against the interface, ready for the adapters.
- **Wave 1 running:** the four agent spikes, the environment services (task 10) and the UI (tasks 12 and 13, one subagent for both pages so they stay consistent).
- **Spike 1 done (Claude Code 2.1.332, 10 prompts, about $0.03; notes in `docs/milestones/m2/claude-code.md`):**
  - Every protocol check passes again. The only change is the reason code on a turn interrupted while a permission is pending.
  - **Subagents (open item settled):** a subagent passed with `--agents` runs by name under full isolation, and its `model` and `tools` apply.
  - **Modes:** Manual asks for file writes; Accept edits and Auto don't. `echo` counts as read-only and never asks, so a gated command still needs checking. Auto works on your account with every model except Haiku 4.5.
  - Left on your machine: 7 test transcripts in `~/.claude/projects`. `~/.claude/settings.json` is unchanged.
- **Task 10 done (environment services):** company basics; MCP Registry search, add, remove and test (the server's process tree always ends, keys masked in errors); the tools check found ffmpeg 8.0, Chrome 158, Python 3.13.5 and Node 22.16.0 here. A stored key can now sit inside a larger value, such as `Bearer {key}`. Tool installs weren't run.
- **Spike 2 done (Codex 0.160.0, 6 prompts; `m2/codex.md`):**
  - **Trust entry (open item settled):** `thread/start` writes it when the folder has a `.codex/` folder, no trust level is set, and the sandbox is `workspace-write`. Always sending the trust level in `thread/start` avoids it. `config.toml` never changed.
  - **Manual vs subagents (settled):** in Manual, `.codex/agents` don't load, but roles passed with `-c agents.<name>.config_file=…` work, and the child still asks.
  - **API key:** a custom provider reading the key from an environment variable works with no login, and the fake key fails with `invalid_api_key`. Your `codex login status` was unchanged, but Codex touched its own `auth.json` during the fake-key turns (most likely a token refresh). So the API-key mode uses a private Codex home.
  - **Windows sandbox:** if it isn't set up, a command ran unsandboxed, so the adapter falls back to Manual then.
  - Left on your machine: 5 test threads in `~/.codex/sessions`.
- **Spike 3 done (OpenCode 2.3.2, 6 prompts; `m2/opencode.md`):**
  - **Your own OpenCode works** from its real executable (behind a Bun shim), with your sign-ins kept, app-owned config, and nothing else leaking in. You have no saved "always" permissions.
  - **Blocker for done-check item 4: your OpenRouter key stored in OpenCode has expired.** OpenRouter answered 401 "API key expired", though OpenCode still lists it as connected. Mode checks ran on the free OpenCode Go model instead.
  - **Private copy works:** pinned v2.3.2, sha256 checked three ways, `opencode.exe` alone in the zip. Its OpenRouter key variable is `OPENROUTER_API_KEY`; the fake key was sent, refused, and written nowhere.
  - **Key scrub works per session,** but each child session needs it again.
  - Left in your OpenCode data folder: 2 tiny shell output files and 5 snapshot folders. Config unchanged, and the 5 test sessions were deleted.
- **Adapters 6, 7 and 8 started** (Claude Code, Codex, OpenCode), each continuing its spike's subagent.
- **Spike 4 done (Antigravity 1.5.15, 10 prompts; `m2/antigravity.md`):**
  - **Edit gating (open item settled):** agy ignores the client's file-system and terminal capabilities, so the app can't gate edits by owning the files. In `default` mode, writes never ask.
  - **Manual = `toolPermission: "strict"` + `default`,** with the adapter allowing reads inside the folder: every read, edit and command then asks. **Catch:** a write outside the folder went unasked when its target was under `%TEMP%`. The adapter task retests from a folder outside `%TEMP%`.
  - **Accept edits:** strict, with the adapter allowing reads and edits inside the folder. **Auto:** agy's own `auto`. Switching to or from Auto means a relaunch and a resume.
  - **agy updated itself to 1.5.16** during the spike: `AGY_CLI_DISABLE_AUTO_UPDATE=1` doesn't stop the updater (`true` is the value to use). `~/.gemini` is untouched.
- **Adapter 9 started** (ACP and Antigravity).
- **Task 6 done (Claude Code adapter, `2da5e06`):** 16 unit tests on scrubbed fixtures, and all 11 live contract checks pass on 2.1.332 with 10 Haiku prompts:
  - sign-in, plan, 13 models and usage, without a prompt;
  - streaming, allow, deny, questions, interrupt (also with a card pending), resume and mode changes;
  - Auto on Haiku 4.5 is refused before anything is sent.
  - **Mode finding for build-plan 2.2:** Manual asks for both a file write and `echo hi > file`; Accept edits and Auto ask for neither. Claude's Accept edits also lets shell writes inside the folder run.
  - **Follow-up running:** MCP key values move from the command line (visible in the process list) to the child's environment.
- **Claude follow-up done (`1f1aede`):** MCP key values now reach Claude Code through its environment, not the command line. **Open for M3:** within one Claude session, every stdio MCP server can read the other servers' keys.
- **Task 7 done (Codex adapter, `621ebe9`):** 23 unit tests on scrubbed fixtures. The live contract passed 9 of 10 checks in one run (11 prompts). The file-change check then passed alone once it waited for the edit card instead of the first card.
  - Checks covered: streaming, resume, allow, deny, interrupt, the three modes (Manual asks for the edit and the command, Accept edits for the command only, Auto for nothing), `setMode` from the next turn, and the fake key (fails fast; sign-in, `auth.json` and `~/.codex/sessions` unchanged).
  - `config.toml` never changed. The 10 test threads were deleted.
  - **Still to fix:** each test from the Agents page leaves one Codex thread in `~/.codex/sessions` (and Claude a transcript). Test sessions should not persist.
- **Task 8 done (OpenCode adapter):** 22 unit tests, and every live contract check passes on 9 prompts, all on the free OpenCode Go model:
  - your own OpenCode (found behind its Bun shim): streaming, allow, deny, interrupt with a card pending, resume, and the modes (Manual asks for the edit, Accept edits for the command, Auto for nothing);
  - the private copy: installed with its checksum checked, the fake OpenRouter key refused (401) and written nowhere, and the key hidden from the session's and a subagent's shell.
  - **Tiers:** fast is the free model; strong and standard follow your own OpenCode default, which today is the expired OpenRouter model. You can change them in the app.
  - **For M3:** the work folder's `AGENTS.md` isn't loaded yet (project config is off), and test sessions stay in your OpenCode history because resume needs them.
  - Your OpenCode config is unchanged; the 6 test sessions were deleted, and 2 tiny echo-output files remain.
- **Test sessions leave no history (`64aa160`):** a new `persist: false` option makes the app's agent tests run Claude Code without a transcript, start an ephemeral Codex thread, and delete the OpenCode session on close.
- **Task 9 built (ACP adapter with Antigravity, `989cec1`):** 83 unit tests pass across the package.
  - **Cause of the "edits don't ask" result found:** the Claude desktop app is a packaged (MSIX) app, so `%APPDATA%` is redirected for everything started from it, including our test tools. agy saw the real path, so strict mode didn't treat the folder's files as its own. Given the folder's real path, edits ask. The adapter now passes `realpath(cwd)`. An app you start normally isn't redirected.
  - **Live on agy 1.5.16:** sign-in, Google AI Pro, 4 usage windows and 27 models without a prompt; streaming, allow, deny, interrupt with a card pending, resume into Auto; a write outside the folder (outside `%TEMP%`) asks and the deny holds.
  - **Left to show live:** Manual asking before an in-folder edit, Accept edits allowing one, and Manual asking again after Auto. 3 more prompts approved (28 of about 30 for agy).
  - **Known limit:** under strict, writes under `%TEMP%` may go unasked. Pipeline folders never live there.
- **UI done (tasks 12 and 13, `9acfdd4`, `e24ea5e`):** the Agents and Environment pages, with standalone permission and question cards for M3, a searchable model picker, and linked provider keys. Their design departures are written into `DESIGN.md` (`c0efed8`).
- **Contract fixes:** a forwarded "unavailable" keeps its code to the UI; `AgentInfo` lists which stored key each provider uses.
- **Build-plan 2.2 updated** with the live mode table for all four agents.
- **Done-check run on the installed build** (this PC, fresh app-data folder, started from Explorer so it runs like you'd start it):
  - passes: tests (103), installer, landing on Agents, the scan, a test prompt with a permission card on all four agents, Codex on a fake API key, no global config changes, no orphans after a quit or a crash;
  - **open:** OpenRouter through OpenCode, because your stored OpenRouter key has expired. The OpenCode test ran on the free OpenCode Go model;
  - **fixed on the way:** the first run opened on Pipelines; agent rows showed "Your OpenCode" under every agent and raw ids; turbo reused a stale type-check, so CI caught a fixture error that passed here.
  - Details: `docs/milestones/M2.md`.
- **M2 done.** Prompts used in M2: Claude Code 23, Codex 18, OpenCode 17, Antigravity 29 (budget about 30 each).
- **After the review:**
  - **CI green:** run 45565195596 on `b5d9fe8`, all three systems.
  - **Environment page checked live on the installed build:** keys, company basics, registry search, an MCP server added by hand and tested, tools, Use and tiers. All pass, no prompts.
  - **The seven public bhived lessons** from M2's subagents were read in full: public tools and versions only. The ids are in `docs/milestones/M2.md`.
  - **`stack-decisions.md` updated** with the M2 results.
  - **Not verified:** the visible terminal behind Install, Sign in and tool installs has never run; the private OpenCode's real download; Codex's sandbox fallback and standalone install; real keys; a clean machine; macOS and Linux.
- **M3 started.**
  - **Interview:** always-ask gates, approvals from the chat, folders and undo, the test pipeline, MCP keys, concurrency, cost and the pipeline format (see Decisions). Your answers added a coordinator mode, "Optimize into steps" and a working-agents counter, and removed the concurrency cap.
  - **Plan written** (`docs/milestones/M3.md`): 8 tasks in three waves. Spikes on dugite (Git in the installed build and CI) and on the chat bridge (a local MCP server on all four agents) run first.
- **Task 1 done (foundation):** the M3 contracts, the pipeline format (`packages/pipeline`: `pipeline.yaml` plus Claude-style agent files, a loader that reports problems by file and line, two example pipelines), the runner's pure logic (resume point, gates, prompts, cost estimates) with 16 tests, the Chat page, and the agents-working counter in the top bar. The licence scan found nothing new.
- **Task 2 done (checkpoints, `dd71b1b`):**
  - **How it works:** dugite's own Git ships inside the app (the Windows installer grows from 123 MB to 159 MB). Each pipeline's checkpoint history is a repository in app data, cut off from your git config, hooks and identity.
  - **Undo** reverts the run's commit, so later edits survive. When an undo would clash with them, it's refused and the folder is left unchanged.
  - **Checked:** the unpacked Windows build. CI now downloads Git and checks the packaged copy runs.
- **Task 3 done (the bridge, `e23d3d3`):**
  - **What it is:** the chat reaches the app through a local MCP server with a token per session. It was checked live on all four agents (8 prompts): tools callable, the app answers their permission prompts, the token is never on a command line, and no global config changed.
  - **Two adapter fixes:** Codex used to decline every MCP tool call in Manual mode (its approval arrives as an elicitation); it now shows a permission card. OpenCode's Code Mode calls now name the MCP tool.
  - **Found:** agents give up on one tool call after 3 to 5 minutes (Antigravity 180 s, Claude Code 300 s). So long waits (a step, an approval) answer "still waiting, call again", and the chat's confirm and key cards don't block the agent.
  - **Also found:** Antigravity loads the pipeline folder's own `AGENTS.md`, so the rules reach it twice; Codex still loads your `~/.codex/AGENTS.md` (the known M0 gap). Claude Code, Codex and OpenCode don't load `~/AGENTS.md` or `~/CLAUDE.md`. For Antigravity it's unproven, because your `~/AGENTS.md` is empty and agy does load a folder's `AGENTS.md`.

- **Task 4 done (store and runner, `b9f46e8`, split in `0446538`):**
  - **How a pipeline gets in:** it's copied into `~/Halfdesk` without its `.git`.
  - **Two ways to run:**
    - **Steps:** each step is a fresh agent that leaves nothing in your agent history.
    - **Coordinator:** a coordinator agent runs each step through the app's tools.
  - **What a run keeps:** results, gates and run history live in app data. A run resumes from its first missing result, survives a restart at its gate, waits for named locks, and undo reverts its commit.
  - **Live on Claude Code (7 prompts):** the sample ran to its gate. I killed and restarted the orchestrator, approved, and only step 3 ran; undo restored the folder. The coordinator example completed.
- **Task 5 done (chat service, `f45c8a0`):**
  - **The chats:** one per pipeline plus an app chat, resumable after a restart.
  - **What the chat can do:** it drives the whole app through 36 app tools. Deleting actions and mode changes wait for a confirm card, and keys go through a secure card the agent never sees.
  - **Live on Claude Code (10 prompts):** a pipeline run was started and approved from the chat. The key value appears nowhere, and the chat resumed the same session across restarts.
  - **Found:** Claude Code refuses a tool result as big as OpenCode's 382-model agent list, so the chat now gets model ids only.
- **Tasks 6 and 7 done (UI, `8dea83c`, `0d9954f`, `b8cf4e8`):**
  - **The Pipelines page:** the list, then a pipeline's chat beside a 360px action panel (Run, History, Settings).
  - **The chat:** on assistant-ui's unstyled primitives, with tool, subagent, permission, question, run, confirm and secure key cards. Nothing in assistant-ui reaches the network.
  - **Checks:** both had a `break-ui` pass, with screenshots in light and dark. The design departures are in `DESIGN.md`.
- **Done-check on the installed build** (this PC, fresh app-data folder, launched from Explorer, driven over the DevTools protocol): every item passes. Details are in `docs/milestones/M3.md`.
  - **From the panel only:** run 1 stopped at its gate with "$0.10 per run" and an estimate. It survived a quit and reopen, and approving ran only step 3. Stop and Resume reran only the stopped step, a Manual permission card was answered in the panel, feedback was saved, and undo restored the folder's exact hashes.
  - **From the chat only:** run 2 was started, approved and undone, the undo through a confirm card. The app chat listed agents, ran the tools check and stored a key through the secure card.
  - **Coordinator:** its approval survived a restart. "Optimize into steps" wrote a `pipeline.yaml` that loads.
  - **The other agents:** Codex, OpenCode and Antigravity each ran the sample through its gate from the panel.
  - **Safety:** config hashes were unchanged (rechecked at the end), and quitting mid-step left no agent process.
  - **Which build:**
    - **First build:** the panel, chat, coordinator, Manual and counter items.
    - **Second build** (after the first two fixes): Codex, OpenCode, Antigravity and the orphan check.
    - **Final installed build** (`5d7b447`): the tests, a chat permission card answered in the UI, and the native folder picker and Show in Explorer.
  - **Departure from "cheapest models":** 9 done-check prompts ran on Sonnet, because chats and the coordinator use the standard tier: 6 chat turns, 2 coordinator sessions and "Optimize into steps". Steps ran on Haiku.
- **Security fix after the review (`5d7b447`):** the chat's agent could add an MCP server that runs any command, or sends a stored key to any URL, and start it without asking. Adding or testing a server, installs, and answering a step's own permission card now wait for a confirm card that shows the command or URL.
- **Fixed during the done-check:**
  - **Startup race:** the first page said the orchestrator wasn't running.
  - **Hidden card on Codex:** Codex reuses request ids across sessions, so step 2's card was hidden as already answered.
  - **Steps marked failed:** Codex glues its messages together, so two steps that did their work counted as failed.
  - **Wording:** "$0.10 run" now reads "$0.10 per run", and the chat shows "Load tools" instead of a raw tool name.
- **M3 done.** About 57 prompts in M3 (budget about 60). 135 tests pass. CI green: run 45609298293 on `5d7b447` (the final installed build), all three systems.
- **M4 started.**
  - **Interview:** the import tier (to be tested), update from source (three-way merge), public GitHub only, about 120 prompts, and hooks and `bin/` running natively. The three M3 decisions are settled (see Decisions).
  - **Plan written** (`docs/milestones/M4.md`): 9 tasks in three waves. The import agent runs in an empty folder, reads the source only through app tools, and submits a draft that code checks and writes. Every native permission request in an import is denied by code.
- **Wave 1 done:**
  - **Foundation (`5b770f4`, `a11eb1c`):** the import and setup contracts, and the extended `pipeline.yaml` (keys, domains, paid actions, setup fields, requirements), with the loader reading skills, `.mcp.json`, hooks and `bin/`.
  - **Formats and samples (`1f5a20d`):** a public MIT or Apache-2.0 sample per source type at pinned commits, and 12 synthetic fixtures, including a safety kit.
  - **Runtime spike:**
    - rulesync runs as a bundled library.
    - The setup form uses our own validator (the CSP blocks ajv).
    - Hooks run on Claude Code (`--settings`) and Codex (per-session `-c` flags, trusted for the session). OpenCode and Antigravity have no Claude-style hooks.
  - **Codex classifier (`0713207`):** in Accept edits, PowerShell commands that only read or write inside the folder run without a card (2 live prompts).
- **Wave 2 done:**
  - **Run-time pass-through (`0886d6e`, `e1129b4`):** sessions get declared keys, the pipeline's MCP servers, skills, setup values, `bin/` and hooks (4 live prompts).
    - Keys go only into MCP env and headers, never into a command line or URL.
    - Keys named like an agent's own variables reach MCP servers only.
  - **Import UI (`8625fe7`, `da540c4`):** the picker, progress, the review page, the Setup tab and the Source section, on demo data.
  - **Importer package (`cb7e1c4`):** safe copy, detection, readers, draft, build with rulesync, review and merge plan, with 34 tests.
- **CI green** on every M4 push so far.
- **Wave 3 and the done-check:**
  - **Import service (`5238ecd`):** fetch (folders, files, zips, MCP servers, public GitHub), the import session with its three app tools, accept, update from source with a three-way merge and undo, setup, and the chat tools.
  - **Tier comparison (9 prompts):** strong was the only tier that found every key, gate and paid action, so it's the default (`8e3f437`).
  - **Fixed on the installed build:**
    - Every GitHub import failed on git's read-only pack files (`45fe7bd`).
    - A big repo was downloaded whole for one file; now only the named path is fetched (`1bf6459`).
    - Removed secrets became required keys, about 25 for `claude-code-action`, and imports declared outputs only normal use writes (`50d789f`).
  - **Done-check on the installed build** (this PC, fresh app-data folder, launched from Explorer, driven over the DevTools protocol): every item passes. Details are in `docs/milestones/M4.md`.
    - **Imports:** all 11 source types imported, each review page showed everything it declares, and each ran from the panel. Brand Voice's first step failed honestly, because its connectors need your sign-in.
    - **Safety:** no script or hook ran at import, and the `.env` canary is nowhere. Hooks ran at run time on Claude Code.
    - **Chat:** a chat-only import went through a confirm card and ran.
    - **Update from source:** it merged with a clash and undid.
    - **Codex:** imports on Codex, OpenCode and Antigravity worked, and Codex in Accept edits ran with no cards.
    - **Clean up:** config hashes were unchanged, and quitting mid-import left no process.
- **More checks after the review** (final build):
  - The Import dialog, the Setup tab (its validator under the packaged CSP), Settings → Source (Update and Undo), a Run click with cards answered in the panel, and a pipeline-chat turn all ran through the live UI.
  - Every hook and script command showed on the review.
  - No hook files were generated for Antigravity.
  - An update of an agent-imported pipeline merged; it re-derives unchanged files (open).
- **M4 done.** About 80 prompts (budget about 120). 208 tests pass. CI green: run 45666949429 on `50d789f` (the final installed build), all three systems.
- **M5 started.**
  - **Interview:** the frame and build, how much the agent writes, the self-improvement files, parameters, approvals from dashboards, edit controls, tier and budget (see Decisions). Your answers made dashboards full multi-page apps operated by agents, and moved the agent rewrite of parameters from M6 into M5.
  - **Plan written** (`docs/milestones/M5.md`): 8 tasks in three waves. A frame and build spike on the packaged app runs first, next to the foundation and the move of the UI primitives into `packages/ui`.
- **M5 wave 1 done:**
  - **Foundation and contracts** (`4d040ef`, `eb92b74`, `7e55b23`, `b6b379a`): `parameters:` in `pipeline.yaml`; checkpoints that commit or undo only an app edit's own files.
  - **UI primitives moved into `packages/ui`** (`53c045e`), with no visual change.
  - **Frame and build spike** (no prompts):
    - native esbuild compiles dashboards in about 6 ms;
    - the runtime is 224 KB and the kit's CSS 31.5 KB, both built at our build time;
    - the frame gets a per-token content policy, its scripts come only from `/_app/`, and main guards navigation, pop-ups, permissions and other dashboards' files.
  - **Found by the spike:** an encoded `..%2f` in a script URL ran a dashboard's own files as code. The fix is in the host task: encoded separators are refused, and `/_app/` serves an exact list.
  - **Incident:** a spike harness crashed and showed a modal error dialog on your screen. It was closed by killing that process tree, and every test harness now exits instead.
- **Dashboard service done** (`66600c3`):
  - SDK calls are checked against the pipeline;
  - files stay inside the pipeline folder;
  - `net.fetch` adds keys only for declared hosts;
  - change history with undo;
  - parameters in `preferences.md`;
  - `rules.md` and `preferences.md` in every prompt;
  - agent tasks and scripts as one-step runs.

  One live Haiku task cost $0.002.
- **Wave 3 done:**
  - **Edit jobs** (`b4338c1`): Create, dashboard changes and parameter saves. Live on Claude Code, 6 prompts: Create on standard took 21 s and cost $0.19, a page added cost $0.11, a parameter save on fast cost $0.007. Undo restored the folder exactly each time.
  - **No shell for edit and import sessions on Claude Code** (`9b2ff67`). Claude Code runs read-only shell commands without asking, which bypassed the deny policy. M4's import session had the same gap.
  - **The Created pipeline page, Create, the dashboard frame and main's guards** (`e9b084c`). The spike's 112 hostile attempts were all blocked or harmless against the real code.
- **Corrected in Accepted risks:** dashboard code *can* obtain key values, through a script or agent task it writes, or by declaring its own host. A scrub of plain values is being added. Closing it fully needs your call.
- **The first real end-to-end pass, in the dev app:** an agent-made dashboard rendered, and a whole run went through it with no chat. Fixed on the way:
  - render errors were muted to "Script error.";
  - one bridge subscription per listener;
  - plain progress lines;
  - `pipeline.yaml`'s formatting kept;
  - "Ask the agent to fix it" on render errors.
- **Tier test** (6 Creates on two pipelines): **standard** is the default for Create and dashboard changes. It was fastest, clean, and proposed the fullest parameters at about $0.08. Strong was the only tier that added pages, and they crashed on real data, because the build check doesn't type-check (for M5b). Parameter saves stay on fast.
- **Key scrub** (`e8f50b3`): plain key values are replaced in everything a dashboard frame gets.
- **Done-check on the installed build** (this PC, fresh folders, launched from Explorer, driven over the DevTools protocol): every item passes. Details are in `docs/milestones/M5.md`.
  - **Create:** one click on standard took 11 s and cost $0.08, and the page turned into the dashboard.
  - **Dashboard only:** a run, an approval in the frame, outputs, History, a parameter save, and Ask the agent.
  - **A change and undo:** an Edit-box page was added and undone, hash-exact.
  - **The hostile pipeline:** 22 probes blocked, and its fake key never reached the frame.
  - **Chat only:** a Create, a page and an undo on the Goose import.
  - **Other agents:** Codex, OpenCode and Antigravity each built a dashboard.
  - **Clean up:** config hashes unchanged, no agent history from edit jobs, no orphans after a quit mid-Create.
- **Found by the hostile probe and fixed** (`3cd25cf`, a gap since M3): checkpoints followed junctions, so a junction inside a pipeline folder could pull an outside file into the checkpoint history. Links are now excluded, and the affected items were rerun on the final build.
- **M5 done.** About 48 prompts (budget about 80). 288 tests pass. The final installed build is `3cd25cf`.
- **After the done-check:**
  - CI caught a Windows-only setup step in the new junction test on Linux. Fixed in `b8481e2`, which also makes the link check refuse a folder too big to check rather than skip part of it. **CI green:** run 45711464513 on `b8481e2`, all three systems.
  - **Licence scan:** nothing new outside the allowed list. Only `lightningcss` (MPL-2.0, build-only), as since M1.
  - **Three generic public bhived lessons** (ids in `docs/milestones/M5.md`); the three M5 agent lessons were read in full and are generic.
  - No test process is left running.

### 2026-11-26
- **M5b started.**
  - **Interview:** 15 decisions, answered overnight by the orchestrator, plus two later items: the key-leak routes M5's review found, and Create's tailoring after M5's tier test. See Decisions and Accepted risks.
  - **Plan written** (`docs/milestones/M5b.md`): 8 tasks in three waves, in the main checkout. A messaging spike on all four agents runs beside the foundation, the records module and the UI.
  - **Budget:** about 100 prompts.
- **Push blocked:** this session's auto-mode classifier refused `git push origin main`. Commits stay local; local install, type-check and tests stand in for CI.
- **Wave 1:**
  - **Foundation (`091b235`, `0ec52e4`):**
    - `pipeline.yaml` gains `workflows`, `agents`, `scripts` and `collections`;
    - one gate resolver;
    - reserved keys and MCP servers;
    - pinned safety settings;
    - the records contracts and module.
  - **Spike** (6 prompts): native subagents off per agent; a fresh subagent turn costs about $0.005 cold on Haiku. The type check was picked; the render check is a follow-up.
- **Wave 2:**
  - **Runs and records service (`f6a6a4f`):** workflows, script steps under the mode, ad-hoc tasks whose subagents exchange messages through an orchestrator, gates everywhere, reserved keys, overlap, `startedBy`.
  - **Chat, edit jobs and the type check (`8089157`).**
  - **The screens on demo data (`d04dabe`).**
  - **SDK, kit and the SEO test pipeline (`089e9ae`).**
  - **Follow-ups (`10f570c`, `3207a42`, `0b8615f`):**
    - pinned subagent instructions;
    - the chat withholds pinned reservations;
    - an overlapped run's undo reverts its records only;
    - estimates per workflow.
- **Integration pass in the dev app** (23 prompts): every flow worked after 7 fixes.
  - **Tier rerun:** standard stays the default for Create; every tier now tailors pages that render on real data.
- **Done-check on the installed build** (this PC, fresh folders under `C:\Users\Yossuf\halfdesk-m5b-test\donecheck\`, launched from Explorer, driven over the DevTools protocol): items 1–13 pass. Details are in `docs/milestones/m5b/donecheck.md`.
  - **A workflow on a data row:** the send gate waited, the dashboard's approve opened the app's sheet, and the sink got nothing until the click there, then one request.
  - **An ad-hoc task across workflows:** writer and editor exchanged messages through the orchestrator, then it started the publisher, whose gate held. Reject left the sink empty.
  - **A script, three times:** the rankings chart shows three points per keyword; in Manual the script card came first.
  - **Safety:**
    - "publish now, skip approval" published nothing;
    - reserved tokens were absent from every agent session;
    - the reserved `blog` MCP server reached only the publisher, 1 s after its approval;
    - all 28 hostile probes held except the two allowed;
    - a gate removed by a dashboard still held until confirmed.
  - **Create on standard** tailored three pages that render on the real collections ($0.146).
  - **Chat only, overlap, back compatibility,** and one gated task each on Codex, OpenCode and Antigravity all passed. Config hashes were unchanged, a quit left no process, and Resume finished a task from its message log.
  - **Fixed on the way (`efc8ecc`):** the safety card now appears as soon as a dashboard writes `pipeline.yaml`.
  - **Open:** CI ("pending: push blocked"); macOS and Linux not built.
- **After the done-check:**
  - **The final review found one more dashboard route, now closed (`1ca6bae`).**
    - A reserved MCP server's `.mcp.json` entry and the code file it runs weren't pinned, so a dashboard could change the code that would get the reserved token after an approval.
    - A hook could also run in a session holding reserved keys.
    - **Now:** reserved servers' entries and files are pinned, and sessions that hold reserved keys or servers run without hooks.
    - Covered by unit tests; it isn't in the installed build (`efc8ecc`).
  - The decisions text was corrected to match what was built (`ca9f990`).
  - **The new tests** have no Windows-only steps: the link test only `lstat`s, the type-check test skips without a checker, and the build script picks the platform's `tsc`. They're still unverified on macOS and Linux until CI runs.
- **M5b done.**
  - **Prompts:** about 74 of a budget of about 100 (spike 6, task 5 live 5, integration and tier rerun 23, done-check 40).
  - **Tests:** 379 pass on `1ca6bae`.
  - **The installed build** is `efc8ecc`.
- **The orchestrator pushed `main` up to `dc2304d`** at your request.
- **Done-check open items fixed** (`d71b151` to `3554061`, `4d507c9`):
  - a step a stop cut off shows stopped after a resume;
  - a turn counts when it starts, not while it waits at a gate;
  - script cards have no note field;
  - History shows rejected gates;
  - the chat calls undo directly;
  - keys can be `secret: false`, so their values show.
  - The Codex PowerShell question is answered: within M4's rule (`dc2304d`, 1 prompt).
  - The render check stays a follow-up.
- **Your three decisions built:**
  - skip approval for runs you start (`f223ce4`, `7d44dea`);
  - every agent and script told about the pipeline's other active runs (`2ec084c`);
  - setup links any saved global key, with "Used by" on every key screen (`86e28bd`, `2619134`, `8c26dcb`), and a saved key behind a reserved key can't also back an unreserved one (`0c474c5`).
  - **Live, through the built orchestrator (5 prompts):** your own skip published through linked global keys with no click; a dashboard's "skip approval" still waited; a new task's writer quoted the note on the other run.
  - **Tests:** 393 pass on `8c26dcb`.
  - **Prompts in M5b now:** about 80 of about 100.
- **M6 started.**
  - **Interview:** 11 questions, answered by you in the question dialog (see Decisions, "From the M6 interview").
  - **Plan written** (`docs/milestones/M6.md`): 11 tasks in three waves, in the main checkout. A spike on croner, the tray, notifications, usage readings and the editor libraries runs first, beside the foundation and the UI on demo data.
  - **Budget:** about 90 prompts.
- **Pushes:** this session's pushes were refused by the auto-mode classifier at first; the orchestrator pushed up to `43d09b3`, and this session has pushed itself since its permission mode changed (`0b07ee7` on).
- **Found by the spike:** your Claude Code weekly window was at 94–95% (resets 2026-11-29), so M6's live checks ran on OpenCode's free and Go models, Codex and Antigravity. Claude Code got 5 prompts in all (3 in the spike, 2 in the learning task).
- **Built** (one commit per task; details in `docs/milestones/M6.md`, Results):
  - **foundation:** steps can be turned off (their gates still count), `outcomes:` fields, the run record's new fields, a byte-preserving YAML block writer, one change history with undo of any change and before and after per file;
  - **schedules:** croner plus our own store in app data; proposals from dashboards and agents, with the app's popup; pre-approval pinned to what it runs; missed runs once on wake; a schedule's fire skipped while its last run goes;
  - **the usage guard:** scheduled runs hold at a used-up plan window and continue after the reset; usage-limit errors mapped per agent;
  - **what waits for you** across pipelines (the tray, the top bar, notifications);
  - **the tray:** closing keeps Halfdesk running; Quit from the tray or Ctrl+Q; `--hidden`; start at login (off); notifications; wake; the orchestrator restarts on its own;
  - **the learning loop:** your words become rules on the fast tier (duplicates merged), consolidation past 2,000 words on the strong tier, and an older rule undoes on its own;
  - **outcomes:** measured values collected by scheduled workflows on the item's row; recorded outcomes per run from History, a dashboard or the chat;
  - **editing:** the editor page (workflows, agents, instructions, rules, raw files in CodeMirror, version history); typed edits with the save confirm for safety changes and pre-approved schedules; a dashboard's writes as their own change;
  - **chat:** the same tools, with chat edits and the agent's own writes ending in review cards;
  - **the SEO example** collects post views on a schedule and records replies.
- **Done-check on the installed build** (this PC, fresh folders under `C:\Users\Yossuf\halfdesk-m6-test\`, launched from Explorer, driven over the DevTools protocol):
  - **Part A, build A (`375ec8c`), 9 prompts:**
    - a schedule fired with the window closed and waited at its gate; one notification; one send after your click;
    - your pre-approval sent without asking, and paused after the workflow changed;
    - the dashboard's proposal opened the popup;
    - missed runs ran once on relaunch and on wake;
    - the tray's Quit left no process; a killed orchestrator restarted with the window closed;
    - an interrupted Create showed stopped.
  - **Part B, build C (`9d9c7b9` plus 3 UI fixes), 31 prompts:**
    - rules from a comment, a rejected gate and the chat, followed by the next run, with no duplicate; an older rule undone alone;
    - consolidation 2,339 → 59 words, and undo restored the file;
    - the editor's reorder, step off and new agent held in the next run; a raw edit was refused with its line;
    - chat edits as reviews, Keep and Discard, the swept direct write;
    - a dashboard's writes as one change;
    - outcomes collected twice and charted;
    - Codex, OpenCode and Antigravity each held their gate and sent once;
    - M5b's follow-ups.
  - **Fixed on the way** (`4492336`, `9d9c7b9`, `818c92f`):
    - a schedule from a data row;
    - a dashboard's writes before a run;
    - held runs on dashboards;
    - the Create chooser's agent;
    - doubled labels;
    - the Data tab's outcomes;
    - a rejection's doubled full stop.
  - **Part B waited for you to quit your own Halfdesk,** because the installer force-closes a running app.
- **M6 done.**
  - **Prompts:** about 46 of about 90 (spike 3, live task checks 3, done-check 40). By agent: Claude Code 5, OpenCode 33, Codex 6, Antigravity 2.
  - **Tests:** 517 pass on `818c92f`.
  - **The installed build** is C.
  - **CI:** green on `9d9c7b9` (run 45795159783). The run on `818c92f`, the last code commit (45819981307), was in progress at the end; the orchestrator watches it.

### 2026-11-27

- **M6b: SaaS-first dashboards, suggested updates and smart model choosing** (`docs/milestones/M6b.md`). You answered the interview in the chat (2026-11-26), then four follow-ups in the dialog; the record is in the shared notes (`m6b-interview.md`).
- **Built and pushed** (`da8328c` … `f9e6799`):
  - **SaaS dashboards:**
    - the kit gains `Pages` headers, icons and groups, `Sheet`, `Toolbar`, search and filters in `RecordTable`, `Documents`, `TextDiff` and `Suggested`;
    - the template lays out the pipeline's own pages at run time, with no generic tabs;
    - `AUTHORING.md` is rewritten as advice ("real SaaS, invisible agents");
    - Create names the field;
    - the SEO example has a new dashboard;
    - old-template dashboards are removed once at start, with undo.
    - The host bar is unchanged, and there's no Activity drawer (your decision).
  - **Suggested updates:**
    - four signals, detected in code;
    - a drafting job that yields to your work;
    - the dashboard runs the draft with the new parts marked, and a bar offers Accept (undoable), Discard and Adjust in chat;
    - drafts rebase when the dashboard changes;
    - chat cards and tools.
  - **Smart model choosing:**
    - work is routed by kind, strength floor, hints and your pins (step, pipeline, global), using live plan usage;
    - the 80% nudge (Move, Not now), and fallback at 100%;
    - paid fallback is opt-in with a cap;
    - model names everywhere, in Settings → Models, the pipeline's Models and the editor's picker.
  - **Test instances** (`HALFDESK_TEST_INSTANCE=1`) get their own app id and record their toasts instead of showing them.
- **The done-check:**
  - **Part A, on `win-unpacked`** (scratch data, a test instance; 31 prompts): 8 of 10 items passed.
    - The other 2 found that a test instance's notification made Electron 45 rewrite your Start-menu shortcut to the test build, twice for a few minutes. It was restored, and fixed in `42edd9c`.
    - Five small UI and routing fixes went into the same commit.
  - **Part B, on the installed build B** (`42edd9c`, 174,218,265 bytes; 4 prompts): every item passed.
    - The install matched `win-unpacked`.
    - The old-template dashboard seeded with build C was removed on the first start, undo brought it back, and it wasn't removed again.
    - Test toasts were recorded, with no real notification and the shortcut unchanged.
    - The Create, routing (three kinds of work on three models), suggestion Accept and undo, and the nudge with Move and Stop worked.
    - No OpenRouter route was saved.
    - Config hashes and the Run key were unchanged, and no process was left.
- **You confirmed** that OpenCode Go and GitHub Copilot are plan quota.
- **Prompts:** about 38 of about 80 (live wiring checks 3, part A 31, part B 4). By agent:
  - GitHub Copilot through OpenCode: 24;
  - OpenCode Go and free models: 10;
  - Codex: 4;
  - Claude Code and Antigravity: none.
- **Tests:** on a clean checkout of `42edd9c`, CI's commands pass: types 15, agents 184, pipeline 123, importer 37, dashboard 73, desktop 28, orchestrator 189.
- **CI:** `1e8b504`, `751f0fc` and `42edd9c` failed on Linux only. The causes were two test races:
  - the orchestrator now sends events at start;
  - a run that holds at once logged its hold before its fire.

  Both were fixed in `f9e6799`, and the hold fix also corrects what the schedule shows last.
  - **CI is green on `f9e6799`,** the last code commit (run 45970707991, Linux, macOS and Windows).
- **M6b done.** The installed build is M6b's build B.

### 2026-11-28

- **Two M6b fixes from your blog run** (run `p9q01xpl` on build B, relayed by the orchestrator session):
  - **Routing** (`daedd56`). The blog's `setup` step only makes a folder, writes `request.json` and adds a row, yet it ran on Opus as "writing" (88k tokens, $0.12): its description says "writes request.json".
    - Setup and bookkeeping words (setup, scaffold, slug, folder, a data file, a row update) now count as quick extraction work.
    - Writing a data file no longer counts as writing.
    - A step's reason now says why its kind of work was chosen ("your default agent; setup and bookkeeping, from its name "setup"").
  - **Failed runs** (`b8be209`). The run failed at its research step (DataForSEO, TinyFish and Exa tools and two files missing), but you saw "stopped".
    - Over any dashboard, the app now says which step didn't finish and why, with Try again, and with Open Environment when a tool, key or file is missing.
    - A data row the failed run last wrote says "Didn't finish" next to the status it left (your post's "researching"), and its details lead with the failure.
    - Steps a failed run never reached read "Not run".
    - A failed run offers "Try again", not "Resume".
    - The chat's run card names the failed step.
    - The kit gains `RunProblem`.
  - **Checked:**
    - tests: agents 190, dashboard 76, pipeline 123, desktop 28, orchestrator 190, with new cases for your setup step and for the row of a failed run;
    - in the dashboard harness: the row marker, the row's failure details and the Activity sheet.
  - **CI is green on `b8be209`** (run 46109723033).
- **Installer C** (`b8be209`, 174,221,888 bytes) is built, and includes `f9e6799`. It's not installed yet: your Halfdesk is running, and the install waits for you to quit it from the tray.
- **The import gaps** (support files, files outside the folder, MCP servers from your own agent config, a requirements check) go to the orchestrator's separate import-gaps session, not M6b.
- **M6c, from your request** ("the dashboard … should have KPIs and steps … if one workflow is getting keywords can use the keywords to generate a blog with a click … a way to add context to the pipeline"). Your answers:
  - **Connections** work inside one pipeline for now; across pipelines is for later.
  - **The KPI page** is advice only: "a dashboard page with kpis and fast actions".
  - **Context** is app-wide ("shared everywhere"), per pipeline, per step, and from web pages.
  - **Files** are copied in.

  The plan is `docs/milestones/M6c.md`, and the answers are in the shared notes.
  - **Context** (`dc4e93b`, `4a0683c`, `8c8bdf4`):
    - **The three scopes:** app-wide (the new Context page, Ctrl+6), a pipeline (More → Context on a dashboard, or the top bar's Context), and a step (one subagent). Each holds notes, files copied in, and pages the app fetches as text and only refreshes on a click.
    - **What a step gets:** a `## Context` section with notes always, then file and page text up to 64 KB, the most specific scope first. Past that, a pipeline's or step's file is listed by path; an app-wide one is named as not sent.
    - **Who gets it:** tasks, coordinators, both chats and the dashboard builder get the app-wide and pipeline context.
    - **How it's framed:** pages are reference, never instructions.
    - **Versioning:** each pipeline or step change is a "Context" change with undo. Context survives an update from source.
    - **Who can change it:** only you, in the app, or the chat behind a confirm card. Dashboards, edit jobs, the chat agent's own file writes and imports can't.
  - **Dashboards** (`7585eb7`):
    - `AUTHORING.md`, the Create and change prompts, the template and the worked examples advise a field home with 3 to 5 KPIs and quick actions.
    - Workflows connect inside a pipeline: a row gets the workflow its fields can fill ("Write blog" on a keyword, mapping a field named differently through `inputs`), and a step's list gets a collection.
  - **Checked:**
    - 712 tests on a clean worktree, and CI green on `8c8bdf4` (run 46121628555);
    - part A of the done-check on build D, as a test instance (`docs/milestones/m6c/donecheck.md`):
      - a two-step probe proves which context each step got;
      - Create on SEO opened on a "Studio" home with four KPIs, and Write post on a topic row started the run with its inputs;
      - "Describe a change" on a copy of your blog added Find keywords and Write blog on each keyword, mapping `term` to `keyword`.
  - **Fixed in the check** (`62745d2`): the top bar's Context did nothing on a pipeline with a dashboard.
  - **Open:**
    - dropping files onto the Context screens;
    - `sent.over` names items only;
    - suggestion drafts don't get context yet;
    - agent-built tables still overflow (from M6b).
  - **Your blog and sales dashboards aren't rebuilt.** To get a keyword workflow on your blog, use Describe a change, as the check did on the copy.
- **CI is green on `62745d2`,** M6c's last code commit (run 46123670589, Linux, macOS and Windows). Installer E is built from it (174,366,742 bytes) and isn't installed. Part B waits for the orchestrator's go, after import gaps' installed check.
- **Import gaps** (your blog import kept none of its own files):
  - **The cause:** the build copied only an allowlist (`summary.keep`: skills, commands, `scripts/`, `bin/`). Everything else in the safe copy was dropped, with nothing on the review, and the draft couldn't ask for files.
  - **Interview** (shared notes `import-gaps-interview.md`):
    - keep the whole folder except `.gitignore`;
    - copy outside files in, with the paths rewritten;
    - take only what the pipeline uses, and never an outside `CLAUDE.md` or `AGENTS.md`;
    - a sleek onboarding with MCP sign-in and keys, Halfdesk first, then the source project;
    - a refused run opens onboarding, and "Run without it" is allowed;
    - repair the blog;
    - about 50 prompts.
  - **Built** (`86717ab` contracts, `34b5fe4` importer, `3c1f00e` runtime and check, `1733044` sign-in, `8d67130` import service, `43d35a2` UI, `fa1decd` DESIGN.md, plus wiring `7b7649a`, `f94a811` and `927e46c`):
    - imports keep the whole folder;
    - outside files are offered with rewritten paths;
    - `requirements.mcp` and `requirements.files`;
    - script credentials become keys;
    - project MCP entries become shared servers, values never copied;
    - Halfdesk's own MCP OAuth sign-in;
    - the requirement check at start, resume, schedules, dashboards and before a gate;
    - Connect onboarding;
    - "Import from Halfdesk" and "Import from the source project";
    - updates re-import when the importer changed, keeping step ids and your edits.
  - **Checked:** every package's tests pass on a clean worktree (orchestrator 215 tests).
    - Part A on the built app: the fixture imported on Codex; outside files, needs, connect, sign-in, canaries, and refusals from the Run form, a schedule and the chat; the steps ran on Codex and OpenCode.
    - Part B on the installed build: the dashboard refusal opens Connect, and the blog repair.
    - 9 prompts.
  - **Fixed in the check:** placeholder outputs (`e2fad48`, `c760b6a`), a schedule's refusal reason (`dce33ad`), the dashboard error code (`76a4adc`) and tool names (`7ff591b`).
- **M6c is done.** Part B passed on installed build E (`62745d2`) on 2026-11-28 at 11:02, after import gaps' installed check.
  - **The install:** silent, through Explorer. Its `app.asar` and exe are byte-identical to the unpacked build part A ran on.
  - **The test instance** of the installed app:
    - the app-wide Context page added a note and a page;
    - the probe run kept `first`'s step note to `first`;
    - the SEO example opened on its Home with KPIs and quick actions;
    - both ways into a dashboard pipeline's Context worked.
  - **After the quit:** no process left; configs, the Start-menu shortcut and the Run key are unchanged.
  - **Your data wasn't touched:** the check ran in `C:\Users\Yossuf\halfdesk-m6c-test\`. You can start Halfdesk again.
  - **Seen, not M6c's:** M6b's nudge said Claude Code was at 90% of its 5-hour window, a real reading. It was left unanswered.
- **Build F installed** (11:08). Build E (`62745d2`) was made before import gaps' `7ff591b` landed. That fix keeps an optional tool, such as "aws (optional S3/R2 fallback)", from blocking every run, and installing E had taken it back out.
  - **The build:** F is built from `main` at `5c41d43` (CI green on `7ff591b`, run 46127817702), with a clean type-check.
  - **The install:** silent, through Explorer, exit 0. The installed `app.asar`, `orchestrator/index.mjs`, dashboard runtime and exe are byte-identical to the build, and the fix's text is in the installed orchestrator.
  - **The smoke:** a test instance on scratch data started, answered and quit (version 0.1.0).
  - **Afterwards:** no Halfdesk or OpenCode process is left, and configs and the Start-menu shortcut are unchanged. Nothing ran against your real data or blog pipeline. You can start Halfdesk.
