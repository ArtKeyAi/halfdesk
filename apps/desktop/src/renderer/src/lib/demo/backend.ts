import type {
  AgentEvent,
  AgentId,
  AgentInfo,
  AgentInstall,
  AppEvent,
  CompanyBasics,
  KeyInfo,
  McpServer,
  PermissionMode,
  RequestAnswer,
  ToolCheck,
} from '@halfdesk/types';
import { RpcError } from '@halfdesk/types';
import type { DataMode } from '../data';
import {
  agentsFixture,
  companyFixture,
  keysFixture,
  registryFixture,
  serversFixture,
  testFixture,
  toolsFixture,
  type FixtureMode,
} from './fixtures';
import { chatDemo } from './chat';
import { dashboardsDemo } from './dashboards';
import { importsDemo } from './imports';
import { suitesDemo } from './suites';
import { recordsDemo } from './records';
import { learningDemo } from './learning';
import { schedulesDemo } from './schedules';
import { editorDemo } from './editor';
import { modelsDemo } from './models';
import { suggestionsDemo } from './suggestions';
import { onboardingDemo } from './onboarding';
import { contextDemo } from './context';
import { providersDemo } from './providers';
import { marketDemo } from './market';
import { updatesDemo } from './updates';
import { devDemo } from './dev';
import { askDemo } from './ask';
import { browserDemo } from './browser';

/**
 * Development only: an in-memory stand-in for the orchestrator, so every state of the Agents and Environment
 * pages can be designed before the back end lands. It answers the same methods and sends the same events.
 */

type Listener = (event: AppEvent) => void;
export type Handler = (params: never) => unknown;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What each area's demo module gets: the data mode, events, a delay helper, and the backend's own requests. */
export interface DemoContext {
  mode: Exclude<DataMode, 'live'>;
  fixture: FixtureMode;
  emit: (event: AppEvent) => void;
  /** Hears every event the backend sends (M6: attention follows runs, safety, schedules and reviews). */
  tap: (listener: Listener) => () => void;
  sleep: (ms: number) => Promise<void>;
  request: (method: string, params: unknown) => Promise<unknown>;
}

export interface DemoBackend {
  request(method: string, params: unknown): Promise<unknown>;
  listen(listener: Listener): () => void;
}

let current: { mode: DataMode; backend: DemoBackend } | null = null;

/** One backend per mode; switching mode starts from fresh fixtures. */
export function backendFor(mode: Exclude<DataMode, 'live'>): DemoBackend {
  if (current?.mode !== mode) current = { mode, backend: createBackend(mode) };
  return current.backend;
}

