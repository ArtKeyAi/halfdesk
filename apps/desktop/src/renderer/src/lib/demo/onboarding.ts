import {
  AGENT_PROGRAMS,
  RpcError,
  ToolId,
  type AgentServerMatch,
  type AppApi,
  type ConfigAgent,
  type ImportReview,
  type McpFind,
  type McpProposal,
  type McpServer,
  type McpTransport,
  type MethodName,
  type Params,
  type SuiteSetup,
  type RequirementFix,
  type RequirementItem,
  type Result,
} from '@halfdesk/types';
import type { DemoContext, Handler } from './backend';
import { toolsFixture } from './fixtures';

/**
 * Development only: Connect (import gaps task 5, Connect round 2 task 4) in memory. Wraps the handlers registered
 * before it, so it registers last: `Object.assign(handlers, onboardingDemo(context, { ...handlers }))` in `backend.ts`.
 *
 * - Accepting an import whose review lists MCP needs (the blog review in `lib/demo/imports.ts`) gives that suite a
 *   plan: its needs, files switched off at accept, its helpers' dependencies, and the tools it declares.
 * - `suites.requirements` reads the plan, the suite's setup and keys (the imports demo), the shared servers and the
 *   keychain, and lists each item with its fixes in the order Connect offers them.
 * - Demo (round 2): DataForSEO comes from the source project (`studio`), Exa from Claude Code's `~/.claude.json`,
 *   TinyFish is found by the agent search and signs in (done 2.5 s after Sign in), bhived is found with a key slot and
 *   a "Get a key" page, and the search for SerpAPI finds nothing. The DataForSEO login key is already in Halfdesk;
 *   FFmpeg is missing and `helpers/` has no dependencies installed.
 *   (The review in `imports.ts` still says DataForSEO and TinyFish are in Halfdesk: that's round 1's story.)
 * - Worst case: 20 servers in four agents' config, searches that fail or propose a 200-character command, every fix
 *   failing with a long error, and sign-ins that never come back.
 * - A run (`runs.start`, `runs.task`) of a planned suite with something required missing is refused with
 *   `requirements_missing`, as the orchestrator does.
 */

type Method =
  | 'suites.requirements'
  | 'suites.setup'
  | 'suites.setSetup'
  | 'suites.installDeps'
  | 'imports.accept'
  | 'imports.includeFromSource'
  | 'env.importFromHalfdesk'
  | 'env.importFromSource'
  | 'env.agentServers'
  | 'env.importFromAgents'
  | 'mcp.list'
  | 'mcp.add'
  | 'mcp.remove'
  | 'mcp.test'
  | 'mcp.signIn'
  | 'mcp.signInCancel'
  | 'mcp.signOut'
  | 'mcp.probe'
  | 'mcp.find'
  | 'mcp.findGet'
  | 'mcp.findAccept'
  | 'mcp.findDiscard'
  | 'tools.install'
  | 'runs.start'
  | 'runs.task';
type Handlers = { [M in Method]: (params: Params<AppApi, M>) => Promise<Result<AppApi, M>> };

const day = 24 * 60 * 60_000;

interface Need {
  name: string;
  title: string;
  why: string | null;
  required: boolean;
  /** Met by the suite's own server (unless it was left out at accept). */
  bundled: boolean;
  /** The project above the folder has an entry for it: what importing it adds, and the keys it reads from `.env`. */
  source: { transport: McpTransport; keys: string[] } | null;
  /** The project's entry carries a key in its URL, so it can't be added for the user. */
  byHand: boolean;
  /** What "Look in Claude Code" finds for it (names only). */
  agents: AgentServerMatch[];
  /** What "Find it for me" proposes, or the sentence it fails with. */
  found: McpProposal | string;
}

interface Plan {
  name: string;
  /** The project the suite came from, as the source offer names it. */
  source: string;
  needs: Need[];
  links: Record<string, string | null>;
  /** Key names the project's `.env` has. */
  sourceKeys: Set<string>;
  tools: string[];
  files: Array<{ path: string; present: boolean }>;
  deps: Array<{ folder: string; installed: boolean }>;
  skip: string[];
  /** Worst case: every fix fails. */
  failing: boolean;
}

const failure =
  'Couldn’t finish: the orchestrator answered EACCES: permission denied, open \'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\suites\\wrst0009\\setup.json\'. Another program (often an antivirus scan or a synced folder) has the file open. Close it, then try again.';


