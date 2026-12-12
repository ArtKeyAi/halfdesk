# Halfdesk browser extension

Lets Halfdesk's AI Suites work in the person's own Chrome, Edge or Brave, signed in as them, each suite in its own tab
group. Halfdesk runs Playwright MCP with `--extension`, and this extension carries its commands to the tabs.

It is a fork of the [Playwright Extension](https://github.com/microsoft/playwright/tree/main/packages/extension) 0.7.0
(microsoft/playwright at commit `61be99fb36d639fb774436f3b1a95d86c9069261`), Copyright (c) Microsoft Corporation,
under the Apache License 2.0. Thanks to the Playwright team: the tab ownership, tab groups, CDP relay and pages are
theirs. See `LICENSE` and `NOTICE`; each changed file says what changed under its licence header.

## What Halfdesk changed

- **Pairing over native messaging** (`src/pairing.ts`): the extension says hello to the native host
  `io.halfdesk.browser` (on install, on browser startup, and every minute until one works) and keeps the pairing
  secret it gets in `chrome.storage.session`. The connect page accepts that secret as its token, so nobody copies a
  code. The extension's own connection code (Playwright's token) stays as the fallback.
- **New tabs a page opens** join the client by their opener or by the tab group Chrome puts them in, and a background
  client's new tab gives the focus back to the tab the person was on.
- Halfdesk's name and icons, a Halfdesk status line on the manage page, and the token card as "Connection code".

## Build

```sh
pnpm --filter @halfdesk/browser-extension run build
```

- `dist/`: the unpacked extension, with the manifest `key` that gives the fixed id `doipelipniampojfeofahkabhklhbfjh`
  (Load unpacked, or the app's `resources/browser-extension`).
- `release/halfdesk-browser-<version>.zip`: the Chrome Web Store upload, without the `key` (`pnpm run pack` alone
  remakes it from `dist/`).

Publishing: `PUBLISHING.md`.