function createBackend(mode: Exclude<DataMode, 'live'>): DemoBackend {
  const fixture: FixtureMode = mode === 'offline' ? 'demo' : mode;
  const startedAt = Date.now();
  const listeners = new Set<Listener>();
  const taps = new Set<Listener>();
  const emit = (event: AppEvent) => {
    for (const listener of listeners) listener(event);
    for (const listener of taps) listener(event);
  };
  const tap = (listener: Listener) => {
    taps.add(listener);
    return () => void taps.delete(listener);
  };
  // M6: the app's own settings live in main; the demo keeps them in memory, start at login on as by default. Its
  // theme is only stored: the page keeps following the system's.
  let appSettings: { startAtLogin: boolean; theme: 'system' | 'light' | 'dark'; tray: boolean } = { startAtLogin: true, theme: 'system', tray: true };
  const shortcutsMade = new Set<string>();

  let agents = agentsFixture(fixture, startedAt);
  let keys = keysFixture(fixture, startedAt);
  let company = companyFixture(fixture);
  let servers = serversFixture(fixture, startedAt);
  let tools = toolsFixture(fixture);
  const signInLaunched = new Set<AgentId>();
  const installLaunched = new Set<string>();
  let firstList = true;

  const find = (id: AgentId): AgentInfo => {
    const found = agents.find((a) => a.id === id);
    if (!found) throw new Error(`No adapter for ${id}.`);
    return found;
  };
  const update = (id: AgentId, change: Partial<AgentInfo>) => {
    agents = agents.map((a) => (a.id === id ? { ...a, ...change } : a));
    return find(id);
  };
  const changed = () => {
    emit({ name: 'agents.changed', payload: agents });
    return agents;
  };

  const sessions = createSessions(fixture, emit, (id) => find(id));

  const installs = new Map<AgentId, AgentInstall>();
  const installStops = new Map<AgentId, () => void>();
  const installTerminal = new Set<AgentId>();
  const DEMO_OUTPUT = [
    'Getting the latest version...',
    'Downloading claude-2.1.3-win32-x64.exe (78.4 MB)',
    'Checking the download',
    'Setting up Claude Code...',
    'Claude Code installed to C:\\Users\\you\\.local\\bin\\claude.exe',
    '✅ Installation complete!',
  ];
  const demoInstall = async (agentId: AgentId, script: string) => {
    let install: AgentInstall = { agentId, state: 'running', script, output: '', reason: null, error: null, startedAt: Date.now(), endedAt: null };
    const publish = (next: AgentInstall) => {
      install = next;
      installs.set(agentId, next);
      emit({ name: 'agents.installChanged', payload: next });
    };
    let stopped = false;
    installStops.set(agentId, () => (stopped = true));
    publish(install);
    const lines = mode === 'worst' ? [...DEMO_OUTPUT.slice(0, 3), 'Read-Host : PowerShell is in NonInteractive mode. Read and Prompt functionality is not available.'] : DEMO_OUTPUT;
    for (const line of lines) {
      await sleep(900);
      if (stopped) break;
      publish({ ...install, output: `${install.output}${line}\n` });
    }
    installStops.delete(agentId);
    if (stopped) return publish({ ...install, state: 'failed', reason: 'stopped', error: 'You stopped the install.', endedAt: Date.now() });
    if (mode === 'worst') {
      return publish({ ...install, state: 'failed', reason: 'needsInput', error: 'The installer asked for a password or an answer, which it can only get in a terminal.', endedAt: Date.now() });
    }
    update(agentId, { installed: true, version: '2.1.3', auth: { state: 'signedOut', method: null, plan: null } });
    changed();
    publish({ ...install, state: 'done', endedAt: Date.now() });
  };

  const handlers: Record<string, Handler> = {
    'app.settings': async () => {
      await sleep(150);
      return { ...appSettings };
    },
    'app.setSettings': async ({ startAtLogin, theme }: { startAtLogin?: boolean; theme?: 'system' | 'light' | 'dark' }) => {
      await sleep(300);
      if (mode === 'worst' && startAtLogin !== undefined) {
        throw new Error("Couldn't change the login item: Windows refused the change (access denied). Try again, or check Settings > Apps > Startup.");
      }
      if (mode === 'worst') throw new Error("Couldn't save the settings: app-settings.json is read-only.");
      if (startAtLogin !== undefined) appSettings = { ...appSettings, startAtLogin };
      if (theme !== undefined) appSettings = { ...appSettings, theme };
      return { ...appSettings };
    },
    // Settings → About. The worst case's folder is a long path under a long user name, which the diagnostics leave out.
    'app.about': async () => {
      await sleep(120);
      return {
        version: '0.1.0',
        commit: 'd5c3a17',
        electron: '45.2.1',
        chrome: '142.0.7444.59',
        node: '22.20.0',
        platform: 'win32',
        arch: 'x64',
        osVersion: '10.0.26200',
        suitesFolder:
          mode === 'worst'
            ? 'C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\OneDrive - Uniwersytet Jagielloński w Krakowie\\Dokumenty\\Halfdesk suites for every client project'
            : 'C:\\Users\\you\\Halfdesk',
      };
    },
    // The demo never quits the app.
    'app.quit': async () => ({}),
    // M6e: the demo has no desktop; the worst case's shortcut fails the way a locked Desktop folder would.
    'app.createShortcut': async ({ suiteId }: { suiteId: string }) => {
      await sleep(400);
      if (mode === 'worst') throw new Error("Windows didn't write C:\\Users\\you\\Desktop\\A very long suite name that keeps going.lnk (access denied).");
      const already = shortcutsMade.has(suiteId);
      shortcutsMade.add(suiteId);
      return { desktop: `C:\\Users\\you\\Desktop\\${suiteId}.lnk`, menu: `C:\\Users\\you\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\${suiteId}.lnk`, already };
    },
    // M6e: a suite's own icon.png. SEO studio ships one; the worst case's broken suite has one that doesn't decode.
    'app.suiteIcons': async () => {
      await sleep(40);
      if (mode === 'worst') return [{ suiteId: 'wrst0002', image: 'data:image/png;base64,AAAA' }];
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="13" fill="#1F2A30"/>' +
        '<path d="M16 42l10-10 8 6 14-16" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      return [{ suiteId: 'seostdo1', image: `data:image/svg+xml,${encodeURIComponent(svg)}` }];
    },
    'app.openSuiteWindow': async () => ({}),
    // The chat's welcome_show: the app opens its Welcome page.
    'welcome.show': async () => {
      emit({ name: 'welcome.show', payload: {} });
      return {};
    },
    'app.openMainWindow': async () => ({}),
    // M6d: More → Export suite. The worst case's suite has a file over 5 MB, which stops the export.
    'files.pickSave': async ({ name }: { name: string }) => {
      await sleep(300);
      return { path: ['C:', 'Users', 'you', 'Documents', name].join('\\') };
    },
    'suites.export': async ({ includeData, path }: { suiteId: string; includeData: boolean; path: string }) => {
      await sleep(mode === 'worst' ? 1400 : 900);
      if (mode === 'worst') {
        throw new Error('A .dsuite holds files up to 5 MB each, and 1 file is bigger: exports/rankings-export-2026-11-every-market-and-device.json.');
      }
      return { path, bytes: includeData ? 2_412_904 : 184_330, files: includeData ? 214 : 38 };
    },

    'orchestrator.status': () => status(),
    'orchestrator.restart': async () => {
      await sleep(900);
      return status();
    },

    'agents.list': async () => {
      await sleep(firstList ? 900 : 150);
      firstList = false;
      return agents;
    },
    // As the orchestrator does: every agent is checked on its own, the list goes out at once with each marked, and again
    // as each check ends. In the worst case Codex is stuck: "Still checking…", then the start limit's words.
    'agents.scan': async () => {
      const since = Date.now();
      agents = agents.map((a) => ({ ...a, checkingSince: a.checkingSince ?? since }));
      changed();
      await Promise.all(
        agents.map(async ({ id }, index) => {
          const stuck = mode === 'worst' && id === 'codex';
          await sleep(stuck ? 12_000 : 700 + index * 400);
          // A sign-in opened from the app counts as finished on the next check (the user came back from the terminal).
          if (signInLaunched.delete(id)) update(id, { auth: { state: 'signedIn', method: 'chatgpt', plan: 'free' } });
          update(id, {
            checkingSince: null,
            checkedAt: Date.now(),
            ...(stuck ? { error: "Codex didn't start within 30 seconds. Try again, or run codex in a terminal to see why." } : {}),
          });
          changed();
        }),
      );
      return agents;
    },
    // As the orchestrator does: the official installer runs in the app and its output streams in; in the worst case it
    // asks for a password and fails. Run it in Terminal (`terminal`) counts as done on the next check.
    'agents.install': async ({ agentId, terminal }: { agentId: AgentId; terminal?: boolean }) => {
      await sleep(300);
      const target = find(agentId);
      if (agentId === 'opencode') {
        void download(target);
        return { started: true, command: 'Download the model runtime', error: null };
      }
      const script = agentId === 'claude' ? 'irm https://claude.ai/install.ps1 | iex' : `irm https://example.com/${agentId}/install.ps1 | iex`;
      if (terminal) {
        installTerminal.add(agentId);
        return { started: true, command: script, error: null };
      }
      void demoInstall(agentId, script);
      return { started: true, command: script, error: null };
    },
    'agents.installs': async () => [...installs.values()],
    'agents.installStop': async ({ agentId }: { agentId: AgentId }) => {
      installStops.get(agentId)?.();
      return {};
    },
    'agents.check': async ({ agentId }: { agentId: AgentId }) => {
      await sleep(600);
      if (installTerminal.delete(agentId)) update(agentId, { installed: true, version: '2.1.3', auth: { state: 'signedOut', method: null, plan: null } });
      if (signInLaunched.delete(agentId)) update(agentId, { auth: { state: 'signedIn', method: 'chatgpt', plan: 'free' } });
      changed();
      return find(agentId);
    },
    'agents.signIn': async ({ agentId }: { agentId: AgentId }) => {
      await sleep(300);
      if (mode === 'worst') {
        return { started: false, command: 'agy auth login', error: 'Antigravity has no sign-in command to run.' };
      }
      signInLaunched.add(agentId);
      return { started: true, command: agentId === 'codex' ? 'codex login' : `${agentId} login`, error: null };
    },
    'agents.connect': async ({ agentId, provider, keyName }: { agentId: AgentId; provider: string; keyName: string | null }) => {
      await sleep(500);
      const target = find(agentId);
      const providers = keyName
        ? [...new Set([...target.providers, provider])]
        : target.providers.filter((p) => p !== provider);
      const connections = [
        ...target.connections.filter((item) => item.provider !== provider),
        ...(keyName ? [{ provider, keyName }] : []),
      ];
      const info = update(agentId, {
        providers,
        connections,
        auth: providers.length ? { state: 'signedIn', method: 'api key', plan: null } : target.auth,
        models: providers.length && !target.models.length ? agentsFixture('demo', Date.now())[1]!.models : target.models,
      });
      changed();
      return info;
    },
    'agents.setDefault': async ({ agentId }: { agentId: AgentId }) => {
      await sleep(200);
      agents = agents.map((a) => ({ ...a, isDefault: a.id === agentId }));
      return changed();
    },
    'agents.setTiers': async ({ agentId, tiers }: { agentId: AgentId; tiers: AgentInfo['tiers'] }) => {
      await sleep(300);
      const info = update(agentId, { tiers });
      changed();
      return info;
    },
    'agents.usage': async ({ agentId }: { agentId: AgentId }) => {
      await sleep(700);
      const target = find(agentId);
      const usage = target.usage ? { ...target.usage, checkedAt: Date.now() } : null;
      update(agentId, { usage, checkedAt: Date.now() });
      changed();
      return usage;
    },

    'session.start': async (params: { agentId: AgentId; mode: PermissionMode }) => {
      await sleep(250);
      // The agent's quickest model, as Settings → Models picks for quick summaries when nothing is pinned on it.
      const agent = find(params.agentId);
      const model = agent.models.find((m) => m.id === agent.tiers?.fast) ?? [...agent.models].sort((a, b) => (a.strength ?? 2) - (b.strength ?? 2))[0];
      return { sessionId: sessions.start(params.agentId, params.mode), model: model?.label ?? `${agent.name}'s default model` };
    },
    'session.answer': async ({ sessionId, requestId, answer }: { sessionId: string; requestId: string; answer: RequestAnswer }) => {
      await sleep(150);
      sessions.answer(sessionId, requestId, answer);
      return {};
    },
    'session.stop': async ({ sessionId }: { sessionId: string }) => {
      await sleep(200);
      sessions.stop(sessionId);
      return {};
    },

    'keys.list': async () => {
      await sleep(250);
      return [...keys].sort((a, b) => a.name.localeCompare(b.name));
    },
    'keys.set': async ({ name, label }: { name: string; value: string; label: string | null }) => {
      await sleep(400);
      const info: KeyInfo = { name, label, updatedAt: Date.now() };
      keys = [...keys.filter((k) => k.name !== name), info];
      return info;
    },
    'keys.delete': async ({ name }: { name: string }) => {
      await sleep(300);
      keys = keys.filter((k) => k.name !== name);
      return {};
    },
    'keys.keychain': async () => {
      await sleep(150);
      return {
        problem: mode === 'worst' ? 'This computer has no password store (keyring) running: install and unlock GNOME Keyring or KWallet, then try again.' : null,
        detail: mode === 'worst' ? 'Platform failure: DBus error: The name org.freedesktop.secrets was not provided by any .service files' : null,
      };
    },

    'company.get': async () => {
      await sleep(300);
      return company;
    },
    'company.set': async (params: CompanyBasics) => {
      await sleep(500);
      if (mode === 'worst') throw new Error("Couldn't save settings.json: EPERM: operation not permitted, rename 'settings.json.tmp' -> 'settings.json'. Another program may have the file open.");
      company = params;
      return company;
    },

    'mcp.list': async () => {
      await sleep(300);
      return servers;
    },
    'mcp.search': async ({ query, cursor }: { query: string; cursor: string | null }) => {
      await sleep(mode === 'worst' ? 1200 : 450);
      const q = query.trim().toLowerCase();
      if (q.length < 3) throw new Error('Type at least 3 characters to search the registry.');
      const matches = registryFixture(fixture).filter(
        (entry) => !q || [entry.name, entry.title ?? '', entry.description].some((text) => text.toLowerCase().includes(q)),
      );
      const start = cursor ? Number(cursor) : 0;
      const page = matches.slice(start, start + 12);
      return { entries: page, nextCursor: start + 12 < matches.length ? String(start + 12) : null };
    },
    'mcp.add': async (params: Omit<McpServer, 'id' | 'addedAt'>) => {
      await sleep(500);
      if (servers.some((s) => s.name === params.name)) throw new Error(`A server named "${params.name}" already exists.`);
      const server: McpServer = { ...params, id: `srv_${Date.now()}`, addedAt: Date.now() };
      servers = [...servers, server];
      return server;
    },
    'mcp.remove': async ({ id }: { id: string }) => {
      await sleep(300);
      servers = servers.filter((s) => s.id !== id);
      return {};
    },
    'mcp.test': async ({ id }: { id: string }) => {
      const server = servers.find((s) => s.id === id);
      if (!server) throw new Error('That server was removed.');
      await sleep(mode === 'worst' ? 6000 : 1100);
      return testFixture(fixture, server);
    },

    'tools.check': async () => {
      await sleep(mode === 'worst' ? 1800 : 700);
      tools = tools.map((tool): ToolCheck =>
        installLaunched.has(tool.id) ? { ...tool, found: true, version: '8.0', path: `C:\\Program Files\\${tool.name}\\bin\\${tool.id}.exe` } : tool,
      );
      installLaunched.clear();
      return tools;
    },
    'tools.install': async ({ id }: { id: string }) => {
      await sleep(300);
      const tool = tools.find((t) => t.id === id);
      if (!tool?.install.command) return { started: false, command: '', error: 'There is no installer command for this tool on Windows.' };
      if (mode === 'worst') {
        return { started: false, command: tool.install.command, error: "Couldn't start winget: the App Installer package isn't installed or is out of date. Update it from the Microsoft Store, then try again." };
      }
      installLaunched.add(id);
      return { started: true, command: tool.install.command, error: null };
    },
  };

  // The M3 areas keep their demo state in their own modules, and may call each other through `request`.
  const context: DemoContext = { mode, fixture, emit, tap, sleep, request: (method, params) => request(method, params) };
  // M6f: the model providers, which the engine's agent entry follows.
  Object.assign(handlers, providersDemo(context, { update: (change) => void update('opencode', change), changed }));
  Object.assign(handlers, importsDemo(context, suitesDemo), chatDemo(context));
  // Dashboards (M5) wrap the suite and import handlers above, so they register last.
  Object.assign(handlers, dashboardsDemo(context, { ...handlers }));
  // Records and safety settings (M5b) register last.
  Object.assign(handlers, recordsDemo(context, { ...handlers }));
  // Schedules, attention, the learning loop and chat reviews (M6) wrap everything above.
  Object.assign(handlers, schedulesDemo(context, { ...handlers }));
  Object.assign(handlers, learningDemo(context, { ...handlers }));
  // The suite editor (M6 task 8b) wraps them all: it overlays its own workflows, agents and files on the detail.
  Object.assign(handlers, editorDemo(context, { ...handlers }));
  // M6b: model choosing (task 7b) and suggested dashboard updates (task 7a) wrap everything above.
  Object.assign(handlers, modelsDemo(context, { ...handlers }));
  Object.assign(handlers, suggestionsDemo(context, { ...handlers }));
  // Import gaps: requirements, Connect and MCP sign-in. Last, since it wraps earlier handlers.
  Object.assign(handlers, onboardingDemo(context, { ...handlers }));
  // M6c: context for the agents. It wraps the import demo's file picker for its own title.
  Object.assign(handlers, contextDemo(context, { ...handlers }));
  // M8: the marketplace and Halfdesk's own updates.
  Object.assign(handlers, marketDemo(context, { ...handlers }));
  Object.assign(handlers, updatesDemo(context, { ...handlers }));
  // M8b: developer mode.
  Object.assign(handlers, devDemo(context, { ...handlers }));
  // M9: how much Halfdesk asks; it wraps the suites demo's `ask.forget` for a suite's rules.
  Object.assign(handlers, askDemo(context, { ...handlers }));
  // M10: the person's own browser (Settings → Browser, Connect's Browser row, the chat's setup card).
  Object.assign(handlers, browserDemo(context));

  async function request(method: string, params: unknown): Promise<unknown> {
    const handler = handlers[method];
    if (!handler) throw new RpcError('unknown_method', `The demo has no ${method}.`);
    return (handler as (params: unknown) => unknown)(params);
  }

  // Offline: the service looks up at first, then a call finds it gone (`unavailable`) and the next check says so.
  let statusChecks = 0;
  function status() {
    if (mode === 'offline' && statusChecks++ > 0) {
      return { state: 'failed' as const, info: null, error: 'The orchestrator exited with code 1 during start-up.', since: Date.now() };
    }
    return {
      state: 'running' as const,
      info: {
        version: '0.1.0',
        pid: 4242,
        nodeVersion: '24.22.3',
        platform: 'win32',
        arch: 'x64',
        uptimeMs: 1000,
        // M6d: the old suites' cleanup, as the first start of the build reports it.
        legacyNotice:
          mode === 'worst'
            ? 'Removed 41 suites made for an older Halfdesk, with their runs, checkpoints, schedules and dashboard builds: blog, blog-2, sales, sample-suite, sample-suite-coordinator and 36 more. Their folders stay on disk.'
            : mode === 'demo'
              ? 'Removed 5 suites made for an older Halfdesk, with their runs and schedules: blog, blog-2, sales and 2 more.'
              : null,
      },
      error: null,
      since: startedAt,
    };
  }

  async function download(target: AgentInfo) {
    const total = mode === 'worst' ? null : 38_400_000;
    let received = 0;
    const progress = (state: 'downloading' | 'verifying' | 'done' | 'failed', error: string | null = null) =>
      emit({ name: 'agents.download', payload: { agentId: target.id, state, receivedBytes: received, totalBytes: total, error } });
    for (let i = 0; i < 24; i++) {
      await sleep(140);
      received += 1_600_000;
      progress('downloading');
    }
    progress('verifying');
    await sleep(700);
    if (mode === 'worst') {
      progress(
        'failed',
        'Checksum mismatch for the model runtime’s download: expected sha256 9f8e7d6c5b4a4c3d8e2f1a0b9c8d7e6f00112233445566778899aabbccddeeff, got 1a0b9c8d7e6f5b4a4c3d8e2f9f8e7d6c00ffeeddccbbaa998877665544332211. The download was deleted.',
      );
      return;
    }
    progress('done');
    // The providers demo follows the "done" event and sets the engine's models and providers itself.
    update(target.id, { installed: true, version: '2.3.2', source: 'private' });
    changed();
  }

  return {
    async request(method, params) {
      // Main answers its own methods (the orchestrator's status, the app's settings) without the orchestrator.
      if (mode === 'offline' && !method.startsWith('orchestrator.') && !method.startsWith('app.')) {
        await sleep(100);
        throw new RpcError('unavailable', 'The orchestrator is not running.');
      }
      const handler = handlers[method];
      if (!handler) throw new Error(`${method} isn't in the demo data.`);
      return handler(params as never);
    },
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Scripted test sessions: they stream, ask for permission or answers, and end the way real ones do. */
function createSessions(fixture: FixtureMode, emit: (event: AppEvent) => void, agentOf: (id: AgentId) => AgentInfo) {
  type Waiter = { resolve: (answer: RequestAnswer) => void; reject: (error: Error) => void };
  const live = new Map<string, { stopped: boolean; waiters: Map<string, Waiter> }>();
  let counter = 0;

  function start(agentId: AgentId, mode: PermissionMode): string {
    const sessionId = `demo-${++counter}`;
    const state = { stopped: false, waiters: new Map<string, Waiter>() };
    live.set(sessionId, state);
    const send = (event: AgentEvent) => {
      if (live.has(sessionId)) emit({ name: 'session.event', payload: { sessionId, agentId, event } });
    };
    const wait = (requestId: string) =>
      new Promise<RequestAnswer>((resolve, reject) => state.waiters.set(requestId, { resolve, reject }));
    const pause = async (ms: number) => {
      await sleep(ms);
      if (state.stopped) throw new Error('stopped');
    };
    const stream = async (text: string) => {
      for (let i = 0; i < text.length; i += 7) {
        await pause(35);
        send({ type: 'text', delta: text.slice(i, i + 7) });
      }
    };

    const run = fixture === 'worst' ? worstScript : demoScript;
    void run({ send, wait, pause, stream, mode, model: agentOf(agentId).tiers?.fast ?? null })
      .catch(() => {
        // Stopped: withdraw open requests and end the turn as an interrupt.
        for (const requestId of state.waiters.keys()) send({ type: 'requestCancelled', requestId });
        send({ type: 'turnEnd', status: 'interrupted', error: null });
      })
      .finally(() => {
        send({ type: 'exit', code: 0 });
        live.delete(sessionId);
      });
    return sessionId;
  }

  return {
    start,
    answer(sessionId: string, requestId: string, answer: RequestAnswer) {
      const waiter = live.get(sessionId)?.waiters.get(requestId);
      if (!waiter) throw new Error('That session has ended.');
      live.get(sessionId)!.waiters.delete(requestId);
      waiter.resolve(answer);
    },
    stop(sessionId: string) {
      const state = live.get(sessionId);
      if (!state) throw new Error('That session has ended.');
      state.stopped = true;
      for (const waiter of state.waiters.values()) waiter.reject(new Error('stopped'));
    },
  };
}

type Script = (s: {
  send: (event: AgentEvent) => void;
  wait: (requestId: string) => Promise<RequestAnswer>;
  pause: (ms: number) => Promise<void>;
  stream: (text: string) => Promise<void>;
  mode: PermissionMode;
  model: string | null;
}) => Promise<void>;

const demoScript: Script = async ({ send, wait, pause, stream, mode, model }) => {
  await pause(300);
  send({ type: 'started', sessionId: 'f3a1c2d4', model });
  await pause(250);
  send({ type: 'thinking', delta: 'The user wants a file named hello.txt containing "ok". I need to write it in the current folder.' });
  await stream("I'll create hello.txt in the test folder.");
  send({ type: 'tool', id: 't1', name: 'Write', kind: 'edit', title: 'Write hello.txt', status: 'running' });
  let allowed = true;
  let note: string | undefined;
  if (mode === 'manual') {
    await pause(300);
    send({
      type: 'permission',
      requestId: 'p1',
      toolName: 'Write',
      kind: 'edit',
      title: 'Write hello.txt',
      detail: 'Create hello.txt containing "ok"',
      paths: ['C:\\Users\\you\\AppData\\Roaming\\Halfdesk\\test\\claude\\hello.txt'],
    });
    const answer = await wait('p1');
    allowed = answer.type === 'permission' && answer.decision === 'allow';
    note = answer.type === 'permission' ? answer.message : undefined;
  }
  await pause(400);
  send({ type: 'tool', id: 't1', name: 'Write', kind: 'edit', title: 'Write hello.txt', status: allowed ? 'done' : 'declined' });
  await stream(allowed ? ' Done: hello.txt now contains "ok".' : ` Understood, I didn't create the file.${note ? ` You said: ${note}` : ''}`);
  send({ type: 'usage', inputTokens: 1284, outputTokens: 96, costUsd: 0.0042 });
  send({ type: 'turnEnd', status: 'completed', error: null });
};

const worstScript: Script = async ({ send, wait, pause, stream, model }) => {
  await pause(300);
  send({ type: 'started', sessionId: '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f', model: model ?? 'openrouter/nousresearch/nousresearch-hermes-4-405b-instruct:free' });
  send({
    type: 'thinking',
    delta: Array.from({ length: 6 }, () => 'Considering whether the folder is writable and which encoding the file should use. ').join(''),
  });
  send({
    type: 'question',
    requestId: 'q1',
    questions: [
      {
        question: 'Which file name should I use for the test file in C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\test\\claude?',
        header: 'File name',
        multiSelect: false,
        options: [
          { label: 'hello.txt', description: 'The name the test asks for.' },
          { label: 'Q3 Board Deck — FINAL (revised) v12 [approved by legal].txt', description: null },
          { label: 'J', description: 'A one-letter name, which some tools treat as a drive.' },
        ],
      },
      {
        question: 'What should the file contain?',
        header: null,
        multiSelect: true,
        options: [
          { label: 'ok', description: null },
          { label: 'The current date', description: 'Written as 2026-11-25T07:30:00Z.' },
          { label: 'Benachrichtigungseinstellungen', description: null },
        ],
      },
    ],
  });
  await wait('q1');
  await stream(
    'Reading the folder first. C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\test\\claude\\very-long-folder-name-without-any-spaces-that-keeps-going-and-going\\hello.txt',
  );
  send({ type: 'tool', id: 't0', name: 'Read', kind: 'read', title: 'Read C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\test\\claude', status: 'done' });
  send({ type: 'tool', id: 't2', name: 'mcp__northwind_warehouse__query_reporting_warehouse_with_row_level_security', kind: 'other', title: 'mcp__northwind_warehouse__query_reporting_warehouse_with_row_level_security', status: 'failed' });
  send({ type: 'tool', id: 't1', name: 'Bash', kind: 'execute', title: 'Run a PowerShell command', status: 'running' });
  send({
    type: 'permission',
    requestId: 'p1',
    toolName: 'Bash',
    kind: 'execute',
    title: 'Run a PowerShell command that writes the file and then lists the whole folder, recursively, with sizes',
    detail:
      'Set-Content -Path "C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\test\\claude\\hello.txt" -Value "ok" -Encoding utf8NoBOM; Get-ChildItem -Recurse -Force "C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk" | Select-Object FullName,Length,LastWriteTime | Format-Table -AutoSize\n<script>alert(1)</script> &amp; **not bold**',
    paths: Array.from({ length: 9 }, (_, i) => `C:\\Users\\Aleksandra Wiśniewska-Kowalczyk\\AppData\\Roaming\\Halfdesk\\test\\claude\\folder-${i}\\file-${i}.txt`),
  });
  const answer = await wait('p1');
  const allowed = answer.type === 'permission' && answer.decision === 'allow';
  await pause(500);
  send({ type: 'tool', id: 't1', name: 'Bash', kind: 'execute', title: 'Run a PowerShell command', status: allowed ? 'failed' : 'declined' });
  send({ type: 'error', message: 'The tool process exited with code 1: Set-Content : Access to the path is denied.' });
  send({ type: 'usage', inputTokens: 1_284_331, outputTokens: 96_002, costUsd: 12345.678 });
  send({
    type: 'turnEnd',
    status: 'failed',
    error:
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_011CUqA9f8e7d6c5b4a4c3d8e2f1a0b9c8d7e6f"} The model is overloaded. Try again in a few minutes, or pick another model for the fast tier.',
  });
};
