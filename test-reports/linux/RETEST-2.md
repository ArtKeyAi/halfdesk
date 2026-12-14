# Halfdesk on Linux: re-test 2

**Tested `main` commit: `08bcb8a9728a86ae633f05eebf4ab89f316c7aa9`** (2026-12-14 12:45 +0200), built from source. `main` didn't move during the test.
The earlier runs: [REPORT.md](REPORT.md) on `490f2f1`, [RETEST.md](RETEST.md) on `0060b04`.
Date: 2026-12-14. Report only: no app code was changed. Only made-up data and a local stand-in model were used, and nothing was signed in to.

## Summary

- **Providers work.** Each connected provider has its own **Use** button, and there's no "Use as default" any more.
  - Use opens "Use <provider> for…" with Chats, Most work, Hardest work and Quick work, each on a default.
  - Saving with no changes works.
  - The same model can fill two rows. The row then shows **In use** with **Change**.
  - The app chat reached the stand-in asking for the model picked for Chats.
  - The choices are kept when the dialog reopens and after a restart.
- **The three items that needed a signed-in agent:**
  - ✅ The app chat ran `node --version` itself, after asking.
  - ✅ The chat's add-folder card has the mode chooser on Auto, and the suite is added in Auto.
  - ❌ A `$` still shows: **"$0.00"** on the first chat answer and on a suite run's card. The provider is a key-less local endpoint whose models read "Price unknown".
- **Round 6:**
  - ✅ The text after the address no longer keeps "Find us at".
  - ✅ Codex installed without signing in shows **Sign in** as its main button.
  - ✅ Provider descriptions show up to three lines at the smallest window.
  - ⚠️ The SEO Studio site is now sent to the suite when the other questions go to Later, but through an agent edit. With the stand-in that edit fails, so the dashboard still shows **"Add your site"**. A real model is needed to see the end of it (see the first problem below).
- **Packages:**
  - Both packages install and run. About shows `08bcb8a`.
  - The taskbar and dock show the logo.
  - `halfdesk://` deep links open SEO Studio.

## Setup

The same desktop as before:
- Ubuntu 24.04.5, Xvfb 1440×900, X11, Xfce 4.18, Plank 0.11.89 with BAMF, and gnome-keyring;
- the app runs as user `tester` with the sandbox on;
- Playwright `connectOverCDP` on port 9222.

The container had restarted since the last run, so the desktop, the system D-Bus and `/dev/fuse` access were set up again.

**Build:** `08bcb8a` in a clean git worktree, with CI's Linux steps:
1. `pnpm install --frozen-lockfile --ignore-scripts`
2. the dugite `download-git.js`
3. `pnpm exec turbo run build`
4. `pnpm --filter @halfdesk/desktop exec electron-builder --linux --publish never`

It built with Node 24.24.0: Turbo 5 of 5, no errors. The output is `Halfdesk-0.1.3-x86_64.AppImage` and `Halfdesk-0.1.3-amd64.deb` (the version is still 0.1.3).

**Order:** the AppImage ran first on a clean profile, for the providers, the chat and round 6. Then the .deb was installed over the earlier one and opened on the same profile, which also checked that everything is kept after a restart.

**The stand-in model.** No Ollama was downloaded. Instead, a small Node server written for this test ran on `127.0.0.1:18080`. It is not in the repo.
- `GET /v1/models` lists `qwen3:8b` and `llama3.2:3b`.
- `POST /v1/chat/completions` answers in short canned text, streamed the way the engine asks for.
- For "run node --version", it answers with a `shell` tool call.
- For "add folder <path>", it answers with an `execute` (Code Mode) call to `tools.halfdesk.suites_add`.
- It logs every request.

It was added in Halfdesk as a custom endpoint, "Northwind test server", with no key. A second copy on `127.0.0.1:11434` was connected as Ollama, to have two providers.

On the first connect, Halfdesk downloaded its engine (OpenCode 2.3.2, from its official release) into the profile by itself, in about 5 s.

## 1. Providers

