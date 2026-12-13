# Halfdesk on Linux: end-to-end test report

**Tested `main` commit: `490f2f1d7379ea8f90674b0e10182e7f8b622cfc`** (full run).
`main` moved to `d5c3a174237de2176166520c163e5433f123db14` during the test. Those two commits change only website reading in the setup chat, so that step was built and checked again on `d5c3a17` (see [Re-check on d5c3a17](#re-check-on-d5c3a17)).
Compared with release **0.1.3** (tag `v0.1.3`, commit `d31b915`).
Date: 2026-12-13. No app code was changed. Only made-up or public data was used, and nothing was signed in to.

## Summary

- **The taskbar and dock icon fixes work.** On 0.1.3 both packages show a generic icon. On `main` both the AppImage and the .deb show the Halfdesk logo in the Xfce taskbar and in a BAMF dock (Plank, which matches windows the way GNOME's dock does). See [16](shots/16-compare-taskbar.png) and [17](shots/17-compare-dock.png).
- **Deep links work on both `main` packages.** The 0.1.3 AppImage registers no handler, so `halfdesk://` does nothing.
- **Installing Claude Code from the Agents page works in the app.** It opens no terminal, finishes in about 5 s and is detected by itself.
- **Problems, most serious first:**
  1. With Theme set to System, the window follows the desktop's light or dark change one step late.
  2. The setup chat reads the website, then asks "What's your site's address?" again.
  3. "Not now" on the last setup step is saved and shown as "Done".
  4. With no supported browser installed, Settings → Browser still says "Automatic (Chrome)".
  5. A closed sign-in terminal leaves the row on "Waiting for sign-in" for up to 10 minutes.
  6. Smaller layout and wording issues.
- **Couldn't test:** everything that needs a signed-in agent (the chat's model picker, `/` commands, attachments, the browser setup card, and setup's background read). They need the owner's sign-in.

## Environment

| | |
|---|---|
| OS | Ubuntu 24.04.5 LTS (noble), x86_64, in a cloud container. Kernel 6.18.44 |
| Display | Xvfb 21.1.12, 1440×900×24, **X11** (no Wayland) |
| Desktop | Xfce 4.18: xfwm4 4.18.0, xfce4-panel 4.18.4 (window buttons, workspaces, status tray), xfsettingsd, xfce4-notifyd |
| Dock | Plank 0.11.89 with bamfdaemon 0.5.6. It stands in for GNOME's dock: both match windows to desktop entries through `StartupWMClass` |
| Session | `dbus-launch` session bus, system bus, gnome-keyring (secrets), at-spi |
| User | `tester`, not root. The app ran with the Chromium sandbox **on**, so `--no-sandbox` was never needed |
| Terminal | xterm 390. `x-terminal-emulator` points to it, the first entry in Halfdesk's Linux terminal list |
| Browser | None at first. Google Chrome 159.0.8154.58 was installed later for the Browser test |
| Tools | xprop, xdotool, wmctrl, ImageMagick, xdg-utils, desktop-file-utils, Playwright `connectOverCDP` on `--remote-debugging-port=9222` |

## Builds

| Build | Source | Files |
|---|---|---|
| **0.1.3** | GitHub release `v0.1.3` (pre-release, 2026-12-13) | `Halfdesk-0.1.3-x86_64.AppImage`, `Halfdesk-0.1.3-amd64.deb`. The sha512 sums match `latest-linux.yml` |
| **main** | `490f2f1`, built the way CI's linux job does: `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm --filter @halfdesk/orchestrator exec node node_modules/dugite/script/download-git.js`, `pnpm exec turbo run build`, `pnpm --filter @halfdesk/desktop exec electron-builder --linux --publish never` | Same file names: `main` still has version 0.1.3. Electron 45.5.0 (Chromium 156.0.8078.109), electron-builder 26.18.0 |
| **main (re-check)** | `d5c3a17`, same steps | Used only for the website-step re-check |

Build notes (the container, not the app):
- Built with Node 24.24.0, as CI uses Node 24. The container ships Node 22.
- pnpm's self-managed 12.23.0 was still a placeholder file, so Turbo failed with "Exec format error". Running pnpm's own `install.js` in its tools folder fixed it.
- The build itself passed with no errors.

The AppImage ran from `~/Applications/Halfdesk-x86_64.AppImage`. The .deb was installed with `apt install ./…deb`. Every package was tested on a clean profile.

## Results

✅ pass · ❌ fail · ⚠️ works, with a problem listed below · — not applicable or not tested

| # | Step | 0.1.3 | main | What happened | Shots |
|---|---|---|---|---|---|
| 1a | AppImage: `chmod +x` and run | ✅ | ✅ | The window shows and the orchestrator starts. Once the session bus and a clean environment were set up, the log has no errors (the very first try logged D-Bus and NODE_OPTIONS errors, which came from the container). First start writes `~/.config/autostart/halfdesk.desktop` (Start at login is on by default) and the browser native-messaging host files | [01](shots/01-v013-appimage-window.png), [09](shots/09-main-appimage-window.png) |
| 1b | .deb: `apt install` | ✅ | ✅ | Installs into `/opt/Halfdesk` with no errors. `chrome-sandbox` is 0755, not SUID. It isn't needed, because user namespaces work here | [06](shots/06-v013-deb-window.png), [13](shots/13-main-deb-window.png) |
| 2a | Window class and icon (xprop) | ❌ | ✅ | Both builds: the main window's WM_CLASS is `"halfdesk", "halfdesk"`. 0.1.3: `_NET_WM_ICON: not found`. main: `_NET_WM_ICON` is set, 256×256 | — |
| 2b | Taskbar icon, AppImage | ❌ | ✅ | 0.1.3: generic window icon. main: the Halfdesk logo | [02](shots/02-v013-appimage-taskbar.png), [10](shots/10-main-appimage-taskbar.png), [16](shots/16-compare-taskbar.png) |
| 2c | Taskbar icon, .deb | ❌ | ✅ | Same as 2b | [07](shots/07-v013-deb-taskbar.png), [14](shots/14-main-deb-taskbar.png), [16](shots/16-compare-taskbar.png) |
| 2d | .deb desktop entry | ❌ | ✅ | 0.1.3: `StartupWMClass=Halfdesk`, capitalised, so it doesn't match the window. Only a 1024×1024 hicolor icon. main: `Icon=halfdesk`, `StartupWMClass=halfdesk`, `MimeType=x-scheme-handler/halfdesk;`, and hicolor 16, 24, 32, 48, 64, 128, 256 and 512. `desktop-file-validate` passes, and the GTK icon lookup finds the icon at every size | — |
| 2e | AppImage desktop entry | ❌ | ✅ | 0.1.3 writes none. main writes `~/.local/share/applications/halfdesk.desktop` (`Icon=~/.config/Halfdesk/icons/halfdesk.png`, `StartupWMClass=halfdesk`, MimeType, and a quoted `Exec … %U`), plus `mimeinfo.cache` and `mimeapps.list`. It validates | — |
| 2f | Dock (Plank/BAMF) | ❌ | ⚠️ | 0.1.3: no desktop file matched, generic icon, for both packages. main .deb: matched `/usr/share/applications/halfdesk.desktop`, logo shown. main AppImage: logo shown. On a fresh account BAMF didn't see the new entry until it restarted (problem 7) | [17](shots/17-compare-dock.png) |
| 3a | `xdg-open 'halfdesk://suite/seo-studio'`, AppImage | ❌ | ✅ | 0.1.3: no handler. `xdg-open` hangs, times out after 20 s, and nothing opens. main: while the app runs it opens SEO Studio, and `xdg-open` returns in 41 ms. With the app closed, the app starts in about 2 s straight on SEO Studio | [11](shots/11-main-appimage-deeplink-running.png), [12](shots/12-main-appimage-deeplink-cold.png) |
| 3b | Same link, .deb | ✅ | ✅ | Both open SEO Studio's Marketplace page | [08](shots/08-v013-deb-deeplink.png), [15](shots/15-main-deb-deeplink.png) |
| 4a | Agents → Install Claude Code | ✅ | ✅ | 0.1.3: opens an xterm that runs the official script. Detected when Halfdesk's window gets focus again, and the "A terminal window opened…" note stays after that. main: installs in the app with no terminal, timings below | [03](shots/03-v013-agents.png)–[05](shots/05-v013-install-detected.png), [18](shots/18-main-agents-before.png)–[20](shots/20-main-install-done.png) |
| 4b | Show details | — | ✅ | Shows `Running curl -fsSL https://claude.ai/install.sh \| bash` and then the installer's own lines as they come | [19](shots/19-main-install-running.png), [20](shots/20-main-install-done.png) |
| 4c | Sign in | — | ⚠️ | Opens a terminal with `claude auth login`, which opened the default browser on the sign-in page. Nothing was typed and both were closed. **Everything after this needs the owner's sign-in.** The row then stays on "Waiting for sign-in" (problem 5) | [21](shots/21-main-signin-terminal.png)–[23](shots/23-main-signin-opens-browser.png) |
| 5a | Settings → Browser, no Chromium-family browser | — | ⚠️ | Says "Browser not found", but the picker reads "Automatic (Chro…" and the note says suites use Google Chrome (problem 4) | [24](shots/24-main-settings.png), [25](shots/25-main-browser-none.png) |
| 5b | Settings → Browser, Google Chrome installed | — | ✅ | Finds Chrome: "Automatic (Chrome)" and "Google Chrome" are offered. The extension step says it is waiting for Chrome Web Store approval | [26](shots/26-main-browser-chrome.png), [27](shots/27-main-browser-picker.png) |
| 5c | Updates → Check now | — | ✅ | "Checking for updates…", then "Up to date · Checked just now" after 0.8 s. The feed and the build are both 0.1.3, so a real update couldn't be tried | [28](shots/28-main-updates-check-now.png) |
| 5d | Start at login | ✅ | ✅ | On by default: first start writes `~/.config/autostart/halfdesk.desktop` (`Exec="/opt/Halfdesk/halfdesk" --hidden`), which validates. Off deletes it, on writes it again, and the choice is saved. A `--hidden` start shows only the tray icon | [29](shots/29-main-start-at-login-on.png), [30](shots/30-main-start-at-login-off.png), [62](shots/62-main-hidden-start.png) |
| 6a | Marketplace browse, search, category | — | ✅ | Live `api.halfdesk.io`: 5 suites from 1 publisher. "seo" finds 1. Nonsense shows "No suites match …". The Legal category filters | [31](shots/31-main-market-home.png)–[34](shots/34-main-market-category.png) |
| 6b | SEO Studio page and Install | — | ✅ | The page loads with screenshots. Install adds it at once, with no dialog: AI Suites shows "SEO Studio · Ready" | [35](shots/35-main-market-seo-page.png), [36](shots/36-main-seo-installed.png) |
| 6c | Mode Auto, and it stays Auto | — | ✅ | The add flow has no mode choice, and a new suite starts in "Accept edits". Set to Auto in the suite's More → Settings → Mode. The header badge, `suites.json` (`"mode": "auto"`) and the AI Suites list ("Dashboard · Auto") all agree, after setup and after quitting and reopening | [47](shots/47-main-mode-before.png), [48](shots/48-main-mode-auto.png) |
| 6d | Setup chat, website step (`halfdesk.io`) | — | ✅ | Typing a link turns Next into "Read it". The card (name Halfdesk, halfdesk.io, description, "Brand: Logo found") is there in 0.6 s. The logo is named, not shown, on purpose: the window loads no outside images. Reading more of the site needs a signed-in agent: "No agent is ready…" | [37](shots/37-main-setup-start.png), [38](shots/38-main-setup-website.png) |
| 6e | Features | — | ✅ | 7 features, 3 picked to start with. Pointing at one shows a one-line hint, which is cut off with "…". "Checks in your browser" was added | [39](shots/39-main-setup-features.png) |
| 6f | Connect cards and Later | — | ⚠️ | Cards for Ahrefs, WordPress, Ghost, Gmail, Resend, Mail server and Your browser. Later works, but the only feedback is that its button disappears (problem 10). "Continue without the rest" moves on | [40](shots/40-main-setup-connect-later.png), [41](shots/41-main-setup-connect-browser.png) |
| 6g | Questions | — | ❌ | "What's your site's address?" is empty, although step 1 read halfdesk.io (problem 2). The other questions offer quick replies ("2 · Recommended") | [42](shots/42-main-setup-asks-address-again.png), [43](shots/43-main-setup-quick-replies.png) |
| 6h | Last step, "Not now" | — | ❌ | The summary says "Check your site now · Done" (problem 3). Then: "You're set. 11 things are left for later." | [44](shots/44-main-setup-last-step.png), [45](shots/45-main-setup-not-now-shows-done.png) |
| 6i | Dashboard checklist | — | ✅ | "Setup · 11 things left" lists the 4 questions, Connect Ahrefs (Later), WordPress, Ghost, Gmail, Resend, Mail server and your browser, each with a way back in | [46](shots/46-main-dashboard-checklist.png) |
| 7 | App chat | — | — | The composer is off: "No agent is set up for this chat yet. Choose one on the Agents page (Ctrl+4)." The model and thinking picker, `/` commands, attachments and "connect my browser" all need a signed-in agent. **Needs the owner's sign-in** | [49](shots/49-main-chat-no-agent.png) |
| 8a | Tray icon and menu | ✅ | ✅ | Registers as a StatusNotifierItem. The grey mark shows on both light and dark panels. The menu has Open Halfdesk, Pause all schedules and Quit Halfdesk. Quit from the tray ends every process within about 1 s | [50](shots/50-main-tray-menu-light.png)–[52](shots/52-main-tray-icon-light-dark.png) |
| 8b | Theme: Light and Dark | — | ✅ | The app's own Light and Dark apply at once, on both a light and a dark desktop | — |
| 8c | Theme: System | — | ❌ | Correct at start. After that it shows the previous desktop theme each time (problem 1) | [53](shots/53-main-theme-system-start.png)–[55](shots/55-main-theme-desktop-light-window-dark.png) |
| 8d | Smallest window | — | ⚠️ | The smallest size is 960×600 inside the frame. Nothing goes off screen. A few labels are cut off (problem 6) | [56](shots/56-main-smallest-window.png)–[61](shots/61-main-smallest-suites.png) |
| 8e | Quit (Ctrl+Q) and reopen | ✅ | ✅ | Ctrl+Q quits every process, the orchestrator included. Reopening shows the window in about 1.1 s. Kept: the theme, the suite, Start at login and Mode Auto. It opens on Getting started at 1280×800: the window size and the last page aren't kept, which is how it's built today | [63](shots/63-main-reopened.png) |

### Claude Code install timeline (main, 4a)

Times are measured from the Install click:

| Time | The row shows |
|---|---|
| +0.7 s | "Installing · Starting the installer", with Show details and Stop |
| +1.2 s | Details: "Running curl -fsSL https://claude.ai/install.sh \| bash · Nothing printed yet." |
| +2.8 s | "Installing Claude Code native build latest…" |
| +4.5 s | "Setting up launcher and shell integration…" |
| **+5.1 s** | Detected by itself: "Claude Code 2.1.346 · Signed out · Test · Sign in". Note: "Installed Claude Code 2.1.346. Sign in to finish setting it up." |

No terminal window opened (checked with `wmctrl` and `ps`). The log ends with the installer's advice to add `~/.local/bin` to PATH. Halfdesk finds the agent without that (problem 9).

## Problems found

### 1. Theme "System" follows the desktop one change late (main)
- **Steps:** set Halfdesk's Theme to System. Change the desktop theme (Xfce: `xfconf-query -c xsettings -p /Net/ThemeName -s Adwaita-dark`, then back to `Adwaita`). Wait.
- **Expected:** the window turns dark, then light.
- **Actual:** the start is right ([53](shots/53-main-theme-system-start.png)). After switching the desktop to dark, the window stays light ([54](shots/54-main-theme-desktop-dark-window-light.png)). After switching back to light, it turns dark ([55](shots/55-main-theme-desktop-light-window-dark.png)). `matchMedia('(prefers-color-scheme: dark)')` gave the same values, polled every 2 s for 16 s after each change. It happened in every round tried, the same way each time. Light and Dark set in Halfdesk itself work.
- **Likely place:** the window doesn't decide this itself. The renderer uses only `@media (prefers-color-scheme: dark)` (`packages/ui/src/styles.css:37`). The title-bar colours come from `nativeTheme.shouldUseDarkColors` on `nativeTheme 'updated'` (`apps/desktop/src/main/window.ts:10,100`), with `themeSource = 'system'` (`apps/desktop/src/main/index.ts:158`). So the stale value probably comes from Electron/Chromium's GTK theme reading on Linux. This desktop has no xdg-desktop-portal. GNOME uses the portal's `color-scheme`, so the bug may not happen there. Check on a real Ubuntu GNOME desktop before working around it.

### 2. Setup asks for the site's address again (main)
- **Steps:** add SEO Studio and open it. Step 1: type `halfdesk.io` → Read it → Looks good. Continue to step 4.
- **Actual:** "What's your site's address?" is an empty field ([42](shots/42-main-setup-asks-address-again.png)). The dashboard's checklist then lists it as a task left to do.
- **Likely place:** `packages/suite/src/setup-state.ts:141-145`. A question's answer comes only from `store.answers`, never from the profile's `website`. The answer could be filled from `profile.website`, or the step skipped when the profile has it. The parameter save is in `apps/orchestrator/src/services/setup.ts:53-57`.

### 3. "Not now" on the last setup step shows as "Done" (main)
- **Steps:** finish setup up to "Want to see it work?" and press **Not now**.
- **Actual:** the folded summary shows "✓ Check your site now · Done" ([45](shots/45-main-setup-not-now-shows-done.png)). Nothing was run.
- **Likely place:** `apps/desktop/src/renderer/src/setup/setup-chat.tsx:703`. Not now calls the same `onDone` as running it (`:102`). `Answered` always returns `'Done'` for `firstWin` (`:149-150`). Not now should mark the step Later, or show "Not now".

### 4. Browser picker names Chrome when no browser is installed (main)
- **Steps:** on a computer with none of Chrome, Edge or Brave, open Settings → Browser.
- **Actual:** the status says no browser is on this computer. The picker reads "Automatic (Chrome)", cut off as "Automatic (Chro…" by the `w-44` trigger, and the note says Automatic uses Google Chrome ([25](shots/25-main-browser-none.png)). The two contradict each other.
- **Likely place:** `apps/desktop/src/renderer/src/settings/browser-section.tsx:113-117` and `:153-156`, which print `status.browser` even when none was found. With nothing installed, that value falls back to `'chrome'` (`apps/orchestrator/src/browser/index.ts:58`). The search itself is in `apps/orchestrator/src/browser/locate.ts`.
- **Related:** Chromium from apt or snap isn't one of the kinds looked for (Chrome, Edge and Brave only). On Ubuntu, where Firefox is the default, many people will see this screen.

### 5. "Waiting for sign-in" after the sign-in terminal is closed (main)
- **Steps:** Agents → Claude Code → Sign in. Close the terminal without signing in.
- **Actual:** the row keeps "Waiting for sign-in · Finish in the terminal window", and Check again doesn't change it ([22](shots/22-main-signin-waiting.png)). The code keeps the wait for 10 minutes. Leaving the Agents page and coming back clears it at once, because the wait is held in the row's own state (seen at 5 minutes: back to "Signed out · Sign in"). So the 10-minute end wasn't reached in this test.
- **Likely place:** `apps/desktop/src/renderer/src/agents/pending.ts:12-13` (checks every 4 s for 10 minutes) and `agent-row.tsx:146`. The terminal's exit isn't watched. A Cancel link, or ending the wait when the terminal process exits, would fix it.

### 6. Text cut off at the smallest window size (main)
At 960×600:
- the Agents page's provider descriptions are cut off;
- SEO Studio's description in AI Suites is cut to "Your whole organ…";
- the Import button wraps under the header text.

Also, at the default size, the setup features step cuts its hint line off with "…" ("…your pages and co…"), so the end of the description can't be read. See [56](shots/56-main-smallest-window.png)–[61](shots/61-main-smallest-suites.png) and [39](shots/39-main-setup-features.png).

### 7. AppImage on a fresh account: the dock misses the new entry (main, minor)
- **Steps:** a new user with no `~/.local/share/applications` folder runs the AppImage while BAMF is running.
- **Actual:** Halfdesk creates the folder and the entry. BAMF doesn't notice the new folder, so it falls back to the window's icon, which is still the right logo. After BAMF restarts, or when the folder already existed, it matches `halfdesk.desktop`.
- **Likely place:** `apps/desktop/src/main/linux-desktop.ts:37-50`. Probably harmless on GNOME, which watches `~/.local/share` itself, but that wasn't tested.

### 8. Terminal windows are titled "sh" (main, minor)
The sign-in terminal's taskbar button reads "sh" ([23](shots/23-main-signin-opens-browser.png)). On Linux, `launchTerminal` drops its `title`: only Windows uses it. See `apps/orchestrator/src/terminal.ts:40-44,59`. xterm, gnome-terminal and konsole all accept a title option.

### 9. Install output ends with "add ~/.local/bin to your PATH" (main, minor)
That's the installer's own advice. Halfdesk finds the agent without it (`packages/agents/src/login-path.ts`), but the last line people read sounds like work is still left. It could be hidden, or followed by a line saying nothing more is needed. See `packages/agents/src/claude/index.ts:75-78`.

### 10. Small wording and feedback issues (main)
- Later on a connect card gives no feedback except that its own Later button disappears ([40](shots/40-main-setup-connect-later.png)).
- The checklist header reads "Setup · 11 things left" above "8 of 8 done" ([46](shots/46-main-dashboard-checklist.png)).
- The header badge "Accept edits" / "Auto" looks clickable but isn't. The mode can only be changed in More → Settings.
- On `d5c3a17`, an address typed inside a sentence is found, but the rest of the sentence is dropped: "We are Northwind Supplies, find us at …" leaves the name as "Your business" and "What you do" empty ([65](shots/65-d5c3a17-setup-made-up-address.png)). In `apps/desktop/src/renderer/src/setup/setup-chat.tsx`, `read()` passes only `findLink(text)` on.

### Fixed on main (confirmed against 0.1.3)
- The .deb's `StartupWMClass=Halfdesk` doesn't match the window class `halfdesk` (fixed, `1deb244`).
- No `_NET_WM_ICON` meant a generic taskbar icon on both packages (fixed, `eaae53a`).
- The .deb had only a 1024 px hicolor icon (fixed).
- The AppImage had no desktop entry and no `halfdesk://` handler (fixed).
- Agent install now runs in the app instead of a terminal (`f8ff6ef`, `490f2f1`). The leftover "A terminal window opened…" note is gone with it.

## Re-check on d5c3a17

`a6c3390` and `d5c3a17` landed on `main` during the test and change only website reading. Both packages were rebuilt from `d5c3a17` with the same CI steps, with no build errors. The .deb was installed over the earlier one, and the step was re-run on a clean profile:

| Step | Result | What happened | Shots |
|---|---|---|---|
| `halfdesk.io` | ✅ | The card is there in 0.5 s, as before, and now has a Country row (empty until an agent reads more) | [64](shots/64-d5c3a17-setup-website.png) |
| A made-up address in a sentence: "We are Northwind Supplies, find us at www.northwind-supplies.invalid" | ✅ | Read it finds the address in the sentence. Within 0.5 s the card keeps it and says "I couldn't find www.northwind-supplies.invalid. Check the spelling, or add the rest with Edit." Setup carries on, so nothing blocks it. The words around the address are dropped, though: the name stays "Your business" and "What you do" stays empty | [65](shots/65-d5c3a17-setup-made-up-address.png) |
| Step 4 | ❌ | Still asks "What's your site's address?" with an empty field: problem 2 isn't fixed by these commits | [66](shots/66-d5c3a17-setup-asks-address-again.png) |

The other results above come from `490f2f1`. The code they cover didn't change in these two commits.

## Not tested, and why

- **Signed-in agent features:**
  - the app chat's model and thinking picker, `/` commands, attachments, and the "connect my browser" setup card;
  - setup's background site read, Test, and running a suite.

  All of them need the owner's sign-in.
- **The browser extension:** pairing waits for Chrome Web Store approval.
- **Installing a real update:** the update feed and both builds are 0.1.3, so only "Up to date" could be seen.
- **GNOME Shell and Wayland:** the container runs X11 with Xfce. Plank/BAMF stood in for a GNOME-style dock. GNOME's own dock, KDE and Wayland weren't tried.
- **Real hardware and GPU.**
- **Ubuntu's AppArmor user-namespace rule:** this container allows user namespaces and doesn't run AppArmor, so neither package was tested under Ubuntu 23.10+'s `apparmor_restrict_unprivileged_userns`.
  - The .deb's `postinst` handles this: it installs `/opt/Halfdesk/resources/apparmor-profile` into `/etc/apparmor.d/halfdesk` when AppArmor is on, and makes `chrome-sandbox` SUID only when user namespaces don't work. That couldn't run here.
  - The AppImage brings no AppArmor profile. Electron AppImages often won't start on stock Ubuntu 24.04 without `--no-sandbox`.
  - This is worth one try on a real Ubuntu 24.04 desktop.
- **Codex and Gemini install:** only Claude Code was installed, as asked.

## Test setup notes (not app problems)

- **The theme test needs a fix in Playwright.** Playwright's `connectOverCDP` makes the page report `prefers-color-scheme: light` unless `page.emulateMedia({ colorScheme: null })` is called. Without that call, Dark looked broken. All theme results above were taken with the call, and checked with X screenshots.
- **Certificates:** HTTPS from the app goes through the container's proxy, so its CA certificates were added to the test user's NSS database, and `NODE_EXTRA_CA_CERTS` was set for the orchestrator.
- **FUSE:** `/dev/fuse` was made usable by non-root users so the AppImage could mount, as on a normal desktop.
- **Leftover Claude Code:** the container already had its own Claude Code on root's PATH. The test user got a plain Ubuntu PATH so that copy wasn't detected as installed.
- **Sign-in check:** no credentials were typed. After the sign-in attempt, Claude Code's credentials file didn't exist (only its existence was checked).
- **Screenshots:** X screenshots of the whole desktop, or Playwright screenshots of the window. Taskbar crops are at 2×.
