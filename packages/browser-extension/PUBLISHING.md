# Publishing the Halfdesk browser extension

For the owner. Nothing here is automatic: CI only builds the zip.

## 1. Build the zip

```sh
pnpm --filter @halfdesk/browser-extension run build
```

This writes `release/halfdesk-browser-<version>.zip`, the store upload: `manifest.json` at the zip's root and no `key`
(the store gives the extension its own id). CI also uploads it as the `browser-extension-store-zip` artifact of each
`main` build. Every upload needs a higher `version` in `manifest.json`.

## 2. Chrome Web Store

1. **Developer account:** the owner's own, at https://chrome.google.com/webstore/devconsole ($5 one-time fee, and
   the account's contact email verified).
2. **New item:** upload the zip. The item gets its id now, before review.
3. **Put the id into Halfdesk** before anyone installs from the store: one line, `chrome: null` → `chrome: '<id>'` in
   `BROWSER_STORE_IDS` (`packages/types/src/browser.ts`). That adds it to the native host's `allowed_origins` (the
   browsers let only those ids talk to `io.halfdesk.browser`; the installer's copies are made from it at build time),
   gives the app its "Add to Chrome", "Add to Edge" and "Add to Brave" buttons (each opens the store page in that
   browser), and lets a store install's folder count as installed. Ship an app release with it: until then a store
   install can't pair (only the connection code works).
4. **Store listing:**
   - Name: Halfdesk. Category: Productivity (Workflow & planning).
   - Summary: "Lets your Halfdesk AI Suites work in your own browser, signed in as you, each in its own tab group."
   - Description: Halfdesk runs AI Suites on your own AI agents. When a suite needs a website, this extension lets it
     work in your browser, signed in as you, in its own tab group. It pairs with the Halfdesk app on your computer by
     itself, and only the tabs in a suite's group are under its control. It does nothing until Halfdesk connects.
   - Icon: `icons/icon-128.png`. At least one 1280×800 screenshot (a suite's tab group at work). Promo tiles are
     optional.
   - Visibility: Public, or Unlisted (only people with the link, which the app gives them).
5. **Privacy practices:**
   - Single purpose: "Lets the Halfdesk desktop app's AI Suites control tabs in the user's browser, in a tab group
     per suite."
   - Permissions:
     - `debugger`: sends the suite's page commands (click, type, read the page) to the tabs it controls.
     - `tabs`: finds, opens and closes the tabs a suite controls, and the tabs its pages open.
     - `tabGroups`: keeps each suite's tabs in its own named, coloured group.
     - `storage`: keeps the pairing secret in memory for the session and remembers each suite's group.
     - `nativeMessaging`: pairs with the Halfdesk app on the same computer (`io.halfdesk.browser`), so the user
       copies no code.
     - `alarms`: retries the pairing while the Halfdesk app isn't running (after 1 minute, then less often).
     - Host permission `<all_urls>`: a suite can work on any site the user sends it to; the extension touches only
       the tabs in a suite's group.
   - Remote code: No.
   - Data use: tick "Website content" (the pages a suite works on go to the user's own AI agent through the Halfdesk
     app on their computer). Certify the three statements (not sold, not used for unrelated purposes, not for credit).
     Privacy policy URL: Halfdesk's privacy page on the website.
6. **Submit for review.** The `debugger` permission and `<all_urls>` mean an in-depth review, which can take some
   days. Meanwhile the store page is blank, so apps with a server show "The Halfdesk extension is waiting for Chrome
   Web Store approval" in place of "Add to Chrome" (the server's switch is off by default). A copy loaded by hand still
   pairs, and its step ticks itself off.
7. **Once Google approves it,** open the store page to check it shows the extension, then turn the switch on: the
   admin page → Releases → Browser extension → **Live on the Chrome Web Store** (`PUT /admin/browser-extension`).
   Every Halfdesk shows "Add to Chrome", "Add to Edge" or "Add to Brave" the next time its browser setup opens, with no
   app release. A build without a server shows the button from the start.

## 3. Edge

- **No second listing needed:** Edge installs Chrome Web Store extensions once the person turns on "Allow extensions
  from other stores" (Edge asks on the store page). The id is the same, so pairing works as in Chrome.
- **One click in Edge too (optional):** list the same zip on Edge Add-ons (Partner Center, free). That listing gets
  its own id: `edge: null` → `edge: '<id>'` in `BROWSER_STORE_IDS` (it joins the host's `allowed_origins`, and Edge's
  "Add to Edge" opens Edge Add-ons) and ship an app release before linking to it.

The full walk-through with every field's text is kept with the owner's notes (`extension-publish.md`).

## Updating

Raise `version` in `manifest.json`, build, and upload the new zip to the same item (and the Edge item). Chrome and
Edge update installed copies by themselves. A new store id never happens for an update.
