import { SuiteId, type McpServer, type SuiteSetup, type RequirementItem } from '@halfdesk/types';
import { z } from 'zod';
import { inputSchema, type BridgeTool } from '../bridge';
import { askFirst, type ChatToolHooks } from './tools';

/**
 * The chat's tools for connecting what a suite needs (import gaps, onboarding's parity): read the checklist, link an
 * MCP need to a shared server, set an item to "Run without it", link every match from Halfdesk, and sign in to a
 * server (behind a confirm card). Keys go through `keys_set`'s secure card. Linking and skipping are the user's call:
 * a turn a dashboard's message started is refused, here and in the service.
 */

export const ONLY_YOU_CONNECT = "Only you choose what a suite connects to or runs without: a dashboard's message can't. Ask in your own words, or use the suite's setup.";

const SuiteParams = z.object({ suite: SuiteId.describe('The suite id, from suites_list.') });
const LinkParams = SuiteParams.extend({
  need: z.string().min(1).max(64).describe('The MCP need, from suites_requirements (an mcp:<need> item).'),
  server: z.string().min(1).max(100).nullable().describe("A shared server's id or name, from mcp_list; null unlinks the need."),
});
const SkipParams = SuiteParams.extend({
  id: z.string().min(1).max(300).describe('The requirement id, from suites_requirements (mcp:tinyfish, key:EXA_API_KEY, tool:chrome).'),
  skip: z.boolean().describe('true runs without it (the steps are told it isn\'t connected); false undoes that.'),
});
const SignInParams = z.object({ server: z.string().min(1).max(100).describe("A shared server's id or name, from mcp_list (an oauth server).") });

/** A requirement as the chat's agent gets it: where it stands and what would meet it. */
const itemForChat = (item: RequirementItem) => ({
  id: item.id,
  title: item.title,
  why: item.why,
  required: item.required,
  state: item.state,
  ...(item.detail ? { detail: item.detail } : {}),
  fixes: item.fixes.map((fix) => (fix.target ? `${fix.label} (${fix.action}: ${fix.target})` : `${fix.label} (${fix.action})`)),
});

const setupForChat = (setup: SuiteSetup) => ({
  complete: setup.complete,
  mcp: (setup.mcp ?? []).map(({ name, linkedTo, bundled }) => ({ name, linkedTo, bundled })),
  keys: setup.keys.map(({ name, boundTo, stored }) => ({ name, boundTo, stored })),
  skip: setup.skip ?? [],
});

export function requirementTools(hooks: ChatToolHooks): BridgeTool[] {
  const fromDashboard = () => hooks.fromDashboard?.() ?? false;
  const parse = <T extends z.ZodType>(schema: T, name: string, args: unknown): z.infer<T> => {
    const parsed = schema.safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${name}:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
  };
  const yours = () => {
    if (fromDashboard()) throw new Error(ONLY_YOU_CONNECT);
  };
  /** A shared server by id or name. */
  async function serverOf(given: string): Promise<McpServer> {
    const servers = (await hooks.call('mcp.list', {})) as McpServer[];
    const found = servers.find((server) => server.id === given) ?? servers.find((server) => server.name === given.toLowerCase());
    if (!found) throw new Error(`There is no MCP server "${given}" in the app. Call mcp_list, or add one with mcp_add.`);
    return found;
  }
  return [
    {
      name: 'suites_requirements',
      description:
        "Lists what a suite needs before a run, in onboarding's order (MCP servers, keys, setup fields, tools, files and dependencies): each item's id, state (met, missing, skipped: run without it, warning: optional and missing), what's wrong, and the fixes to offer the user. A run with a missing item is refused.",
      inputSchema: inputSchema(SuiteParams),
      async run(args) {
        const { suite } = parse(SuiteParams, 'suites_requirements', args);
        return ((await hooks.call('suites.requirements', { suiteId: suite })) as RequirementItem[]).map(itemForChat);
      },
    },
    {
      name: 'suites_link_mcp',
      description:
        "Links one of a suite's MCP needs to a shared server from mcp_list (by id or name), when the user asks: steps then get that server under the need's name. server null unlinks it. Answers with the suite's links.",
      inputSchema: inputSchema(LinkParams),
      async run(args) {
        const { suite, need, server } = parse(LinkParams, 'suites_link_mcp', args);
        yours();
        const serverId = server === null ? null : (await serverOf(server)).id;
        return setupForChat((await hooks.call('suites.setSetup', { suiteId: suite, mcp: { [need]: serverId } })) as SuiteSetup);
      },
    },
    {
      name: 'suites_skip_requirement',
      description:
        "Sets one requirement of a suite to \"Run without it\" (skip true), when the user asks in their own words, or undoes it (false). Runs then start without it, and the steps are told it isn't connected.",
      inputSchema: inputSchema(SkipParams),
      async run(args) {
        const { suite, id, skip } = parse(SkipParams, 'suites_skip_requirement', args);
        yours();
        const setup = (await hooks.call('suites.setup', { suiteId: suite })) as SuiteSetup;
        const current = setup.skip ?? [];
        const next = skip ? [...new Set([...current, id])] : current.filter((item) => item !== id);
        return setupForChat((await hooks.call('suites.setSetup', { suiteId: suite, skip: next })) as SuiteSetup);
      },
    },
    {
      name: 'env_import_from_halfdesk',
      description:
        "Links every MCP need and key a suite is missing to a shared server or stored key with the same name already in Halfdesk (\"Import from Halfdesk\"), when the user asks. Answers with the suite's links; suites_requirements shows what's left.",
      inputSchema: inputSchema(SuiteParams),
      async run(args) {
        const { suite } = parse(SuiteParams, 'env_import_from_halfdesk', args);
        yours();
        return setupForChat((await hooks.call('env.importFromHalfdesk', { suiteId: suite })) as SuiteSetup);
      },
    },
    {
      name: 'mcp_sign_in',
      description:
        "Signs in to a shared MCP server that uses the browser sign-in (auth oauth), by id or name. It waits on a confirm card unless the user chose to be asked nothing (or always allows it); then the user signs in in their browser, and the app never sees a password. mcp_list shows signedIn once it's done.",
      inputSchema: inputSchema(SignInParams),
      async run(args) {
        const params = parse(SignInParams, 'mcp_sign_in', args);
        const server = await serverOf(params.server);
        if (server.auth !== 'oauth') throw new Error(`${server.name} doesn't use a browser sign-in. Its keys are set on the Environment page, or with keys_set.`);
        return askFirst(
          hooks,
          'mcp.signIn',
          { id: server.id },
          { title: `Sign in to ${server.title ?? server.name}`, detail: 'Your browser opens the server\'s own sign-in page. Halfdesk keeps the sign-in in the system keychain.' },
        );
      },
    },
  ];
}
