# Halfdesk on Linux: re-test 3

**Tested `main` commit: `5b4cd78202a4c9f9a5f9cb49a406e6219436ae81`** (2026-12-14 15:43 +0200), built from source. During the write-up `main` moved to `0803819`, which changes only `README.md`, so it wasn't rebuilt. The tested commit holds `464299c` (provider choices) and `5b4cd78` (the other three fixes).
The earlier runs: [REPORT.md](REPORT.md), [RETEST.md](RETEST.md) and [RETEST-2.md](RETEST-2.md).
Date: 2026-12-14. Report only: no app code was changed. Only made-up data and local stand-in models were used, and nothing was signed in to.

## Summary

| # | Fix | Result |
|---|---|---|
| 1 | No "$0.00" for an unknown price | ✅ No dollar figure anywhere checked, only tokens: chat answers, the run card, run history, History's changes, the import review and Activity. No estimate could be made |
| 2 | "Add your site" after setup on a model that can't edit | ✅ The job ends "Saved the values only…", the site reaches `preferences.md`, and the dashboard loses "Add your site". When a save is made to fail, "Add your site" lands on "Your answers weren't saved into the suite…" with **Try again**, and Try again works. ⚠️ A setup chat that is already open when the save fails keeps saying "You're set" until it's opened afresh |
| 3 | Plain step labels | ✅ No "execute". Steps read by what they did, with an icon: the command (`node --version`) or the file's path. The Code Mode call reads "Use a tool". ⚠️ Raw tool names remain in two places: the permission card ("The model wants to use a tool: read.") and the small detail line of an expanded step ("shell") |
| 4 | Each provider keeps its own choices | ✅ A's picks come back after using B, and B's picks are kept too. New chats go only to the provider in use. ❌ A chat started before a switch keeps sending to the old provider, while its composer shows the new provider's model |

There's one more new finding: History's change line names the wrong provider when two providers serve a model with the same name.

## Setup

The same desktop and stand-in as in RETEST-2:
- Ubuntu 24.04.5, Xvfb, X11, Xfce 4.18, Plank with BAMF, and gnome-keyring;
- the app runs as `tester`, with the sandbox on, over CDP on port 9222.

The container had restarted again, so the desktop was started fresh. No Ollama was downloaded.

**Build:** `5b4cd78` in a clean git worktree, with CI's Linux steps:
1. `pnpm install --frozen-lockfile --ignore-scripts`
2. the dugite `download-git.js`
3. `pnpm exec turbo run build`
4. `pnpm --filter @halfdesk/desktop exec electron-builder --linux --publish never`

It built with Node 24.24.0, with no errors. The output is the AppImage and the .deb (version still 0.1.3).
- **AppImage:** most checks ran on it, on a clean profile.
- **.deb:** installed afterwards and opened on the same profile. About shows "Halfdesk 0.1.3 · 5b4cd78" ([01](retest3-shots/01-about-commit.png)). The dock matched `/usr/share/applications/halfdesk.desktop`, and the taskbar shows the logo ([27](retest3-shots/27-deb-taskbar.png)). A new chat went to the endpoint's `llama3.2:3b`, with tokens and no `$` ([26](retest3-shots/26-deb-chat.png)).

**Stand-ins**, both the same small local OpenAI-compatible server (not in the repo):
- **A:** "Northwind test server", a custom endpoint with no key, at `127.0.0.1:18080/v1`;
- **B:** Ollama, at its usual `127.0.0.1:11434/v1`.

Each lists `qwen3:8b` and `llama3.2:3b`, gives canned streamed answers, and logs every request to its own file. So the logs show which provider got each request.

New this time: the stand-in also answers "read the file …", "edit the file …: replace '…' with '…'" and "write the file … with '…'" with the engine's `read`, `edit` and `write` tool calls. That's on top of `shell` for "run node --version" and the Code Mode `execute` call for "add folder".

## 1. No dollar figure for an unknown price

Provider A (key-less, every model "Price unknown") was in use. Every visible text in the window and in the dashboard's frame was scanned for a `$` figure or "USD".

