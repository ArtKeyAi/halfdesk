# Halfdesk on Linux: re-test

**Tested `main` commit: `0060b04a5e0f3385daefd7315659a619e4a5afea`** (2026-12-14), built from source.
The first run ([REPORT.md](REPORT.md)) tested `490f2f1`.
During this re-test, `main` gained one more commit, `296003b`. It only updates dependencies (cross-spawn, tar, minimatch), so it wasn't rebuilt.
Date: 2026-12-14. Report only: no app code was changed. Only made-up or public data was used, and nothing was signed in to.

## Summary

- **Fixed (7 of the 9 earlier problems re-checked; problem 1, the System theme lag, is accepted):**
  - the website is asked once (2);
  - "Not now" stays "Not now" (3);
  - the Browser setting with no browser (4);
  - the sign-in wait ends when its terminal closes (5);
  - terminal titles (8);
  - the PATH line (9);
  - the wording and feedback items: Later on a connect card, the checklist counts, the clickable mode badge, and the words around an address (10).
- **Partly fixed:**
  - At the smallest window, one provider description (OpenCode Go) still ends in "…". The AI Suites row still cuts its one-line description; the name and buttons stay whole.
  - The AppImage dock entry on a brand-new account is still missed by BAMF. The entry is now written before the first window, but BAMF doesn't watch a folder that didn't exist when it started. The dock shows the right logo anyway, from the window icon.
- **The new changes that can be checked without an agent all work:**
  - a Marketplace install goes straight in Auto, with the caption;
  - the `.dsuite` review has the chooser;
  - the header mode button saves at once;
  - the first Check now answers in under a second ("Quick check answered by Electron in 367 ms");
  - "Load it by hand instead" shows the three steps;
  - a missing FFmpeg points to Environment → Tools, which opens a titled install terminal;
  - Help has Docs and Report a bug;
  - About shows `0060b04`.
- **One new problem:** after setup takes the site from the profile, SEO Studio's dashboard still shows "Add your site" if the other questions were left for later. The button then leads back to a setup that says the site is answered.
- **Needs the owner's sign-in:** the app chat (running `node --version` itself), the chat's folder-add card, and "no $ cost on a subscription" in run cards. No agent could be used, because a local model (Ollama) download was refused by this session's permission check, and nothing was signed in to.

## Setup

The same as the first run:
- Ubuntu 24.04.5, Xvfb 1440×900, X11, Xfce 4.18 (xfwm4, panel, xfsettingsd, notifyd), Plank 0.11.89 with bamfdaemon, and gnome-keyring;
- the app runs as user `tester` with the sandbox on;
- Playwright `connectOverCDP` on port 9222, with `emulateMedia({ colorScheme: null })`.

Differences:
- **Restart:** the container restarted between runs, so the desktop, the system D-Bus and the `NODE_EXTRA_CA_CERTS` variable were set up again. `/dev/fuse` was opened to the test user again for the AppImage.
- **Browser:** this time the container's own Chrome (Chrome for Testing 158, at `/usr/bin/google-chrome` and `/opt/google/chrome`) was left in place for the browser test. For the no-browser test it was moved aside, then restored.
- **Link opening:** Xfce has no default browser here. Its WebBrowser helper was pointed at a small script that only writes each URL to a file. So the Help links could be checked, and the sign-in link never opened a sign-in page.
- **FFmpeg:** the container has `/usr/bin/ffmpeg`. It was moved aside for the missing-program check, then restored.

**Build:** `0060b04` in a clean git worktree, with CI's linux steps:
1. `pnpm install --frozen-lockfile --ignore-scripts`
2. the dugite `download-git.js`
3. `pnpm exec turbo run build`
4. `pnpm --filter @halfdesk/desktop exec electron-builder --linux --publish never`

