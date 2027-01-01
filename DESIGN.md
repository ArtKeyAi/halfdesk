---
name: Halfdesk
description: A calm, near-monochrome control room for AI Suites. Colour appears only when something has a state.
colors:
  bg: "#FFFFFF"
  bg-subtle: "#F7F7F7"
  bg-muted: "#F0F0F0"
  bg-emphasis: "#E8E8E8"
  border: "#E5E5E5"
  border-strong: "#D4D4D4"
  fg: "#171717"
  fg-secondary: "#525252"
  fg-tertiary: "#6B6B6B"
  fg-disabled: "#A3A3A3"
  inverse-bg: "#171717"
  inverse-bg-hover: "#2E2E2E"
  inverse-fg: "#FFFFFF"
  focus: "#525252"
  selection: "#17171729"
  status-running: "#15803D"
  status-waiting: "#B45309"
  status-failed: "#B91C1C"
  status-idle: "#737373"
  status-running-subtle: "#15803D14"
  status-waiting-subtle: "#B4530914"
  status-failed-subtle: "#B91C1C14"
  bg-dark: "#121212"
  bg-subtle-dark: "#0B0B0B"
  bg-muted-dark: "#1C1C1C"
  bg-emphasis-dark: "#262626"
  border-dark: "#232323"
  border-strong-dark: "#333333"
  fg-dark: "#EDEDED"
  fg-secondary-dark: "#A3A3A3"
  fg-tertiary-dark: "#808080"
  fg-disabled-dark: "#525252"
  inverse-bg-dark: "#EDEDED"
  inverse-bg-hover-dark: "#D4D4D4"
  inverse-fg-dark: "#121212"
  focus-dark: "#A3A3A3"
  selection-dark: "#EDEDED33"
  status-running-dark: "#46A758"
  status-waiting-dark: "#D9A23A"
  status-failed-dark: "#E5484D"
  status-idle-dark: "#808080"
  status-running-subtle-dark: "#46A7581F"
  status-waiting-subtle-dark: "#D9A23A1F"
  status-failed-subtle-dark: "#E5484D1F"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Display', 'Segoe UI', system-ui, Ubuntu, Cantarell, 'Noto Sans', sans-serif"
    fontSize: "28px"
    fontWeight: 600
    lineHeight: "34px"
    letterSpacing: "-0.02em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Display', 'Segoe UI', system-ui, Ubuntu, Cantarell, 'Noto Sans', sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "28px"
    letterSpacing: "-0.01em"
  title-sm:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, Ubuntu, Cantarell, 'Noto Sans', sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: "24px"
    letterSpacing: "-0.005em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, Ubuntu, Cantarell, 'Noto Sans', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
    letterSpacing: "0em"
  body-strong:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, Ubuntu, Cantarell, 'Noto Sans', sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: "20px"
    letterSpacing: "0em"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, Ubuntu, Cantarell, 'Noto Sans', sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "18px"
    letterSpacing: "0em"
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, Ubuntu, Cantarell, 'Noto Sans', sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
    letterSpacing: "0.005em"
  mono:
    fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Mono', 'Cascadia Code', Consolas, 'Liberation Mono', monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "20px"
    letterSpacing: "0em"
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  full: "9999px"
spacing:
  "0.5": "2px"
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
  "12": "48px"
  "16": "64px"
components:
  titlebar:
    backgroundColor: "{colors.bg-subtle}"
    height: "44px"
  sidebar:
    backgroundColor: "{colors.bg-subtle}"
    width: "240px"
  sidebar-item:
    textColor: "{colors.fg-secondary}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 8px"
  sidebar-item-active:
    backgroundColor: "{colors.bg-emphasis}"
    textColor: "{colors.fg}"
  sidebar-item-hover:
    backgroundColor: "{colors.bg-muted}"
  button-primary:
    backgroundColor: "{colors.inverse-bg}"
    textColor: "{colors.inverse-fg}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "{colors.inverse-bg-hover}"
  button-secondary:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 12px"
  button-secondary-hover:
    backgroundColor: "{colors.bg-muted}"
  button-ghost:
    textColor: "{colors.fg-secondary}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 8px"
  button-ghost-hover:
    backgroundColor: "{colors.bg-muted}"
    textColor: "{colors.fg}"
  input:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 10px"
  list-row:
    typography: "{typography.body}"
    height: "36px"
    padding: "0 12px"
  panel:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.md}"
    padding: "16px"
  popover:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.md}"
    padding: "4px"
  dialog:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.lg}"
    padding: "24px"
  tooltip:
    backgroundColor: "{colors.inverse-bg}"
    textColor: "{colors.inverse-fg}"
    typography: "{typography.caption}"
    rounded: "{rounded.xs}"
    padding: "4px 8px"
  kbd:
    backgroundColor: "{colors.bg-muted}"
    textColor: "{colors.fg-secondary}"
    typography: "{typography.caption}"
    rounded: "{rounded.xs}"
    padding: "0 4px"
    height: "18px"
  status-dot:
    rounded: "{rounded.full}"
    size: "8px"
---

<!-- Written before the first screen (M1, 2026-11-25) from the pinned direction in AGENTS.md and the user's near-monochrome decision. Tokens are binding. Refresh with `/impeccable document` once the M1 shell is built, so this file describes what shipped. -->

# Design System: Halfdesk

## Overview

**The scene.** Professionals in any field, at a desk in an office or at home, keep Halfdesk open beside their browser and email through the working day. They glance at it to see what ran, what failed and what is waiting for them, then answer and move on. Morning daylight and late evening both happen, so the app follows the operating system's light or dark setting, and both themes are first-class.

**The thesis: a quiet room where only state speaks.** The interface is black, white and greys. Colour appears only when something has a state: running, waiting for you, failed. A screen with nothing to report is entirely grey; a screen with one failure has exactly one red thing on it, and the eye finds it before anything else. This is the signature move, and every screen keeps it.

**Mode: Operate.** People come here to get work done. Navigation, controls and layout are the standard ones for a desktop app: a sidebar, a top bar, lists, buttons, menus. The craft lives in precision: aligned edges, a real type scale, consistent spacing, honest states and fast, interruptible motion. The bar is Linear, Raycast and Stripe's dashboard.

**Density: comfortable.** Body text is 14px and list rows are 36px. Users include people who aren't developers, so nothing is cramped, but every row earns its height.

**The frame.** One window with an integrated top bar. The app's own bar runs to the window edge. Windows and Linux draw their minimise, maximise and close buttons over its right end. macOS keeps its traffic lights at the left, with the sidebar starting below them.

**Motion grammar.** Things move because state changed, never to decorate.
- **Durations:**
  - 120ms for hover and press feedback;
  - 180ms for small layers (tooltips, popovers, menus) and state changes;
  - 240ms for panels and dialogs.
  - Exits run about 25% faster than entries.
- **Curves:**
  - ease-out (`cubic-bezier(0.23, 1, 0.32, 1)`) for anything entering or responding;
  - ease-in-out (`cubic-bezier(0.77, 0, 0.175, 1)`) for something moving from one place on screen to another;
  - springs for drag.
- **Properties:** animate transform and opacity only, so it holds 60 fps.
  - Layers enter from `scale(0.96)` and `opacity: 0`, never from `scale(0)`, with their transform origin at the trigger.
  - Buttons press to `scale(0.97)`.
- **Interruptible:** every animation can be reversed mid-flight. Use CSS transitions or springs, not fixed keyframe timelines, for anything the user can toggle.
- **Keyboard actions don't animate.** An action started from the keyboard appears at once.
- **Reduced motion:** under `prefers-reduced-motion: reduce`, movement becomes a plain opacity fade of 120ms or less, and looping pulses stop.

## Colors

**Strategy: Restrained, near-monochrome.** Neutral greys carry the whole interface. The status hues are the only colour. There is no brand accent: the primary action is shown by inversion (black on light, white on dark), not by a hue.

### Primary
- **Inverse** (`inverse-bg`, `inverse-fg`): the one primary action per screen, tooltips and the active state of a toggle. Near-black in light theme and near-white in dark. It is the strongest contrast on any screen, so it appears at most once per view as a filled button.

### Neutral
- **Surfaces:**
  - `bg` is the main work area.
  - `bg-subtle` is the chrome around it: top bar and sidebar.
  - `bg-muted` is hover.
  - `bg-emphasis` is pressed and selected.
  - In dark theme the chrome sits darker than the work area, so the content reads as raised.
- **Borders:** `border` separates regions and outlines panels. `border-strong` is for input outlines and dividers that must survive a glance.
- **Text:**
  - `fg` is primary text.
  - `fg-secondary` is supporting text and inactive navigation.
  - `fg-tertiary` is metadata, timestamps and placeholders.
  - `fg-disabled` is for disabled controls only, never for readable text.
  - Every text token meets 4.5:1 on `bg` and `bg-subtle` in its theme.

### Status (the only colour)
- **Running** (`status-running`): green. Working, healthy, finished well. A running item pulses; a finished one shows a check. The shape tells them apart, not a second hue.
- **Waiting** (`status-waiting`): amber. Needs the user: an approval, a question, a paused scheduled run.
- **Failed** (`status-failed`): red. Something broke and the user should look.
- **Idle** (`status-idle`): grey. Queued, stopped on purpose, or never started.
- **Subtle variants** (`status-*-subtle`) tint the background of a banner or row that carries that state. The text on them stays `fg`; the status hue goes on the dot or icon.

### Named Rules
**The Only Colour Rule.** If an element has no state, it has no hue. Decoration, emphasis, links, selection and focus are all greyscale.
- **One exception, a suite's icon tile** (the user's decision of 2026-11-30, "Keep the colours"): a suite without its own `icon.png` shows its initial in white on one of eight muted identity colours, the same colour as its desktop and taskbar icon (M6e), so the AI Suites list matches the taskbar. The colour lives on that tile only: never on text, borders, states or anything else. Everywhere else the rule holds.

**The One Red Thing Rule.** Status colour marks the item, never the region. A failed run gets a red dot and a red icon, not a red card, red heading and red button.

**The No Purple Rule.** No purple, violet or indigo anywhere, no blue-to-purple gradients, and no gradients at all as decoration or on text.

## Typography

**The system's own faces.** Segoe UI Variable on Windows, SF Pro on macOS, and the desktop's UI font on Linux. They render crisply at small sizes, match the operating system around the window, and cost nothing to load. Mono is for code, file paths, IDs, commands and log output only.

### Hierarchy
- **Display** (28px, 600): the headline of an empty state or a first-run screen. At most one per screen.
- **Title** (20px, 600): the heading of a page's content, such as a suite's name on its own page. The top bar's title is smaller (body strong), so the chrome stays quiet.
- **Title small** (16px, 600): panel and dialog titles, group headings inside a page.
- **Body** (14px, 400): default UI text. **Body strong** (14px, 500) for buttons, emphasis and active navigation.
- **Label** (13px, 500): form labels, sidebar group labels, column headers.
- **Caption** (12px, 400): metadata, timestamps, keyboard hints, tooltips.
- **Mono** (13px): code, paths and logs.

Numbers that change or line up (counts, durations, costs, PIDs) use tabular figures (`font-variant-numeric: tabular-nums`).

### Named Rules
**The Weight Not Colour Rule.** Hierarchy comes from size and weight steps, never from colour. There are only two weights: 400 and 500 for text, plus 600 for titles.

**The No Kicker Rule.** No small uppercase labels above headings. A heading carries its own weight.

**Sentence case everywhere.** Buttons, titles, menus and labels use sentence case. Buttons name their action ("Add suite", "Restart"), never "OK" or "Submit".

## Layout

- **The shell:**
  - integrated top bar, 44px tall, in `bg-subtle`;
  - sidebar, 240px wide, in `bg-subtle`;
  - the work area in `bg`, separated from the chrome by a 1px `border`.
  - The window's minimum size is 960 × 600.
