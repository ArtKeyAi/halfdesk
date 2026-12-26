# Windows QA: build from `main` at `36b5ece` (2026-11-30)

## Fixed the same day

All fixes are on branch `claude/win-qa-f358b3`, on top of `main` at `fe9c05c`.

- **Checks run:**
  - every type-check passes;
  - all 13 test tasks pass (orchestrator 320, importer 71, desktop 67, dashboard 91 and the rest). The one schedules
    timing test that fails under full load passes alone, as tracking already notes;
  - a new `win-unpacked` build was re-checked on Windows as a test instance with the same synthetic data.

| Item | Fix | Re-checked on Windows |
|---|---|---|
| H1 | `cleared()` counts an automatic approval for a dashboard-started run too, as your decision says (`runs/gates.ts`) | Run 15, `publish` from the dashboard under Approve all: approved automatically, got its key, published |
| M1 | the newest ended run is compared with HEAD, not its start checkpoint (`runs/view.ts`) | Undo run 18 left the rejected run 19 with no Undo |
| M2 | a changed action runs under Approve all, logging its old and new fingerprint; outside Approve all it's still refused (`actions/index.ts`, `actions/tools.ts`) | Run 16 from the dashboard ("33f5f420eabe → 33c7cf4340c3, approved by Approve all") and run 17 from a schedule's Run now |
| M3 | files a kept MCP server runs aren't listed as scripts, and every kept server is "declared" (`importer/src/review.ts`) | The seo import shows `.mcp.json` once; "1 script without an action" is the genuinely new `qa-tally.mjs` |
| M4 | a suite page opens with focus on the page; C writes in its chat (`chat/composer.tsx`, `chat-thread.tsx`, `suite-view.tsx`) | Opening word-count: focus on the page, P opened the editor |
| M5 | the subagent prompt says a command or edit needing approval is shown to the user and waits (`suite/src/run/prompt.ts`). The adapter and the run wiring were fine: the model never tried a tool | The same Manual task on Codex: research raised its own "Run a command" card, finished, and wrote the file |
| Low 1 | the Keys empty state says to link a key in a suite's Setup | Code only (the empty state doesn't show once keys exist) |
| Low 2 | the Agents panel shows "Import · word-count" (`imports/index.ts`, `session.ts`) | Seen |
| Low 3 | A, H, C, P, `?` and Ctrl+/ reach the app from a dashboard frame (`dashboard/src/client/frame.ts`) | A, H, C and `?` pressed inside the SEO dashboard |
| Low 4 | Suite name is capped at 100 characters with a counter, and schema limits read in plain words (`editor/*`) | `maxLength=100` |
| Low 5 | an import warns when a suite with the same name exists | "You already have a suite named SEO studio…" and "…word-count…" |
| Low 6 | provider and key models with no price read "Price unknown"; plan models keep "Plan" | qa-small-1 and qa-large-1 read "Price unknown", GPT-6-Luna "Plan" |
| Low 7 | a suite's MCP server reads "Needs the key X" while a required key it reads is missing (`suites/requirements.ts`) | field-notes: "Library · Needs the key LIBRARY_API_KEY" |
| Low 8 | action runs name no agent or mode, and titles use the body font | History: "Run 18 Check rankings" in the body font |
| Low 12 | "The agent stopped without reporting a result, so Dashagent can't tell whether it finished. Try again, or pick another model." | Seen on a stub-model run |
| Low 13 | after Remove, focus goes to the next row, else the previous one, else Import | Focus went to the next row |

**Not changed:**
- **Low 9:** quick actions leave no trace by design.
- **Low 10:** running an action from the Run tab is a new feature.
- **Low 11:** there's no app icon asset yet; that needs your icon.

**Also seen during the re-check:**
- After a key's value was deleted from the keychain outside the app, the Keys page still listed it ("Updated 5 hours ago").
- A schedule's own pre-approval still pauses when its target changes. That's by design (`vouch` in `schedules/index.ts`).

## What was tested, and how