It built with Node 24.24.0, with no errors: 5 of 5 Turbo tasks. The output is `Halfdesk-0.1.3-x86_64.AppImage` and `Halfdesk-0.1.3-amd64.deb`; the version is still 0.1.3.

The .deb's desktop entry and icons are unchanged from `490f2f1`, and `desktop-file-validate` passes. The window class is `halfdesk` with `_NET_WM_ICON` set. The taskbar and dock show the logo for both packages ([33](retest-shots/33-appimage-taskbar.png), [34](retest-shots/34-deb-taskbar.png), [35](retest-shots/35-deb-dock.png)). The `halfdesk://suite/seo-studio` deep link opens SEO Studio (`xdg-open` returns in 74 ms), and no tooltip shows ([32](retest-shots/32-appimage-deeplink.png)).

## The earlier problems

Numbers follow [REPORT.md](REPORT.md). "Theme System lag" and "plain Chromium" are known and accepted, so they weren't re-tested.

| # | Earlier problem | Now | What happened | Shots |
|---|---|---|---|---|
| 2 | Setup asks for the site's address again | ✅ Fixed | `halfdesk.io` in step 1. Step 4 folds by itself as "What's your site's address? · https://halfdesk.io", and setup goes straight to "How many posts a week?". The checklist doesn't list it. But see the new problem below | [19](retest-shots/19-setup-site-answered.png) |
| 3 | "Not now" on the last step shows "Done" | ✅ Fixed | It folds as "Check your site now · Not now", then "You're set. 10 things are left for later." | [20](retest-shots/20-setup-not-now.png) |
| 4 | Browser picker says "Automatic (Chrome)" with no browser | ✅ Fixed | "Browser not found". The picker reads "Automatic". "Halfdesk works with Chrome, Edge and Brave, and none of them is on this computer yet". In place of the extension step, a note links to Google Chrome, Microsoft Edge and Brave and says why Chromium from the Snap Store doesn't work | [03](retest-shots/03-browser-none.png) |
| 5 | "Waiting for sign-in" after the terminal closes | ✅ Fixed | Sign in opens the terminal, and the row now has **Stop waiting**. Closing the terminal window (nothing typed) turns the row back to "Signed out" within 3.7 s: "The terminal window closed before the sign-in finished. Sign in to try again." No credentials file was created | [07](retest-shots/07-signin-terminal-title.png), [08](retest-shots/08-signin-terminal-closed.png) |
| 6 | Text cut off at the smallest window | ⚠️ Mostly | At 960×600: Chat, Settings and the suite page have no cut text. AI Suites keeps Import on the first line and shows Continue setup as an icon. Provider descriptions wrap to two lines, but OpenCode Go's needs three and still ends "Qwen and…". The AI Suites row still cuts SEO Studio's description to one line ("Your whole organic growth in one pl…"), while its name and buttons stay whole. That may be on purpose for a list row. The features hint now wraps in full (3 lines) | [09](retest-shots/09-smallest-agents.png)–[12](retest-shots/12-smallest-suite.png), [17](retest-shots/17-setup-features-hint.png) |
| 7 | AppImage dock entry on a fresh account | ⚠️ Explained | The entry is now written before the window (`halfdesk.desktop` at 10:12:06.41, before the window appeared). But with no `~/.local/share/applications` when BAMF started, BAMF still reports `desktop=''` and uses the window icon, so Plank shows the right logo. With the folder already there, BAMF matches `~/.local/share/applications/halfdesk.desktop` from the first window. The rest is a BAMF limit (it watches only folders that existed when it started) | [30](retest-shots/30-appimage-dock-fresh-account.png), [31](retest-shots/31-appimage-dock-folder-existed.png) |
| 8 | Terminal windows titled "sh" | ✅ Fixed | The xterm is started with `-T "Sign in to Claude Code"`. The tool install's is "Install FFmpeg" | [07](retest-shots/07-signin-terminal-title.png), [28](retest-shots/28-ffmpeg-install-terminal.png) |
| 9 | Install output ends with the PATH advice | ✅ Fixed | On an account with no `~/.local/bin`, the installer still prints its PATH note. The row now adds "The installer's PATH step is only for your own terminal: Halfdesk already finds Claude Code." The install took 5.5 s, with no terminal, and was detected by itself | [06](retest-shots/06-install-path-note.png) |
| 10 | Later feedback, "11 left · 8 of 8 done", unclickable badge, words around an address dropped | ✅ Fixed | Later folds the card to "Ahrefs · Later · on the dashboard's checklist" with **Connect now**. The checklist reads "10 things left · 2 of 12 done". The header badge is a button (next table). "We are Northwind Supplies, a family-run shop for office paper and ink. Find us at www.northwind-supplies.invalid" keeps the words as the description draft. Small leftover: it ends "…Find us at" | [18](retest-shots/18-setup-later-folded.png), [21](retest-shots/21-dashboard-checklist.png), [23](retest-shots/23-setup-words-around-address.png) |