export function onboardingDemo(context: DemoContext, base: Record<string, Handler>): Record<string, Handler> {
  const { sleep, fixture, emit } = context;
  const worst = fixture === 'worst';
  const now = Date.now();
  const callBase = <M extends MethodName<AppApi>>(method: M, params: Params<AppApi, M>) =>
    (base[method] as unknown as (params: Params<AppApi, M>) => Promise<Result<AppApi, M>>)(params);

  const plans = new Map<string, Plan>();
  /** Servers this demo adds to the Environment page's list, and the sign-in state of every OAuth server. */
  let extra: McpServer[] = fixture === 'empty' ? [] : seededServers(worst, now);
  const signedIn = new Set<string>();
  const signingIn = new Set<string>();
  const tools = new Map(toolsFixture(fixture === 'empty' ? 'demo' : fixture).map((tool) => [tool.id as string, tool.found]));
  const finds = new Map<string, { find: McpFind; timers: ReturnType<typeof setTimeout>[] }>();
  let findCount = 0;

  async function serverList(): Promise<McpServer[]> {
    const listed = [...(await callBase('mcp.list', {})), ...extra];
    return listed.map((server) => ({
      ...server,
      ...(server.auth === 'oauth' ? { signedIn: signedIn.has(server.id) } : {}),
      usedBy: [...plans.entries()].flatMap(([suiteId, plan]) => {
        const needs = Object.entries(plan.links).filter(([, id]) => id === server.id).map(([name]) => name);
        return needs.length > 0 ? [{ suiteId, name: plan.name, needs }] : [];
      }),
    }));
  }
  const changed = async () => emit({ name: 'mcp.changed', payload: await serverList() });

  async function keyNames(): Promise<Set<string>> {
    const keys = (await context.request('keys.list', {})) as Array<{ name: string }>;
    return new Set(keys.map((key) => key.name));
  }

  /** Adds a server to Halfdesk's list (in memory) and links it to the need. */
  function addServer(plan: Plan, need: string, server: Omit<McpServer, 'addedAt'>): McpServer {
    const added: McpServer = { ...server, addedAt: Date.now() };
    extra = [...extra.filter((each) => each.id !== added.id && each.name !== added.name), added];
    plan.links[need] = added.id;
    return added;
  }

  const skipFix: RequirementFix = { action: 'skip', label: 'Run without it', target: null };

  async function requirementsOf(suiteId: string): Promise<RequirementItem[]> {
    const plan = plans.get(suiteId);
    const [setup, detail, stored, servers] = await Promise.all([
      callBase('suites.setup', { suiteId }),
      callBase('suites.get', { suiteId }),
      keyNames(),
      serverList(),
    ]);
    const items: RequirementItem[] = [];
    const add = (item: Omit<RequirementItem, 'state'> & { met: boolean }) => {
      const { met, ...rest } = item;
      const skipped = !met && (plan?.skip.includes(item.id) ?? false);
      items.push({ ...rest, state: met ? 'met' : skipped ? 'skipped' : item.required ? 'missing' : 'warning', detail: skipped ? null : item.detail });
    };

    for (const need of plan?.needs ?? []) {
      const id = `mcp:${need.name}`;
      const row = { id, kind: 'mcp' as const, name: need.name, title: need.title, why: need.why, required: need.required };
      if (need.bundled) {
        add({ ...row, met: true, detail: 'Its own server', fixes: [] });
        continue;
      }
      const linked = servers.find((server) => server.id === plan!.links[need.name]);
      if (linked) {
        // A key in place of the sign-in counts too (the demo's reading: the orchestrator would use it instead).
        const keyInstead = linked.auth === 'oauth' && typeof need.found !== 'string' ? (need.found.slots[0]?.name ?? null) : null;
        const needsSignIn = linked.auth === 'oauth' && !linked.signedIn && !(keyInstead && stored.has(keyInstead));
        // A key the linked server reads that isn't in the keychain yet (a found server added before its key).
        const unbound = needsSignIn ? null : (boundKeys(linked.transport).find((key) => !stored.has(key)) ?? null);
        const fixes: RequirementFix[] = needsSignIn
          ? [{ action: 'signIn', label: 'Sign in', target: linked.id }, ...(keyInstead ? [{ action: 'pasteKey' as const, label: 'Paste key', target: keyInstead }] : []), skipFix]
          : unbound
            ? [{ action: 'pasteKey', label: 'Paste key', target: unbound }, ...(need.required ? [skipFix] : [])]
            : [];
        add({
          ...row,
          met: !needsSignIn && !unbound,
          detail: needsSignIn
            ? `Linked to ${linked.title ?? linked.name}, not signed in`
            : unbound
              ? `Added ${linked.title ?? linked.name}; ${unbound} isn’t in your keychain yet`
              : `Uses ${linked.title ?? linked.name} from Halfdesk`,
          fixes,
        });
        continue;
      }
      const same = servers.find((server) => server.name === need.name);
      const fixes: RequirementFix[] = [];
      if (same) fixes.push({ action: 'useShared', label: `Use ${same.title ?? same.name} from Halfdesk`, target: same.id });
      if (need.source && !need.byHand) fixes.push({ action: 'importSource', label: `Import from ${plan!.source}`, target: null });
      fixes.push(
        worst
          ? { action: 'importAgent', label: 'Look in Claude Code, Codex, OpenCode and Antigravity', target: null }
          : { action: 'importAgent', label: 'Look in Claude Code', target: 'claude' },
      );
      fixes.push({ action: 'find', label: 'Find it for me', target: null });
      fixes.push({ action: 'registry', label: 'Find in MCP Registry', target: null });
      if (need.required) fixes.push(skipFix);
      add({
        ...row,
        met: false,
        detail: need.byHand ? 'Add by hand: the project’s entry carries a key in its URL' : same ? 'Not linked' : need.source ? 'In the project, not in Halfdesk' : 'Not connected',
        fixes,
      });
    }

    for (const key of setup.keys) {
      const fixes: RequirementFix[] = [];
      if (!key.stored && stored.has(key.name)) fixes.push({ action: 'useShared', label: `Use ${key.name} from Halfdesk`, target: key.name });
      if (!key.stored && plan?.sourceKeys.has(key.name)) fixes.push({ action: 'importSource', label: `Import from ${plan.source}`, target: null });
      fixes.push({ action: 'pasteKey', label: 'Paste key', target: key.name });
      if (key.required) fixes.push(skipFix);
      add({
        id: `key:${key.name}`,
        kind: 'key',
        name: key.name,
        title: key.title,
        why: key.description,
        required: key.required,
        met: key.stored,
        detail: key.stored ? `Uses ${key.boundTo} from your keychain` : key.boundTo ? `${key.boundTo} isn’t in your keychain any more` : 'Not in your keychain yet',
        fixes,
      });
    }

    for (const field of setup.fields.filter((each) => each.required)) {
      const value = setup.values[field.id];
      const filled = value !== undefined && value !== '';
      add({
        id: `setup:${field.id}`,
        kind: 'setup',
        name: field.id,
        title: field.title,
        why: field.description,
        required: true,
        met: filled,
        detail: filled ? (typeof value === 'boolean' ? (value ? 'On' : 'Off') : String(value)) : 'Not filled in',
        fixes: [{ action: 'fill', label: 'Fill in', target: field.id }],
      });
    }

    for (const tool of plan?.tools ?? detail.declares.requirements.tools) {
      const known = ToolId.safeParse(tool).success;
      const found = known ? (tools.get(tool) ?? true) : !worst;
      add({
        id: `tool:${tool}`,
        kind: 'tool',
        name: tool,
        title: toolTitle(tool),
        why: tool === 'ffmpeg' ? 'Makes the WebP versions of the header images' : null,
        required: true,
        met: found,
        detail: found ? 'Installed' : 'Not installed',
        fixes: [...(known ? [{ action: 'install' as const, label: 'Install', target: tool }] : []), skipFix],
      });
    }

    for (const file of plan?.files ?? []) {
      add({
        id: `file:${file.path}`,
        kind: 'file',
        name: file.path,
        title: file.path,
        why: 'Switched off when it was added; a step reads it',
        required: true,
        met: file.present,
        detail: file.present ? 'In the folder' : 'Not in the folder',
        fixes: [{ action: 'include', label: 'Include from source', target: file.path }, skipFix],
      });
    }

    for (const deps of plan?.deps ?? []) {
      add({
        id: `deps:${deps.folder}`,
        kind: 'deps',
        name: deps.folder,
        title: `Dependencies in ${deps.folder}`,
        why: 'The helpers import packages that aren’t installed',
        required: true,
        met: deps.installed,
        detail: deps.installed ? 'Installed' : 'Not installed (npm install --ignore-scripts)',
        fixes: [{ action: 'install', label: 'Install dependencies', target: deps.folder }, skipFix],
      });
    }
    return items;
  }

  async function setupOf(suiteId: string): Promise<SuiteSetup> {
    const setup = await callBase('suites.setup', { suiteId });
    const plan = plans.get(suiteId);
    if (!plan) return setup;
    return {
      ...setup,
      mcp: plan.needs.map((need) => ({ name: need.name, title: need.title, why: need.why, required: need.required, linkedTo: plan.links[need.name] ?? null, bundled: need.bundled })),
      skip: [...plan.skip],
    };
  }

  const fail = async (): Promise<never> => {
    await sleep(500);
    throw new Error(failure);
  };

  function planOf(review: ImportReview, include: string[] | undefined, leaveOut: string[]): Plan {
    const off = new Set((review.outside ?? []).filter((file) => include && !include.includes(file.to)).map((file) => file.to));
    const reviewNeeds = review.mcpNeeds ?? [];
    let unmet = 0;
    const needs = reviewNeeds.map((item, index): Need => {
      const bundled = item.metBy === 'bundled' && !leaveOut.includes(item.name);
      const title = item.title ?? item.name;
      // The worst case's agent servers go to the needs nothing in Halfdesk meets yet.
      const at = bundled || item.metBy === 'shared' ? -1 : unmet++;
      if (!worst) {
        const story = demoNeed(item.name);
        return { name: item.name, title, why: item.why, required: item.required, bundled, byHand: item.name === 'serpapi', ...story };
      }
      return {
        name: item.name,
        title,
        why: item.why,
        required: item.required,
        bundled,
        source: item.sourceEntry ? { transport: { type: 'http', url: `https://${item.name}.example.com/mcp`, headers: {} }, keys: item.sourceEntry.slots } : null,
        byHand: item.metBy === 'none' && item.sourceEntry !== null,
        agents: at >= 0 ? worstMatches(item.name, at) : [],
        found: worstFind(item.name, index),
      };
    });
    return {
      name: review.name,
      source: 'studio',
      needs,
      // The worst case starts linked to its OAuth servers, so each row asks for a sign-in that never comes back.
      links: worst ? Object.fromEntries(reviewNeeds.filter((item) => item.metBy === 'shared' && item.sharedServerId).map((item) => [item.name, item.sharedServerId])) : {},
      sourceKeys: new Set(['DATAFORSEO_LOGIN']),
      tools: review.requirements.tools,
      files: [
        ...(review.requirements.files ?? []).filter((path) => [...off].some((to) => path.startsWith(to))).map((path) => ({ path, present: false })),
        ...(worst ? Array.from({ length: 4 }, (_, i) => ({ path: `templates/${'a-template-with-a-long-name-'.repeat(i + 1)}${i}.md`, present: false })) : []),
      ],
      deps: [{ folder: 'helpers/', installed: false }],
      skip: [],
      failing: worst,
    };
  }

  /** Sends the search's next state; `mcp.findChanged` carries every change. */
  function setFind(id: string, change: Partial<McpFind>) {
    const entry = finds.get(id);
    if (!entry) return;
    entry.find = { ...entry.find, ...change };
    emit({ name: 'mcp.findChanged', payload: entry.find });
  }

  function findOf(id: string) {
    const entry = finds.get(id);
    if (!entry) throw new Error('That search is gone. Start it again.');
    return entry;
  }

  const handlers: Handlers = {
    'suites.requirements': async ({ suiteId }) => {
      await sleep(worst ? 700 : 250);
      return requirementsOf(suiteId);
    },
    'suites.setup': async ({ suiteId }) => setupOf(suiteId),
    'suites.setSetup': async (params) => {
      const plan = plans.get(params.suiteId);
      if (plan?.failing) return fail();
      if (params.values !== undefined || params.keys !== undefined) {
        await callBase('suites.setSetup', { suiteId: params.suiteId, values: params.values, keys: params.keys });
      } else {
        await sleep(300);
      }
      if (plan && params.mcp) Object.assign(plan.links, params.mcp);
      if (plan && params.skip) plan.skip = [...params.skip];
      if (params.mcp) void changed();
      return setupOf(params.suiteId);
    },
    'suites.installDeps': async ({ suiteId, folder }) => {
      await sleep(300);
      const plan = plans.get(suiteId);
      if (plan?.failing) {
        return { started: false, command: 'npm install --ignore-scripts', error: "Couldn't open a terminal window: wt.exe was not found (The system cannot find the file specified, os error 2)." };
      }
      // The terminal "finishes" a moment later; Connect reads it again when the window comes back into focus.
      setTimeout(() => {
        const deps = plan?.deps.find((each) => each.folder === folder);
        if (deps) deps.installed = true;
      }, 1500);
      return { started: true, command: `npm install --ignore-scripts (in ${folder})`, error: null };
    },
    'imports.accept': async (params) => {
      const info = await callBase('imports.get', { importId: params.importId });
      const detail = await callBase('imports.accept', params);
      if (info.review?.mcpNeeds) plans.set(detail.id, planOf(info.review, params.include, params.leaveOut ?? []));
      return detail;
    },
    'imports.includeFromSource': async ({ suiteId, paths }) => {
      const plan = plans.get(suiteId);
      if (plan?.failing) return fail();
      await sleep(600);
      for (const file of plan?.files ?? []) if (paths.includes(file.path)) file.present = true;
      return { included: paths, missing: [] };
    },
    'env.importFromHalfdesk': async ({ suiteId }) => {
      const plan = plans.get(suiteId);
      if (plan?.failing) return fail();
      await sleep(700);
      const servers = await serverList();
      for (const need of plan?.needs ?? []) {
        const same = servers.find((server) => server.name === need.name);
        if (same && !need.bundled && !plan!.links[need.name]) plan!.links[need.name] = same.id;
      }
      const setup = await callBase('suites.setup', { suiteId });
      const stored = await keyNames();
      const keys = Object.fromEntries(setup.keys.filter((key) => !key.stored && stored.has(key.name)).map((key) => [key.name, key.name]));
      if (Object.keys(keys).length > 0) await callBase('suites.setSetup', { suiteId, keys });
      void changed();
      return setupOf(suiteId);
    },
    'env.importFromSource': async ({ suiteId, items }) => {
      const plan = plans.get(suiteId);
      if (plan?.failing) return fail();
      await sleep(900);
      const imported: string[] = [];
      const missing: string[] = [];
      for (const id of items) {
        const [kind, name] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
        const need = plan?.needs.find((each) => each.name === name);
        if (kind === 'mcp' && need?.source && !need.byHand) {
          // The project's entry joins Halfdesk with its key slots filled from the project's .env.
          for (const key of need.source.keys) await context.request('keys.set', { name: key, value: 'demo-value', label: `Imported from ${plan!.source}` });
          addServer(plan!, name, { id: `srv_src_${name}`, name, title: need.title, registryName: null, transport: need.source.transport });
          imported.push(name, ...need.source.keys);
        } else if (kind === 'key' && plan?.sourceKeys.has(name)) {
          await context.request('keys.set', { name, value: 'demo-value', label: `Imported from ${plan.source}` });
          await callBase('suites.setSetup', { suiteId, keys: { [name]: name } });
          imported.push(name);
        } else {
          missing.push(name);
        }
      }
      void changed();
      return { imported, missing, setup: await setupOf(suiteId) };
    },
    'env.agentServers': async ({ suiteId, agent }) => {
      await sleep(worst ? 1200 : 600);
      const plan = plans.get(suiteId);
      if (!plan) return [];
      // Names only, for the needs nothing meets yet.
      return plan.needs
        .filter((need) => !need.bundled && !plan.links[need.name])
        .flatMap((need) => need.agents)
        .filter((match) => !agent || match.agent === agent);
    },
    'env.importFromAgents': async ({ suiteId, items }) => {
      const plan = plans.get(suiteId);
      if (plan?.failing) return fail();
      await sleep(900);
      const imported: string[] = [];
      const missing: string[] = [];
      for (const item of items) {
        const need = plan?.needs.find((each) => each.name === item.need);
        const match = need?.agents.find((each) => each.agent === item.agent && each.name === item.name);
        if (!plan || !need || !match) {
          missing.push(item.name);
          continue;
        }
        // Values go straight to the keychain; a server the user signed in to there gets Halfdesk's own sign-in.
        for (const slot of match.slots) await context.request('keys.set', { name: slot, value: 'demo-value', label: `Imported from ${AGENT_PROGRAMS[match.agent]}` });
        addServer(plan, item.need, {
          id: `srv_agent_${item.need}`,
          name: item.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 64) || item.need,
          title: need.title,
          registryName: null,
          transport: transportOf(match),
          ...(match.signIn ? { auth: 'oauth' as const } : {}),
        });
        imported.push(item.name, ...match.slots);
      }
      void changed();
      return { imported, missing, setup: await setupOf(suiteId) };
    },
    'mcp.list': async () => {
      await sleep(300);
      return serverList();
    },
    'mcp.add': async (params) => {
      const server = await callBase('mcp.add', params);
      void changed();
      return server;
    },
    'mcp.remove': async ({ id }) => {
      if (extra.some((server) => server.id === id)) {
        await sleep(300);
        extra = extra.filter((server) => server.id !== id);
      } else {
        await callBase('mcp.remove', { id });
      }
      signedIn.delete(id);
      for (const plan of plans.values()) for (const [need, linked] of Object.entries(plan.links)) if (linked === id) plan.links[need] = null;
      void changed();
      return {};
    },
    'mcp.test': async ({ id }) => {
      const server = (await serverList()).find((each) => each.id === id);
      if (server?.auth === 'oauth' && !server.signedIn) {
        await sleep(900);
        return { ok: false, tools: [], error: `${server.title ?? server.name} answered 401: it needs you to sign in.`, durationMs: 840, needsSignIn: true };
      }
      if (server && extra.some((each) => each.id === id)) {
        await sleep(900);
        return { ok: true, tools: [{ name: 'search', description: 'Searches the web.' }, { name: 'fetch_content', description: 'Fetches a page as text.' }], error: null, durationMs: 870 };
      }
      return callBase('mcp.test', { id });
    },
    'mcp.signIn': async ({ id }) => {
      await sleep(300);
      const server = (await serverList()).find((each) => each.id === id);
      if (!server || server.auth !== 'oauth') throw new Error('That server doesn’t use a sign-in.');
      const url = server.transport.type === 'http' ? `${new URL(server.transport.url).origin}/oauth/authorize?client_id=halfdesk-demo&code_challenge=…` : '';
      emit({ name: 'mcp.openUrl', payload: { url } });
      signingIn.add(id);
      // The worst case's browser never comes back: the row waits until it's cancelled.
      if (!worst) {
        setTimeout(() => {
          if (!signingIn.delete(id)) return;
          signedIn.add(id);
          void changed();
        }, 2500);
      }
      return { url };
    },
    'mcp.signInCancel': async ({ id }) => {
      await sleep(200);
      signingIn.delete(id);
      return {};
    },
    'mcp.signOut': async ({ id }) => {
      await sleep(300);
      signedIn.delete(id);
      void changed();
      return {};
    },
    'mcp.probe': async ({ url }) => {
      // The worst case's servers answer slowly and never offer a sign-in.
      await sleep(worst ? 2500 : 600);
      return { signIn: !worst && /tinyfish|linear|githubcopilot|notion/.test(url) };
    },
    'mcp.find': async ({ suiteId, need: name }) => {
      await sleep(250);
      const plan = plans.get(suiteId);
      const need = plan?.needs.find((each) => each.name === name);
      if (!plan || !need) throw new Error(`This suite has no MCP need called ${name}.`);
      // One search per need: a new one replaces the last.
      for (const [id, entry] of finds) {
        if (entry.find.suiteId === suiteId && entry.find.need === name && entry.find.status === 'searching') {
          entry.timers.forEach(clearTimeout);
          finds.delete(id);
        }
      }
      const id = `find_${++findCount}`;
      const find: McpFind = { id, suiteId, need: name, status: 'searching', progress: [], modelLabel: null, proposal: null, error: null, startedAt: Date.now() };
      const host = typeof need.found === 'string' ? `${name}.com` : (safeHost(need.found.source.url) ?? 'the vendor’s site');
      const steps: Array<[number, Partial<McpFind>]> = [
        [400, { modelLabel: worst ? 'GPT-5 mini (OpenAI subscription, ChatGPT plan, low effort, a long label for the worst case)' : 'GPT-5 mini' }],
        [900, { progress: [`Searching the MCP Registry for “${name}”`] }],
        [1800, { progress: [`Searching the MCP Registry for “${name}”`, `Reading ${host}`] }],
        [2600, { progress: [`Searching the MCP Registry for “${name}”`, `Reading ${host}`, 'Checking what it proposes'] }],
        [
          worst ? 5200 : 3400,
          typeof need.found === 'string' ? { status: 'failed', error: need.found } : { status: 'proposed', proposal: need.found },
        ],
      ];
      finds.set(id, { find, timers: steps.map(([at, change]) => setTimeout(() => setFind(id, change), at)) });
      return find;
    },
    'mcp.findGet': async ({ findId }) => {
      await sleep(120);
      return findOf(findId).find;
    },
    'mcp.findAccept': async ({ findId }) => {
      const entry = findOf(findId);
      const { proposal, suiteId, need } = entry.find;
      const plan = plans.get(suiteId);
      if (!proposal || entry.find.status !== 'proposed') throw new Error('There’s nothing to add: the search hasn’t proposed a server.');
      if (plan?.failing) return fail();
      await sleep(700);
      if (!plan) throw new Error('That suite was removed.');
      // A server that offers sign-in is added as `oauth`: its key headers stay out until the user picks a key instead.
      const transport: McpTransport = proposal.signIn && proposal.transport.type === 'http' ? { ...proposal.transport, headers: {} } : proposal.transport;
      const server = addServer(plan, need, {
        id: `srv_found_${need}`,
        name: proposal.name,
        title: proposal.title,
        registryName: proposal.source.registryName,
        transport,
        ...(proposal.signIn ? { auth: 'oauth' as const } : {}),
      });
      setFind(findId, { status: 'accepted' });
      void changed();
      return { server: (await serverList()).find((each) => each.id === server.id) ?? server, setup: await setupOf(suiteId) };
    },
    'mcp.findDiscard': async ({ findId }) => {
      await sleep(200);
      const entry = findOf(findId);
      entry.timers.forEach(clearTimeout);
      setFind(findId, { status: 'discarded' });
      return {};
    },
    'tools.install': async (params) => {
      const launch = await callBase('tools.install', params);
      if (launch.started) setTimeout(() => tools.set(params.id, true), 1500);
      return launch;
    },
    'runs.start': async (params) => {
      await refuseIfMissing(params.suiteId);
      return callBase('runs.start', params);
    },
    'runs.task': async (params) => {
      await refuseIfMissing(params.suiteId);
      return callBase('runs.task', params);
    },
  };

  async function refuseIfMissing(suiteId: string) {
    if (!plans.has(suiteId)) return;
    const missing = (await requirementsOf(suiteId)).filter((item) => item.required && item.state === 'missing');
    if (missing.length === 0) return;
    throw new RpcError(
      'requirements_missing',
      `${plans.get(suiteId)!.name} can’t start until these are connected: ${missing.map((item) => item.title).join(', ')}.`,
    );
  }

  return handlers as unknown as Record<string, Handler>;
}