- **Build:** `main` at `36b5ece` ("Tracking: M6f, thinking levels and model providers"), fetched clean into the
  worktree `win-qa-f358b3`. `pnpm install --frozen-lockfile`, `pnpm typecheck` (8 of 8 pass) and `pnpm dist:win`
  all passed.
  - `Dashagent-Setup-0.1.0-x64.exe`: 174,686,556 bytes, sha256 `20645279…19b8`.
  - `win-unpacked\resources\app.asar`: sha256 `a49d0ca5…beac`.
  - The installer was built, not installed.
  - `main` has moved on since (M8's marketplace merge, `9a4d6cb`), so none of that is covered here.
- **Test instance only:**
  - `DASHAGENT_TEST_INSTANCE=1`, with data in `C:\Users\Yossuf\dashagent-qa\run1` (`userdata`, `suites`, a synthetic
    `agenthome`);
  - keychain service `Dashagent-qa-test`, shortcuts under `userdata\test-shortcuts`;
  - started from a clean environment (machine and user variables, with no keys or Claude variables);
  - DevTools on port 9541.
- **Driving the app:**
  - Clicks and keys were real CDP mouse and keyboard events (`Input.dispatch*`).
  - The window sat off-screen with Chromium's occlusion and backgrounding flags off, so it didn't cover your screen.
- **Done through the API, not a click:**
  - **Dashboard gates** were raised by calling the dashboard kit's own `runAction(...)` from DevTools inside the SEO
    dashboard frame. That's the call any dashboard button makes; the seo example has no Publish or Send button.
  - **Some gate decisions and undos** went through `runs.decide` and `runs.undo`, to repeat a case quickly. Each kind
    was also clicked at least once: the dashboard's Approve and Reject, the sheet's Approve, the Agents panel's
    Approve, and History's Undo.
  - **Shortcuts:** most came from `app.createShortcut`; "Create desktop shortcut" was also clicked once, in a suite's
    Settings tab.
  - **Export** used `suites.export` with a path, because Windows' Save dialog can't be driven through DevTools.
- **Data:** synthetic and public only:
  - suites copied from `packages/suite/examples` (seo, sales, blog);
  - `packages/importer/fixtures` (skill, folder-project);
  - the seo example's fake sink on 127.0.0.1:47800;
  - a local OpenAI-compatible stub on 127.0.0.1:47811 for model providers.
- **Agents:** Codex only, for 2 imports, 5 chat turns, 1 dashboard change and 1 task. Claude Code and Antigravity
  were only checked (sign-in and usage). No Claude Code session ran.
- **Harness and evidence:**
  - Harness files are in `C:\Users\Yossuf\dashagent-qa\`: `h.mjs`, `watch.mjs`, `windows.ps1`, `motion.mjs`,
    `stub-llm.mjs`, `close.ps1`.
  - Screenshots are in `qa/screens/` in this worktree.

## Bugs

### High

**H1. A dashboard-started gated action under "Approve all future runs" is marked approved, then runs without its
keys and always fails.**

- **The inconsistency:**
  - The gate is recorded and logged as approved automatically.
  - The action still runs, but without the keys its gate is meant to release.
  - The result is a failed run, logged as approved, that sent nothing.
- **Steps:**
  1. SEO studio: link its keys (Setup → Connect everything).
  2. More → Settings → turn on "Approve all future runs".
  3. From the dashboard, run the `publish` action (or `send`).
- **Actual:**
  - The gate shows `approved:auto`, and the log says "Approved automatically (Approve all future runs): the publish
    gate action:publish#1 of run t055lx2e".
  - The run then fails: "Exited with code 1: PUBLISH_TOKEN isn't set: only the publish script gets it, after its gate
    is approved. Nothing was sent."
  - Runs 9 (`send`) and 11 (`publish`) failed this way.
- **Control runs:**
  - The same action from a schedule (Skip approval off), under Approve all, got its key and published (run 14).
  - The same actions approved by hand from the dashboard succeed: runs 2, 10 and 12, approved in the sheet, the
    Agents panel and the API.
- **Evidence:** `qa/screens/70-approve-all-history.png`, `qa/screens/71-approve-all-failed.png`; `run1\app.log`.
- **Suspected cause:**
  - `apps/orchestrator/src/runs/gates.ts:113-124`: `preApprove` approves whenever `record.autoApprove` is set.
  - `gates.ts:173-175`: `cleared` deliberately withholds a dashboard-started run's keys for `'auto'` (its comment
    says so). `actions/run.ts:118` then withholds them.
  - Your 2026-11-30 decision says approve-all covers every gate. Whichever rule wins, both functions must agree:
    - either `cleared` accepts `'auto'` for dashboard runs;
    - or `preApprove` leaves a dashboard-started run's gate pending for a real click.

### Medium

**M1. Undoing a run makes the newer run after it, which changed nothing, offer "Undo" too, and marks it Undone.**

- **Steps:**
  1. Run an action that writes (run A: `publish` approved, or `rank-check`).
  2. Run a gated action and reject it (run B: `send`). B shows no Undo, correctly.
  3. In History, undo run A.
- **Expected:** run B still has nothing to undo.
- **Actual:**
  - B now shows "Undo run B" (`madeChanges: true`, `canUndo: true`).
  - Undoing it changes no files or records (checked by hash and in the data), but marks B "Undone".
  - Reproduced 4 times: runs 2/3, 4/5, 6/7 and 12/13.
- **Evidence:** `qa/screens/89-undo-before.png`, `qa/screens/90-undo-after-false-offer.png` (run 13, a rejected
  send, offers "Undo run 13").
- **Suspected cause:** `apps/orchestrator/src/runs/view.ts:95-131`.
  - The newest run's changes are worked out as `checkpoints.pendingChanges(before)`: its start checkpoint against
    the current folder.
  - Once an older run is undone, the folder no longer matches that checkpoint, so the newest run looks changed.
  - This works against QA-P item 11.

**M2. Under "Approve all future runs", a gated action whose script changed after review still won't run.**

- **Steps:**
  1. With Approve all on, append a comment line to `scripts/publish.mjs` in the suite folder.
  2. Press a schedule's Run now for `publish`.
- **Expected:** per your "Skip it too" decision of 2026-11-30 (`8d3498a`), changed code runs under Approve all,
  logged with its fingerprints.
- **Actual:**
  - The row says "Not started: This action changed since you reviewed it; confirm the change in the app first."
  - Approvals shows "Safety settings changed" with "Keep these changes". The suite's safety pin wins over Approve all.
  - The first Run now click showed no message at all; the second showed the line above.
- **Evidence:** `qa/screens/91-changed-script-not-started.png`, `qa/screens/93-changed-script-approvals.png`.
- **Suspected area:** the safety pin (`suites.safety` / `confirmSafety`) checked before a schedule's run starts. The
  owner should confirm which rule is meant to win.

**M3. The import review lists an MCP server's own program twice, as a script without an action, and offers to make
it an action.**

- **Steps:** import `packages/suite/examples/seo` or `sales` as a folder.
- **Expected:**
  - `bin/fake-blog-mcp.mjs`, the program `.mcp.json` starts, is covered by the MCP server row.
  - It isn't counted as "a script without an action" or "Found, not declared".
- **Actual:**
  - It shows twice: once as "Script · No action · Found, not declared" (`node bin/fake-blog-mcp.mjs`) and once as
    "Program in bin/ · No action · Found, not declared".
  - Each row has a "Make an action" switch.
  - The summary counts "2 scripts without an action" and "2 things found that the import didn't declare".
  - Sales desk does the same with `bin/fake-mcp.mjs`. Its first `.mcp.json` row (crm) is also "Found, not declared"
    while the other three aren't.
- **Evidence:** `qa/screens/13-import-field-notes.png`.
- **Suspected cause:**
  - `packages/importer/src/read/scan.ts:56-58` adds every `bin/*` as kind `bin`.
  - The MCP file reader adds the server's command as a `script`.
  - `read/collect.ts:139-141` (`addScript`) only removes duplicates with the same path, kind and command, and doesn't
    tie the file to the server that runs it.

**M4. A suite's single-key shortcuts don't work when it opens, because the chat box takes focus.**

- **Steps:**
  1. Open a suite without a dashboard (Sales desk, word-count).
  2. Press P (Edit the suite), R or S, as listed in the shortcuts dialog under "A suite".
- **Expected:** the editor, run or schedule opens.
- **Actual:** the letter is typed into the chat's message box, which has focus on open. Escape first, then P, works.
- **Evidence:** the composer held "p" (session log). `qa/screens/65-editor.png` is after Escape, then P.
- **Suspected file:** the suite chat's autofocus (`apps/desktop/src/renderer/src/suites/suite-view.tsx` and the
  chat panel).

**M5. In a Manual task on Codex, a subagent that must write a file gave up without raising a permission card.** One
observation, so confirm it.

- **Steps:**
  1. Blog studio, Task tab, Manual mode. Tick only `research`; its own instructions say it writes `01-serp.json`.
  2. Instruction: "have the research subagent create the file notes/qa.md containing only the word hello".
- **Expected:** the subagent asks to edit the file, and a card waits for you.
- **Actual:**
  - The orchestrator's two prompts arrived as cards ("Run a command", "Edit files"), and Allow worked in the Agents
    panel.
  - The `research` subagent's step failed after 6 s with no card: "I can't create `notes/qa.md` here because the
    available tools don't provide direct file editing, and shell commands require approval. … RESULT: failed".
  - The orchestrator then wrote the file itself, and the run reads "Completed".
- **Evidence:** `qa/screens/96-permission-card.png`, `qa/screens/97-task-completed.png`.
- **Suspected area:** how a Codex subagent session gets Manual-mode approvals (`packages/agents/src/codex/modes.ts`
  and the subagent launch). If subagents can't ask in Manual, the blog SOP's writing steps can't work in Manual.

### Low

1. **Optional gated keys that aren't linked get approved, then fail. The Keys page says suites get keys by name.**
   - Steps: add `PUBLISH_TOKEN` on the Keys page, run `publish` without linking it in the suite, and approve. The run
     fails with "PUBLISH_TOKEN isn't set…".
   - Per-suite linking is by design. The fix is copy, plus a hint on the gate card that the action's key isn't
     linked.
   - Evidence: `qa/screens/43-dash-settings.png`, `qa/screens/44-dash-suite-settings.png`.
   - Copy: `apps/desktop/src/renderer/src/environment/keys-section.tsx:141` ("Suites receive it by name, as an
     environment variable").
2. **The Agents panel names an import by its raw id**, "Import · 2h17ewc6", not its source.
   - Evidence: `qa/screens/24-agents-panel-import-open.png`.
   - Cause: `apps/orchestrator/src/imports/index.ts:393` passes `label: job.info.id`, shown by
     `imports/session.ts:192`. `session.ts:171` also uses it for the bridge label, so pass the job's display label
     for the activity and keep the id for the bridge.
3. **A, H, C, `?` and Ctrl+/ don't reach the app from inside a dashboard frame.** The shortcuts dialog lists A, H and
   C under "A suite's dashboard". E, F, Ctrl+B, Ctrl+J, Escape and Ctrl+1 do work from the frame.
   - Steps: click inside the SEO dashboard, press H, and nothing happens. With focus outside the frame, H opens
     History.
   - Tracking already lists `?` and Ctrl+/. A, H and C aren't listed.
4. **A suite name over 100 characters is accepted while typing, then refused on save with raw schema text:**
   "suite.yaml:4 name: Too big: expected string to have <=100 characters".
   - Evidence: `qa/screens/66-rename-typed.png`.
   - Suggest a `maxLength` or counter on Suite name in the editor, and a plain message.
5. **Two suites can share a name.** Importing a `.dsuite` of a suite you already have adds a second "Blog studio"
   with no note in the review. The list rows can't be told apart; the shortcuts get "Blog studio (2)".
   - Evidence: `qa/screens/35-dsuite-good.png`.
6. **A custom endpoint's models read "Plan"** in every model picker (`qa-small-1 · Plan`). A pay-per-token gateway
   isn't a plan.
   - Evidence: `qa/screens/56-model-picker.png`.
   - Cause: `apps/desktop/src/renderer/src/agents/models.ts:79-81` returns "Plan" when the price is null.
7. **A remote MCP server reads "Connected" and "Done" in Setup without being reached.** field-notes' "Library" is
   `https://library.example.com/mcp`, and its required key isn't set.
   - Evidence: the Setup tab's text in the session log ("Library · MCP server · Connected", beside "Library API key ·
     Not linked"). The screenshot didn't save.
8. **A script-only action run is labelled with an agent**, "Codex · Manual". Action titles also render in the code
   font in the Agents panel and History: "Action · `Publish a post`", "Run 13 `Send a pitch`".
   - Evidence: `qa/screens/74-agents-panel-gate.png`, `qa/screens/90-undo-after-false-offer.png`.
9. **After a quick action runs from a schedule's Run now, its suite still reads "Not run yet · Never run"**, while the
   schedule says "Done: 27 word-count". This follows from "quick leaves no trace", but it reads as wrong.
   - Evidence: `qa/screens/30-suites-list.png`.
10. **A suite whose only real work is an action can't run it from its Run tab.** Example: the imported skill
    word-count, with its `count` action. Only a schedule, the chat or a dashboard can run it.
    - Evidence: `qa/screens/26-word-count-run.png`.
11. **The Windows exe and installer use Electron's default icon.** electron-builder warns "default Electron icon is
    used reason=application icon is not set" (no `win.icon` in `apps/desktop/electron-builder.yml`).
12. **A run on a model that doesn't follow the protocol fails with "The agent didn't end with a RESULT line."** That's
    protocol wording.
    - Evidence: `qa/screens/58-provider-run.png`.
13. **Known follow-up, confirmed on Windows:** after Remove in AI Suites, focus falls to the page body.

### Observations, not bugs

- The one-line dashboard change ("change the subtitle") took 30 s and 273.2K tokens on Codex. The one-subagent task
  took 83.9K.
- "Approve all future runs" turns on with one click and no confirm, although it lets paying gates through. The text
  under it explains this.
- The main window reopens at the same position each time rather than where it was left.

## Works well

- **Clean build:** type-check, production build and NSIS packaging from clean `origin/main`.
- **Onboarding:**
  - the Welcome page with live steps;
  - the shortcuts dialog (`?`, Escape);
  - Getting started hides once setup is done.
- **Agents:**
  - each agent is checked on its own ("Checking…", then Signed in);
  - Use sets the default;
  - the models popover.
- **Model providers (M6f), on Windows:**
  - Add a provider: name, URL, Find models (2 found), a strength per model, Ctrl+Enter.
  - The engine download (119.8 MB, verified) goes into the test data.
  - A run pinned to `qa-small-1 on QA stub` reached the stub through the engine, with no auth header and no OpenCode
    name on screen ("Model providers · Manual").
  - The thinking control appears beside a pinned Codex model (Automatic, Low, Medium default, High, Extra high, Max).
  - Settings → Models reads "GPT-6-Luna, medium thinking, on Codex".
- **Import:**
  - a mistyped path is flagged inline;
  - Dashagent suite folders import with no agent;
  - a single skill imported in 35 s ("GPT-6-Luna, high thinking, on Codex"), with its action pointing at
    `skills/word-count/scripts/count.py`;
  - a folder project imported in 1m 36s;
  - a good `.dsuite` passes ("All 17 files match their hashes"); a tampered one is refused naming `AGENTS.md`; a
    damaged one and a non-zip are refused plainly;
  - Update from source shows the diff, offers Make an action (which became `qa-tally`), and says "Already up to
    date" when nothing changed.
- **Dashboards:**
  - the merged top bar ends before the window controls, in real window captures at 975 px (the minimum), 1024 and
    1920 px (`qa/screens/64-real-dash-dark-*.png`);
  - E, F, Ctrl+B, Ctrl+J, Escape and Ctrl+1 work from inside the frame;
  - the kit folds to its icon rail below 1100 px;
  - dark theme reaches the frame.
- **Gates:**
  - a dashboard's own Approve on a publish gate (recorded `byDashboard`) and Reject on a send gate;
  - the approval sheet's Approve with a comment;
  - top-bar Waiting opens the Agents panel at the run, for a gate and for an agent's permission cards, where Approve
    and Allow work;
  - a pre-approved schedule's Run now passed "pre-approved by the schedule";
  - a chat turn the dashboard started was refused approving the gate or making a shortcut.
- **Agents panel:** the live transcript of a task, subagent messages, and cards answered in the panel.
- **History:** run Undo; a dashboard change's Undo, after which the frame rebuilds.
- **Chat:**
  - Codex turns with tool lines;
  - New chat (Ctrl+N) and switching;
  - a run the chat started shows as one line, "Started run 2 · Failed · View";
  - empty states and suggestions.
- **Schedules:** an action schedule's Run now ran Python on Windows; the Manual-mode notice shows in the form.
- **Suite windows (M6e):**
  - shortcuts go in the test folders, from the API and from a click;
  - a name clash becomes "(2)";
  - a rename renames the `.lnk`, cut at a word with the unsafe characters dropped;
  - Remove deletes its shortcuts, and its open window says "This suite was removed";
  - a warm launch gives the window its own AppUserModelID;
  - a cold `--suite=` start opens only that suite's window;
  - Open Dashagent opens the main window.
- **Settings and the app lifecycle:**
  - Dark, Light and System switch live in the main window, the suite window, the frame and the native caption
    buttons, and Dark persisted across a restart;
  - Copy diagnostics holds no paths, names or keys (your clipboard was restored);
  - Quit asks first, then ends the whole process tree, including a leftover `codex.exe` and `esbuild.exe` (QA-P item
    8, now seen on Windows);
  - with every window closed it keeps running, with the "keeps running in the tray" notice, and a second launch
    brings the window back.
- **Environment and Context:**
  - keys go only to the test keychain service;
  - Connect everything links 4 keys;
  - blockers come first in Setup ("1 left before it can run");
  - context notes save on a page switch right after typing.
- **Accessibility and list:**
  - reduced motion is respected (only a 120 ms fade remains);
  - focus rings show while tabbing;
  - the AI Suites filter (6 suites) has a no-match state, and Escape clears it;
  - long and Unicode names hold in the list.
- **Steadiness:**
  - no console errors, warnings or uncaught exceptions in any window or dashboard frame over about 2 hours (the
    watcher was proven with a probe);
  - nothing hung;
  - about 0.9 GB across 7 app processes.

## Your data, and what's left running

- **Compared with the snapshot taken before testing:**
  - `%APPDATA%\Dashagent`: 803 files, no differences in path, size or time;
  - `~\Dashagent`: 357 files, no differences;
  - the Start menu: 53 files, no differences.
- **Desktop:** the only change is the `dashagent` repo folder's timestamp. A `server` folder was created there at
  19:06 by the M8 session, not by this test. No shortcut was added.
- **Keychain:** the four `*.Dashagent-qa-test` entries were deleted. Dashagent entries are back to 24, as before.
- **Your installed Dashagent** wasn't running, and wasn't started.
- **Nothing is left running:** the test instance quit with its whole tree. The stub, the sink and both watchers were
  stopped; only processes whose command line named them were touched.
- **Test data stays** in `C:\Users\Yossuf\dashagent-qa\`. Delete that folder when it's no longer needed.
