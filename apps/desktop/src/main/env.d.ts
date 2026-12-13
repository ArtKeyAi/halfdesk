/** Build-time settings that electron-vite writes into main from the build's environment (`MAIN_VITE_*`). */
interface ImportMetaEnv {
  /** The server for updates and the marketplace (M8): `.env.production` sets the real one for release builds. */
  readonly MAIN_VITE_SERVER_URL?: string;
  /** `updatetest`: the update-test build (M8), isolated from the user's own Halfdesk. */
  readonly MAIN_VITE_FLAVOUR?: string;
  /** `1` when the macOS build is signed with a Developer ID, so Squirrel.Mac can install updates. */
  readonly MAIN_VITE_MAC_SIGNED?: string;
}

/** The short commit the build was made from (`electron.vite.config.ts`), or '' when git wasn't there. */
declare const __HALFDESK_COMMIT__: string;

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