| Check | Result | What happened | Shots |
|---|---|---|---|
| Add the stand-in | ✅ | Add a provider → name, `http://127.0.0.1:18080/v1`, no key → **Find models**: "Found 2 models" (one `GET /v1/models`). Each model starts on "Only when picked". **Add provider**: "Connected · no models yet" while the engine downloads, then "Connected · 2 models · Use · Edit" after about 7 s | [03](retest2-shots/03-add-provider-found-models.png), [04](retest2-shots/04-provider-connected-use.png) |
| Each connected provider has its own Use, and "Use as default" is gone | ✅ | With Ollama also connected, each row has its own Use (`aria-label` "Use Ollama", "Use Northwind test server"). The provider in use shows **Change** instead. No "Use as default" anywhere on the page | [09](retest2-shots/09-each-provider-own-use.png) |
| Use opens "Use <provider> for…" with four rows and defaults | ✅ | "Use Northwind test server for…" has Chats ("The app chat and each suite's chat"), Most work ("Suite runs, dashboards and Create"), Hardest work ("Writing, reviews and imports") and Quick work ("Summaries, extraction and learning rules"). Each row reads "Default (qwen3:8b)". The menu offers "Default (qwen3:8b), Recommended for this work; it follows newer recommendations", then each model with "Price unknown" | [05](retest2-shots/05-use-dialog-defaults.png), [07](retest2-shots/07-use-dialog-model-list.png) |
| Save with no changes | ✅ | The button reads "Use Northwind test server". It closes the dialog, and the row shows **In use** and **Change**. `settings.json` has `defaultAgent: "opencode"` and `providerUse: { providerId: "custom-northwind-test-server", models: {} }`: only changed rows are saved | [06](retest2-shots/06-saved-no-changes-in-use.png) |
| The same model in two rows | ✅ | Change → `llama3.2:3b` for Chats and for Quick work → **Save**. The row shows **In use** with **Change**. `models` is now `{ chat: …/llama3.2:3b, fast: …/llama3.2:3b }` | [08](retest2-shots/08-same-model-two-rows.png) |
| The chat reaches the stand-in with the picked model | ✅ | The composer shows `llama3.2:3b`. The message arrived as a streamed request for `"model": "llama3.2:3b"`, and the answer showed in the chat within 2 s | [13](retest2-shots/13-chat-conversation.png) |
| The other rows follow their own slots | ✅ | A suite run asked for `qwen3:8b` (Most work, the default). Setup's background site read asked for `llama3.2:3b` (Quick work). Setup's parameter edit asked for `qwen3:8b` | [15](retest2-shots/15-suite-run-cost.png) |
| Choices kept on reopen and after a restart | ✅ | Reopening (Change) shows llama3.2:3b, Default, Default, llama3.2:3b. After quitting the AppImage and opening the .deb, the same: still "In use", and a new chat again asks for `llama3.2:3b` | [11](retest2-shots/11-use-dialog-reopened.png), [25](retest2-shots/25-deb-use-dialog-after-restart.png), [26](retest2-shots/26-deb-chat-after-restart.png) |

**Request log** (the endpoint stand-in, both packages):

| Request | Model asked for | Count |
|---|---|---|
| App chat | `llama3.2:3b` (Chats) | 6 |
| Setup's site read | `llama3.2:3b` (Quick work) | 2 |
| Suite run | `qwen3:8b` (Most work) | 1 |
| Setup's parameter edit | `qwen3:8b` | 3 |
| `GET /v1/models` (row checks) | — | 18 |

Also seen:
- **Switching providers:** Use on Ollama, then Use on the endpoint again, opens with every row back on its default ([10](retest2-shots/10-picks-reset-after-switch.png)). Only the provider in use keeps its picks (`providerUse` holds one provider). That may be on purpose, but it could surprise someone who switches to try a provider and comes back.
- **Default models feed:** `GET https://api.halfdesk.io/v1/provider-defaults` answers 404, so the log says "Couldn't refresh the providers' default models: Not found." at each start and Agents-page visit. The app keeps its built-in list, so nothing breaks. Probably the endpoint isn't deployed yet.

## 2. The items that needed a signed-in agent

