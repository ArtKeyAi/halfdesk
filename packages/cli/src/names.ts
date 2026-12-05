/**
 * Every public name the developer kit uses, in one place: "Halfdesk" is a working name, so a rename is this file and
 * the package's `name` (written from `CLI_NAME` when the package is staged).
 */

/** The npm package and its command. */
export const CLI_NAME = 'halfdesk';
/** The app, as people read it. */
export const APP_NAME = 'Halfdesk';
/** The app's deep-link scheme (`halfdesk://dev?folder=…`). */
export const DEEP_LINK_SCHEME = 'halfdesk';
/** The import name every dashboard uses for the SDK; the app's compiler allows only this one. */
export const SDK_IMPORT = '@halfdesk/dashboard';
/** The skill's folder name under `.claude/skills/` and `.agents/skills/`. */
export const SKILL_NAME = 'halfdesk-suite';
/** Where `halfdesk publish` sends a suite for review (`POST /v1/submissions`), as the app does. */
export const SERVER_URL = 'https://api.halfdesk.io';
/** The developer kit's own folder in a project: the dev log, the scratch copy, the type check's config. Git-ignored. */
export const DEV_DIR = '.halfdesk-dev';
