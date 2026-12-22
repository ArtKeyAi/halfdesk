import { z } from 'zod';
import { orchestratorApi, orchestratorEvents, SystemInfo } from './orchestrator-api';
import { SuiteId, ShortId } from './suites';
import { SuiteShortcuts } from './desktop';
import { updatesAppApi, UpdateStatus } from './updates';
import { AppSettings, AppSettingsChange } from './app-settings';
import { MarketSlug } from './market';
import { transferAppApi } from './transfer';
import type { Contract, EventContract, EventOf } from './rpc';

/** What the UI can ask the app. The UI reaches the orchestrator only through this API. */

export const OrchestratorState = z.enum(['starting', 'running', 'stopping', 'stopped', 'failed']);
export type OrchestratorState = z.infer<typeof OrchestratorState>;

export const OrchestratorStatus = z.object({
  state: OrchestratorState,
  /** Set while the orchestrator is running. */
  info: SystemInfo.nullable(),
  /** Why it last stopped or failed to start. */
  error: z.string().nullable(),
  /** When the state last changed, in epoch milliseconds. */
  since: z.number(),
});
export type OrchestratorStatus = z.infer<typeof OrchestratorStatus>;

const {
  'system.shutdown': _shutdown,
  'system.info': _info,
  'system.resumed': _resumed,
  'system.desktopDone': _desktopDone,
  'system.updateDone': _updateDone,
  'system.settingsDone': _settingsDone,
  'system.importFiles': _importFiles,
  'system.filesDone': _filesDone,
  ...forwarded
} = orchestratorApi;

/** The orchestrator methods main forwards unchanged, checked against the same schema on both edges. */
export const forwardedApi = forwarded satisfies Contract;
export type ForwardedApi = typeof forwardedApi;

/** Settings → About: what main knows about the app and where it runs. */
export const AppAbout = z.object({
  version: z.string(),
  /** The commit this build was made from (short), baked in at build time; null when the build didn't know it. */
  commit: z.string().nullable(),
  electron: z.string(),
  chrome: z.string(),
  node: z.string(),
  platform: z.string(),
  arch: z.string(),
  /** The operating system's version, such as "10.0.26200". */
  osVersion: z.string(),
  /** Where suite folders live, an absolute path. Shown in About, never in the diagnostics. */
  suitesFolder: z.string(),
});
export type AppAbout = z.infer<typeof AppAbout>;

/** A suite's own `icon.png` (M6e), as a small PNG data URL for the AI Suites list. */
export const SuiteIconImage = z.object({ suiteId: SuiteId, image: z.string() });
export type SuiteIconImage = z.infer<typeof SuiteIconImage>;

export const appApi = {
  'app.settings': { params: z.object({}), result: AppSettings },
  /** M6e: puts the suite on the Desktop and in the Start menu (an app-menu entry on Linux, `~/Applications` on macOS). */
  'app.createShortcut': { params: z.object({ suiteId: SuiteId }), result: SuiteShortcuts },
  /** M6e: opens the suite in a window of its own, or brings that window to the front. */
  'app.openSuiteWindow': { params: z.object({ suiteId: SuiteId }), result: z.object({}) },
  /** M6e: shows Halfdesk's main window, on a suite when given one (a suite window's "Open in Halfdesk"). */
  /** Brings the main window up, on a suite, or (from a suite's own window) on Environment. */
  'app.openMainWindow': { params: z.object({ suiteId: SuiteId.optional(), page: z.literal('environment').optional() }), result: z.object({}) },
  'app.setSettings': { params: AppSettingsChange, result: AppSettings },
  'app.about': { params: z.object({}), result: AppAbout },
  /** The suites that ship their own `icon.png`, each as a small image. The others show their initial (M6e). */
  'app.suiteIcons': { params: z.object({}), result: z.array(SuiteIconImage) },
  /** Quits Halfdesk: closing the window only hides it in the tray (M6). */
  'app.quit': { params: z.object({}), result: z.object({}) },
  // M8: Halfdesk's own updates, run by main.
  ...updatesAppApi,
  'orchestrator.status': { params: z.object({}), result: OrchestratorStatus },
  'orchestrator.restart': { params: z.object({}), result: OrchestratorStatus },
  /** Opens a file or folder with the system's app. Only paths inside the suites folder. */
  'files.open': { params: z.object({ path: z.string().min(1) }), result: z.object({}) },
  /** Shows a file or folder in Explorer, Finder or the file manager. Only paths inside the suites folder. */
  'files.reveal': { params: z.object({ path: z.string().min(1) }), result: z.object({}) },
  /** The system's folder picker. Null when the user cancels. */
  'files.pickFolder': { params: z.object({ title: z.string().max(200) }), result: z.object({ path: z.string().nullable() }) },
  /** The system's file picker, for an import source (a SKILL.md, a recipe, a `.zip`). Null when the user cancels. */
  'files.pickFile': {
    params: z.object({ title: z.string().max(200), extensions: z.array(z.string().regex(/^[a-z0-9]{1,10}$/)).max(20) }),
    result: z.object({ path: z.string().nullable() }),
  },
  /**
   * M6d: the system's save dialog, for an export (`<name>.dsuite`). Null when the user cancels. `files.reveal` may then
   * show the chosen file, wherever it is.
   */
  'files.pickSave': {
    params: z.object({
      title: z.string().max(200),
      name: z.string().min(1).max(200),
      extensions: z.array(z.string().regex(/^[a-z0-9]{1,10}$/)).max(20),
    }),
    result: z.object({ path: z.string().nullable() }),
  },
  // Files from outside a suite (2026-12-03): a dashboard's import and export, through the app's own dialogs.
  ...transferAppApi,
  /** Mounts a suite's dashboard: a `dashboard://<token>/` URL that serves only that suite's dashboard. */
  'dashboards.mount': { params: z.object({ suiteId: SuiteId, suggestionId: ShortId.optional(), reviewId: ShortId.optional() }), result: z.object({ url: z.string() }) },
  /** Forgets a mounted dashboard's token. */
  'dashboards.unmount': { params: z.object({ url: z.string() }), result: z.object({}) },
  ...forwardedApi,
} satisfies Contract;
export type AppApi = typeof appApi;

export const appEvents = {
  'orchestrator.status': OrchestratorStatus,
  /** M8: the app's update status changed (a check, the download's progress, ready to restart). */
  'app.updates': UpdateStatus,
  /**
   * M8: a `halfdesk://suite/<slug>` link was opened (from the website): show that suite's marketplace page. Never installs.
   * `fromDownload`: the suite comes from the name of the file Halfdesk was downloaded as, so an unknown one is dropped
   * without a word.
   */
  'market.open': z.object({ slug: MarketSlug, fromDownload: z.boolean().optional() }),
  /** M8b: a `halfdesk://dev?folder=<path>` link (from `halfdesk open`): asks the user first; nothing imports or watches until they confirm. */
  'dev.open': z.object({ folder: z.string() }),
  ...orchestratorEvents,
} satisfies EventContract;
export type AppEvent = EventOf<typeof appEvents>;
