import { BrowserKind, SuiteId, type BrowserStatus } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { askFirst, type ChatToolHooks } from './tools';

/**
 * M10: the chat's side of Settings → Browser, the person's own browser for suites with `browser:`. Status, the setup
 * card (the stepper, with the secure token field: the token never passes through the chat), opening the extension's
 * pages, the test, and the browser and profile in use. Switching the profile (whose logins agents act with) and
 * forgetting the token follow the chat's ask level (M9's `askFirst`). A turn a dashboard's message started does none.
 */

export const ONLY_YOU_BROWSER = "Only you set up the browser: a dashboard's message can't. Ask in your own words, or use Settings → Browser.";

const SuiteParams = z.object({ suite: SuiteId.optional().describe("The suite it's for (its tab group's name). Default: this chat's suite.") });
const ProfilesParams = z.object({ browser: BrowserKind.describe('chrome (Google Chrome) or msedge (Microsoft Edge).') });
const ProfileParams = z.object({
  browser: BrowserKind.describe('chrome (Google Chrome) or msedge (Microsoft Edge).'),
  profile: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .describe('A profile folder from browser_profiles, such as "Default" or "Profile 1"; null for automatic: the profile the person browses with (the default).'),
});

const browserName = (browser: string) => (browser === 'msedge' ? 'Microsoft Edge' : 'Google Chrome');

/** What the agent gets: the state and what to do next, never the token. */
function forChat(status: BrowserStatus) {
  const next: Record<BrowserStatus['state'], string> = {
    'no-browser': `${browserName(status.browser)} isn't on this computer: pick the other browser (browser_set_profile) or install it.`,
    install: 'Step 1: install the Playwright extension (browser_setup shows the card; browser_open_store opens its store page).',
    connect: "Step 2: paste the extension's token into the secure field on the setup card (browser_setup). Never ask for it in the chat.",
    test: 'Step 3: test it (browser_test).',
    ready: 'Ready: suites can use the browser.',
    failed: 'The last test failed: show the setup card (browser_setup) to reconnect.',
  };
  return { ...status, browserName: browserName(status.browser), next: next[status.state] };
}

export function browserTools(hooks: ChatToolHooks): BridgeTool[] {
  const yours = () => {
    if (hooks.fromDashboard?.()) throw new Error(ONLY_YOU_BROWSER);
  };
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  const status = async () => (await hooks.call('browser.status', {})) as BrowserStatus;

  return [
    {
      name: 'browser_status',
      description:
        "Where the person's browser stands for suites that use it (browser: in suite.yaml): which browser and profile, whether the Playwright extension is installed, whether its token is saved (never the token itself), the last test, the setup state (no-browser, install, connect, test, ready, failed), what to do next, and the suites that use it.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        return forChat(await status());
      },
    },
    {
      name: 'browser_setup',
      description:
        "Shows the browser setup card in the chat: 1. install the Playwright extension, 2. connect it once (the person pastes its token into the card's secure field: it goes straight to the keychain, never through the chat), 3. test it. Call it when the person asks to set up or reconnect their browser, or when a browser tool says the browser isn't connected.",
      inputSchema: inputSchema(SuiteParams),
      async run(args) {
        const { suite } = parse(SuiteParams, 'browser_setup', args);
        yours();
        if (!hooks.browserSetup) throw new Error("This chat can't show the setup card: use Settings → Browser.");
        await hooks.browserSetup(suite ?? hooks.suiteId ?? null);
        const now = await status();
        return `Showed the setup card in the chat; it follows the setup live. ${forChat(now).next}`;
      },
    },
    {
      name: 'browser_open_store',
      description: "Opens the Playwright extension's Chrome Web Store page in the person's browser and profile, so they can click Add to Chrome (step 1).",
      inputSchema: inputSchema(z.object({})),
      async run() {
        yours();
        return forChat((await hooks.call('browser.openStore', {})) as BrowserStatus);
      },
    },
    {
      name: 'browser_open_manage',
      description:
        "Opens the extension's Manage clients page in the person's browser, which shows its token (step 2). They copy it into the secure field on the setup card (browser_setup), never into the chat.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        yours();
        return forChat((await hooks.call('browser.openManage', {})) as BrowserStatus);
      },
    },
    {
      name: 'browser_test',
      description: "Tests the connection (step 3): opens one tab in the suite's tab group in the person's browser. Answers with the result.",
      inputSchema: inputSchema(SuiteParams),
      async run(args) {
        const { suite } = parse(SuiteParams, 'browser_test', args);
        yours();
        const suiteId = suite ?? hooks.suiteId ?? undefined;
        return forChat((await hooks.call('browser.test', suiteId ? { suiteId } : {})) as BrowserStatus);
      },
    },
    {
      name: 'browser_profiles',
      description: "Lists a browser's profile folders (Default, Profile 1…), and in which the extension is installed. Folder names only.",
      inputSchema: inputSchema(ProfilesParams),
      async run(args) {
        return hooks.call('browser.profiles', parse(ProfilesParams, 'browser_profiles', args));
      },
    },
    {
      name: 'browser_set_profile',
      description:
        "Changes which browser and profile suites drive (its logins are the ones the agents act with). Depending on the person's ask level it runs at once (with Undo) or waits for their click on a card. Each profile has its own extension and token, so setup may start again.",
      inputSchema: inputSchema(ProfileParams),
      async run(args) {
        const params = parse(ProfileParams, 'browser_set_profile', args);
        yours();
        const before = await status();
        return askFirst(
          hooks,
          'browser.setProfile',
          params,
          {
            title: params.profile ? `Use ${browserName(params.browser)}, profile ${params.profile}` : `Use ${browserName(params.browser)}, the profile you browse with`,
            detail: "Suites that use your browser act with this profile's logins.",
          },
          () => ({ method: 'browser.setProfile', params: { browser: before.browser, profile: before.profile } }),
          'security',
        );
      },
    },
    {
      name: 'browser_forget',
      description:
        "Removes the extension's token from the keychain, so suites can't use the browser until it's connected again. Depending on the person's ask level it runs at once or waits for their click on a card.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        yours();
        return askFirst(
          hooks,
          'browser.forget',
          {},
          { title: 'Disconnect your browser', detail: "Removes the extension's token from your keychain. Suites that use your browser stop until you connect it again." },
          () => null,
          'keys',
        );
      },
    },
  ];
}
