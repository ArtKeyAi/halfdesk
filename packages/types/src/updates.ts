import { z } from 'zod';
import type { Contract } from './rpc';

/**
 * M8: Halfdesk's own updates. Main runs electron-updater against the server's feed (electron-builder's own layout,
 * one folder per channel). Checks are on by default; nothing downloads until the user clicks Download, then the
 * download runs in the background and "Restart to update" installs it (the user's answer, 2026-11-30).
 *
 * The UI calls main directly (`app.updates*` in `appApi`). The chat's tools ask the orchestrator, which asks main with
 * an `app.updateRequest` event and waits for main's `system.updateDone`, as M6e's shortcuts do.
 */

export const UpdateChannel = z.enum(['stable', 'beta']);
export type UpdateChannel = z.infer<typeof UpdateChannel>;

export const UpdateSettings = z.object({
  /** On by default: 30 seconds after start, then every 4 hours. */
  autoCheck: z.boolean(),
  channel: UpdateChannel,
});
export type UpdateSettings = z.infer<typeof UpdateSettings>;

export const UpdatePhase = z.enum([
  /** This build can't update: no server URL, a development run, or a Linux package that can't update itself. */
  'unsupported',
  'idle',
  'checking',
  /** A newer version is listed; nothing is downloaded yet. */
  'available',
  'downloading',
  /** Downloaded and checked: "Restart to update". */
  'ready',
  'error',
]);
export type UpdatePhase = z.infer<typeof UpdatePhase>;

export const UpdateStatus = z.object({
  phase: UpdatePhase,
  currentVersion: z.string(),
  /** The newer version, once one is found. */
  version: z.string().nullable(),
  /** Release notes, plain text or Markdown (rendered with no raw HTML). */
  notes: z.string().max(20000).nullable(),
  /** The download's size in bytes, when the feed says. */
  bytes: z.number().int().nonnegative().nullable(),
  /** 0–100 while downloading. */
  percent: z.number().min(0).max(100).nullable(),
  /**
   * Set when this system can't install the update itself (macOS until the app is signed with a Developer ID): the
   * installer's https URL, which Download opens in the browser instead.
   */
  manualUrl: z.string().nullable(),
  /** Why the phase is `unsupported` or `error`, or why a `ready` update didn't install, in words. */
  message: z.string().max(2000).nullable(),
  lastChecked: z.number().nullable(),
  settings: UpdateSettings,
});
export type UpdateStatus = z.infer<typeof UpdateStatus>;

/** What the restart would interrupt: it asks first when something runs. */
export const RestartCheck = z.object({ runs: z.number().int().nonnegative(), imports: z.number().int().nonnegative() });
export type RestartCheck = z.infer<typeof RestartCheck>;

/** The UI's methods on main. */
export const updatesAppApi = {
  'app.updates': { params: z.object({}), result: UpdateStatus },
  'app.updatesCheck': { params: z.object({}), result: UpdateStatus },
  /** Starts the background download, or opens `manualUrl` where the app can't update itself. */
  'app.updatesDownload': { params: z.object({}), result: UpdateStatus },
  /**
   * Quits and installs the downloaded update. Without `force`, it returns `busy` instead when runs or imports are
   * active, so the UI can ask first.
   */
  'app.updatesInstall': { params: z.object({ force: z.boolean().optional() }), result: z.object({ busy: RestartCheck.nullable() }) },
  'app.updatesSetSettings': { params: UpdateSettings.partial(), result: UpdateStatus },
} satisfies Contract;

export const UpdateAction = z.enum(['status', 'check', 'download', 'install', 'settings']);
export type UpdateAction = z.infer<typeof UpdateAction>;

/** The orchestrator asks main for one update action (from the chat); main answers with `system.updateDone`. */
export const UpdateRequest = z.object({
  requestId: z.string(),
  action: UpdateAction,
  /** For `settings`. */
  settings: UpdateSettings.partial().optional(),
});
export type UpdateRequest = z.infer<typeof UpdateRequest>;

/** The chat's methods on the orchestrator. Each waits for main's answer, so it reports what really happened. */
export const updatesApi = {
  'updates.status': { params: z.object({}), result: UpdateStatus },
  'updates.check': { params: z.object({}), result: UpdateStatus },
  'updates.download': { params: z.object({}), result: UpdateStatus },
  /** Restarts Halfdesk into the downloaded update. The chat asks the user to confirm first. */
  'updates.install': { params: z.object({}), result: UpdateStatus },
  'updates.setSettings': { params: UpdateSettings.partial(), result: UpdateStatus },
  /** What a restart would interrupt (main asks before "Restart to update"). */
  'updates.restartCheck': { params: z.object({}), result: RestartCheck },
  /** Main's answer to an `app.updateRequest` event. */
  'system.updateDone': {
    params: z.object({ requestId: z.string().min(1).max(100), error: z.string().max(2000).nullable(), status: UpdateStatus.nullable() }),
    result: z.object({}),
  },
} satisfies Contract;
export type UpdatesApi = typeof updatesApi;