function toolTitle(tool: string): string {
  return ({ ffmpeg: 'FFmpeg', chrome: 'Google Chrome', python: 'Python', node: 'Node.js' } as Record<string, string>)[tool] ?? tool;
}

/** The keys a server's transport reads from the keychain. */
function boundKeys(transport: McpTransport): string[] {
  const values = Object.values(transport.type === 'stdio' ? transport.env : transport.headers);
  return values.flatMap((value) => ('key' in value ? [value.key] : []));
}

function safeHost(url: string | null): string | null {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
}

/** What an agent's config entry becomes in Halfdesk, its values kept in the keychain under the slot names. */
function transportOf(match: AgentServerMatch): McpTransport {
  if (match.type === 'http') {
    return { type: 'http', url: match.target, headers: match.slots[0] && !match.signIn ? { 'x-api-key': { key: match.slots[0] } } : {} };
  }
  const [command = 'npx', ...args] = match.target.split(' ');
  return { type: 'stdio', command, args, env: Object.fromEntries(match.slots.map((slot) => [slot, { key: slot }])) };
}

/** The round-2 story for each of the blog's needs: where it comes from, and what the agent search turns up. */
function demoNeed(name: string): Pick<Need, 'source' | 'agents' | 'found'> {
  const nothing =
    'Searched the MCP Registry and serpapi.com. SerpAPI has no MCP server of its own, and the two community ones don’t have the rankings tool the steps call. Add one by hand if you have it.';
  switch (name) {
    case 'dataforseo':
      return {
        source: {
          transport: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', 'dataforseo-mcp-server'],
            env: { DATAFORSEO_USERNAME: { key: 'DATAFORSEO_LOGIN' }, DATAFORSEO_PASSWORD: { key: 'DATAFORSEO_PASSWORD' } },
          },
          keys: ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'],
        },
        agents: [],
        found: {
          name: 'dataforseo',
          title: 'DataForSEO',
          why: 'DataForSEO’s own MCP server, with the api_request tool the research step calls.',
          source: { kind: 'registry', registryName: 'com.dataforseo/mcp-server', url: 'https://dataforseo.com/model-context-protocol' },
          transport: { type: 'stdio', command: 'npx', args: ['-y', 'dataforseo-mcp-server'], env: { DATAFORSEO_USERNAME: { key: 'DATAFORSEO_LOGIN' }, DATAFORSEO_PASSWORD: { key: 'DATAFORSEO_PASSWORD' } } },
          slots: [
            { name: 'DATAFORSEO_LOGIN', description: 'Your API login.', required: true, howToGet: 'https://app.dataforseo.com/api-access' },
            { name: 'DATAFORSEO_PASSWORD', description: 'Your API password.', required: true, howToGet: 'https://app.dataforseo.com/api-access' },
          ],
          signIn: false,
          runsLocally: true,
          official: true,
        },
      };
    case 'exa':
      return {
        source: null,
        agents: [{ agent: 'claude', file: '~/.claude.json', name: 'exa', need: 'exa', type: 'http', target: 'https://mcp.exa.ai/mcp', slots: ['EXA_API_KEY'], signIn: false }],
        found: {
          name: 'exa',
          title: 'Exa',
          why: 'Exa’s hosted MCP server, with web_search_exa and web_fetch_exa.',
          source: { kind: 'registry', registryName: 'ai.exa/exa-mcp-server', url: 'https://docs.exa.ai/reference/exa-mcp' },
          transport: { type: 'http', url: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': { key: 'EXA_API_KEY' } } },
          slots: [{ name: 'EXA_API_KEY', description: 'An Exa API key.', required: true, howToGet: 'https://dashboard.exa.ai/api-keys' }],
          signIn: false,
          runsLocally: false,
          official: true,
        },
      };
    case 'tinyfish':
      return {
        source: null,
        agents: [],
        found: {
          name: 'tinyfish',
          title: 'TinyFish',
          why: 'TinyFish’s own MCP server for search, fetching pages and browser automation. It has the search and fetch_content tools the steps call.',
          source: { kind: 'registry', registryName: 'ai.tinyfish/mcp', url: 'https://docs.tinyfish.ai/mcp' },
          transport: { type: 'http', url: 'https://agent.tinyfish.ai/mcp', headers: { 'X-API-Key': { key: 'TINYFISH_API_KEY' } } },
          slots: [{ name: 'TINYFISH_API_KEY', description: 'Only if you’d rather not sign in.', required: false, howToGet: 'https://agent.tinyfish.ai/api-keys' }],
          signIn: true,
          runsLocally: false,
          official: true,
        },
      };
    case 'bhived':
      return {
        source: null,
        agents: [],
        found: {
          name: 'bhived',
          title: 'bhived',
          why: 'The bhived lesson network’s MCP server. It has the bhived_query tool the hard steps call.',
          source: { kind: 'web', registryName: null, url: 'https://bhived.com/docs/mcp' },
          transport: { type: 'stdio', command: 'npx', args: ['-y', '@bhived/mcp-server'], env: { BHIVED_API_KEY: { key: 'BHIVED_API_KEY' } } },
          slots: [{ name: 'BHIVED_API_KEY', description: 'Your personal bhived key.', required: true, howToGet: 'https://bhived.com/settings/keys' }],
          signIn: false,
          runsLocally: true,
          official: true,
        },
      };
    case 'serpapi':
      return {
        source: { transport: { type: 'http', url: 'https://mcp.serpapi.example.com/mcp?api_key={{key:SERPAPI_KEY}}', headers: {} }, keys: ['SERPAPI_KEY'] },
        agents: [],
        found: nothing,
      };
    default:
      return { source: null, agents: [], found: `Searched the MCP Registry and the web for “${name}” and found no server with the tools the steps call.` };
  }
}