- **Spacing:** a 4px grid. Related things sit 4–8px apart, groups sit 16–24px apart, and page sections sit 32–48px apart. There is more space above a heading than below it.
- **Work area:**
  - Page padding is 24px at the sides and 20px at the top.
  - Forms and reading text cap at 640px wide.
  - Lists and tables use the full width.
- **Alignment:** every text edge on a screen lines up with something else on it. Icons sit in a 16px box and are vertically centred to the text's line height.
- **Resizing:** the sidebar stays 240px wide down to the 960px minimum. It narrows to its 88px rail while a suite's dashboard is open (Navigation, "The rail"). Nothing jumps when content loads: reserve the space for anything that arrives late.

### Named Rules
**The One Primary Rule.** Each screen has one clear primary action, and only that action uses the inverse button.

**The Useful Empty Rule.** An empty view says what belongs there, why it's empty, and offers the action that fills it, with its keyboard shortcut.

## Elevation & Depth

Depth is mostly flat. Regions are separated by 1px borders and by the step between `bg-subtle` and `bg`, not by shadows.
- **Flat (no shadow):** panels, lists, the sidebar, the top bar and cards. A card is a 1px `border` and `rounded.md`. Cards never nest.
- **Floating layers** (popovers, menus, tooltips, toasts) get a 1px `border` and one soft shadow:
  - light theme: `0 4px 12px rgb(0 0 0 / 0.08), 0 1px 2px rgb(0 0 0 / 0.06)`;
  - dark theme: `0 8px 24px rgb(0 0 0 / 0.5)`.
- **Dialogs** get the same shadow with a larger blur (`0 16px 48px`), over a scrim of `rgb(0 0 0 / 0.4)` in light theme and `rgb(0 0 0 / 0.6)` in dark. Both live in `styles.css` as the `scrim` and `dialog-shadow` tokens (added in M2).

### Named Rules
**The No Glow Rule.** No zero-offset coloured halos, no glowing borders, no neon, no backdrop blur as decoration. A shadow always has a y-offset and a neutral colour.

## Shapes

Small, consistent corners:
- 4px for badges, keyboard hints and tooltips;
- 6px for buttons, inputs and menu items;
- 8px for panels, cards and popovers;
- 10px for dialogs.

Status dots are the only round shapes. Borders are always 1px. Icons come from Lucide, at 16px with a 1.75 stroke (20px in empty states), in the colour of the text beside them.

## Components

### Buttons
- **Kinds:**
  - **Primary:** the inverse fill, once per screen. In a list of rows (such as Agents), only the row the user should act on first gets it; every other row's main action is secondary.
  - **Secondary:** `bg` with a 1px `border-strong` outline, for every other action.
  - **Ghost:** no fill or border, for toolbar and row actions.
  - **Destructive:** a secondary button whose label and icon use `status-failed`, never a red fill.
- **Sizes:** 28px (small, in rows and toolbars), 32px (default) and 40px (large, first-run only).
- **Feedback:**
  - press scales to 0.97 over 120ms;
  - hover changes the fill only;
  - disabled drops to `fg-disabled`, with no hover and no press;
  - loading keeps the width and swaps the label for a 14px spinner. A loading button ignores clicks but isn't marked disabled, so it doesn't turn grey.
- **Shortcuts:** every primary action has one, shown as a `kbd` in its tooltip. Page shortcuts are bare keys (for example R to check again, N to add), because Electron's default menu owns Ctrl+R; Ctrl+1–3 switch pages.

### Navigation
- **Sidebar items:** 32px tall, a 16px icon plus a body-size label in `fg-secondary`.
  - Hover fills with `bg-muted`.
  - The active item fills with `bg-emphasis` and switches to `fg` and body strong. There is no side bar or indicator stripe.
- **Group labels:** label size in `fg-tertiary`.
- **The rail.** While a suite's dashboard is open, the sidebar narrows to an 88px rail, so the dashboard gets the room.
  - **What it holds:**
    - Import an AI Suite on top, as a 36px secondary "+" button. It's the app's primary action, but the dashboard keeps the screen's one inverse button (The One Primary Rule);
    - then each page as its 18px icon over a caption-size label, truncated with an ellipsis, with Settings at the foot;
    - each item has a tooltip on the right with its name and shortcut.
  - **The current page** gets the same `bg-emphasis` fill as in the full list.
  - **Expanding it:** a toggle before the top bar's title (PanelLeftOpen and PanelLeftClose), or Ctrl+B (⌘B), which dashboards pass on too.
  - **What holds:** expanding lasts while you stay on that dashboard. Opening a dashboard again, or another one, starts narrow. Every other page always has the full sidebar.
  - **Motion:**
    - The column's width changes once, so the dashboard's frame is laid out once and never mid-animation.
    - On a click, the top bar and the work area slide from where they were to their new place: `transform` only, 200ms `--ease-out`, carrying on from where they are if clicked again mid-slide. The two sidebar layers cross-fade underneath (opacity, 180ms).
    - Ctrl+B switches at once.
    - Reduced motion keeps only the cross-fade (120ms).
    - Opening a dashboard only cross-fades, because the work area is changing anyway.
- **Top bar:**
  - the current page's title (body strong) and its page-level actions on the left;
  - global status on the right, before the window controls.
  - The whole bar drags the window, except its controls.

### Status indicator (signature)
The way state is shown everywhere: an 8px dot in the status colour, followed by a body or caption label in `fg-secondary` ("Running", "Waiting for you", "Failed", "Stopped").
- **Running:** a soft ring expands from the dot and fades, on a 2s loop. It stops under reduced motion.
- **Changes:** when the state changes, the dot cross-fades its colour over 180ms. The label swaps at once, without moving the layout.
- **In-between states** (starting, stopping) use the idle grey, because amber means the user is needed.
- **Details** (PID, version, uptime, last error) go in a tooltip or popover, never in the row.

