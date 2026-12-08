# Releasing

Halfdesk's release builds talk to `https://api.halfdesk.io`. The app reads its update feed at
`https://api.halfdesk.io/updates/<channel>/` (`stable` by default) and the marketplace at the same server. It
installs only packages signed with a key built into it.

- **The server address** is built into release builds from `MAIN_VITE_SERVER_URL`:
  - `apps/desktop/.env.production` sets it for local builds;
  - `.github/workflows/build.yml` sets it for CI. The build fails if the address isn't in the bundle.
  - Development runs and test instances (`HALFDESK_TEST_INSTANCE=1`) never use the built-in server. They use only
    `HALFDESK_SERVER_URL`, and a release build takes that only in the update self-test.
- **The official signing key** is `7f7dc3a669b6e0ba`. Its public half is in `OFFICIAL_KEYS`
  (`apps/orchestrator/src/market/keys.ts`). Its private half never goes into the repo, and since 2026-12-06 never into
  the app either: the server signs what the owner approves.

## The server's settings

The server's `api/.env` needs the official key, so it accepts packages signed with it:

```
SIGNING_KEYS={"7f7dc3a669b6e0ba":"xTQFbT76a5INaszu6odcQ5Lcy7Z73L6Vs9rZI9UYSvQ="}
```

It also needs `ADMIN_TOKEN`, the owner's admin token (at least 32 characters). Without it the admin API is off, and
neither a release nor an approval works. To sign the submissions the owner approves, it needs the official key's
private half too; the server's README names that setting.

## Publish an app update

Since 2026-12-08 a version tag builds the release, and the owner's click on the website's admin page puts it in the
feed. No admin token or signing key goes into GitHub.

1. **Raise the version** in `apps/desktop/package.json`, and commit. The app updates only to a higher version.
2. **Tag it and push the tag:**

   ```
   git tag v0.1.2
   git push origin v0.1.2
   ```

   The tag must be the version with a `v`, or the release job fails.
3. **Wait for CI** (the Build workflow on the tag). It builds and signs Windows, macOS and Linux, runs the update
   self-test, then the `release` job makes a GitHub **pre-release** "Halfdesk 0.1.2" with every feed file: the
   installers, blockmaps, the mac zip and dmg, the AppImage and deb, and `latest.yml`, `latest-mac.yml`,
   `latest-linux.yml`. A pre-release reaches no one: apps read only the server's feed, and the website's download band
   reads GitHub's `/releases/latest`, which skips pre-releases.
4. **Release to Beta:** on the website's admin page (`/admin`) → **Releases**, pick the version → **Release to Beta**.
   - The server copies each installer from GitHub into its storage, at `https://api.halfdesk.io/updates/beta/`, and
     checks its size and sha512 against the release's `latest*.yml`.
   - It writes the `latest*.yml` files last, and only if every file matched. A failed copy shows why and changes
     nothing apps see.
5. **Test it** on a beta install (Settings → Updates → channel Beta → Check now).
6. **Release to Stable** the same way. Pick a rollout percentage there to start a staged rollout with the release, or
   change it later from the Releases tab (`PATCH /admin/updates/stable/rollout`). A stable release newer than beta's
   also becomes beta's.
7. **Check the feed:** `https://api.halfdesk.io/updates/stable/latest.yml` shows the new version. Installed apps find it
   within 4 hours, or at once with Settings → Updates → Check now.

A Mac build without a Developer ID can't install updates itself, so its app offers the `.dmg` to download instead.

### The manual fallback: `pnpm release:live`

When GitHub or the copy can't be used, upload a build's files yourself from the server repo's `api` folder.

1. Download each CI artifact (`halfdesk-win`, `halfdesk-mac`, `halfdesk-linux`) into its own folder:
   `gh run download <run id> -n halfdesk-win -D release\win`. For Windows only, a local build works too:
   `pnpm --filter @halfdesk/desktop run dist --win` writes `apps/desktop/release/`.
2. Put the live server's address and admin token in `api/.env.live`. It's git-ignored and read only by the `:live`
   commands:

   ```
   SERVER_URL=https://api.halfdesk.io
   ADMIN_TOKEN=<the admin token>
   ```

3. Run `pnpm release:live beta <folder>` once per folder, then the same with `stable`. It uploads the installers first
   and the `latest*.yml` files last. Plain `pnpm release` reads `api/.env`, which is a local server's.
4. Roll out with `pnpm admin:live rollout stable <0-100>`.

## Publish a suite

The app has no owner publishing (2026-12-06): every suite, Halfdesk's own included, goes through the same review.

1. **Set a version** in the suite's `suite.yaml` (`version:`), higher than the one listed now.
2. **Send it for review,** from any computer:
   - in the app, on the suite, More → **Send for review…** (or ask the chat). The dialog shows the files and size and
     anything that blocks it, such as a missing version or secrets it found;
   - or from a suite project, `npx halfdesk publish --tagline … --category … --author … --yes`.

   Both send `POST /v1/submissions`: the export without data, context, `rules.md` or `preferences.md`, the listing and
   the screenshots.
3. **Approve it** on the website's admin page (`/admin`, with the admin token), picking the publisher. The server
   signs it with the official key and lists it. The sender's app shows "Published" the next time the suite or the
   Marketplace opens.