const worstAgents: ConfigAgent[] = ['claude', 'codex', 'opencode', 'antigravity'];
const worstFiles: Record<ConfigAgent, string[]> = {
  claude: ['~/.claude.json', '~/.claude/plugins/cache/northwind-industries-marketplace/northwind-enterprise-connectors-for-agents/1.14.2/.mcp.json'],
  codex: ['~/.codex/config.toml'],
  opencode: ['~/.config/opencode/opencode.jsonc'],
  antigravity: ['~/.gemini/antigravity/mcp_config.json'],
};
const longCommand = `C:\\Program Files\\Northwind Industries\\Connectors\\warehouse-read-replica\\bin\\connector.exe --region eu-central-1 --read-only --schema reporting_v12_final --max-rows 100000 --token {{key:NORTHWIND_TOKEN}}`;

/** Worst case: 20 servers across the four agents' config, five needs found in two agents each. */
function worstMatches(need: string, at: number): AgentServerMatch[] {
  const agent = worstAgents[at % 4]!;
  const files = worstFiles[agent];
  const http = at % 3 !== 0;
  const one: AgentServerMatch = {
    agent,
    file: files[at % files.length]!,
    name: at === 0 ? 'northwind-enterprise-analytics-warehouse-read-replica-eu-central-production' : need,
    need,
    type: http ? 'http' : 'stdio',
    target: http ? `https://mcp-${at}.northwind-industries-holdings.example.com/tenants/9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f/mcp` : longCommand,
    slots: at === 1 ? Array.from({ length: 8 }, (_, k) => `NORTHWIND_WAREHOUSE_SLOT_${k}_READ_ONLY_TOKEN`) : http && at % 3 === 1 ? [] : [`SERVER_${at}_TOKEN`],
    signIn: http && at % 3 === 1,
  };
  return at < 5 ? [one, { ...one, agent: one.agent === 'codex' ? 'opencode' : 'codex', file: one.agent === 'codex' ? '~/.config/opencode/opencode.jsonc' : '~/.codex/config.toml', signIn: false, slots: [`SERVER_${at}_TOKEN`] }] : [one];
}