### Cards / Containers
Panels are `bg` with a 1px `border` and `rounded.md`, with 16px padding. Use them only to group something the user acts on as a unit. Lists and settings are not cards.
- **Inline panels:** a panel that belongs to one row (such as an agent's test run) opens inline under that row instead of in a dialog or sheet.
- **Permission and question cards** are panels with the waiting status dot, the request, and Deny and Allow (or the answer options) at the bottom right, with Allow as the primary action.

### Inputs / Fields
- **Shape:** 32px tall, `bg` with a 1px `border-strong` outline and `rounded.sm`, body text, placeholder in `fg-tertiary`.
- **Choices:** the selected option in a list or select shows a check at its end, not a radio circle.
- **Focus:** a 2px `focus` outline, offset 2px. The same ring marks keyboard focus on every control (`:focus-visible` only).
- **Errors:** the outline turns `status-failed`, with a caption below that names the problem and how to fix it.

### Empty state
Centred in the work area, at most 400px wide:
- a 20px icon in `fg-tertiary`;
- a title-small heading;
- one line of body text in `fg-secondary` saying what belongs here;
- the action that fills it, with its shortcut.

No illustrations.

### Suite page and chat (added in M3)
- **Layout:**
  - A suite opens as its chat in the middle with a 360px action panel on the right, separated by a 1px `border`.
  - The top bar shows an icon-only back button (Escape), the suite's name and its mode.
- **The action panel** has tabs: Run, History, Settings. While a run waits for the user, the Run tab's label carries the waiting dot.
- **Choices in settings** are full-width option rows with a check at the end (the pattern of the question card), not radio circles.
- **Switch:** a square thumb (only status dots are round), with the inverse fill when on. Used for on/off settings and toggle inputs.
- **Gate cards** follow the permission card: the waiting dot, the label, the declared price (or "No price declared") and the estimate with its basis. Approve is the primary action and Reject sits beside it. Once decided, a gate folds to one line under its step. When the same gate shows in the action panel and the Agents panel, Approve is primary in both.
- **A run's error** is a neutral notice: the run's dot and the step's dot already carry the red (the One Red Thing Rule).
- **Chat composer:**
  - Focus shows as a 1px `focus`-coloured border instead of the 2px ring, because the composer is focused nearly all the time.
  - Send is inverse only while there's text, so on a suite page it can sit beside the panel's Run.
  - It takes focus when the chat is where the user went: the Chat page, a dashboard's Chat panel, New chat. A suite's page opens with focus on the page, so R, S and P work at once; C or a click puts focus in the composer.
- **An empty state's primary button** may show its key inside it (`Kbd variant="inherit"`).
- **Durations** use the compact form from `formatDuration` ("40s", "3m 12s").

### Agents panel and conversations (added after M6e)
- **The top bar's right group:** the orchestrator status shows only when it isn't simply running (starting for over 2.5 s, stopping, stopped or failed, with Restart); then "N waiting"; then the agents button at the end, always there: "N agents working" with the running dot, else a quiet "Agents".
- **The Agents panel** slides in from the right under the top bar (Ctrl+J, the agents button, or the chat's `activity.show`), 400px, in the dashboard side panel's look and motion. It's an `aside`, not a dialog: the page beside it stays usable. X, Ctrl+J and Escape close it.
  - **The list:** "Waiting for you" first (each gate or agent request with its suite and a "Review" or "Answer" word), then "Working" (each agent with its kind, "model on agent" and a ticking duration). Every row opens where it belongs: a run in the panel, a chat in its page.
  - **A run:** its run card first, so gates, permissions and questions are answered there (approval stays the user's click), then a transcript of one agent at a time, with a sticky picker of the orchestrator and each step. A waiting run opens on its cards; a working run follows the stream while the reader stays at the bottom.
  - **"Waiting" is a way in wherever it shows:** a waiting row in the top bar's list opens the panel at that run, and a step's "Waiting for your approval" line brings its card into view.
- **A run the chat started is a compact progress card** (M9, replacing the one quiet line): the status dot, the step it's on, "N of M steps", the elapsed time, Stop and Open (the Agents panel at it). Its gates and requests are still answered in the Agents panel.
- **Conversations:** every chat has a 44px header with the open conversation's title (its first message, or "New chat") as the switcher, and an icon-only New chat (Ctrl+N while in the chat). The switcher lists kept conversations by title, time and message count, with a check on the open one. While the agent replies, switching waits, and the menu says so.

### Import review and setup (added in M4)
- **The review is the safety screen.** A banner at the top lists what needs the reviewer's eye: hooks, local MCP servers, scripts, keys, anything the code found that the import didn't declare, and merge clashes. It uses `status-waiting-subtle` with the waiting dot, because it carries a state. Each risky row below carries the waiting dot too.
- **Commands are shown exactly,** in mono, folded to six lines.
- **The footer** holds the mode chooser (Auto selected for a new import; an update keeps the suite's own), Discard, and the primary Add or Apply (Ctrl+Enter).
- **The mode chooser** (the owner's call, 2026-12-13: one simple choice, Auto by default) is the same in the import review, the chat's folder add card and the header's mode popover (the Marketplace shows none: Install adds in Auto, 2026-12-14): a `Segmented` control, Manual | Accept edits | Auto, with the picked mode's hint under it in caption `fg-tertiary`, one line that keeps its height. No tiles, no colour.
  - When a suite is being added and the app's "How much should it check with you?" is Never, one more quiet caption line says the rule instead of applying it silently: "Risky steps still ask you. You can change this later."
  - **The chat's folder add** is a card: "Waiting for you", "Add <folder> to your AI Suites", where it's copied from, the chooser, then Cancel and Add suite (primary, not red). Answered, it folds to "Added · <folder>, in Auto".
- **Two ways in, two buttons** (the owner's call, 2026-12-22), together in the AI Suites header and in its empty state. The other ways in (the rail's "+", Getting started, the Marketplace) open Import.
  - **Import** (primary, I) adds a suite that's ready, at once and with no agent. **Skill to a suite** (secondary, S) has an agent turn a skill, plugin, project, recipe, workflow or MCP server into one.
  - **Each has its own picker:** a title, one line, an example and a list of only what it takes. Skill to a suite names the agent in its footer and says it takes a few minutes and uses tokens.
  - **The wrong button is never a dead end, and never spends tokens unasked.** Import stops at what it found ("Not a suite yet", the waiting dot) and offers Turn it into a suite, with the agent and the cost beside it. Skill to a suite just imports a ready suite.
- **The import dialog is modal, but closing it doesn't stop the import.** Open imports show above the suite list.
- **The Setup tab** comes before Run while a suite still needs setup. Its form uses the app's own fields, and a key never shows its value.

### Dashboards (added in M5)
A Created suite opens on its dashboard: a sandboxed frame that fills the work area. The host draws only what the frame can't. These are the departures from the rules above.
- **One bar** (after build O's QA, the user's "Yes, do them"): on a Created dashboard, the window's top bar is the dashboard's bar, one 44px bar in `bg-subtle` that drags the window.
  - **Left:** the rail toggle and Full window (in a suite's own window, Open Halfdesk as a 28px ghost icon), the way back, the name (body strong, truncates last: Continue setup turns icon-only first, up to 1152px) and the mode button (a quiet 24px button with a chevron that opens the mode chooser in a popover and saves at once). During a rebuild, a spinner and "Rebuilding" follow the badge; the name's tooltip says when the dashboard was built. There's no "Dashboard" label.
  - **Middle:** the request box, centred on the bar's content (the window controls excluded) while it can, up to 560px. It keeps 240px off-centre, then gives way. Its done, stopped and failed notes and its progress sit on `bg`.
  - **Right:** Approvals, History, Chat and More (Edit suite and Context are in More), then 16px, then the orchestrator status, the waiting list and Agents.
  - **Giving way:** the labels become icons (names in tooltips) when they'd leave the box under 260px; a long name keeps at most 120px, and 64px once the box would be under 160px. Nothing spills over the title or the buttons.
  - **Motion:** the bar is set from the suite's first frame, so the name never moves when the dashboard arrives; its parts fade in with the page (opacity, 180ms; none from the keyboard).
- **The frame never resizes for host UI.** Anything the host adds over a dashboard floats instead of pushing it:
  - **The side panel** (Chat, History or Settings: one panel, three views) is 400px wide, at most the width less 96px. It sits under the top bar and slides in from the right over the frame: transform, 240ms in, 180ms out.
    - It's a floating layer, so it gets the layer shadow and a 1px left `border`.
    - It isn't modal: the dashboard stays usable beside it.
    - It closes with its X, its toggle, or Escape. With no panel open, Escape does nothing there: Escape never leaves a dashboard (a field still blurs first).
  - **Notices** stack at the bottom left, at most 440px wide, as floating cards (layer shadow). From 1100px of room they start right of the kit's 184px sidebar nav, so they never cover its items (QA fix, 2026-12-02). They cover a failed build, a Create that fell back to the template, the frame's own errors, and the desktop-shortcut and "Exported" notices from More. Each can be dismissed. A failed build comes back when the problems change. A run you declined at a gate never gets the failed notice: it reads "Declined" (idle grey) in History.
  - **Connect** (Plug) is in More for a suite that declares keys, MCP servers, tools or files: it opens the Settings panel, whose first section is Connect. It's the one name for keys and credentials: a failed run that misses one says "Open Connect" (Environment only for a suite that declares nothing to connect).
  - **One drawer on the right:** opening Agents closes the side panel, and opening a side panel closes Agents, so closing one never uncovers the other.
  - **A panel or a suite window that crashes** shows a calm error state with Try again, never a blank window.
  - **A rebuild** shows as a 2px indeterminate line along the frame's top edge, in `fg-tertiary`, plus "Rebuilding" after the mode badge in the top bar. It has no hue.
- **The request box** is an input with a pencil icon and the `E` hint ("Describe a change…"). Enter sends it.
  - While any edit job works, the box becomes the job in place: the running dot, what it's doing, the latest progress line, the elapsed time and Stop. The whole log opens in a popover.
  - When a job ends, a one-line note takes the box's place: done with a check, stopped in grey, failed with the red dot. The done and stopped notes fade back to the box after 5s.
- **Toggle buttons** (History, Chat, and More while Settings is open) show they're on with the selected fill, `bg-emphasis` and `fg`, like the active sidebar item.
- **The dashboard owns the primary action** while it shows (its own Run). Host actions over it are secondary, for example "Ask the agent to fix it" on a failed build's notice.
  - When there's no build to show, the host's empty state takes the primary: "Ask the agent to fix it" under a first build that failed.
- **Create dashboard** sits in a footer at the bottom of the action panel, under every tab. It's a secondary button, so Run stays the panel's primary.
  - The agent and tier are a ghost button beside it ("Claude Code ⌄"), which opens a popover.
  - While the agent works, the footer shows the last four progress lines at a fixed height, so the panel doesn't jump, with Stop.
- **Motion:**
  - the page switch after Create, and back after an undo: the new page settles in from 4px below and opacity 0, 240ms;
  - a new build swaps by cross-fading the new frame over the old one, 180ms, once the new frame says it has rendered. The old frame goes after that.
- **Shortcuts on a dashboard page:**
  - E focuses the request box, H toggles History and C toggles Chat.
  - They work from inside the frame too, because the runtime passes them on (M6b, below).
- **The import review** lists a source's own dashboard as a risky row, with the waiting dot, stating its full powers. It leads the banner's list.

### Suite dashboards are SaaS apps (M6b)
The rule for everything inside a dashboard frame: **real SaaS, invisible agents** (`docs/product.md` 6.5, as decided in M6b). A dashboard reads as a product for its field, not as an agent workflow runner.
- **The top bar is the only fixed chrome** (the user's M6b decision, merged into one bar after build O): the way back and the name, the "Describe a change…" box, Approvals, History, Chat and More, exactly as above.
- **Shortcuts on a dashboard page:** Escape, E, F, A, H, C, P, `?`, Ctrl+1–6, Ctrl+comma, Ctrl+B, Ctrl+J, Ctrl+/ and Ctrl+Enter work everywhere: the frame passes them on when nothing in it uses them. Escape, `?` and the letters also need no field focused, no layer open, no modifier, and (for `?` and the letters) not a select.
- **The kit's layout** (Pages, `layout="sidebar"`): in a frame under 1100px the sidebar folds to a 48px rail of 32px icon squares, the current one in `bg-emphasis`, each name in a tooltip on the right and the badge on the icon's corner. The product header shows from 1100px. A page without an icon gets the tab row with More instead.
  - There's no host Activity drawer and no "Under the hood" view.
  - Everything inside the frame is the dashboard's own and fully customisable, to full SaaS grade.
  - Subagents, scripts and raw files stay one click away through More → Edit suite, and runs through the Agents panel and History (M6d: a dashboard's History lists its Changes first, then its last ten runs, with Undo on the latest).
- **Domain first** (advice to the dashboard's builder in `AUTHORING.md`, not a rule the app enforces):
  - the primary navigation is the field's own pages (Backlinks, Keywords, Content, Rankings; Contracts, Playbook, Redlines), not generic workflow tabs;
  - actions use the field's verbs ("Find prospects", "Send pitch", "Review contract");
  - tables, charts, documents and previews carry the page;
  - agent plumbing (runs, subagents, message threads, scripts), if a dashboard shows it at all, goes in a secondary place: a quiet group at the foot of the sidebar, a row's status, or a details sheet.
- **Approvals read as domain decisions,** with their cost: "Send 3 pitches · $0.00", not a tool or a step id. Status still uses only the status colours.
- **Suggested updates show on the dashboard itself** (M6b):
  - while a suggestion waits, the frame runs its draft, and the new or changed parts carry the `Suggested` mark;
  - a floating bar at the bottom of the frame says what and why, with Discard, Adjust in chat and Accept;
  - the user keeps working normally; the bar never blocks the page, and several suggestions step through it ("1 of 3");
  - the chat keeps a record card for each.
  - Details are under "Suggested updates and model names (added in M6b)".
- **The same system everywhere:** the dashboards use the same tokens, type scale and calm. There's no field-specific colour, and no AI look.

### Workflows, tasks, data and approvals (added in M5b)
A suite is now a library with saved workflows, ad-hoc tasks and record collections. These are the additions and the departures from the rules above.
- **The action panel's tabs:** Run, Task, Data (only when the suite declares collections), History, Setup (when it has any), Settings.
  - With five tabs or more they tighten to 8px padding, and Settings becomes its icon, with a tooltip. The tooltip wraps the icon, not the tab, so the tab keeps its own state.
  - Task stays mounted, so a half-written instruction survives a look at another tab. Data mounts on first open and then stays.
- **Run:**
  - **The workflow picker** is a select above the inputs, shown when there's more than one workflow. Each option's caption gives its shape ("3 steps", "1 step, a script", "Free, 5 subagents"). Under the select are the workflow's description and, for a free workflow, its subagents as chips.
  - Inputs belong to the chosen workflow, and each workflow keeps its own values.
  - **Runs may overlap.** While another run is going, Run stays available but turns secondary, so a waiting gate's Approve is the one primary. Its tooltip says overlapping runs can't be undone. R only starts a run when none is going.
  - When another run than the one shown waits for the user, a line with the waiting dot says so and offers "Show run N".
- **Task:**
  - one instruction box, whose first line becomes the task's title;
  - the subagents as a bordered list of option rows, with the check at the end. All are ticked by default, with "All" and "None". None ticked means the orchestrator works alone, and the caption says so;
  - optional name and value inputs;
  - a turn limit (20 by default, at most 100);
  - **Start task** as the tab's primary, with Ctrl+Enter.
  - A gated subagent's row says "Asks you first: publishes", without colour, because nothing is waiting yet.
  - With no agent files, the list's place holds an empty state with Open folder; the task can still start, and the orchestrator works alone.
- **Data:**
  - one collection at a time (a select);
  - a table with the row's name and at most two short columns (a choice, a number or a toggle), newest change first, 50 rows a page with "Show 50 more";
  - URLs drop their scheme in the table only. An unset value is an en dash in `fg-tertiary`.
  - **A row opens in place of the table.** Its fields come first, then the runs started from it, then its history, newest first. Each change is a field grid: field, then the old value, an arrow and the new value, as running text.
  - Motion: forward settles in from 8px right, back from 8px left, at 180ms, with opacity. From the keyboard it's instant; under reduced motion it's opacity only. Back restores the table's scroll position.
- **Run card:**
  - a line under the status with the kind and title ("Task · …", "Workflow · …", and "Script · …" with the command in mono);
  - who started it, at the end of the meta line ("from the dashboard");
  - the data row it came from;
  - **overlap is a neutral notice** with the layers icon, because nothing broke;
  - tasks and free workflows add a small grid with the instruction (folded to three lines), the subagents used as chips (folded after eight) and the turns against the limit. The turns' 4px meter is grey, and red only when the limit ended a failed run;
  - "Gated actions that ran", one line each with a check, says who approved each;
  - **the message thread** comes last: "from → to · when", then the text.
    - It's folded to the latest 6 (3 in the chat), with "Show all N".
    - When the run kept only its latest 200, it says "Show the latest 200", and once open it says where the rest are.
    - Messages that arrive while it's open fade in; the ones already there don't.
    - Each name caps at 38% of the line, so a short name is never squeezed by a long one.
- **History** gets a small segmented filter (All, Workflows, Tasks, Scripts) once runs of more than one kind exist. Rows name the workflow, task or script, and who started the run.
- **Approvals on a Created suite:**
  - **The host bar** gets Approvals (A) before History. Its count, with the waiting dot, shows only when something waits: every pending gate across the runs, plus one for a safety change.
  - **The approval sheet** is a fourth view of the 400px side panel.
    - It holds the "Safety settings changed" card, then each pending gate under a one-line run header, as the run card's own gate card.
    - **Departure:** several gate cards each carry a primary Approve. Each card is its own decision, like rows in a list, and only one is ever read at a time.
  - **When the dashboard asks** (`approvals.show`, such as its run panel's Review):
    - the sheet opens with that gate first, above the safety card;
    - the gate is marked with the 2px focus ring, and its group (never its Approve) takes focus, so a key meant for the dashboard can't approve anything.
  - **A dashboard's own Approve** decides any of its gates in the frame (the user's decision of 2026-11-30); the run records it as decided from the dashboard.
  - **A run that approves without asking** carries a badge on its run card: "Approves everything", "Approvals skipped" or "Approves all gates".
  - A gate decided in the sheet folds to its one-line decided form in place, so nothing moves under the pointer.
- **"Safety settings changed":**
  - a card with the waiting dot, the line "Gated steps and new key domains wait until you confirm.", and each change as its name over a Before and After grid, folded after four;
  - **Departure:** "Keep these changes" is a secondary button even though the card waits for the user. Accepting a change the user didn't make is the risky choice, and leaving it unconfirmed is safe. Open folder sits beside it as a ghost.
  - It sits at the top of an Imported suite's Run tab, whose label then carries the waiting dot, and in a Created suite's approval sheet.

### Schedules, learning and the editor (added in M6)
Suites now run on a timetable, learn from the user's words and can be edited without the chat. These are the additions and the departures from the rules above (details in `docs/milestones/m6/ui-a.md` and `ui-b.md`).
- **Pages and shortcuts:** the sidebar gains Schedules (second), so Ctrl+1–5 switch pages, and Settings sits at the sidebar's foot with Ctrl+,. Dashboards pass all six on.
- **Schedules:**
  - "Schedule…" (S) sits beside Run as a secondary.
  - **Departure:** the schedule form is a modal: several fields and one save, and nothing else should change under it.
  - A row shows the repeat in words ("Every weekday at 09:00"), the next fire, the last event and a switch. A custom cron is mono.
  - A paused pre-approval is a neutral line with "Skip approval again", not a colour: nothing is broken.
  - **Runs** picks a workflow or an action, in two groups with caption labels, with the picked one's inputs.
  - **Run now** (after build O): a 28px ghost before a row's switch, not on proposals, with no confirm; its spinner keeps its width. Its tooltip says it runs once as the next fire would and the timetable stays. What it started ("Started run 4.") takes the row's last line; why it didn't ("Not started: Run 3 is still going.") is a neutral line under the row until the next click. Red only for a quick action that ran and failed. In history it reads "Run 4 started by you".
  - **With no suite that can run,** the page has no New schedule; its empty state points to AI Suites with its shortcut.
  - **Skip approval** reads "Gates go ahead without asking you, paying, publishing, sending and deleting included." Approve everything adds the agents' permission and script prompts. The same words on the Run form, the Task tab and the schedule form.
- **The proposal popup:**
  - a floating card, oldest first, with Turn on (primary), Decline and Later.
  - **Departure:** while it shows, there are two primaries on screen: its own and the page's. It's a separate layer and its own decision, like the approval sheet's cards.
- **Held runs** use the idle grey ("Held until 14:05: …"), because nothing waits for the user.
- **What waits for you:** "N waiting" with the waiting dot in the top bar, opening a list.
- **Learning:**
  - the "New rule: … · Undo" notice fades after 12 s, never while hovered;
  - a learning job in progress is a quiet line under Feedback, not a floating card;
  - **departure:** notices also float inside the action panel (M5 had them only over a dashboard).
- **Review cards** (a chat edit waiting for Keep or Discard): the state and time on one line, then the summary, the files and a diff folded at 80 rows.
  - A change to the dashboard has **Preview** (ghost, Eye icon) at the start of its buttons, before Discard and Keep.
  - **The preview bar** (QA fix, 2026-12-02): Preview runs the proposed version in the frame, and the suggestion bar's
    floating layer takes its place: the waiting dot, "Previewing a change: *summary*", "This is the proposed version.
    Nothing is kept until you click Keep.", then Back to current (ghost), Discard (secondary) and Keep (primary). It
    moves like the suggestion bar; the frame cross-fades into the preview and back (180ms). Keep holds the preview on
    screen until the new build arrives. A preview that doesn't build says "Couldn't preview" with the failed dot.
  - **In the waiting list and Approvals** a chat change is decided in place: its summary, "Dashboard change · *suite*",
    then Preview (ghost) on the left and Discard (ghost) and Keep (secondary, 28px) on the right. The row itself opens
    the change's card in the suite's chat (History when the chat doesn't hold it), scrolled to and marked with the
    focus outline until the next click, like a gate the Approvals sheet opens on.
  - **A reload keeps the user's place:** a frame that reloads (a new build, Keep, a preview, Back) opens on the same
    page, tab and sheet, never on the dashboard's first page.
  - **Departure:** a diff's added and removed lines are grey tints, not hues: they aren't states.
- **The editor page** (P, or "Edit suite"):
  - **departure:** its own 44px section bar, the dashboard host bar's shape without the request box, with sections on 1–6;
  - **departure:** two-pane sections, a 240px list (260px for files) plus the detail, with forms capped at 720px;
  - **departure:** a floating save bar at the bottom of a pane: a layer, so it gets a border and the layer shadow. Ctrl+S saves the whole draft as one change;
  - **departure:** Markdown fields (instructions, `AGENTS.md`, preferences) are code editors in mono, so instructions read as the file they are;
  - **departure:** syntax highlighting is greys only. The one hue is a refused save's problem, underlined at its line;
  - Delete is a neutral ghost button; red appears only on its confirm.
  - **Motion:** drag to reorder follows a spring (about 300 ms to settle) and stays interruptible; Alt+↑/↓ moves instantly; under reduced motion, rows swap without movement.
- **The save confirm** for a safety change lists each change as before and after, and the pre-approved schedules whose Skip approval will pause. "Save and confirm" is the primary here, unlike "Keep these changes" (M5b): the user made this change themselves, in the editor.

### Suggested updates and model names (added in M6b)
Dashboards improve themselves, and every piece of work shows the model that ran it. These are the additions and the departures from the rules above (details land with tasks 7a and 7b in `docs/milestones/m6b/`).
- **The suggestion bar:**
  - **What it holds:** a floating layer at the bottom of the frame, centred, at most 640px wide, with the layer shadow and a 1px border. It holds the waiting dot (a suggestion waits for the user), "Suggested: *title*", the why on one line (folded, with the rest on hover or focus), "1 of N" with previous and next when several wait, and Discard (ghost), Adjust in chat (secondary) and Accept (primary).
  - **Departure:** while it shows, there are two primaries on screen, its own and the dashboard's. It's a separate layer and its own decision, like the proposal popup.
  - **It never covers a notice:** notices stack above it on the left.
  - **Motion:** it rises 8px with opacity in 200ms ease-out, and steps between suggestions with a 150ms cross-fade of its text, never a slide of the whole bar. Accept and Discard cross-fade the frame (180ms) as a new build does. Reduced motion: opacity only.
- **The `Suggested` mark** (inside the frame, from the kit): a 1px dashed `border-strong` outline just outside the part, with a small "Suggested" label in `text-caption` on its top edge. It's greys only, with no dot: the bar already carries the waiting state.
- **The chat's suggestion card:** one compact card per suggestion, with the state and time, the title, the why, the files, and the same three buttons while it waits. Once decided, it folds to one line ("Accepted · Undo in History").
- **Model names, never tier words:**
  - Wherever a model shows or is picked (run details, jobs, the Create chooser, the editor, Settings → Models), it's the model's name ("Sonnet", "GPT-6 Sol"), never strong, standard or fast.
  - A run step's line is "*Model* on *Agent* · *the kind of work* · *why*", in `text-caption`, and the why is plain words ("your default agent", "moved from Claude Code, weekly 96%").
  - Pickers say "Automatic (*model*)" for the routed choice, then each agent's models.
- **The 80% nudge** sits in the top bar's "N waiting" list with the waiting dot ("Claude Code is at 82% of its weekly window"), with Move and Not now. It never notifies the OS: nothing breaks if it waits.

### Connect and the import review's new sections (added in import gaps)
- **Connect is one checklist** of what a run needs, in three sections: Needed to run (required and missing, with "N left"), Optional, then Done (met and skipped). Within each, MCP servers, keys, setup, tools, then files. Each row's state line starts with its kind ("Key · Not in your keychain yet").
  - The order is set when a row is first seen: a row met while the screen is open shows its check in place and moves to Done on the next visit. The one move is up: a row that starts blocking a run joins Needed to run.
  - The top line and the Connect screen's footer say what's left ("2 left before it can run").
- **Scripts without an action** in the import review (Scripts and hooks) carry a "No action" badge and a "Make an action" switch, like the review's other switches. On, the row says which action it becomes and whether it waits for approval; accept adds it. A script an action runs says so ("Runs as the `fetch` action").
  - Its home is the Setup tab (and the dashboard's setup column and settings sheet). After an accept with anything missing, the review page becomes the full-width Connect screen.
  - **A refused run** (`requirements_missing`) switches to the Setup tab, focuses the first missing row and says nothing was spent.
- **The import banner** at the top is neutral (`bg-subtle`), not a state: "Import MCP sessions and API keys from Halfdesk", then "Import from <project>". The second opens a confirm that lists names only, never values.
- **One primary at a time:** the Halfdesk import, then the project import, then the first missing required row, then Run.
- **Rows:**
  - each row has one state, one action, and a quiet "Run without it" as an underlined caption link, never a button;
  - a row changes only from the server's answer;
  - its mark (the waiting dot for required and missing, a grey dot for optional or skipped, a check for met, a spinner while signing in) cross-fades in 180 ms;
  - the state line is one line, and the action column keeps a 13rem minimum, so a row never reflows when its action changes;
  - below 520px of container width, the action goes under the text.
- **Keyboard:** each row is one roving tab stop. ↑/↓ move between rows, Enter runs the focused row's action, and Ctrl+Enter runs the suite once nothing required is missing.
- **Motion:**
  - first show staggers rows 30 ms apart (capped at the eighth), 240 ms, opacity plus 4px;
  - an editor opened by pointer uses `.appear`; one opened from the keyboard appears at once;
  - the post-accept screen settles 4px in 240 ms;
  - reduced motion turns all of it into opacity only.
- **The review:**
  - "From outside the folder": each file shows `from` → `to`, its size and where it's used, with a switch. A script that builds paths from its own location carries the waiting dot.
  - "MCP servers it uses": each need, and how it's met (the suite's own, in Halfdesk, in the source project, add by hand, or connect later).
  - "Left out" is grouped by reason.
  - **Switches carry their state in words beside them** ("Included" / "Left out").
- **The Environment page:** an OAuth server shows Signed in / Not signed in with Sign in or Sign out, and "Used by" names the suites. Remove names them before it asks.
- **Keys with no keychain** (Linux with no keyring, or a locked one): wherever a key is typed, one failed notice says in one sentence that no password store is running (or that it's locked) and what to do, with Try again, which needs no restart. It takes the place of the form's own error, never beside it. On the Keys page it sits above the list (a form there adds only errors that aren't about the keyring), with the system's own reason in mono, and the rows still show, since their names live in the settings file. A linked key's "Uses … from your keychain" gives way to it until the key can be read again. Everything that needs no key works, and a service reads as not connected.
- **A dashboard that waits for the keyring** (its unlock prompt is open, and a stored key hasn't been read since Halfdesk started) says so in one line with Try again, over its placeholders, or as a strip along the top when it already shows something.
- **Connect, round 2:**
  - **Connect everything** is the primary at the top when two or more rows can act. One confirm lists every step by name (links, values, servers from your agents' config with their file, searches, installs, sign-ins). Then each row shows its progress in place, and a summary line ends it ("N connected, M need you").
  - **Find it for me:**
    - a row searching shows the model's name;
    - **the proposal card** reads: title, why, source (registry name or page), the URL or the command it runs (a waiting dot when it runs on this computer), Official or Not official, and the keys with "Get a key" links;
    - its actions are **Add** (the primary) and **Not this one**;
    - a search that finds nothing says so plainly, with Search again.
  - **Look in your agents:** a names-only list (server, file, need, target, key names) before anything is imported. The copy says it reads the agents' MCP config, never their sign-in files.
  - **Sign in first:** when a remote server offers sign-in, Sign in is the primary and opens the page at once. "Use an API key instead" is a quiet secondary. The Registry dialog does the same.
  - **Other ways** to meet a need sit in one quiet menu on the row, never as a row of buttons.
- **Approve everything** sits under "Skip approvals for this run" on the Run form, the Task tab and the schedule form. Turning it on turns skip on, and History reads "Approved everything, by you".

### Context and the field home (added in M6c)
What the user tells the agents about their work, and the advised first page of a dashboard.
- **Pages and shortcuts:** the sidebar gains Context (sixth, Ctrl+6), for the app-wide context. Dashboards pass Ctrl+1–6 on.
- **Where context is edited:**
  - **a Created suite:** More → Context opens a sixth view of the side panel, with tabs for Whole suite and Steps. A step opens in place of the list and moves like a Data row.
  - **an Imported suite:** a Context button beside Edit suite opens the same panel in a dialog.
    - **Departure:** a dialog here, because the Imported page has no side panel.
- **The editor for one scope:**
  - notes, saved on blur and with Ctrl+S, with a quiet "Saved" that fades;
  - files and pages, as rows with an icon, a size and the source. A row says "Read by path" or "Not sent" when that applies.
  - a grey meter for what each step gets against its budget. A calm notice names what's over.
- **Long file names give way in the middle** (`…rectors.md`), so the extension stays. Right-to-left names truncate at the end.
- **The field home** (advice to the builder, not a rule):
  - 3 to 5 KPIs in the kit's `Metrics` panel, with up to five on a wide row; a row that isn't full ends in plain background;
  - then the field's main workflows as quick actions, with at most one primary.

### AI Suites: files, actions, the run panel and capabilities (added in M6d)
A suite is now an SOP that an orchestrator agent runs, with typed actions, folder bundles and gated MCP tools. These are the additions and the departures from the rules above (the plan is `docs/milestones/M6d.md`).
- **Words:** "AI Suite" in the sidebar, page titles, headings and first mentions ("Import an AI Suite"), and "suite" in running text and on buttons ("Add suite", "Edit suite", "Export suite"). "Create pipeline" is now "Create dashboard".
- **The run panel** (the kit's `RunPanel`, inside the frame):
  - **Where:** a floating layer at the bottom right of the dashboard frame, 24px in from its edges, 360px wide (at most the frame's width less 48px), with the layer shadow and a 1px `border`.
  - **Idle, it isn't there:** it shows only while runs go and for the minute after they end, so it never covers a page that has nothing running.
  - **Folded by default** (QA fix, 2026-12-02: the open panel covered footers and primary buttons): while runs go, one line reads "2 running" with the running dot, or "1 waiting for you" with the waiting dot when a run needs the user. A click opens it: a 40px header ("Runs", the count, and a fold button), then one row per run. The open panel is at most half the frame's height and scrolls inside.
  - **Each run is a row,** with a 1px `border` between rows:
    - the title on one line in body strong, the workflow or action and then the row it came from ("Write post · Best running shoes"), truncated at the end with the full text on hover, and the elapsed time at the end in caption, with tabular figures;
    - its stages under the title, in caption: each finished stage with a check in `fg-tertiary`, folded to "3 done" after three, and the current stage marked by the status indicator. Stages are the subagents' turns, named from their descriptions or the builder's labels;
    - a waiting approval: the waiting dot, the gate's label in the field's words, and **Review**, a 28px secondary button that opens the host's approval sheet. The frame never approves (M5b);
    - at the end, an "Open *output*" link ("Open post", or "Open files" when there's no bundle item), `fg` and underlined like every link;
    - a failed run: the failed dot on the stage that stopped it, and the error's first line in `fg-secondary`. That's its one red thing.
  - **Finished runs** stay for one minute, then leave.
  - **No primary:** nothing in the panel uses the inverse fill. The dashboard keeps the screen's one primary, and Approve lives in the approval sheet.
  - **It never covers the last table row.** While it shows, the page area of `<Pages>` keeps bottom padding of the panel's height plus 24px (`--run-panel-space`); idle, none. The padding changes at once, never animated.
  - **Host layers** (notices at the bottom left, the suggestion bar in the centre, the side panel from the right) float above the frame, so they sit over the panel while they show.
  - **Runs survive page switches and reloads** (`useActiveRuns`), so the panel never empties and refills while the user moves between pages.
  - **Motion:**
    - it enters by rising 8px with opacity, 200ms ease-out, and leaves in 150ms;
    - opening and folding never animate height: the body rises 8px with opacity in 200ms, and folds away in 150ms;
    - a new row fades in over 180ms; a row that leaves fades out, and the rows below move up with a transform, 200ms ease-out;
    - a stage change cross-fades the dot over 180ms and swaps the label at once, as the status indicator does;
    - all of it reverses mid-flight. Reduced motion: opacity only, 120ms, and the running ring stops.
- **Bundles and documents** (the kit's `BundleView` and `DocumentView`):
  - **BundleView** shows one item as a page: its title at title size, and "5 of 7 parts" in caption.
    - **Two columns** in a frame 1100px or wider: the primary document at reading width (640px at most), and a 280px column on its right with the fields, then the parts. Narrower, the fields and parts come first, above the document.
    - **The fields** are a quiet key-value list: the key in label size and `fg-tertiary`, the value in body and `fg`, one pair per row. An unset value is an en dash in `fg-tertiary`, URLs drop their scheme, and numbers use tabular figures. A long value wraps at word boundaries and clamps to three lines, with the full text on hover.
    - **The media strip:** the bundle's images and videos as 96px-tall thumbnails in one row, `rounded.sm` with a 1px `border`, scrolling sideways inside the strip. A video shows its first frame and its length. A click opens the file at full size in a dialog that Escape closes.
    - **The parts checklist,** in the manifest's order. A part that's there has a check in `fg-secondary`. A missing required part has the idle dot and "Missing", and the first one says "Next", because a resume starts there. A missing optional part says "Optional" in `fg-tertiary`. A glob part shows its count ("Images · 4 files"). While a run writes the item, the part it's on carries the running dot.
    - **Parts carry no hue** unless a run is writing them: a file being there is a fact, not a state.
    - **Other files** fold under "Other files (N)", closed by default. Each is a row with its icon, its name (long names give way in the middle, as in Context) and its size in caption. A text file opens in DocumentView in place.
  - **A list of items** is a kit table with the title, a few fields and the parts count. A row opens its BundleView in place of the table, moving like a Data row (8px, 180ms).
  - **DocumentView:**
    - the fields first, as the same key-value list;
    - then the body as reading text, at most 640px wide. Markdown headings map onto the type scale (title, title small, body strong), code and paths are mono on `bg-subtle` with `rounded.xs`, and links follow the link rule;
    - a JSON file shows formatted, in mono, folded after 40 lines with "Show all";
    - a file it can't show says so in one line, with Open folder.
  - **Live and steady:** while a file loads, its space is held with `bg-muted` lines at the size of what's coming. When a run writes the item, the fields and parts update in place, and a part that turns done cross-fades its mark over 180ms.
- **Actions** (the kit's `ActionButton` and `ActionForm`):
  - **An ActionButton** is an ordinary button in the field's words ("Check post"), following the button kinds above: a 28px ghost in a row, and secondary on a page unless it's the page's one primary.
  - **Inputs:** an action whose inputs the row doesn't fill opens its `ActionForm` in a popover from the button, with the app's own fields and the action's title as the submit button (Enter). With nothing to fill, a click runs it.
  - **No confirmation for the user's own clicks.** An ungated action runs at once, in any mode. A gated one runs into its gate, which asks in the host's approval sheet. The kit never adds "Are you sure?".
  - **Quick results show inline.** The button shows its spinner and keeps its width. Then the result appears under the button, or under the row: the `RESULT:` line in body, the human summary. The output's fields (meant for agents and scripts) stay behind a ghost **Details**, never as raw JSON in the result.
    - Details shows them as the quiet key-value list; over six lines it opens a small sheet inside the frame instead: 400px wide from the right, transform 240ms in and 180ms out, closed by its X or Escape.
    - The result stays until the user dismisses it or runs the action again. It never offers Undo, because a quick action leaves no trace.
    - A quick action that fails shows the failed dot and the error's first line in the same place, with the rest in a popover.
  - **A tracked action turns its button into the run,** in place: the running dot and "Running *its title*…" ("Running Find keywords…"), with the current stage on hover. Waiting at a gate, it reads "Waiting for you" with the waiting dot, and a click opens the approval sheet. The label keeps holding the button's width, so nothing beside it moves. The status never shows part of a word: without room for all of it, it reads "Running" or "Waiting", and a button that can turn into a run is never narrower than that. When the run ends, the label comes back, and the run panel's row carries the output link.
  - **Motion:** an inline result rises 4px with opacity in 180ms and leaves in 140ms. Reduced motion: opacity only.
- **Capabilities** (a section of the editor):
  - **What it lists:** everything in the suite that can act, in three groups: Subagents, Actions, and MCP tools grouped by server. Each row has the name, one line of what it does in caption, and its gate in words: "Never asks", "Asks once per run", "Asks every time: sends". There's no colour, because nothing waits yet.
  - **When each gate asks** shows in caption under it: "Before its first turn in each run" (a subagent), "Before each call" (an action, or a tool that asks every call) or "At its first call in each run". Reserved keys sit on their own wrapping line, in full.
  - **Where a tool's class comes from** shows in caption under its gate: "From the server's hints", "No hints from the server" or "Your override".
  - **An override** is a select at the row's end, with option rows and the check at the end: Only reads, Needs your approval, Spends money, Publishes, Sends a message, Deletes. Saving one is a safety change, so it ends in the editor's save confirm ("Save and confirm").
  - **A reserved server or tool** says "Only *owner*" in caption.
  - **In Manual,** one neutral line at the top says every tool that only reads runs freely, and every other tool asks on every call.
  - Over 20 rows, a filter input sits above the groups.
- **The per-tool approval card** follows the gate card (M3):
  - the waiting dot, then what the tool will do: the manifest's label in the field's words, or else the tool and its server in mono ("send_email · crm");
  - its arguments as the quiet key-value list, folded after six rows;
  - how often it asks, in caption: "Asks every time it sends", or "Approving covers this tool for the rest of the run".
  - **Buttons:** Reject (secondary) and Approve (primary) at the bottom right, as on every gate card. **Approve all future runs** is a secondary at the start of the same row, never the primary, with one line under the row in caption and `fg-tertiary` that states the consequence: "Every gate of *suite* approves itself from now on, paying included, and scripts or tools changed since you reviewed them run too." It approves this call too.
  - **A call the agent repeats** while it waits attaches to the same card. The card never duplicates, and its time doesn't restart.
  - **Decided,** it folds to its one line: "Approved by you", or in later runs "Approved automatically (your setting)", in `fg-secondary` with no hue.
- **"Approve all future runs" in the suite's settings** is a switch that replaces "Always ask", with its state in words beside it and the same one-line consequence under it. While it's on, Capabilities and the approval sheet each carry one neutral line that says so.
- **Export suite** (More → Export suite):
  - **Departure:** a dialog, because it's one choice and a file save, and nothing should change under it while the file is written.
  - **What it holds:** "Export *suite*" as the title, then one switch, "Include my data", off by default, with its state in words ("Left out" or "Included") and a caption naming what that covers ("Collections, bundle folders and outputs: 214 files").
  - **The file's size** shows in caption, with tabular figures, and updates when the switch changes ("About 2.4 MB"). While it's counted, its space is held, so nothing moves.
  - **One neutral line** says what never travels: "Keys, sign-ins and run history never go in."
  - **Export** is the primary (Ctrl+Enter). It opens the system's save dialog with `<name>.dsuite` filled in. Once the file is written, the dialog closes and a notice says "Exported *name*.dsuite", with Show in folder.
- **Importing a `.dsuite`** (the Import page):
  - **No agent works,** so there's no progress log. The review opens as soon as the hashes are checked.
  - **The hash check result line** sits at the top of the review, above the banner: a check in `fg-secondary` and "All 86 files match their hashes", then in caption where it came from ("Exported from Halfdesk 0.9, with data").
  - **A file that fails is refused before any review:** the failed dot and one line naming the first file that differs, is extra or is missing, with the rest in a popover, and Choose another file. Nothing is imported.
  - **The context that comes back** (`.halfdesk/context`) has a row of its own in the review, with its count.
- **The kit's layout** (inside the frame):
  - **The sidebar nav** is 184px wide, in `bg-subtle` with a 1px right `border`, with items like the app's sidebar items (32px, a 16px icon and a body label).
    - **Departure:** narrower than the app's 240px sidebar, because it sits beside the app's own rail.
    - In a frame under 1100px it becomes a tab row under the page title: body-strong labels, with the current tab in the `bg-emphasis` fill, as in the sidebar. Tabs that don't fit go into a More menu at the row's end. The switch happens at once, with no animation.
  - **Tables:**
    - the row actions column sits at the table's right end, as wide as its buttons. It never sits over data columns (QA fix, 2026-12-02: a pinned column hid Amount and Category);
    - columns keep a sensible minimum width, about 120px for text and 80px for numbers and dates (96px and 72px in a box under 1000px wide), and a text cell is at most 24rem wide. When they don't fit, the table scrolls sideways inside its own box, and the page never does. The edge with more columns fades over 40px, with a 28px secondary › (or ‹) button at the header's end that scrolls most of a box's width;
    - text cells wrap at word boundaries and clamp to two lines, with the full text in a tooltip on hover and focus;
    - never `overflow-wrap: anywhere` or `word-break: break-all`. A token that can't break, such as a URL or an email, truncates with an ellipsis instead, with the full text on hover;
    - numbers align right, with tabular figures.
  - **Home pages have no prompt box** (`AgentBox` left the kit). The host bar already has "Describe a change" and Chat.
- **The old-suites notice** (the first start of the M6d build):
  - **One line** at the top of the AI Suites page, in `bg-subtle` with a 1px `border` and `rounded.md`, with no dot: nothing waits and nothing broke.
  - **It lists what was removed:** "Removed 5 suites made for an older Halfdesk, with their runs and schedules: blog, blog-2, sales and 2 more." The full list shows on hover.
  - **An X** (a 28px ghost) dismisses it for good. It fades out in 150ms, and the list below moves up with a transform, 200ms ease-out. Reduced motion: opacity only.

### After build O's QA (2026-11-30)
- **Settings:** Appearance (Theme: System, Light or Dark) applies to every window and dashboard; the app follows the OS until it's set. About shows the version and the suites folder, and Copy diagnostics copies versions and states only (no paths, names or keys).
- **Environment → Company** saves on its own: on blur, Enter or Ctrl+S, with a quiet Saved. No Save button.
- **A suite's Run tab:** what waits for the user comes first, the Safety settings changed card, then the run while it waits ("Run N is waiting for you. Show run N" when another run is the one waiting). A run that has waited stays above the form until it ends.
- **The Agents page:** plan-window labels wrap instead of truncating.
- **The import dialog** stays at the top position its tallest view would be centred at, and the shorter view fits its content, so a view change moves only the bottom edge. Import waits for a source; a missing path is said under the field.

### Getting started and the app's words (after build O's second QA, 2026-11-30)
- **The Welcome page** opens on the first run, and on later starts while no default agent is set (unless the user hid Getting started; then Agents). It's a page in the work area, not a modal.
  - **Layout:** a display title, left-aligned, at most 640px wide; two sentences on what Halfdesk does; then "Three steps to a first run"; then "Words you'll see".
  - **The checklist** is rows split by 1px borders, never cards and never numbered: a 14px status mark (the idle dot, or the green check once done), a body-strong title over a body line, and the action at the right. Choose an agent (A), Import an AI Suite (I), Run it (R).
  - **One primary:** the first step not done has the screen's primary button, with its key inside. A done step's button fades out in place (opacity, 180ms; 120ms under reduced motion), so the text never reflows. With every step done, "Go to AI Suites" becomes the primary.
  - **Live:** steps follow `agents.changed` and `suites.changed`.
  - **A suite is waiting:** someone who came for a suite (a `halfdesk://suite/…` link, or a download made for it) sees its Marketplace page first. While setup isn't finished, the second step is then "SEO Studio is waiting" with its tagline, Install (I), "See its page" and "Not now". Installing or Not now ends it. Choosing an agent stays the first step, so the two never compete for the primary.
  - **Below:** a ghost "Skip for now" beside a ghost Keyboard shortcuts button; "Words you'll see" is a two-column list split by 1px borders.
- **Getting started in the sidebar** sits above Settings, with no Ctrl+number, while setup isn't finished and the user hasn't hidden it (an X on hover or focus). It isn't in the rail. Settings → Help has Show the welcome and Show shortcuts; the chat opens it with `welcome_show`.
- **Term:** one of the app's words (AI Suite, SOP, workflow, orchestrator, subagents, gates, modes…) on its first appearance on a screen gets a dotted underline (`fg-tertiary`, `fg` on hover, 3px offset) and its one-line definition in a tooltip, at most 280px, on hover or keyboard focus. Never inside a button, link or label. The definitions live in one place (`lib/glossary.ts`); the chat's prompt carries the same words.
- **Orchestrator** means only the agent that leads a run. The top bar's process status is "Background service".
- **The keyboard shortcuts dialog** (`?` with no field focused, Ctrl+/ or ⌘/, Settings → Help, the Welcome page): about 760px wide, two columns of groups, each key in its own Kbd with "or" between alternatives, and a footer link to Getting started. Opened from the keyboard it appears at once. Every row matches the code.
- **A figure with an explanation** (a dollar cost: the API price, which a subscription counts toward its usage limits and an API key is charged) uses Term's underline and tooltip. It's on the run card's cost, the Run tab's estimate and a gate's Agent usage, never on a declared price, which is a real charge.
- **Undo, or why not:** runs undo newest first. A run that changed nothing neither offers Undo nor blocks an earlier run. When a finished run can't be undone, one caption line in `fg-tertiary` where Undo was gives the reason, with "Show run N" when another run can be.
- **Run times** count only the time a run was going, or waiting for the user while the app was open. Estimates use only completed runs.
- **The two approval switches** (Run tab, Task tab, schedule form) each say what still waits: Skip approvals lets gates through while permission and script prompts still ask; Approve everything includes it and allows every prompt, and only questions wait.
- **A confirm that removes something** says, with counts, everything that goes with it and what stays, and opens once those counts are known (Remove a suite: its schedules, run history and shortcuts; its folder stays).
- **Text that points somewhere** names a place that exists in every window it shows in.
- **A schedule whose runs would stop at the agents' prompts** (its suite is in Manual or Accept edits, without Approve everything) gets a neutral notice with Hourglass in its form, offering one fix (Approve everything). It never blocks the save.

### A suite as its own app (added in M6e)
- **Full window** gives a dashboard the whole window: the sidebar's column goes to 0.
  - **The toggle** is a 28px ghost button after the rail toggle, before the title: Maximize2, then Minimize2 ("Show the sidebar"). `F` does the same on a dashboard. While it's on, the rail toggle hides, and Ctrl+B does nothing.
  - **What holds:** it lasts from one dashboard to the next. Every other page keeps its sidebar.
  - **Layout:** the work area loses its left border and its top-left radius, because it meets the window's edge. On macOS the top bar clears the traffic lights (80px).
  - **Motion:** the rail's (one column change, the top bar and work area slide with transform, 200ms `--ease-out`, the sidebar layers fade underneath). `F` switches at once.
- **A suite's own window** is Full window, locked on: the top bar, then the suite alone.
  - **The title** is the suite's own, with no "Back to AI Suites", and Escape doesn't leave it. On Windows it has its own taskbar button and icon.
  - **What only the main window shows** (another suite from the waiting list, an app page) opens there; Open Environment opens it on Environment.
  - **Only this suite:** the waiting list, Agents and its panel, and the proposal popup show this suite's items, never another's. `?` opens the shortcuts that work here.
  - **A removed suite** shows the empty state "This suite was removed", with "Open Halfdesk" as its primary.
  - **Open Halfdesk** is a labelled button in the bar before Create, and a 28px ghost icon on a dashboard. The page title is the suite's name, and the name and mode show on a dashboard too.
- **The AI Suites list:**
  - each row starts with the suite's icon at 24px, `rounded.sm`, no border: its `icon.png`, else its initial on its identity colour (the Only Colour Rule's one exception);
  - a Created suite's meta reads "Dashboard · *mode*" in caption;
  - **row menu:** a 28px ghost `…` in reserved space at the row's end, shown on hover, keyboard focus or while open; right-click opens the same menu. It holds Open in its own window, Create desktop shortcut | Export suite, Settings | Remove from Halfdesk. Red appears only on Remove's confirm. An export's notice shows above the list;
  - **from 6 suites,** a 320px filter above the list searches name and description, with Ctrl+F (⌘F) shown in the field. Escape clears it, then leaves it; no match shows one line and Clear filter.
- **The actions:** "Open in its own window" (AppWindow) and "Create desktop shortcut" (MonitorUp), together between Export suite and Open folder in More, and as two secondary buttons in the suite's settings ("On your desktop"). In a suite's own window, the first reads "Open in Halfdesk".
- **The result** is a notice at the bottom left (Notices, above): a check and "Blog is on your Desktop and in the Start menu.", with "It opens in its own window." in caption. When every shortcut was already there, it reads "Blog is already on your Desktop…", so a second click visibly answers. A failure has the red dot and names the reason. It leaves after 8s, never while hovered.
- **On Linux,** a suite with an app-menu entry is its own app in the dock (its window takes the entry's id), and its Desktop entry is trusted, so GNOME doesn't ask "Allow Launching?".
- **The icon** (outside the app, so it's the one place with a hue that isn't a status): the suite's `icon.png`, else its initial in white, semibold, on a rounded square in one of eight muted colours, picked from the suite's id. None of them is purple.

### Model providers and thinking (added in M6f)
- **No "OpenCode" on screen.** The app's engine (agent `opencode`) is "Model providers" wherever an agent name shows, and only where no model is known; a provider's model reads "GLM-5 on OpenRouter". Provider brands keep their names (OpenCode Go, OpenCode Zen), and the user's own OpenCode config, imported in Connect, is named as it is. A wording test fails on any other visible "OpenCode".
- **The Model providers section** sits 48px below the agents on the Agents page, in the agents' three columns:
  - a title-small heading (with the Default badge when the providers are the default agent) and one line, then a toolbar: the 320px search on the left (Ctrl+F or ⌘F; Escape clears, then leaves), "Use as default" and "Add a provider" (N) on the right;
  - groups "On this computer" (Ollama, LM Studio, always first), "Providers" (connected first) and "Your endpoints", labelled like the suites list. More than 10 presets fold to 8 with "Show all N providers"; the search filters at once;
  - **a row's status:** "Connected · N models" with the key name in mono, "Not connected", "Not set up", or "Not running" with the reason as grey detail. A provider the user set up that fails gets the red dot ("Couldn't connect", "Couldn't reach it") with the reason in a grey notice under the row;
  - **actions:** ghost on ordinary rows; fixing a failure is secondary. Disconnect, Remove (with a confirm), Change key, Models and Get a key sit in the row's … menu;
  - **the engine's first download** shows a meter, "Getting model providers ready"; a failure is a red notice with Try again.
  - **The page's one primary** goes to the first choice that moves the user on: a signed-in agent's Use, then "Use as default" once a provider is connected, then the first Install or Sign in.
- **The endpoint form** (Add a provider, a local server's Set up, a custom one's Edit) is a 600px dialog: name, base URL (mono, checked when the field is left), an optional stored key, then the models with Find models. Each model row has its name and id, a strength (Fast, Standard, Strong, or Only when picked, the default) and remove; a filter shows from 10 models; the footer says "N models, M used automatically". Ctrl+Enter saves. A local server opens it with its address filled in and no key.
- **The thinking control** sits with every model pick (Settings → Models, a suite's settings, a subagent in the editor, Create and Import again): a ghost "Thinking · High" aligned with the picker's text, or a "Thinking" field in the labelled choosers. It offers Automatic first ("Set by the work it does"), then only the model's levels, weakest first, and notes the model's default. It's hidden for an Automatic model and for a model without levels, and fades in with `.appear`. A new model keeps the level when it offers it.
- **Level words:** None, Minimal, Low, Medium, High, Extra high (`xhigh`), Max, Ultra; anything else capitalised.
- **Thinking in model lines:** "Opus 5.5, high thinking, on Claude Code" ("no thinking" for none); a run step's line is "…, high thinking, on Claude Code · Writing · why". No level is shown when the agent's own default runs.
- **Automatic thinking:** fast work thinks low; standard and strong work never think less than the model's default (medium and high are the aims), and a model that doesn't say its default keeps the agent's own on standard work.

### Marketplace (added in M8)
The Marketplace page (Ctrl+7) is a store inside a tool: calm, dense and greyscale, like the rest of the app. A suite's own icon colour is still the only hue that isn't a state.
- **Badges:** "Official" (Halfdesk's own) is BadgeCheck in `fg` plus the word in caption, medium, in `fg`; "Verified" (an outside author whose identity was checked) is CircleCheck plus the word, both in `fg-secondary`. In meta lines the glyph shows alone, with the word in its tooltip and to screen readers. No fill, no hue, no sparkle.
- **Ratings are a measure, not a state:** stars fill in `fg` over `bg-emphasis`, partly filled to the average. Never amber, which means "waiting for you".
- **The home:** one intro line with the totals at its right, a 560px search (`/` focuses it from anywhere on the page; Escape clears, then leaves), the categories as 28px bordered buttons with their counts, then Featured, Official, Popular, and New and updated. Each section is a title-small heading with a caption under it and "See all" (ghost) at its right.
- **Departure: suite cells, not cards.** Suites sit in a ruled grid: the list's 1px rules extended into columns (one column under 600px of room, two to 960px, three from there), with no outer frame or radius. A cell is one button: a 40px icon, the name in body strong, two lines of tagline in `fg-secondary` (space held for both), then publisher and badge glyph, rating and installs (a download glyph and a compact count) in caption. Hover fills the cell with `bg-muted`. Home rows show six.
- **The featured strip** is the one place with cards: 300px tiles with a 16:10 cover (the suite's first screenshot, else its 56px icon on `bg-subtle` at the same size), in one row that scrolls sideways with snap, the ghost arrows, a trackpad or Tab. A cover is asked for once its tile is near view.
- **Search and browse:** the same grid under a filter row (category select, All, Official or Verified, sort), 24 at a time with "Show more" and "N of M". While a new search answers, the old results stay at half opacity, so the grid never empties under the pointer. No match says so in one line, with "Clear search and filters".
- **A suite's page** opens over the home like a stack: the top bar shows back (Escape), "Marketplace" and the name, and back restores the scroll position.
  - **Header:** the 56px icon, the name at title size, the tagline, the publisher (a link to their page), badge and category on one line, where a long publisher name truncates; at the right the one primary (under 800px of room it sits under the publisher line, on the name's edge): Install (I), or "Update to x.y.z" (U) when a newer version is listed, else a secondary Open suite with "Installed · x.y.z" under it. The caption under the button says what happens next (Install: "It's added to your AI Suites and checks with you before it sends, publishes, spends money or deletes."; Update: "Installed: x.y.z. Your own changes are kept."), and while an update downloads, "Downloading x.y.z and checking its signature…". A refusal before anything starts (already installed, the server unreachable) is a failed notice under the header, in the server's own words.
  - **Facts:** one row split by 1px rules (rating, installs, version with "Updated …", category), tabular figures, the label in caption under the value. Not big numbers.
  - **Screenshots:** 288px 16:10 thumbnails that scroll sideways, a caption under each. The lightbox is a dialog that grows from the thumbnail it was opened from (its transform origin sits there), steps with ← and → (the image cross-fades in 150ms), and appears at once from the keyboard.
  - **Body:** the description (Markdown through the chat's renderer: no raw HTML, `https` links only, no images loaded), then "What it can do", ratings and reviews, and releases. From 880px of room, a 260px sticky column beside it holds the publisher card and the details (version, updated, size, licence, source, credits, signing key).
  - **"What it can do" is the trust section:** one plain sentence first ("It asks before it publishes or sends anything. It uses 2 of your keys and reaches 2 sites. Once added, it checks with you before it sends, publishes, spends money or deletes."), and that it was read from the suite's files, not the publisher's words. Then a 200px label column (icon, title, one caption of what it means) beside the items: Asks you first (each gate's kind in words and what it does), keys (name in mono and purpose), sites, MCP servers, actions, what it needs on the computer, and the model. Lists fold after six with "Show all N". No colour: nothing waits yet.
  - **Reviews:** the average at title size with its stars and count; when installed, a bordered rating form (five star radios with arrow keys, an optional review, a secondary Rate, and "Rating again replaces your rating"); then the reviews, ten at a time, each folded to six lines. The app has no Hide: the owner moderates on the website's admin page.
  - **Releases:** newest first with "Latest" and "Installed" badges, date and size, and the changelog; folded after three.
- **A publisher's page:** a 56px square avatar (their initial on `bg-emphasis` without one), the name at title size with the badge and its word, handle, suite count and join date, the bio, GitHub and website links, then their suites in the grid.
- **Update reuses the import review.** The orchestrator downloads and checks the package, then the update opens on the AI Suites page in the same progress dialog and review as any import, which merges it with the user's own changes. **Install has no review** (M11): it goes straight to the AI Suites page as a tile ("Installing from the Marketplace" below). What it can do was on its page before Install.
- **Updates show in three quiet places:** the suite's page (its primary), "Update available · x.y.z" in the suite's More menu (the list row's and a dashboard's), and a neutral "Update x.y.z" badge beside the name on the AI Suites list. Started from a menu, its progress and any refusal float as a notice at the bottom left.
- **Send for review** (2026-12-06; the app has no owner publishing, no admin token and no signing key) is "Send for review…" in the same menus, in any build with a server, with the last submission's status as a caption at the item's right, and a secondary "Send for review" beside the Marketplace's search that opens a menu of your suites. It's a 640px dialog:
  - the title's caption says the Halfdesk team checks every suite before it's listed; under it, a suite sent before shows its status line;
  - what stops it comes first, as a `status-waiting-subtle` panel with the waiting dot, and Send stays disabled;
  - then the address (mono, a suggestion) and category side by side, the tagline with its count, the description (started from `suite.yaml`'s) with Write and Preview, what's new, up to eight screenshots from the suite's images with captions, dragged to reorder, the credits and the source link;
  - then, below a rule, who sends it: your name (remembered on this computer), an optional email ("Only the Halfdesk team sees it, to reply about your suite") and a note to the reviewer;
  - then a `bg-subtle` "What it sends": the files and size, that it leaves out your data, the suite's context, your preferences and its learned rules, and that it's checked for secrets;
  - "Send x.y.z" is the primary (Ctrl+Enter). The result says "Sent for review. The Halfdesk team checks every suite before it's listed." with Done.
  - Every step has Close at its title's right; the short result fits its text, so a step change moves only the bottom edge.
- **A submission's status line** is the status indicator: grey "In review" (nothing waits on you), green "Published" with "View its page", red "Not accepted" with the team's reason under it in `fg`; then the version and the day it was sent, in caption. The Marketplace home ends with "Sent for review", a ruled list of the suites sent from this computer, each with its status line. Receipts are read again when a suite or the Marketplace opens, never on a timer.
- **States:** a build without a server shows an empty state with "Import a suite" as the primary; an unreachable server, an empty state with Try again (and that installed suites keep working); loading holds every block's space with skeletons at the size of what's coming: each bar in its text's line box, the categories as blank chips of all twelve at their real widths, a suite's header with a two-line tagline and a publisher's with one line of bio and links. A shorter tagline, a missing bio or fewer categories still shift what's below once, on a first visit; the home, a suite's page and a publisher's page seen before show at once while they're read again (going back lands where it was). Images fade in over their reserved boxes.
- **The ruled grid's last cell** has no rule on its right, so a short last row never ends in a line beside empty space.
- **Icons' letters** scale with their tile (11px at 20, 15px at 32, 17px at 40, 24px at 56): a glyph inside an icon, not text on the type scale.
- **Motion:** a pushed page settles 4px up with opacity in 200ms (at once from the keyboard; opacity only under reduced motion); images fade in over 180ms; the lightbox uses the dialog's own motion from the thumbnail's origin; the featured arrows scroll smoothly unless motion is reduced. Nothing scales on hover.
- **User text** (names, taglines, reviews, bios, captions) is `dir="auto"`, so Arabic reads right to left in place. Names and taglines keep the layout's left edge (`text-left`) in cells, a suite's header and the Send for review and screenshot dialogs' titles; longer text (descriptions, reviews, bios) aligns to its own start.

### The chat that asks less (added in M9)
- **The composer bar** under the message box holds, left to right: the paperclip, the mode (Manual, Accept edits, Auto) and the model ("Sonnet 5.5 · High"), each a 28px ghost button with its menu; then Send. Under about 416px wide, Send and Stop become icon-only. When the chat can't send, the reason takes the bar's place, as before.
- **The model menu** follows Claude desktop's: the agent's main models with a check on the one in use, a neutral "Default" badge on the smart route's pick and number hints 1–4 (the keys pick them); a separator; Effort › with its value on the right; a separator; More models ›, with Automatic first and a filter when the list is long. Submenus follow the menu motion; Escape closes the innermost.
- **"Never asks"** (the ask level Never; "Full auto" before M11) is a neutral badge with the amber waiting dot, in the composer bar, the top bar, Settings and the suite's settings: the one place this level shows that nothing waits for the user.
- **The `/` menu and the `@` picker** open above the box as layers, keyboard first (arrows, Enter, Tab completes, Escape closes). A command's arguments show as a quiet hint after its name. Mentions and files are chips above the text (removable) and under a sent message; an image chip has a 32px thumbnail.
- **Cards that ask less:**
  - a plan card lists the steps, numbered, with Approve all (primary) and Cancel, folded to one line once decided;
  - "Done · Undo" is one quiet line with the check, the title and Undo as a text button;
  - buttons after an answer are small secondary buttons, the chosen one marked;
  - "Always allow" is a secondary button beside Confirm or Allow, with a tooltip saying what's remembered.
- **"How much should it check with you?"** (M11's plain words for the ask level) is first in Settings: "Before anything it does", "Only for important things" (the default for the app and every suite) and "Never", as a single choice with the check at the end, then "Allowed without asking" with Remove on each rule. A suite's settings ask the same question first, above Mode, with "Same as the app" as the first answer. `/ask important | anything | never` sets the app's answer.

### Browser setup (added in M10, two steps since M12)
Suites with `browser:` drive the person's own Chrome, Edge or Brave (Automatic: their default browser) through
Halfdesk's extension, which pairs with the app by itself: nothing to copy. One stepper sets it up wherever it's needed: Settings → Browser, the just-in-time popup, the
setup chat's connect step, the chat's setup card, Connect's Browser row, and a dialog on a run that failed on it before
M12 ("Set up browser"; a run now waits for the browser instead).
- **Two steps, one list:** Install, then Test it. Each is a `StatusMark` (the waiting dot on the install step where the
  surface needs the browser now, a check once done, the failed dot only on a failed test; the test is never amber, since
  runs don't wait for it), a body-medium title, one line of body in `fg-secondary`, and its button at the right (under
  the text below 440px of room). A done step's button fades out in place.
- **Install:** "Add to Chrome" (Edge, Brave: the browser in use) once the extension is in the store; it opens the store
  page in that browser. Until then, "Load the Halfdesk extension": three numbered caption-size steps: go to the
  browser's extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`, with an icon Copy: none
  of them opens it for another program), turn on Developer mode, Load unpacked this folder (the path in mono on a `bg-subtle` box, wrapping only
  after its separators, with Copy). The step ticks itself off on the extension's hello (the app checks every 2 seconds
  and on window focus): "Halfdesk extension connected." fades in (`.appear`), and what's below glides up into place
  (transform only, 220ms) instead of jumping. A found extension that hasn't said hello after 10 seconds gets one quiet
  caption asking whether it's turned on.
- **Test it** opens one tab in the suite's tab group. A failure is a neutral notice under it in Playwright's own first
  sentence, and its button says Try again.
- **"Use a connection code instead"** is an underlined caption link under the steps, only while the extension hasn't
  paired (a policy can block it). It reveals, with `.appear`: one line on when it's needed, "Open the extension's page",
  and a password field with Save and the keychain caption. Once saved: "Connection code saved in your keychain. Replace
  Forget". The chat never takes the code: its card shows the same field, which saves straight to the keychain.
- **With no keyring to save the pairing in** (Linux), the browser still works: the pairing lasts until Halfdesk closes and
  the extension pairs again by itself. One neutral notice under the steps says so, once paired.
- **The browser as a connect card** (the popup, the setup chat): an `AppWindow` mark on the service mark's tile, "Your
  browser", one caption line (or the green check and "Connected"), Later in the setup chat, and the stepper under it,
  without the profile line. The setup chat counts it done once connected (paired, a code saved or tested); Later puts
  "Connect your browser" on the checklist, which opens the setup chat at this card.
- **Settings → Browser:** a status line (grey until a suite needs the browser, amber until the extension is in, grey
  "Connected, not tested yet", green once tested, red when it stopped connecting), the browser and profile selects (both
  start at Automatic: "Automatic (Brave)" names the default browser it uses; the profile is the one the person browses
  with, and its caption says which profiles have the store extension), the stepper, and "Used by". A default browser
  Halfdesk can't use (Firefox, Safari) is one plain caption line, "Firefox is your default browser, but Halfdesk works
  with Chrome, Edge and Brave, so suites use Google Chrome.", never a notice or a wall; the stepper's footer line says
  it once in the other surfaces.
- **The person in the browser** (`browser_ask_person`): the just-in-time popup, without a stepper: "Studio needs you in
  your browser", an `AppWindow` mark, the agent's task in body `fg`, one caption "In Brave, in the “Studio” tab group.
  Press Done when it's done.", and a footer with "Run without it" (ghost, left) and Done (the primary, right). The
  notification reads "Do this in your browser" with the task and the group. Done fades to "Thanks. Run 3 goes on."
- **Import review and Marketplace:** "Your browser" section and the risk line "Uses your browser, with your logins";
  on a listing, the same words as a "What it can do" group (AppWindow icon) with the suite's `why`.

### Installing from the Marketplace (added in M11)
Install on a suite's Marketplace page goes straight to the AI Suites page: no dialog, no review and no mode to pick
(the owner, 2026-12-14). The suite is added in Auto, and the caption says so: "It's added to your AI Suites in Auto, and
gates still wait. Change the mode from its header." Only when the app asks for nothing does a stranger's suite keep
"only for important things" as its own, so its runs stay in Auto with gates waiting.
- **The tile is the suite's row to be,** at the list's end, where the suite joins: the same columns, its listing icon
  (24px) inside a progress ring, its name, and the phase as its caption: "Downloading 42%" (tabular figures),
  "Checking", "Setting up", then a check and "Ready". It isn't a button: nothing opens yet. A filter matches its name.
- **The ring** is 34px, drawn 5px outside the icon so the row lays out as if it weren't there: a 1.5px `bg-emphasis`
  track and an `fg-tertiary` arc. Downloading fills the arc to the percent from the top (240ms ease-out per update);
  Checking and Setting up turn a quarter arc at constant speed (the whole ring turns, a transform); Ready closes it.
  Grey throughout: amber would say the user is needed, and nothing waits on them.
- **Cancel** is a ghost button at the row's right, shown on hover or keyboard focus, as the row menu's … is.
- **A failure** turns the ring red, the row's one red thing; the caption becomes the reason in `fg-secondary`, one line,
  with the rest in a tooltip; Try again (secondary) and Dismiss (ghost) sit at the right. Try again's new install
  takes the tile's place.
- **The handover:** once added, the tile shows Ready for 700ms, then the suite's row takes its place: same position,
  same name and the same "Ready" caption with its check, while the ring fades out (240ms). The caption becomes the
  description 3 seconds after it was added.
- **Motion:** the tile fades in where it joins (`.appear`). Under reduced motion nothing turns: the quarter arc hides,
  the percent fills without easing, and the caption carries the phase in words.

### Setup and connecting (added in M11)
Setup is a short chat, never a form wall, and every service is one card. Same words and pieces everywhere.
- **The connect card:** the service's mark (its initial on a quiet `bg-subtle` tile: the window loads no outside images),
  its name in body-medium and one caption line (what it's for, "Free plan works"), Later at its right. Not connected:
  "Sign in with <service>" first when it has an official MCP server, "Use an API key instead" as an underlined caption
  link; the key way is the exact page's button ("Open <service> API keys", built as a site address is typed), short
  numbered steps in caption, one labelled field per value (secret ones are password fields, focused again when the
  person comes back from the page), then "Connect and check" with the line "Goes straight to your keychain. The chat
  and agents never see it." Connected: one caption line with the green check, "Connected as …" (or "Signed in"), which
  `.appear`s once when it happens. A refused key isn't kept: the failed notice says the service's words, the secret
  field empties.
- **Just in time:** a run that needs a service waits ("Waiting for ElevenLabs", amber, the waiting state) instead of
  failing. The popup sits at the bottom right like the schedule proposal's (a floating layer: 1px border, one shadow,
  400px), with the suite and run in caption, "<Suite> needs <service> to continue", the cards for what it needs, and
  "It goes on by itself once it's connected." The X is Later (it stays in the waiting list); optional services also
  offer "Go on without it". Once connected it says "Connected. Run N goes on." for 1.6 s and leaves. The run card has
  the same waiting line with Connect; the OS notification is "Connect to continue".
  - **It never takes the keyboard.** It comes by itself, often while the person types, so no step of it takes focus unless
    focus is already inside it, or they opened it from the waiting list. A screen reader hears its title, and Tab reaches it.
- **The setup chat** replaces a suite's page until it's answered or skipped: a 48px strip with "Setup · 3 of 5 · about
  1 minute left" and Skip setup, then a 600px column. Its lines are body text in `fg`; the person's answers sit on the
  right in `bg-muted`; an answered step folds to its question (caption, with the check) and the answer, and is never
  asked again. One step shows at a time and `.appear`s; the column scrolls to it (at once under reduced motion). Each
  step's main button is the one primary: Read it / Looks good, Continue, the recommended quick reply (marked
  "Recommended"), the first result. Feature chips are 32px pills, `bg-emphasis` with a check when on. Later is a ghost
  button on every step. Not now on the first result folds as "Not now", without the check.
  - In the connect step, a card set to Later folds to one bordered line: the mark (24px), the name, "· Later · on the
    dashboard's checklist" in caption and Connect now (ghost), which opens the card again. Both `.appear`.
  - The profile card's Brand row shows the site's logo in a 24px tile with a 1px border (the image 20px, object-contain,
    fetched by the orchestrator as a data: URL), and "Logo found" when it can't load. A question the profile already
    answers (the website) folds with that answer and is never asked.
- **What's left:** "Continue setup" (a ghost button with ListChecks, no colour: nothing is blocked) on the suite's row,
  in its header beside the mode and above its chat's message box; `SetupChecklist` on a dashboard. It starts as one
  44px line, a button with a leading chevron (rotating 90° in 180ms), "Setup · N things left" in body-medium and "N of M
  done" in caption; each suite keeps it open or folded. Open: Continue setup at the line's right, 36px rows that open
  the chat at that thing, and Collapse and Dismiss as quiet ghost buttons below them (Dismiss removes it from the
  dashboard; Continue setup stays in the header). The rows come in from 4px above with opacity (200ms ease-out) and
  leave in 150ms; a dismiss fades the whole card the same way. From the keyboard it's instant; under reduced motion,
  opacity only.
- **About you** (Environment) holds the profile every suite reuses: name, website, what you do, who you serve, voice,
  logo and brand colours (with their swatches).

### Browser surfaces
These are part of the design, not leftovers:
- text selection uses `selection`;
- the caret is `fg`;
- scrollbars are 8px thumbs in `border-strong` on a transparent track, with no arrows;
- links are `fg` with an underline offset of 2px;
- focus rings follow the input rule above.

## Do's and Don'ts

### Do:
- **Do** keep every screen greyscale until something has a state.
- **Do** give each screen one primary action, and a keyboard shortcut for it.
- **Do** design the empty, loading, error and disabled state of every view before calling it done.
- **Do** follow the operating system's light or dark setting, and check both themes for every change.
- **Do** keep motion short, ease-out, interruptible, and limited to transform and opacity.
- **Do** use the platform's own controls and conventions: the native window controls, the native context menu where it fits, and standard keyboard shortcuts.
- **Do** make a suite dashboard read like a SaaS product for its field: domain pages and verbs first, with the agent details, if shown at all, one step away.

### Don't:
- **Don't** use purple, violet or indigo, blue-to-purple gradients, gradient text, decorative gradient backgrounds, neon glows or glowing borders.
- **Don't** use sparkle icons, emoji or Unicode glyphs as icons.
- **Don't** use glassmorphism, blobs or backdrop blur as decoration.
- **Don't** put a coloured bar down one side of a box to mark state. Use the status dot, an icon or a subtle tint.
- **Don't** nest cards, or use same-size icon-heading-text cards as a page layout.
- **Don't** put kickers or eyebrow labels above headings, or number sections 01, 02, 03.
- **Don't** use monospace as decoration. It's for code, paths and logs.
- **Don't** animate layout properties (width, height, top, left), and never let content jump when it loads.
- **Don't** use a modal when the task doesn't need to block everything else.
