import {
  createAntigravityAdapter,
  createClaudeAdapter,
  createCodexAdapter,
  createOpenCodeAdapter,
  type AdapterContext,
  type AgentAdapter,
} from '@halfdesk/agents';
import {
  createDispatcher,
  orchestratorApi,
  type AgentId,
  type EventOf,
  type OrchestratorEvents,
} from '@halfdesk/types';
import { version } from '../package.json';
import { createAgents } from './agents';
import { createEnvironment } from './env';
import { createActivity } from './activity';
import { createBridge, type Bridge } from './bridge';
import { createAsk } from './ask';
import { createChatService } from './chat';
import { createDashboardService } from './dashboards';
import { HOST_ORIGIN, type CallOrigin, type ServiceContext } from './context';
import type { Emit, OrchestratorHandlers } from './handlers';
import { createImportService, type ImportServiceOptions } from './imports';
import { createAgentImport, createConnect } from './imports/connect';
import { agentHome } from './env/agent-config';
import { createSuiteService } from './suites';
import { createEditingService } from './suites/edit';
import { createScheduleService } from './schedules';
import { createLearningService } from './learning';
import { createAttention } from './attention';
import { createOutcomes } from './outcomes';
import { createRouting, type Routing } from './routing';
import { createProviders } from './providers';
import { openDefaultsFeed } from './providers/defaults-feed';
import { engineSlots } from './providers/slots';
import { createSuggestionService } from './suggestions';
import { createContextService } from './user-context';
import { createMcpFind } from './env/find';
import { keyUses, mcpUses, unlinkServer } from './suites/setup';
import { createMcpAuth } from './env/oauth';
import { rememberKeys, type Keychain } from './keychain';
import type { SettingsStore } from './settings';
import { launchTerminal as defaultLaunchTerminal, type LaunchTerminal } from './terminal';
import { createActionHandlers } from './actions/handlers';
import { createFileHandlers, watchSuiteFolders } from './files';
import { createCapabilityHandlers } from './mcp-proxy/handlers';
import { createExportHandlers } from './suites/export/handlers';
import { createDesktopService } from './suites/desktop';
import { createTransferService } from './suites/transfer';
import { createMarketService, type MarketOptions } from './market/handlers';
import { serverUrlOf } from './market/client';
import { openCatalog } from './services/catalog';
import { createServices } from './services';
import { createServicesHelper } from './services/helper';
import { createSetup } from './services/setup';
import { createSiteReader } from './services/site-read';
import { cliSignedIn, serviceStates } from './services/state';
import { createClis } from './clis';
import { requirementsFor } from './suites/requirements';
import { createUpdatesHandlers } from './updates/handlers';
import { createAppSettingsHandlers } from './app-settings';
import { cleanupLegacy, legacyNotice } from './suites/legacy';
import { createDevMode } from './devmode';
import { createDevLogs } from './devmode/log';
import { appInfoFromEnv, createAgentAccess, type AppInfo } from './agent-access';
import { createBrowser } from './browser';
import { openStoreSwitch } from './browser/store-switch';

export interface ServiceOptions {
  /** Called after the shutdown request has been answered and every agent has stopped. */
  onShutdown: () => void;
  emit: Emit;
  dataDir: string;
  /** Where suite folders live. */
  suitesDir: string;
  settings: SettingsStore;
  keychain: Keychain;
  launchTerminal?: LaunchTerminal;
  /** Builds the agent adapters; tests pass fakes. */
  adapters?: (context: (agentId: AgentId) => AdapterContext) => AgentAdapter[];
  now?: () => number;
  /** Tests: local repos for GitHub, a fake registry, a shorter import timeout. */
  importOptions?: Pick<ImportServiceOptions, 'fetch' | 'timeoutMs'>;
  /** M6b: remove old-template dashboards once at start (default on). */
  retireOnStart?: boolean;
  /** M8: tests give the marketplace its own environment (server URL, test keys) and no background check. */
  marketOptions?: MarketOptions;
  /** Other agents' doorway: the app's version, binary and how to start it (main passes them; tests their own). */
  app?: AppInfo;
}

/** The four agents, in build order (build-plan 2.3). */
export const realAdapters =(context: (agentId: AgentId) => AdapterContext): AgentAdapter[] => [
  createClaudeAdapter(context('claude')),
  createOpenCodeAdapter(context('opencode')),
  createCodexAdapter(context('codex')),
  createAntigravityAdapter(context('antigravity')),
];

