import { BROWSER_NAMES, BrowserKind, SuiteId, type BrowserStatus } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { askFirst, type ChatToolHooks } from './tools';

/**
 * M10, M12: the chat's side of Settings → Browser, the person's own browser for suites with `browser:`. Status, the
 * setup card (the stepper: install Halfdesk's extension, which pairs with the app by itself, then test it), opening the
 * extension's pages, the test, and the browser and profile in use. Nothing is copied: the connection code is only a
 * fallback the person pastes into the card's own field in the app, never the chat (no tool here takes one). Switching
 * the profile (whose logins agents act with) and forgetting the code follow the chat's ask level (M9's `askFirst`). A
 * turn a dashboard's message started does none.
 */

export const ONLY_YOU_BROWSER = "Only you set up the browser: a dashboard's message can't. Ask in your own words, or use Settings → Browser.";

const SuiteParams = z.object({ suite: SuiteId.optional().describe("The suite it's for (its tab group's name). Default: this chat's suite.") });
const KINDS = 'chrome (Google Chrome), msedge (Microsoft Edge) or brave (Brave).';
const ProfilesParams = z.object({ browser: BrowserKind.describe(KINDS) });
const ProfileParams = z.object({
  browser: BrowserKind.nullable().describe(`${KINDS} null for automatic: the system's default browser when Halfdesk supports it (the default).`),
  profile: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .describe('A profile folder from browser_profiles, such as "Default" or "Profile 1"; null for automatic: the profile the person browses with (the default). Naming one keeps the browser in use.'),
});

const browserName = (browser: BrowserKind) => BROWSER_NAMES[browser];

/** What the agent gets: the state and what to do next, never a code. */
function forChat(status: BrowserStatus) {
  const next: Record<BrowserStatus['state'], string> = {
    'no-browser': `${browserName(status.browser)} isn't on this computer: pick another browser (browser_set_profile) or install one.`,
    install: status.install.storeWaiting
      ? "Halfdesk's browser extension is waiting for Chrome Web Store approval, so there's nothing to add yet: suites work without the browser until then. Don't ask the person to install it; browser_setup shows the card, which says so and ticks itself off if they load the extension by hand."
      : "Step 1: install Halfdesk's browser extension; it pairs with Halfdesk by itself, nothing to copy (browser_setup shows the card; browser_open_store opens the page to add it).",
    test: 'Connected: suites can use the browser. Step 2: test it (browser_test) to see a tab open in its group.',
    ready: 'Ready: suites can use the browser.',
    failed: "The last connection failed: show the setup card (browser_setup) so the person can check the extension is on, then test it (browser_test).",
  };
  const unsupported = status.pick === null && status.systemDefault && !status.systemDefault.kind ? status.systemDefault.name ?? 'The default browser' : null;
  return {
    ...status,
    browserName: browserName(status.browser),
    ...(unsupported ? { note: `${unsupported} is the person's default browser, which Halfdesk can't use: it uses ${browserName(status.browser)}.` } : {}),
    next: next[status.state],
  };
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
        "Where the person's browser stands for suites that use it (browser: in suite.yaml): which browser and profile (automatic: the system's default browser when Halfdesk supports it), whether Halfdesk's extension is installed and paired, whether a fallback connection code is saved (never the code itself), the last test, the setup state (no-browser, install, test, ready, failed), what to do next, and the suites that use it.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        return forChat(await status());
      },
    },
    {
      name: 'browser_setup',
      description:
        "Shows the browser setup card in the chat: 1. install Halfdesk's browser extension (it pairs with Halfdesk by itself: nothing to copy), 2. test it. Call it when the person asks to set up or reconnect their browser, or when a browser tool says the browser isn't connected; then wait for them to finish it before you use the browser again. Never ask for a code in the chat.",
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
      description:
        "Step 1: opens Halfdesk's browser extension's store page (Add to Chrome, Edge or Brave) in the person's browser and profile. While it isn't published, or waits for the store's approval, this refuses: the setup card says what to do.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        yours();
        return forChat((await hooks.call('browser.openStore', {})) as BrowserStatus);
      },
    },
    {
      name: 'browser_open_manage',
      description:
        "The fallback, only when the extension doesn't pair by itself (a policy blocks it): opens the extension's own page in the person's browser, which shows its connection code. They paste it into the setup card's \"Use a connection code instead\" field in Halfdesk (browser_setup), never into the chat.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        yours();
        return forChat((await hooks.call('browser.openManage', {})) as BrowserStatus);
      },
    },
    {
      name: 'browser_test',
      description: "Tests the connection (step 2): opens one tab in the suite's tab group in the person's browser. Answers with the result.",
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
        "Changes which browser and profile suites drive (its logins are the ones the agents act with). Depending on the person's ask level it runs at once (with Undo) or waits for their click on a card. The extension must be installed in that profile too, so setup may start again.",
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
            title: !params.browser
              ? params.profile
                ? `Use profile ${params.profile}`
                : 'Use your default browser'
              : params.profile
                ? `Use ${browserName(params.browser)}, profile ${params.profile}`
                : `Use ${browserName(params.browser)}, the profile you browse with`,
            detail: "Suites that use your browser act with this profile's logins.",
          },
          () => ({ method: 'browser.setProfile', params: { browser: before.pick, profile: before.profile } }),
          'security',
        );
      },
    },
    {
      name: 'browser_forget',
      description:
        "Removes the saved connection code (the fallback) from the keychain. An extension that pairs by itself stays connected. Depending on the person's ask level it runs at once or waits for their click on a card.",
      inputSchema: inputSchema(z.object({})),
      async run() {
        yours();
        return askFirst(
          hooks,
          'browser.forget',
          {},
          { title: 'Forget the connection code', detail: 'Removes the connection code from your keychain. If the extension pairs by itself, suites keep using your browser.' },
          () => null,
          'keys',
        );
      },
    },
  ];
}
