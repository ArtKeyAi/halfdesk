import { ServiceId, SuiteId, type SuiteService } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import type { ChatToolHooks } from './tools';

/**
 * M11 just in time, the chat's side: what a suite's services are and how each is connected, and the connect card in
 * the chat (sign in first, the key in its secure field: never through the chat), shown when the person asks or when
 * the work needs a service that isn't connected. The card follows the service live; the agent hears when it's done.
 */

const SuiteParams = z.object({ suite: SuiteId.optional().describe("The suite. Default: this chat's suite.") });
const ConnectParams = SuiteParams.extend({ service: ServiceId.describe('The service id, from services_list (for example elevenlabs).') });

/** What the agent gets: the service and how it's connected, never a key value. */
const forChat = (service: SuiteService) => ({
  id: service.id,
  title: service.title,
  connected: service.via !== null,
  via: service.via,
  account: service.account,
  signIn: service.signIn !== null,
  key: service.key ? service.key.fields.map((field) => field.title) : null,
  /** Its command-line tool (clis_status, clis_install, clis_sign_in). */
  cli: service.cli ? { command: service.cli.command, title: service.cli.title, installed: service.cli.installed, signedIn: service.cli.signedIn, account: service.cli.account } : null,
  later: service.later,
  usedBy: service.usedBy,
});

export function servicesTools(hooks: ChatToolHooks): BridgeTool[] {
  const suiteOf = (given: string | undefined): string => {
    const suiteId = given ?? hooks.suiteId ?? null;
    if (!suiteId) throw new Error('Name the suite (suite): this is the app chat.');
    return suiteId;
  };
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  const list = async (suiteId: string) => (await hooks.call('services.list', { suiteId })) as SuiteService[];

  return [
    {
      name: 'services_list',
      description:
        "A suite's services (services: in suite.yaml, merged with the catalog) and how each is connected now: by its MCP sign-in, by its key, by its command-line tool installed and signed in (cli), or not yet (never a key's value). A run that needs one that isn't connected waits for it on its own and asks the person in a popup.",
      inputSchema: inputSchema(SuiteParams),
      async run(args) {
        const { suite } = parse(SuiteParams, 'services_list', args);
        return (await list(suiteOf(suite))).map(forChat);
      },
    },
    {
      name: 'services_connect',
      description:
        "Shows the connect card for one service in the chat: its command-line tool's Install and Sign in when the suite uses one, else Sign in with <service> when it has one, else its key page, short steps and the secure field (the key goes straight to the keychain, never through the chat; never ask for it in words). Call it when the person asks to connect a service, or when what they asked needs one that isn't connected. Then wait: don't work around it or use another service.",
      inputSchema: inputSchema(ConnectParams),
      async run(args) {
        const { suite, service } = parse(ConnectParams, 'services_connect', args);
        if (hooks.fromDashboard?.()) throw new Error("Only you connect services: a dashboard's message can't. Ask in your own words.");
        const suiteId = suiteOf(suite);
        const found = (await list(suiteId)).find((item) => item.id === service);
        if (!found) throw new Error(`This suite has no service "${service}": services_list has them.`);
        if (found.via) return `${found.title} is already connected${found.account ? ` as ${found.account}` : ''}.`;
        if (!hooks.connectCard) throw new Error("This chat can't show the connect card: use the suite's Continue setup.");
        await hooks.connectCard(suiteId, service);
        return `Showed the ${found.title} connect card in the chat; it follows the service live. Wait for the person to connect it, then go on.`;
      },
    },
  ];
}