/** Answers the app's requests. Returns a dispatcher (raw message in, response out) and a way to stop every agent. */
export function createService({
  onShutdown,
  emit,
  dataDir,
  suitesDir,
  settings,
  keychain: system,
  launchTerminal = defaultLaunchTerminal,
  adapters = realAdapters,
  now = Date.now,
  importOptions = {},
  retireOnStart = true,
  marketOptions,
  app = appInfoFromEnv(),
}: ServiceOptions) {
  const startedAt = now();

  // Events go to the app; services inside the orchestrator can listen too.
  const listeners = new Set<(event: EventOf<OrchestratorEvents>) => void>();
  const send: Emit = (event) => {
    emit(event);
    for (const listener of listeners) listener(event);
  };

  const keysChanged = () => send({ name: 'keys.changed', payload: { names: settings.get().keys.map((key) => key.name) } });
  // Every service reads keys through this one, so a value any of them read is hidden everywhere.
  const keychain = rememberKeys(system, keysChanged);
  const activity = createActivity(send, now);
  // Test sessions read the routing lazily: it needs the registry, which `createAgents` makes.
  const agents = createAgents({
    dataDir,
    settings,
    keychain,
    emit: send,
    activity,
    launchTerminal,
    adapters,
    routing: () => routing,
    // M6f: the engine's connect is a model provider's (bound late: `context` is made below).
    connectProvider: (providerId, keyName) => context.call('providers.connect', { providerId, keyName }),
  });
  // Halfdesk's own MCP sign-in (OAuth): tokens in the keychain, the browser opened by the app.
  const mcpAuth = createMcpAuth({
    keychain,
    settings,
    changed: async () => send({ name: 'mcp.changed', payload: await context.call('mcp.list', {}) }),
    openUrl: (url) => send({ name: 'mcp.openUrl', payload: { url } }),
    now,
  });
  // Called only after start-up, once `context` exists: `keys.list` reads which suites link each key.
  const environment = createEnvironment({
    settings,
    keychain,
    launchTerminal,
    keyUses: () => keyUses(dataDir, context.call),
    keysChanged,
    mcp: {
      uses: () => mcpUses(dataDir, context.call),
      unlink: (id) => unlinkServer(dataDir, context.call, id),
      signedIn: (id) => mcpAuth.signedIn(id),
      authHeader: (id) => mcpAuth.authHeader(id),
      detectSignIn: (url) => mcpAuth.detectSignIn(url),
      forget: async (id) => {
        await mcpAuth.handlers['mcp.signInCancel']({ id });
        await mcpAuth.handlers['mcp.signOut']({ id });
      },
      emit: (servers) => send({ name: 'mcp.changed', payload: servers }),
    },
  });
  const { closeAll: closeAgents, registry, ...agentHandlers } = agents;
  // The providers' default models (bundled, refreshed from the server), which the engine's slots fall back on.
  const providerDefaults = openDefaultsFeed({
    dataDir,
    serverUrl: serverUrlOf(marketOptions?.env ?? process.env),
    firstRefreshMs: marketOptions?.firstCheckMs === null ? null : 15_000,
    onChange: () => providers.defaultsChanged(),
  });
  const engineModels = () => registry.current().find((agent) => agent.id === 'opencode')?.models ?? [];
  const routing: Routing = createRouting({
    registry,
    settings,
    dataDir,
    emit: send,
    now,
    slots: () => engineSlots(settings.get(), engineModels(), providerDefaults.current()),
  });

  let bridge: Promise<Bridge> | null = null;

  // Set once every handler exists, so a service can call another through `context.call`.
  let handlers: OrchestratorHandlers | null = null;
  const context: ServiceContext = {
    dataDir,
    suitesDir,
    settings,
    keychain,
    emit: send,
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    registry,
    routing,
    activity,
    bridge: () => (bridge ??= createBridge()),
    mcpAuthHeader: (id) => mcpAuth.authHeader(id),
    mcpRejected: (id) => mcpAuth.rejected(id),
    async call(method, params, origin = HOST_ORIGIN) {
      if (!handlers) throw new Error('The orchestrator is still starting.');
      const parsed = orchestratorApi[method].params.parse(params);
      const handler = handlers[method] as (params: unknown, origin: CallOrigin) => unknown;
      return orchestratorApi[method].result.parse(await handler(parsed, origin)) as never;
    },
  };
  // M11: the service catalog (bundled, refreshed from the Marketplace's server) and the connect card's services.
  const catalog = openCatalog({ dataDir, serverUrl: serverUrlOf(marketOptions?.env ?? process.env), firstRefreshMs: marketOptions?.firstCheckMs === null ? null : 15_000 });
  context.catalog = catalog.current;
  // The services' command-line tools (`cli: official`): installed and signed in inside Halfdesk.
  const { ensure: ensureClis, signedIn: cliIsSignedIn, status: cliStatus, closeAll: closeClis, ...cliHandlers } = createClis({ emit: send, catalog: catalog.current, launchTerminal });
  context.clis = { ensure: ensureClis, signedIn: cliIsSignedIn, status: cliStatus };
  // M10: the person's own browser for suites with `browser:` (the proxy starts its server; its setup is Settings → Browser).
  // M12: its extension pairs through a native messaging host run by the app's binary; only the installed app registers it.
  // Its store listing waits for the server's switch until Google approves it.
  const browser = createBrowser(context, {
    app: { exe: app.exe, version: app.version, packaged: process.env['HALFDESK_APP_PACKAGED'] === '1' },
    store: openStoreSwitch({ dataDir, serverUrl: serverUrlOf(marketOptions?.env ?? process.env) }),
  });
  context.browser = browser;
  // M6d: the old suites' app data goes once, before the suites load (its notice: `cleanupLegacy(…).notice`).
  cleanupLegacy(dataDir);
  const { closeAll: closeSuites, internals, ...suiteHandlers } = createSuiteService(context, now, {
    launchTerminal,
    signedIn: (id) => mcpAuth.signedIn(id),
    authHeader: (id) => mcpAuth.authHeader(id),
    // Offers "Look in Claude Code" (etc.) when any of the four agents is installed; nothing is read until the click.
    agentsInstalled: () => (['claude', 'codex', 'opencode', 'antigravity'] as const).some((agent) => registry.detection(agent)?.installed),
    // Late-bound: "Import from the source project" needs the suite service's internals.
    sourceHas: (suiteId, id) => connect?.sourceHas(suiteId, id) ?? false,
  });
  const imports = createImportService({ context, suites: internals, ...importOptions });
  const serviceConnect = { signedIn: (id: string) => mcpAuth.signedIn(id), authHeader: (id: string) => mcpAuth.authHeader(id) };
  const serviceHandlers = createServices({ context, catalog, entry: internals.entry, connect: serviceConnect });
  context.servicesHelper = createServicesHelper({ context, entry: internals.entry, connect: serviceConnect });
  // M11: the shared setup chat and the dashboard's checklist.
  const setupHandlers = createSetup({
    context,
    async read(suiteId) {
      const checked = await requirementsFor(context, internals.entry(suiteId), serviceConnect);
      if (!checked) throw new Error("The suite doesn't load, so its setup can't be read.");
      const onboarding = checked.suite.declares.onboarding;
      const current = catalog.current();
      return { onboarding, services: serviceStates(onboarding, checked.items, current, await cliSignedIn(context, onboarding, current)), browser: !!checked.suite.declares.browser };
    },
  });
  // M11: "Drop your website link": the page's head at once, then the person's agent reads more of the site.
  const { closeAll: closeSiteReads, ...siteHandlers } = createSiteReader({ context });
  // M8: the marketplace hands checked packages to the import review.
  const { closeAll: closeMarket, ...marketHandlers } = createMarketService(context, imports, marketOptions);
  const connect: ReturnType<typeof createConnect> | null = createConnect({ context, suites: internals });
  // MCP servers from the agents' own config, read on the user's click (a test instance reads HALFDESK_AGENT_HOME only).
  const agentImport = createAgentImport({ context, suites: internals, homeDir: agentHome(), detectSignIn: (url) => mcpAuth.detectSignIn(url) });
  const { closeAll: closeChats, ...chatHandlers } = createChatService(context);
  // M8b: developer mode's log, which the dashboards' calls write to while a suite is in developer mode.
  const devLogs = createDevLogs(context);
  const { closeAll: closeDashboards, ...dashboardHandlers } = createDashboardService(context, { runs: { decide: internals.decide }, retireOnStart, dev: devLogs });
  const devmode = createDevMode({ context, suites: internals, pullIn: imports.pullIn, logs: devLogs });
  // M6: schedules, the learning loop, what waits for you, outcomes and editing.
  const { closeAll: closeSchedules, ...scheduleHandlers } = createScheduleService(context);
  const { closeAll: closeLearning, ...learningHandlers } = createLearningService(context);
  const { closeAll: closeEditing, ...editingHandlers } = createEditingService(context);
  const attention = createAttention(context);
  const outcomes = createOutcomes(context, internals);
  const { closeAll: closeSuggestions, ...suggestionHandlers } = createSuggestionService(context);
  // M6c: context for the agents.
  const { closeAll: closeContext, ...contextHandlers } = createContextService(context);
  // Connect round 2: an agent searches for a missing MCP server and proposes one ("Find it for me").
  const { closeAll: closeFinds, ...findHandlers } = createMcpFind({ context, probeSignIn: (url) => mcpAuth.detectSignIn(url) });
  // M6f: model providers on the app's engine.
  const providers = createProviders(context, { defaults: providerDefaults });
  const { defaultsChanged: _defaultsChanged, ...providerHandlers } = providers;
  // Other agents controlling Halfdesk through the MCP doorway (2026-12-10), when you turned it on.
  const { close: closeAgentAccess, ...agentAccessHandlers } = createAgentAccess(context, app);
  const closeAll = async () => {
    // Schedules first, so nothing fires while the rest stops.
    await closeSchedules();
    closeMarket();
    catalog.close();
    closeClis();
    providerDefaults.close();
    folders.close();
    await closeAgentAccess();
    await browser.close();
    await Promise.all([closeChats(), closeDashboards(), closeLearning(), closeEditing(), closeSuggestions(), closeContext(), closeFinds(), closeSiteReads(), imports.closeAll(), devmode.close(), closeSuites(), closeAgents()]);
    await bridge?.then((started) => started.stop()).catch(() => {});
    await context.servicesHelper?.close();
  };

  const all: OrchestratorHandlers = {
    'system.info': () => ({
      version,
      pid: process.pid,
      nodeVersion: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      uptimeMs: now() - startedAt,
      legacyNotice: legacyNotice(dataDir),
    }),
    'system.shutdown': () => {
      // Let the answer go out, stop every agent this app started, then end.
      setTimeout(() => void closeAll().finally(onShutdown), 0);
      return {};
    },
    ...agentHandlers,
    ...environment,
    ...suiteHandlers,
    ...chatHandlers,
    ...imports.handlers,
    ...dashboardHandlers,
    ...scheduleHandlers,
    ...learningHandlers,
    ...editingHandlers,
    ...attention,
    ...outcomes,
    ...routing.handlers,
    ...suggestionHandlers,
    ...contextHandlers,
    // Import gaps: placeholders until each task's handlers are wired in (task 6).
    ...mcpAuth.handlers,
    ...connect.handlers,
    // Connect, round 2: placeholders until each task's handlers are wired in.
    ...findHandlers,
    ...providerHandlers,
    ...agentImport.handlers,
    // M6d: stubs until each task lands (1: files and bundles, 2: actions, 3: capabilities, 7: export).
    ...createFileHandlers(context),
    ...createActionHandlers(context),
    ...createCapabilityHandlers(context),
    ...createExportHandlers(context),
    // M6e: a suite's shortcut and its own window, done by main.
    ...createDesktopService({ emit: context.emit, check: (suiteId) => context.call('suites.get', { suiteId }) }),
    // Files from outside a suite: the chat's import and export, through main's dialogs.
    ...createTransferService({ emit: context.emit, check: (suiteId) => context.call('suites.get', { suiteId }) }),
    // M8: the marketplace (T4a) and the chat's way to the app's own updates (T3).
    ...marketHandlers,
    ...serviceHandlers,
    ...cliHandlers,
    ...setupHandlers,
    ...siteHandlers,
    ...createUpdatesHandlers(context),
    // The app's own settings (start at login, the theme): the chat asks main.
    ...createAppSettingsHandlers({ emit: context.emit }),
    // M8b: developer mode.
    ...devmode.handlers,
    ...agentAccessHandlers,
    ...browser.handlers,
    ...createAsk(context),
    'activity.list': () => activity.list(),
    // The app opens its Agents panel; from the chat or a dashboard, this only asks it to.
    'activity.show': ({ runId, stepId }) => {
      context.emit({ name: 'activity.show', payload: { runId: runId ?? null, stepId: stepId ?? null } });
      return {};
    },
    // The app opens its Welcome page; from the chat, this only asks it to.
    'welcome.show': () => {
      context.emit({ name: 'welcome.show', payload: {} });
      return {};
    },
  };
  handlers = all;
  const dispatch = createDispatcher(orchestratorApi, all);
  // M6d: the suites' folders, watched so the dashboards' file hooks refresh while a run writes (needs the handlers).
  const folders = watchSuiteFolders(context);
  // M8b: developer mode comes back on for the suites that had it on (it pulls in what was saved meanwhile).
  devmode.resume();
  // M12: the browser extension's pairing pipe, then the native messaging host's registration (failures are logged).
  void browser.start();

  // `call` runs a method in-process with a caller's origin (the app's own requests through `dispatch` are the host's).
  return { dispatch, closeAll, call: context.call };
}