Also from the first run:
- **The logo:** the card now shows the site's logo (a 180×180 `data:` image in the Brand row) instead of naming it ([16](retest-shots/16-setup-website-logo.png)).
- **Problem 1 (Theme System lag):** known and accepted.

## Changes since 490f2f1

| Change | Result | What happened | Shots |
|---|---|---|---|
| Marketplace install goes straight in Auto | ✅ | SEO Studio's page has no chooser. Under Install: "It's added to your AI Suites in Auto, and gates still wait. Change the mode from its header." After Install: AI Suites shows "Dashboard · Auto" and `suites.json` has `"mode": "auto"`. Video Studio was added the same way | [13](retest-shots/13-market-install-auto.png) |
| `.dsuite` review has the chooser | ✅ | A `.dsuite` was packed from the repo's made-up example (`packages/suite/examples/blog`, with `halfdesk pack`) and imported by path. The review ends with Manual, Accept edits and **Auto** (picked), "Runs without asking. Gates still wait.", then Discard and Add suite. Added: `blog-studio` is saved as `auto`. The review shows no $ anywhere | [24](retest-shots/24-dsuite-review-chooser.png) |
| The chat's folder-add card has the chooser | — | Needs an agent to call `suites_add`. **Needs the owner's sign-in** | — |
| Header mode button changes the mode | ✅ | The "Auto" badge opens "Mode: Manual / Accept edits / Auto" with the hint. Picking Accept edits saves at once (badge and `suites.json` `"acceptEdits"`). It was set back to Auto the same way | [14](retest-shots/14-header-mode-chooser.png), [15](retest-shots/15-header-mode-changed.png) |
| First Check now answers fast | ✅ | "Up to date · Checked just now". The log has `[updater] Quick check answered by Electron in 632 ms: up to date.` (the automatic check at start) and `… in 367 ms` (Check now) | [02](retest-shots/02-check-now.png) |
| No $ cost on a subscription | — | No run could start without a signed-in agent, so no run card, estimate or history showed a cost. The import review shows none. **Needs the owner's sign-in** | — |
| Browser: "Load it by hand instead" | ✅ | With the container's Chrome found, the store note says "waiting for Chrome Web Store approval". "Load it by hand instead" shows: go to `chrome://extensions`, turn on Developer mode, Load unpacked `/opt/Halfdesk/resources/browser-extension`. That folder holds the extension (manifest v3, version 0.1.0). Loading it in Chrome wasn't tried | [04](retest-shots/04-browser-waiting.png), [05](retest-shots/05-browser-load-by-hand.png) |
| FFmpeg points to Environment → Tools | ✅ | With FFmpeg moved aside, Video Studio's "Find ideas" is refused before any agent starts: "Connect what this suite needs first: FFmpeg (tool, not found on this computer). Get it in Halfdesk's Environment → Tools: Install, or its download page. Nothing was spent; Connect is open in the app." Connect lists it under "Needed to run · 1 left": "FFmpeg · Tool · Not found on this computer · Install FFmpeg · Run without it". Environment → Tools lists "FFmpeg · Not found · Install". Install opens a terminal titled "Install FFmpeg" running `sudo apt install ffmpeg`, which was closed without a password. The row says to finish there | [25](retest-shots/25-ffmpeg-run-refused.png)–[28](retest-shots/28-ffmpeg-install-terminal.png) |
| Help links in Settings → Help | ✅ | "Open the docs" opens `https://halfdesk.io/docs` (HTTP 200). "Report a bug" opens `https://github.com/ArtKeyAi/halfdesk/issues/new`. Nothing was submitted | [01](retest-shots/01-settings-help-about.png) |
| About shows the commit | ✅ | "Halfdesk 0.1.3 · 0060b04" | [01](retest-shots/01-settings-help-about.png) |
| App chat runs a command itself | — | The composer is off: "No agent is set up for this chat yet." Claude Code is installed but signed out. **Needs the owner's sign-in** | [29](retest-shots/29-chat-needs-agent.png) |