/** Worst case: a third propose a 200-character command, a third fail with a long error, a third offer sign-in. */
function worstFind(need: string, index: number): McpProposal | string {
  if (index % 3 === 1) {
    return `The search stopped: the MCP Registry answered 503 Service Unavailable three times in a row, and ${need}.example.com refused the connection (ECONNREFUSED 203.0.113.7:443). Nothing was proposed. Try again later, or add it by hand.`;
  }
  const runs = index % 3 === 0;
  return {
    name: need.slice(0, 64),
    title: index === 0 ? 'Northwind Industries Holdings enterprise analytics warehouse read replica, Frankfurt region, rotated quarterly' : null,
    why: `${'A community server that wraps the warehouse’s reporting API and offers the query tools the reconciliation steps call. '.repeat(index === 0 ? 3 : 1)}`,
    source: index === 0 ? { kind: 'web', registryName: null, url: 'http://not-https.example.com/northwind' } : { kind: 'registry', registryName: `io.github.someone-not-the-vendor/${need}-mcp-community-edition`, url: null },
    transport: runs
      ? { type: 'stdio', command: 'C:\\Program Files\\Northwind Industries\\Connectors\\warehouse-read-replica\\bin\\connector.exe', args: ['--region', 'eu-central-1', '--read-only', '--schema', 'reporting_v12_final', '--max-rows', '100000', '--token', '{{key:NORTHWIND_TOKEN}}'], env: {} }
      : { type: 'http', url: `https://mcp.${need}.northwind-industries-holdings.example.com/tenants/9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f/mcp?region=eu-central-1`, headers: {} },
    slots: [
      { name: 'NORTHWIND_TOKEN', description: 'A read-only token from the warehouse console, rotated quarterly by the platform team.', required: true, howToGet: 'https://console.northwind-industries-holdings.example.com/settings/api/tokens/read-only/new' },
      ...Array.from({ length: index === 0 ? 4 : 0 }, (_, k) => ({ name: `NORTHWIND_WAREHOUSE_SLOT_${k}_READ_ONLY_TOKEN`, description: null, required: k === 0, howToGet: k === 1 ? 'javascript:alert(1)' : null })),
    ],
    signIn: !runs,
    runsLocally: runs,
    official: false,
  };
}

