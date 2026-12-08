import { z } from 'zod';
import { UpdateChannel } from './updates';

/**
 * App releases from GitHub (2026-12-08, the owner's design): CI builds and signs a version tag (`v0.1.1`) and attaches
 * every installer and `latest*.yml` to a GitHub pre-release. The owner's admin page lists those releases; "Release to
 * Beta / Stable" makes the server copy the files from GitHub into its storage (R2) at the feed's links
 * (`/updates/<channel>/<file>`), checked against the sha512 in each `latest*.yml`, which is written last. No admin token
 * or signing key lives in GitHub. Pre-releases, not drafts: drafts are visible only to tokens that can write to the repo,
 * and the server never holds one; it reads public releases, with an optional read-only token for the rate limit.
 *
 * Admin routes, behind `Authorization: Bearer <admin token>` and the same CORS as the rest of `/admin/*`.
 */

export const ReleaseSystem = z.enum(['windows', 'macos', 'linux']);
export type ReleaseSystem = z.infer<typeof ReleaseSystem>;

export const ReleaseAsset = z.object({ name: z.string(), size: z.number().int().nonnegative() });
export type ReleaseAsset = z.infer<typeof ReleaseAsset>;

/** A GitHub release of the app (a pre-release from CI, or a full release). */
export const GithubRelease = z.object({
  tag: z.string(),
  /** The app version its `latest*.yml` files name, or null when they disagree or are missing. */
  version: z.string().nullable(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  createdAt: z.string(),
  /** The release's page on GitHub. */
  url: z.string().url(),
  /** Feed files only (installers, blockmaps, zips, `latest*.yml`), as `feedFileType` accepts them. */
  assets: z.array(ReleaseAsset),
  /** The systems it covers: those with a `latest*.yml` among its assets. */
  systems: z.array(ReleaseSystem),
});
export type GithubRelease = z.infer<typeof GithubRelease>;

/** What a channel serves now, per system, read from its `latest*.yml` files. */
export const ChannelState = z.object({
  channel: UpdateChannel,
  versions: z.record(ReleaseSystem, z.string().nullable()),
  /** `stagingPercentage` when a rollout is partial, else null (everyone). */
  rollout: z.number().int().min(0).max(100).nullable(),
});
export type ChannelState = z.infer<typeof ChannelState>;

/** `GET /admin/releases`. */
export const ReleasesOverview = z.object({
  /**
   * The repo the server reads; `configured` says whether it has a GITHUB_TOKEN (optional: it only lifts GitHub's rate
   * limit); `error` says why GitHub couldn't be read just now (`releases` is then empty; `channels` still answer).
   */
  github: z.object({ repo: z.string(), configured: z.boolean(), error: z.string().nullable() }),
  /** Newest first. */
  releases: z.array(GithubRelease),
  channels: z.array(ChannelState),
  /** The release job running now, if any: one at a time. */
  running: z.string().nullable(),
});
export type ReleasesOverview = z.infer<typeof ReleasesOverview>;

/**
 * `POST /admin/releases/:tag/publish` body. `rollout` (1-99) writes the `latest*.yml` files with that
 * `stagingPercentage`, so a staged rollout starts with the release itself; left out (or 100), everyone gets it.
 * 409 while another job runs, or when the channel already serves that version.
 */
export const PublishRelease = z.object({ channel: UpdateChannel, rollout: z.number().int().min(1).max(100).optional() });
export type PublishRelease = z.infer<typeof PublishRelease>;

export const ReleaseFileState = z.enum(['waiting', 'copying', 'checked', 'done', 'failed']);

/**
 * A copy from GitHub into the feed: `POST /admin/releases/:tag/publish` answers 202 with it; poll `GET …/jobs/:id`.
 * File states: installers go `waiting` → `copying` (`copied` counts the bytes) → `checked` (size and sha512 match the
 * `latest*.yml`), the `latest*.yml` files stay `waiting` until every installer is checked; all become `done` once the
 * `.yml` files are written. A failed file is `failed`, and the job's `error` says why.
 */
export const ReleaseJob = z.object({
  id: z.string(),
  tag: z.string(),
  channel: UpdateChannel,
  status: z.enum(['running', 'done', 'failed']),
  files: z.array(z.object({ name: z.string(), size: z.number().int().nonnegative(), copied: z.number().int().nonnegative(), state: ReleaseFileState })),
  /** Why it failed, in words. A failed job never writes a `latest*.yml`, so no app sees a half-copied version. */
  error: z.string().nullable(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
});
export type ReleaseJob = z.infer<typeof ReleaseJob>;

export const RELEASE_HTTP = {
  overview: 'GET /admin/releases',
  publish: 'POST /admin/releases/:tag/publish',
  job: 'GET /admin/releases/jobs/:id',
  /** Existing: `{ percentage }` sets `stagingPercentage` in the channel's `latest*.yml` files. */
  rollout: 'PATCH /admin/updates/:channel/rollout',
} as const;