| Where | Result | What shows | Shots |
|---|---|---|---|
| App chat answers | ✅ | "llama3.2:3b · 12 input tokens · 9 output". The first answer had "· $0.00" in RETEST-2 | [07](retest3-shots/07-a-new-chat.png), [26](retest3-shots/26-deb-chat.png) |
| Run card | ✅ | Blog studio "Run the SOP": "Failed · 1s · 21 tokens" (was "$0.00") | [13](retest3-shots/13-run-card-tokens.png) |
| Run history (the suite's History tab) | ✅ | "Run 1 · Run the SOP · 1s · 21 tokens · Failed" | [14](retest3-shots/14-suite-history-tokens.png) |
| History's changes | ✅ | "Parameters · … · qwen3:8b on Ollama · 0s · 63 tokens" (see the provider name below) | [24](retest3-shots/24-history-changes.png) |
| Import review (`.dsuite`) | ✅ | No `$`. It was discarded, not added | [25](retest3-shots/25-import-review.png) |
| Activity, AI Suites, Agents | ✅ | No `$` | — |
| Run steps | — | The canned run ended with "Nothing ran", so there were no steps to show | — |
| Estimates | — | "No estimate yet" before and after the run: no run on the stand-in succeeds, so no estimate was made | — |
| Agent test | — | Provider rows have no Test (their menu: Models…, Remove…). The agents with a Test (Claude Code, Codex) need a sign-in | — |

## 2. "Add your site" when the model can't edit

| Check | Result | What happened | Shots |
|---|---|---|---|
| Setup with the site from the website step and Later on the rest | ✅ | SEO Studio from the Marketplace → `halfdesk.io` → Looks good → Continue → Continue without the rest → Later ×3 → Not now. The parameters job's last lines: "Saved the values only. The agent couldn't update the rest of the suite: The agent didn't hand in its edit." and "Done: Saved tone, postLength, postsPerWeek, humanBar, site. The rest of the suite wasn't updated to match." The suite's `preferences.md` gets `site: https://halfdesk.io` | [15](retest3-shots/15-seo-setup-end.png) |
| The dashboard | ✅ | It opens on "halfdesk.io · Where your organic growth stands today", with **no "Add your site"**. The toolbar says "Applied your parameters · See History" | [16](retest3-shots/16-seo-dashboard-no-add-site.png) |
| A save made to fail (the suite folder made read-only), then "Add your site" | ✅ | A second SEO Studio, with its folder set to `555` before setup, set up the same way. The job fails with `EACCES: permission denied, open '…/seo-studio-6/preferences.md'`, and the dashboard shows "Add your site". Clicking it opens setup with "Your answers weren't saved into the suite: EACCES: permission denied, open '…/preferences.md'. Try again, or set them on the dashboard's Settings page." and **Try again**. "You're set" is hidden | [21](retest3-shots/21-first-save-failed-dashboard.png), [22](retest3-shots/22-add-your-site-lands-on-notice.png) |
| Try again | ✅ | With the folder writable again, Try again clears the notice. The job ends "Saved the values only…" and "Done…". The dashboard says "Applied your parameters", with no "Add your site" | [23](retest3-shots/23-after-try-again-dashboard.png) |
| The setup chat while a save fails | ⚠️ | Seen twice. With setup open, a save that fails (after Not now on a new suite, or after answering a Later question on a read-only folder) leaves the chat on "You're set", with no notice ([17](retest3-shots/17-save-failed-setup-says-set.png)). Meanwhile the toolbar says "Applying your parameters failed · EACCES…" ([18](retest3-shots/18-dashboard-toolbar-failed.png)). Opening setup again with the dashboard's **Continue setup** still showed "You're set". The notice appeared after a window reload, or through "Add your site" ([19](retest3-shots/19-notice-after-reload.png)). Asking the service directly (`setup.get`) already returned the `applyError` before the reload, so the setup view keeps an old state | [17](retest3-shots/17-save-failed-setup-says-set.png)–[20](retest3-shots/20-after-try-again.png) |

## 3. Step labels

| Check | Result | What happened | Shots |
|---|---|---|---|
| Run a command | ✅ | `run node --version yourself` → the step reads "node --version" with a terminal icon. After Allow: "Allowed · Run node --version", then the output. In RETEST-2 it read "execute" | [09](retest3-shots/09-chat-steps.png) |
| Read, edit and write a file | ✅ | Steps read with the file's path: a file icon for read, a pencil for edit and write. The edit changed "ink" to "toner" in a made-up notes file, and the write made a new one | [09](retest3-shots/09-chat-steps.png) |
| Add a folder (Code Mode `execute`) | ✅ | The step reads "Use a tool", then the add card, then "Added · Blog studio, in Auto" | [11](retest3-shots/11-chat-add-folder-step.png) |
| Raw names left | ⚠️ | The permission card for a file outside the chat's folder says "Work outside the folder: /home/tester/* · **The model wants to use a tool: read.**" (and `edit.`, `write.`) ([12](retest3-shots/12-permission-card.png)). Expanding a command step shows a small mono "shell" under the command ([10](retest3-shots/10-chat-step-expanded.png)) | [10](retest3-shots/10-chat-step-expanded.png), [12](retest3-shots/12-permission-card.png) |

## 4. Provider choices

| Step | Result | What happened | Shots |
|---|---|---|---|
| Pick for A, save | ✅ | Use A: Chats and Quick work → `llama3.2:3b`. `settings.json`: `providerUse: { providerId: A }` and `providerChoices: { A: { chat, fast: …/llama3.2:3b } }`. A chat went to A asking for `llama3.2:3b` | [02](retest3-shots/02-a-picks.png) |
| Use B with its own pick | ✅ | Use Ollama: Hardest work → `llama3.2:3b`. `providerChoices` now has both A's and B's picks. A new chat went to B (`qwen3:8b`, B's Chats default), and A got nothing | [03](retest3-shots/03-b-picks.png), [04](retest3-shots/04-b-new-chat.png) |
| Back to A: picks restored | ✅ | Use A opens on llama3.2:3b, Default, Default, llama3.2:3b, as picked. B's dialog still shows its Hardest work pick | [05](retest3-shots/05-a-picks-restored.png), [08](retest3-shots/08-b-picks-kept.png) |
| Routing follows only the provider in use | ✅ New chats, ❌ existing chats | A new chat after switching back to A went to A's `llama3.2:3b`, and B got nothing ([07](retest3-shots/07-a-new-chat.png)). But a chat started on A and continued after switching to B went to **A** (`llama3.2:3b`, port 18080), while its composer read `qwen3:8b`. The same the other way: a chat started on B, continued after switching back to A, went to **B** (`qwen3:8b`), while its composer read `llama3.2:3b` ([06](retest3-shots/06-old-chat-keeps-old-provider.png)). Both are in the stand-ins' logs | [06](retest3-shots/06-old-chat-keeps-old-provider.png), [07](retest3-shots/07-a-new-chat.png) |

## Problems found

### 1. A chat started before a provider switch keeps the old provider (fix 4)
- **Steps:** use provider A and send a chat message. Use provider B. Send another message in the same chat.
- **Actual:**
  - The request goes to A, with A's model.
  - The composer shows B's model, and the answer's footer shows no model name.
  - Only a new chat goes to B.
  - So, in a chat that's already open, "the provider in use" isn't what runs, and the composer says something else.
- **Likely cause:** the chat keeps its engine session, and that session's model, from its first message.
- **Possible fixes:** when the provider in use changes, move the chat's next turn to the new slot's model; or keep the old model and show it in the composer.

### 2. An open setup chat doesn't show a failed save (fix 2)
- **Steps:** with setup open, cause a save to fail. Here the suite folder was made read-only; in real use, a full disk or a locked file would do the same.
- **Actual:**
  - The chat keeps "You're set", and "Continue setup" shows the same.
  - The toolbar already says "Applying your parameters failed".
  - `setup.get` returns the `applyError`, but the view only shows the notice after a reload, or when opened through "Add your site".
- **Possible fixes:** refresh setup's state when the parameters job ends, or listen for the job's event.
- **Wording:** the notice and the toolbar show the raw system error (`EACCES: permission denied, open '/home/tester/…/preferences.md'`). Plain words would read better, such as "Halfdesk couldn't write to the suite's folder".

### 3. History names the wrong provider for a change
- **Actual:**
  - The parameters change in SEO Studio's History reads "qwen3:8b on **Ollama**" ([24](retest3-shots/24-history-changes.png)).
  - The job's route and the stand-ins' logs show it ran on the endpoint (`custom-northwind-test-server/qwen3:8b`), the provider in use.
- **Likely cause:** both providers list a model named `qwen3:8b`, so the label seems to find the first provider with that name instead of using the route's provider.

### 4. Raw tool names left (fix 3, small)
- The permission card says "The model wants to use a tool: read." (`edit.`, `write.`). Something like "read a file" would match the step labels.
- An expanded command step shows "shell" as its detail line.

### 5. "Saved …" lists questions left for Later (small)
- **Actual:** the job's line says "Saved tone, postLength, postsPerWeek, humanBar, site" when only the site was answered. The other four are the defaults, which went into `preferences.md` too. The History change shows the same line.
- **Problem:** the line uses parameter ids, not the questions' words, and reads as if all five were answered.

## Not tested, and why

- **Estimates and run steps with real numbers:** no run on the stand-in succeeds, so none was made or shown.
- **The agent test, and anything with a real key or a real model:** needs the owner's sign-in or keys.
- **Signing in:** nothing was signed in to, and no Sign in button was pressed.

## Notes

- **Made-up files:** the files the chat read, edited and wrote were made up (`northwind-notes.txt`, `northwind-order.txt`) and removed afterwards.
- **Remove:** taking SEO Studio out with "Remove from Halfdesk" keeps its folder on disk, as its dialog says. A second install got `seo-studio-6`.
- **Put back as found:**
  - the app was quit, and both stand-ins were stopped;
  - this run's Halfdesk profile (with the downloaded engine), the AppImage's desktop entry, three suite folders, the made-up folder and files, and the logs were removed;
  - the `0060b04` .deb found installed was installed again, then started and quit once to leave an unused profile like the one found;
  - the test account's file list matches the one taken at the start;
  - the desktop processes started after the container restart were stopped, and `/dev/fuse` is back to `0600`.