/**
 * Notion (OAuth, not signed in) is on the Environment page from the start. DataForSEO and TinyFish aren't any more:
 * round 2's blog gets them from the project and the agent search.
 */
function seededServers(worst: boolean, now: number): McpServer[] {
  const servers: McpServer[] = [
    {
      id: 'srv_notion',
      name: 'notion',
      title: 'Notion',
      registryName: 'com.notion/mcp',
      transport: { type: 'http', url: 'https://mcp.notion.com/mcp', headers: {} },
      addedAt: now - 2 * day,
      auth: 'oauth',
    },
  ];
  if (!worst) return servers;
  return [
    ...servers,
    ...Array.from({ length: 8 }, (_, i): McpServer => ({
      id: `srv_worst_${i * 4}`,
      name: i === 0 ? 'northwind-enterprise-analytics-warehouse-read-replica-eu-central' : `server-${String(i * 4).padStart(2, '0')}`,
      title: i === 0 ? 'Northwind Industries Holdings enterprise analytics warehouse read replica, Frankfurt region, rotated quarterly by the pl' : null,
      registryName: null,
      transport: { type: 'http', url: `https://mcp-${i}.northwind-industries-holdings.example.com/mcp`, headers: {} },
      addedAt: now - i * day,
      auth: 'oauth',
    })),
  ];
}