## New problem

### SEO Studio's dashboard asks "Add your site" after setup took it from the profile
- **Steps:**
  1. Add SEO Studio. In setup, read `halfdesk.io` and continue.
  2. Step 4, the address, is answered by itself.
  3. Press Later on "How many posts a week?", "How long should posts be?" and "How should posts and emails sound?". Press Not now, then Open the dashboard.
- **Actual:**
  - The dashboard shows "Add your site so the audit, Domain Rating and link checks know which one is yours. **Add your site**" ([21](retest-shots/21-dashboard-checklist.png)).
  - The button opens the setup chat, which already shows "What's your site's address? · https://halfdesk.io" and "You're set" ([22](retest-shots/22-add-your-site-leads-to-setup.png)). So there's nowhere to add it, and the card stays.
- **Why:** the address is a `parameter` question. Parameters are saved together only when every parameter question has an answer, and that save is an agent edit. See `apps/orchestrator/src/services/setup.ts:60-78`: `const ready = …every(…)` and `if (!ready) return;`. With the other questions on Later, the suite never gets `site`.
- **Possible fixes:** save a profile-derived parameter on its own, or have the dashboard card count the setup answer. A signed-out agent may also block the save itself; that couldn't be tested.

## Not tested, and why

- **Agent-dependent changes:**
  - the app chat running `node --version` itself;
  - the chat's folder-add card with the chooser;
  - "no $ on a subscription" in run cards, steps and history;
  - setup's background site read.

  All of them need a signed-in agent: **needs the owner's sign-in**. A local model through Ollama would have avoided signing in, but downloading it was refused by this session's permission check, so it wasn't tried another way.
- **Sign-in:** no sign-in page was opened. The link went to the URL-logging stand-in. In [07](retest-shots/07-signin-terminal-title.png) the link printed in the terminal is blanked. The same was done to the first run's shot 21, which showed an expired one.
- **Other:** loading the extension by hand and pairing it, GNOME Shell, Wayland, and Ubuntu's AppArmor rule. These are as in the first run.
- **Accepted, not re-tested:** the "System" theme lag and plain or snap Chromium.

## Notes

- **BAMF after a reinstall:** removing the .deb (for the AppImage dock test) and installing it again while BAMF kept running left BAMF without a match until it restarted. After that, it matched `/usr/share/applications/halfdesk.desktop`. This comes from the test order, not the app: in the first run, a fresh install matched straight away.
- **Leftover folders:** `~/Halfdesk` kept the suite folders of earlier runs (the profile reset doesn't remove them), so later adds of SEO Studio got `seo-studio-2` to `seo-studio-4`. That's expected: the app doesn't reuse a folder that exists.
- **Restored afterwards:** the container's Chrome and FFmpeg are back where they were, and the main build's .deb is installed.
