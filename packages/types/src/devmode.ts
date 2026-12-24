import { z } from 'zod';
import { DEV_LOG_TYPES, DevConsoleEntry, DevLogEntry, type DevLogType } from './devlog';
import { ImportId, ImportInfo } from './imports';
import { RunId, SuiteId } from './suites';
import type { Contract } from './rpc';

/**
 * M8b: the app's developer mode. For a suite imported from a folder on this computer, the app watches that folder and
 * pulls each save in through the update job ("Update from source"), with no agent. A save that changes the pinned
 * safety settings, or adds a key or an MCP server, waits in the import review for the user's click. While it's on, the
 * app writes the developer log (`devlog.ts`, `source: "app"`) into the developer's project.
 */

export const DevLogTypeName = z.enum(DEV_LOG_TYPES as [DevLogType, ...DevLogType[]]);

export const DevStatus = z.object({
  suiteId: SuiteId,
  /** Imported from a folder on this computer, so there is a folder to watch. */
  available: z.boolean(),
  on: z.boolean(),
  /** The source folder; null when the suite didn't come from a folder. */
  folder: z.string().nullable(),
  /** The app's log: `<project>/.halfdesk-dev/app-log.jsonl`. Null when not available. */
  logPath: z.string().nullable(),
  /** A save waiting in the import review for the user's click, and why. */
  waiting: z.object({ importId: ImportId, reason: z.string() }).nullable(),
  /** Saves waiting for a run that is going (a suite never changes under its own run), and why: they come in when it ends. */
  held: z.object({ runId: RunId, reason: z.string() }).nullable(),
  /** A save is being pulled in now. */
  pulling: z.boolean(),
});
export type DevStatus = z.infer<typeof DevStatus>;

/**
 * The SDK calls the app answers itself, never the orchestrator: opening a folder file, the approval sheet, Connect, and files
 * from outside the suite (2026-12-03), which go through main's Open and Save dialogs.
 */
export const HOST_SDK_METHODS = [
  'files.open',
  'files.reveal',
  'approvals.show',
  'connect.show',
  'setup.open',
  'files.import',
  'files.importDropped',
  'files.export',
  'files.openExported',
  'files.revealExported',
] as const;
export type HostSdkMethod = (typeof HOST_SDK_METHODS)[number];

/** What the renderer reports for a frame in developer mode: its console, its uncaught errors, and the calls it answers itself. */
export const DevFrameLog = z.discriminatedUnion('type', [
  z.object({ type: z.literal('console'), level: DevConsoleEntry.shape.level, message: z.string().max(2000) }),
  z.object({ type: z.literal('error'), message: z.string().max(4000), stack: z.string().max(20000).nullable() }),
  z.object({
    type: z.literal('call'),
    method: z.enum(HOST_SDK_METHODS),
    params: z.unknown(),
    ok: z.boolean(),
    error: z.string().max(4000).nullable(),
    ms: z.number().nonnegative(),
  }),
]);
export type DevFrameLog = z.infer<typeof DevFrameLog>;

const suite = z.object({ suiteId: SuiteId });

export const devApi = {
  'dev.status': { params: suite, result: DevStatus },
  /** Watches the suite's source folder and pulls each save in. It pulls the folder in now too (again each time it's called while on). */
  'dev.start': { params: suite, result: DevStatus },
  /** Stops watching and logging. The suite stays as it is. */
  'dev.stop': { params: suite, result: DevStatus },
  /** The log's last entries (newest last), of the given types. */
  'dev.log': {
    params: z.object({ suiteId: SuiteId, types: z.array(DevLogTypeName).optional(), tail: z.number().int().min(1).max(1000).optional() }),
    result: z.object({ path: z.string().nullable(), entries: z.array(DevLogEntry) }),
  },
  /** Opens the Developer panel on the suite's dashboard in the app (the chat's way there). Developer mode must be on. */
  'dev.show': { params: suite, result: z.object({}) },
  /** The renderer's part of the log (a frame in developer mode). Ignored while developer mode is off. App only. */
  'dev.frameLog': { params: z.object({ suiteId: SuiteId, entry: DevFrameLog }), result: z.object({}) },
  /**
   * The `halfdesk://dev?folder=` link, after the user's confirm: developer mode on the installed suite whose source is
   * that folder, or an import of it (the review first) that turns developer mode on once accepted.
   */
  'dev.openFolder': {
    params: z.object({ folder: z.string().min(1).max(4096) }),
    result: z.object({ suiteId: SuiteId.nullable(), import: ImportInfo.nullable() }),
  },
} satisfies Contract;

export const devEvents = {
  /** A suite's developer mode changed: on or off, pulling, or a save waiting for a click. */
  'dev.changed': DevStatus,
  /** A new log entry, as written (key values removed). */
  'dev.entry': z.object({ suiteId: SuiteId, entry: DevLogEntry }),
  /** Open the Developer panel on this suite's dashboard (`dev.show`, from the chat). */
  'dev.show': z.object({ suiteId: SuiteId }),
};