| Check | Result | What happened | Shots |
|---|---|---|---|
| "run node --version yourself" | ✅ | The chat (in Accept edits) shows a card: "Run node --version · The model wants to run a command · node --version", with Deny, Always allow and Allow. **Allow**: "Allowed · Run node --version", and the model gets the output `v22.23.5` (the test user's Node, `/usr/local/bin/node`) and answers with it. The command step shows as a bare "execute" row above "Allowed · Run node --version" (a small label nit) | [12](retest2-shots/12-chat-run-command-asks.png), [13](retest2-shots/13-chat-conversation.png) |
| The add-folder card, with the Auto chooser | ✅ | "Please add folder /home/tester/northwind-blog to my AI Suites" (a copy of the repo's made-up `examples/blog`). The model calls `tools.halfdesk.suites_add` through `execute`. The card shows "Add Blog studio to your AI Suites · From /home/tester/northwind-blog. The folder is copied into your suites folder; the copy is the one that runs." It has Manual, Accept edits and **Auto** (picked), "Runs without asking. Gates still wait.", then Cancel and Add suite. **Add suite** gives "Added · Blog studio, in Auto", and `suites.json` has `"mode": "auto"` | [14](retest2-shots/14-chat-add-folder-card.png), [13](retest2-shots/13-chat-conversation.png) |
| No $ cost shown anywhere | ❌ | The first answer of each chat reads "llama3.2:3b · 12 input tokens · 9 output · **$0.00**". Later answers in the same chat show only tokens, with no model and no `$`. The suite run's card reads "Failed · 1s · **$0.00**". AI Suites, Schedules, Agents, Environment, Context and Settings show no `$`. See the second problem below | [13](retest2-shots/13-chat-conversation.png), [15](retest2-shots/15-suite-run-cost.png) |

The suite run itself failed with "The agent stopped without reporting a result…". That's expected: the stand-in's canned text never reports a result.

## 3. Round 6

| Check | Result | What happened | Shots |
|---|---|---|---|
| SEO Studio: site from the website step, Later on the rest, no "Add your site" | ⚠️ Can't confirm | `halfdesk.io` → Read it (card in 0.5 s, logo shown) → Looks good. Step 2 is answered by itself ("What's your site's address? · https://halfdesk.io"). Then Continue without the rest, Later on the three questions, Not now and Open the dashboard. Setup now **does** send the site: a "parameters" job starts ("Your site: not set → https://halfdesk.io"). But that job is an agent edit on a copy of the suite, and the stand-in can't hand in an edit. It failed ("The agent's edit didn't pass the checks after its tries: The agent didn't hand in its edit."), the toolbar shows "Applying your parameters failed", and the dashboard still shows **"Add your site"**. Its button opens the finished setup again | [16](retest2-shots/16-seo-site-answered.png)–[18](retest2-shots/18-add-your-site-leads-to-setup.png) |
| Text after the address drops "Find us at" | ✅ | "We are Northwind Supplies, a family-run shop for office paper and ink. Find us at www.northwind-supplies.invalid" → What you do: "We are Northwind Supplies, a family-run shop for office paper and ink". Before, it ended "…Find us at". The name still stays "Your business" | [19](retest2-shots/19-setup-words-around-address.png) |
| Codex installed from Agents, not signed in, shows Sign in | ✅ | Install: "Downloading Codex CLI", then "Installing standalone package to ~/.codex/…/0.177.4…", then after 8.2 s "Runs Codex 0.177.4 · Signed out · Test · **Sign in**", with "Installed Codex 0.177.4. Sign in to finish setting it up." and the PATH line. Sign in is the bordered main button. The ⋯ menu holds Check again, Models… and Use an API key…. Running Check again keeps Sign in. Sign in was not pressed | [20](retest2-shots/20-codex-installing.png)–[22](retest2-shots/22-codex-row-menu.png) |
| Smallest window: provider descriptions up to three lines | ✅ | At 960×600, OpenCode Go's description takes three lines and ends "…Qwen and more)". The others take one or two. None is cut, and each has its whole text on hover. The AI Suites rows keep one line with the whole text on hover, as the commit says | [23](retest2-shots/23-smallest-providers.png), [24](retest2-shots/24-smallest-suites.png) |

## Packages

| | AppImage | .deb |
|---|---|---|
| Install | `~/Applications/Halfdesk-x86_64.AppImage` | `apt install ./Halfdesk-0.1.3-amd64.deb` over the `0060b04` one, no errors. `chrome-sandbox` 0755. Entry unchanged (`Icon=halfdesk`, `StartupWMClass=halfdesk`, MimeType), and `desktop-file-validate` passes |
| About | "Halfdesk 0.1.3 · 08bcb8a" ([01](retest2-shots/01-settings-about-commit.png)) | Same |
| Taskbar | Logo ([02](retest2-shots/02-appimage-taskbar.png)) | Logo ([28](retest2-shots/28-deb-taskbar.png)) |
| Dock (BAMF) | Matched | Matched `/usr/share/applications/halfdesk.desktop`, logo ([29](retest2-shots/29-deb-dock.png)) |
| `halfdesk://suite/seo-studio` | Opens SEO Studio, `xdg-open` 66 ms | Opens SEO Studio, 59 ms ([27](retest2-shots/27-deb-deeplink.png)) |

## Problems found

### 1. A site from setup reaches the suite only if an agent edit succeeds
- **Steps:** SEO Studio setup on a model that can't complete an agent edit (here the stand-in; a weak local model, no agent at all, or a lapsed sign-in would be the same): read the site, then Later on the other questions.
- **Actual:**
  - The parameters job fails, the toolbar says "Applying your parameters failed", and the dashboard keeps "Add your site" ([17](retest2-shots/17-seo-dashboard-add-your-site.png)).
  - The value is kept only in setup's own state (`onboarding.json` `answers.site`), so setup shows the site as answered.
  - "Add your site" opens that finished setup, which has no way to retry ([18](retest2-shots/18-add-your-site-leads-to-setup.png)).
- **Why:** since `3fc3a9e`, `saveAnswers` sends the answered parameters as soon as none still waits (`apps/orchestrator/src/services/setup.ts`). But `suites.setParameters` is a "parameters" edit job. Its values are written into `preferences.md` only in the job's copy of the suite (`apps/orchestrator/src/dashboards/edits/index.ts:517-520`). When the agent's edit isn't accepted, the job throws before anything is applied (`:545-546`).
- **On Windows:** the commit says this worked with a real agent. That couldn't be checked here.
- **Possible fixes:**
  - write the front matter (the value itself) directly, and let the agent only update the prose;
  - or have the dashboard card and "Add your site" offer a retry when the job failed.

### 2. "$0.00" on a key-less local endpoint whose price is unknown
- **Actual:**
  - The first answer in a chat shows "… · $0.00", and a suite run's card shows "$0.00" ([13](retest2-shots/13-chat-conversation.png), [15](retest2-shots/15-suite-run-cost.png)).
  - The Use dialog lists the same models as "Price unknown", so $0.00 reads as a known, free price.
  - Later answers in the same chat show tokens only, with no model name and no `$`, so the chat isn't even consistent with itself.
- **Why:** `chargedPerUse` (`apps/desktop/src/renderer/src/lib/cost.ts:10-11`, with the same rule in `chat/chat-parts.tsx:497`) counts the engine as charged per use whenever any provider is connected. That includes Ollama, LM Studio and a custom endpoint with no key.
- **Possible fix:** show a `$` only when the model's price is known, or when the provider has a key, and show tokens otherwise.

### 3. Small things
- **Command row label:** the chat's command step shows a bare "execute" row above "Allowed · Run node --version" ([13](retest2-shots/13-chat-conversation.png)).
- **Provider picks:** switching the provider in use, and back, resets the earlier provider's picks to the defaults ([10](retest2-shots/10-picks-reset-after-switch.png)).
- **Defaults feed:** `GET /v1/provider-defaults` on `api.halfdesk.io` answers 404, which logs "Couldn't refresh the providers' default models: Not found." at each start.

## Not tested, and why

- **Signing in:** Codex and Claude Code were left signed out, and Sign in was never pressed.
- **Real models:** a real model finishing the SEO Studio parameter edit, and a run that completes. The stand-in only gives canned answers.
- **Ollama:** no Ollama was downloaded, as asked. The Ollama row was tested against the stand-in on its usual address.
- **Keyed providers:** nothing with a key, such as OpenCode Go or OpenRouter. No real keys were used.
- **As in the earlier runs:** GNOME Shell, Wayland, and Ubuntu's AppArmor rule.

## Notes

- **Dock:** while switching from the AppImage to the .deb, Plank kept a stale second Halfdesk icon until Plank restarted. BAMF itself listed one Halfdesk app, matched to the .deb's entry. This comes from swapping packages while the dock runs, not from the app.
- **Marketplace counter:** installing SEO Studio and Video Studio from the live Marketplace adds to their public install counts, as in the earlier runs.
- **Codex:** the installer added `~/.codex` and `~/.local/bin/codex`, and changed no shell startup file. Both were removed afterwards. Halfdesk's own folders and Codex's `~/.codex` were looked at only by file name. No sign-in or token file existed or was read.
- **Put back as found:**
  - the app was quit, and both stand-in servers were stopped;
  - Codex, the made-up folder, this run's three suite folders, this run's Halfdesk profile (with the downloaded engine), the engine's `/tmp` folders and the AppImage's desktop entry were removed;
  - the `0060b04` .deb that was installed before was installed again, and started and quit once. That gives back an unused profile like the one found, which every run replaces with a clean one at its start.
  - The test account's file list now matches the one taken at the start.
  - The container had just restarted when this run began, so the desktop processes started for the test (Xvfb, Xfce, Plank, the D-Bus buses) were stopped again, and `/dev/fuse` is back to `0600`.
  - The URL-logging stand-in browser from the first re-test was left in place, as it was found.
