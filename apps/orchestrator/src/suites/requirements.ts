import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findOnPath } from '@halfdesk/agents';
import { findBash } from '@halfdesk/host';
import { BROWSER_REQUIREMENT, BROWSER_SERVER, browserUse, checkInputs, loadSuite, type Suite } from '@halfdesk/suite';
import { AGENT_PROGRAMS, RpcError, ToolId, type AgentId, type BrowserState, type McpServer, type SuiteDeclares, type RequirementFix, type RequirementItem, type ToolCheck } from '@halfdesk/types';
import type { ServiceContext } from '../context';
import { transportKeys } from '../env/mcp-test';
import { checkTools } from '../env/tools';
import { readKey } from '../keychain';
import { readOnboarding } from '../services/store';
import { findPackages, type PackageState } from './deps';
import { bundledKeys } from './launch';
import { boundKey, linkedServer, readSetup, type SetupFile } from './setup';
import type { SuiteEntry } from './store';

/**
 * What a run needs before it starts (import gaps "The check"): setup fields, keys, MCP needs, tools, files and installed
 * dependencies. `checkRequirements` is pure; `requirementsFor` gathers its input for a suite. Every way into a run
 * refuses while an item is `missing`, and the check runs again just before a gate is offered.
 */

/** A shared server (the Environment page) as the check sees it: its sign-in, and whether each key its values read is stored. */
export interface SharedServerState {
  id: string;
  name: string;
  title: string | null;
  auth: 'none' | 'oauth';
  signedIn: boolean;
  /** The keychain keys its env or header values and its `{{key:NAME}}` placeholders read. */
  slots: Array<{ key: string; stored: boolean }>;
}

export interface ToolState {
  found: boolean;
  title: string;
  /** The shared tool (`ToolId`) whose install meets it, or null when the app can't install it. */
  install: string | null;
}

export interface RequirementsInput {
  declares: SuiteDeclares;
  setup: SetupFile;
  /** Stored key names whose value is really in the keychain. */
  storedKeys: string[];
  /** Stored key names the keychain couldn't read now (Linux: no keyring, or a locked one). They count as not connected. */
  unreadableKeys?: string[];
  servers: SharedServerState[];
  checkTool(name: string): ToolState;
  fileExists(path: string): boolean;
  packages: PackageState[];
  /** True when the source project holds what the item needs (`env.importFromSource`). */
  sourceHas?: (id: string) => boolean;
  /** True when one of the agents whose MCP config Connect can read is installed (`env.agentServers`). */
  agentsInstalled?: boolean;
  /** M10: where the browser setup stands, for a suite with `browser:`. */
  browser?: BrowserState | null;
  /** The features the person picked in the setup chat; null (or absent) until they choose. */
  features?: string[] | null;
}

/**
 * M10, M12: what's left of the browser setup, in words; null once it counts as connected: the extension paired or a
 * code is saved (`test`, not tried yet), or the last test or connection worked (`ready`). A run waits for the rest
 * only when one of its agents calls a browser tool (`runs/connect.ts`), never at its start.
 */
const BROWSER_DETAIL: Record<BrowserState, string | null> = {
  'no-browser': 'No supported browser (Chrome, Edge or Brave) is on this computer',
  install: 'Halfdesk\'s browser extension isn\'t installed',
  test: null,
  ready: null,
  failed: 'The last connection failed',
};

/** M12: the browser counts as connected (setup's connect step, a run's wait). */
export const browserConnected = (state: BrowserState | null | undefined): boolean => !!state && BROWSER_DETAIL[state] === null;

const fix = (action: RequirementFix['action'], label: string, target: string | null = null): RequirementFix => ({ action, label, target });
const SKIP = fix('skip', 'Run without it');
const IMPORT_SOURCE = fix('importSource', 'Import from the source project');
/** A met key or server the source project has: its value can be read from the project again, replacing the stored one. */
const IMPORT_AGAIN = fix('importSource', 'Import again from the source project');
const importAgent = (need: string) => fix('importAgent', 'Import from your agents', need);

type Base = Pick<RequirementItem, 'id' | 'kind' | 'name' | 'title' | 'why' | 'required'>;

/** Every requirement, met or not, in onboarding's order: MCP servers, keys, setup fields, tools, then files and dependencies. */
export function checkRequirements(input: RequirementsInput): RequirementItem[] {
  const { declares, setup, storedKeys, unreadableKeys = [], servers, sourceHas = () => false, agentsInstalled = false } = input;
  const skipped = new Set(setup.skip ?? []);
  const items: RequirementItem[] = [];
  /** `again`: a met item the source project has offers to import it again; it stays met. */
  const add = (base: Base, detail: string | null, fixes: RequirementFix[], again = false) => {
    const skip = skipped.has(base.id);
    const state = skip ? 'skipped' : detail === null ? 'met' : base.required ? 'missing' : 'warning';
    const offered = detail !== null ? [...fixes, ...(base.required && !skip ? [SKIP] : [])] : again && !skip ? [IMPORT_AGAIN] : [];
    items.push({ ...base, state, detail, fixes: offered });
  };

  for (const need of declares.requirements.mcp ?? []) {
    const id = `mcp:${need.name}`;
    const base: Base = { id, kind: 'mcp', name: need.name, title: need.title ?? need.name, why: need.why, required: need.required };
    const bundled = declares.mcpServers.find((server) => server.name === need.name);
    if (bundled) {
      // The suite's own server starts only with the keys it reads (`suiteLaunch`); the key rows carry the fixes.
      const keys = [...new Set(bundledKeys(bundled))].filter((name) => {
        const key = declares.keys.find((item) => item.name === name);
        const bound = boundKey(setup, name);
        return key?.required === true && !skipped.has(`key:${name}`) && !(bound && storedKeys.includes(bound));
      });
      add(base, keys.length > 0 ? `Needs the key ${keys.join(', ')}` : null, []);
      continue;
    }
    const linkedId = linkedServer(setup, need.name);
    const linked = linkedId ? (servers.find((server) => server.id === linkedId) ?? null) : null;
    const same = servers.find((server) => server.name === need.name && server.id !== linked?.id);
    const fixes: RequirementFix[] = same ? [fix('useShared', `Use ${same.title ?? same.name} from Halfdesk`, same.id)] : [];
    // In this order: Halfdesk's own, the source project, the agents' config, the agent search, then the registry.
    if (!linked) {
      if (sourceHas(id)) fixes.push(IMPORT_SOURCE);
      if (agentsInstalled) fixes.push(importAgent(need.name));
      fixes.push(fix('find', 'Find it for me', need.name));
      fixes.push(fix('registry', 'Add from MCP Registry', need.name));
      add(base, linkedId ? 'The server it was linked to is gone' : 'Not connected', fixes);
      continue;
    }
    const unsigned = linked.auth === 'oauth' && !linked.signedIn;
    const keys = linked.slots.filter((slot) => !slot.stored).map((slot) => slot.key);
    if (keys.length > 0 && sourceHas(id)) fixes.push(IMPORT_SOURCE);
    if (keys.length > 0 && agentsInstalled) fixes.push(importAgent(need.name));
    if (unsigned) fixes.push(fix('signIn', `Sign in to ${linked.title ?? linked.name}`, linked.id));
    for (const key of keys) fixes.push(fix('pasteKey', `Paste ${key}`, key));
    const keyText = keys.length > 0 ? `the key ${keys.join(', ')}` : null;
    const detail = unsigned ? (keyText ? `Not signed in, and needs ${keyText}` : 'Not signed in') : keyText ? `Needs ${keyText}` : null;
    add(base, detail, fixes, sourceHas(id));
  }

  if (declares.browser) items.push(browserItem(declares, input.browser ?? 'install', input.features ?? null));

  for (const key of declares.keys) {
    const id = `key:${key.name}`;
    const bound = boundKey(setup, key.name);
    const detail = !bound ? 'Not linked' : storedKeys.includes(bound) ? null : unreadableKeys.includes(bound) ? `${bound} can't be read from the keychain` : `${bound} isn't in the keychain`;
    const fixes: RequirementFix[] = [];
    if (key.name !== bound && storedKeys.includes(key.name)) fixes.push(fix('useShared', `Use the stored key ${key.name}`, key.name));
    if (sourceHas(id)) fixes.push(IMPORT_SOURCE);
    fixes.push(fix('pasteKey', `Paste ${bound ?? key.name}`, bound ?? key.name));
    add({ id, kind: 'key', name: key.name, title: key.title, why: key.description, required: key.required }, detail, fixes, sourceHas(id));
  }

  const checked = checkInputs(declares.setup, setup.values);
  for (const field of declares.setup) {
    const problem = checked.ok ? undefined : checked.problems.find((item) => item.id === field.id);
    if (!field.required && !problem) continue;
    const empty = setup.values[field.id] === undefined || setup.values[field.id] === '';
    const detail = problem ? (empty ? 'Not filled in' : problem.message.replace(/\.$/, '')) : null;
    add({ id: `setup:${field.id}`, kind: 'setup', name: field.id, title: field.title, why: field.description, required: field.required }, detail, [
      fix('fill', `Fill in ${field.title}`, field.id),
    ]);
  }

  for (const name of declares.requirements.tools) {
    const tool = input.checkTool(name);
    add(
      { id: `tool:${name}`, kind: 'tool', name, title: tool.title, why: null, required: true },
      tool.found ? null : 'Not found on this computer',
      tool.install ? [fix('install', `Install ${tool.title}`, tool.install)] : [],
    );
  }

  for (const path of declares.requirements.files ?? []) {
    add({ id: `file:${path}`, kind: 'file', name: path, title: path, why: null, required: true }, input.fileExists(path) ? null : 'Not in the suite folder', [
      fix('include', 'Include from source', path),
    ]);
  }

  for (const pkg of input.packages) {
    add(
      { id: `deps:${pkg.folder}`, kind: 'deps', name: pkg.folder, title: `Dependencies in ${folderText(pkg.folder)}`, why: null, required: true },
      pkg.installed ? null : 'Not installed',
      [fix('install', 'Install dependencies', pkg.folder)],
    );
  }
  return items;
}

/**
 * The browser: required only while a picked feature needs it, else optional, with a hint saying what turning its
 * feature on adds. Never a wall: it has no "Run without it" here (that's for one run, when it waits for the browser),
 * and a run waits for it only when an agent calls a browser tool.
 */
function browserItem(declares: SuiteDeclares, state: BrowserState, features: string[] | null): RequirementItem {
  const { needed, off } = browserUse(declares.onboarding, features);
  const hint = !needed && off[0] ? `${off[0].title}, when you turn it on${off[0].unlocks ? `: ${off[0].unlocks}` : ''}` : null;
  const detail = BROWSER_DETAIL[state];
  return {
    id: BROWSER_REQUIREMENT,
    kind: 'browser',
    name: BROWSER_SERVER,
    title: 'Your browser',
    why: hint ?? declares.browser?.why ?? null,
    required: needed,
    state: detail === null ? 'met' : needed ? 'missing' : 'warning',
    detail,
    fixes: detail === null ? [] : [fix('browser', 'Set up your browser')],
  };
}

const folderText = (folder: string) => (folder === '.' ? 'the suite folder' : `${folder}/`);

/** The ids `setup.skip` may hold: every requirement the suite has now, met or not, but the browser (skipped per run). */
export function requirementIds(declares: SuiteDeclares, packages: PackageState[]): Set<string> {
  return new Set([
    ...(declares.requirements.mcp ?? []).map((need) => `mcp:${need.name}`),
    ...declares.keys.map((key) => `key:${key.name}`),
    ...declares.setup.map((field) => `setup:${field.id}`),
    ...declares.requirements.tools.map((name) => `tool:${name}`),
    ...(declares.requirements.files ?? []).map((path) => `file:${path}`),
    ...packages.map((pkg) => `deps:${pkg.folder}`),
  ]);
}

/** The names the steps' prompt lists as not connected: what the user set to "Run without it" that the suite still needs. */
export function skippedNames(declares: SuiteDeclares, setup: SetupFile): string[] {
  const known = requirementIds(declares, []);
  return (setup.skip ?? []).filter((id) => known.has(id) || id.startsWith('deps:')).map((id) => id.slice(id.indexOf(':') + 1));
}

const KIND_WORDS: Record<RequirementItem['kind'], string> = { setup: 'setup field', key: 'key', mcp: 'MCP server', tool: 'tool', file: 'file', deps: 'dependencies', browser: 'browser' };

/** What's missing, in words: "TinyFish (MCP server, not signed in), EXA_API_KEY (key, not linked)". Names only. */
export function missingText(items: RequirementItem[]): string {
  return items
    .map((item) => {
      const label = item.kind === 'key' || item.kind === 'deps' ? item.name : item.title;
      // "Not linked" reads "not linked" mid-sentence; a name ("TEST_LOGIN isn't in the keychain") keeps its case.
      const text = item.detail && /^[A-Z][a-z]/.test(item.detail) ? `${item.detail.charAt(0).toLowerCase()}${item.detail.slice(1)}` : item.detail;
      const detail = text ? `, ${text}` : '';
      return `${label} (${KIND_WORDS[item.kind]}${detail})`;
    })
    .join(', ');
}

/**
 * Why a run can't start, naming what's missing; null when nothing required is. A missing program says where Halfdesk
 * gets it: Environment → Tools installs it with the system's package manager, or opens its download page.
 */
export function missingRefusal(items: RequirementItem[]): string | null {
  const missing = items.filter((item) => item.state === 'missing');
  if (missing.length === 0) return null;
  const tools = missing.filter((item) => item.kind === 'tool');
  const where = tools.length === 0 ? '' : ` Get ${tools.length === 1 ? 'it' : 'them'} in Halfdesk's Environment → Tools: Install, or its download page.`;
  return `Connect what this suite needs first: ${missingText(missing)}.${where}`;
}

/** Refuses a run while anything required is missing: the UI opens onboarding, the chat lists the fixes (`suites.requirements`). */
export function refuseMissing(items: RequirementItem[]): void {
  const refusal = missingRefusal(items);
  if (refusal) throw new RpcError('requirements_missing', refusal);
}

// ---- Gathering the input ------------------------------------------------------------------------

/**
 * What the check and the launches need from MCP sign-in and the import's source project. Wired by the service; each is
 * optional, so until sign-in lands an `oauth` server reads as signed out and gets no bearer.
 */
export interface ConnectDeps {
  /** Whether a sign-in is stored for an `oauth` server. */
  signedIn?: (serverId: string) => Promise<boolean>;
  /** The `Authorization` header value for an `oauth` server, refreshed when near expiry; null when signed out. */
  authHeader?: (serverId: string) => Promise<string | null>;
  /** Whether the suite's source project holds what a requirement needs (offers "Import from the source project"). */
  sourceHas?: (suiteId: string, id: string) => boolean;
  /** Whether an agent whose MCP config Connect reads (Claude Code, Codex, OpenCode, Antigravity) is installed. No file is read. */
  agentsInstalled?: () => boolean;
}

/** Seams for tests: the shared-tool check (it starts each tool for its version), the PATH lookup, and how long a check is reused. */
export const requirementChecks = {
  checkTools,
  onPath: (name: string) => findOnPath(name).length > 0,
  bash: () => findBash(),
  toolsCacheMs: 10_000,
};

let toolCache: { at: number; checks: Promise<ToolCheck[]> } | null = null;

/** M2's tool check, reused for a few seconds: a start checks at `runs.start` and again as its loop begins. */
function sharedTools(): Promise<ToolCheck[]> {
  const at = Date.now();
  if (!toolCache || at - toolCache.at >= requirementChecks.toolsCacheMs) toolCache = { at, checks: requirementChecks.checkTools().catch(() => []) };
  return toolCache.checks;
}

const AGENT_CLIS: Record<string, AgentId> = { claude: 'claude', codex: 'codex', opencode: 'opencode', agy: 'antigravity', antigravity: 'antigravity' };
const NODE_TOOLS = new Set(['npm', 'npx']);
const SHELLS = new Set(['bash', 'sh']);

/**
 * Checks the declared tools: M2's shared tools (`npm` and `npx` as Node.js), the agent CLIs through the agents registry,
 * and anything else on PATH.
 */
async function toolStates(context: ServiceContext, names: string[]): Promise<(name: string) => ToolState> {
  const toolIdOf = (name: string): ToolId | null => {
    const key = name.toLowerCase();
    if (NODE_TOOLS.has(key)) return 'node';
    const parsed = ToolId.safeParse(key);
    return parsed.success ? parsed.data : null;
  };
  const checks = names.some((name) => toolIdOf(name) !== null) ? await sharedTools() : [];
  const states = new Map<string, ToolState>();
  for (const name of names) {
    const toolId = toolIdOf(name);
    if (toolId) {
      const check = checks.find((item) => item.id === toolId);
      const title = check?.name ?? toolId;
      states.set(name, { found: !!check?.found, title: name.toLowerCase() === toolId ? title : `${name} (${title})`, install: toolId });
      continue;
    }
    const agent = AGENT_CLIS[name.toLowerCase()];
    if (agent) {
      const { registry } = context;
      const detection = registry.detection(agent) ?? (await registry.rescan(agent).catch(() => null), registry.detection(agent));
      states.set(name, { found: !!detection?.installed, title: AGENT_PROGRAMS[agent], install: null });
      continue;
    }
    // `.sh` scripts run with bash, found where the action runner finds it (Git for Windows' bash on Windows).
    if (SHELLS.has(name.toLowerCase())) {
      states.set(name, { found: requirementChecks.bash() !== null, title: name.toLowerCase() === 'bash' ? 'Bash' : `${name} (Bash)`, install: null });
      continue;
    }
    states.set(name, { found: requirementChecks.onPath(name), title: name, install: null });
  }
  return (name) => states.get(name) ?? { found: false, title: name, install: null };
}

/** The keychain keys a shared server reads: its env or header values, and the placeholders in its args or URL. */
export const serverKeys = (server: McpServer): string[] => transportKeys(server.transport);

/** The check's input for a loaded suite: stored keys read from the keychain, linked servers' sign-in and slots, tools, files and packages. */
export async function requirementsInput(context: ServiceContext, suiteId: string, suite: Suite, deps: ConnectDeps = {}): Promise<RequirementsInput> {
  const { declares, folder } = suite;
  const setup = readSetup(context.dataDir, suiteId);
  const settings = context.settings.get();
  const listed = settings.keys.map((key) => key.name);
  const linkedIds = new Set((declares.requirements.mcp ?? []).map((need) => linkedServer(setup, need.name)).filter((id): id is string => id !== null));
  const linked = settings.mcpServers.filter((server) => linkedIds.has(server.id));
  // Only the keys this suite reads are looked up: a name in the settings may have lost its value.
  const relevant = new Set<string>([...declares.keys.map((key) => boundKey(setup, key.name)).filter((name): name is string => name !== null), ...linked.flatMap(serverKeys)]);
  const really = new Map<string, boolean>();
  const unreadable: string[] = [];
  for (const name of relevant) {
    const { value, problem } = listed.includes(name) ? await readKey(context.keychain, name) : { value: null, problem: null };
    really.set(name, value !== null);
    if (problem) unreadable.push(name);
  }
  const stored = (name: string) => really.get(name) ?? listed.includes(name);
  const servers = await Promise.all(
    settings.mcpServers.map(async (server): Promise<SharedServerState> => ({
      id: server.id,
      name: server.name,
      title: server.title,
      auth: server.auth ?? 'none',
      signedIn: server.auth === 'oauth' && linkedIds.has(server.id) && deps.signedIn ? await deps.signedIn(server.id).catch(() => false) : false,
      slots: serverKeys(server).map((key) => ({ key, stored: stored(key) })),
    })),
  );
  const sourceHas = deps.sourceHas;
  return {
    declares,
    setup,
    storedKeys: listed.filter(stored),
    unreadableKeys: unreadable,
    servers,
    checkTool: await toolStates(context, declares.requirements.tools),
    fileExists: (path) => existsSync(join(folder, ...path.split('/'))),
    packages: findPackages(folder),
    ...(sourceHas ? { sourceHas: (id: string) => sourceHas(suiteId, id) } : {}),
    agentsInstalled: deps.agentsInstalled?.() ?? false,
    ...(declares.browser && context.browser ? { browser: (await context.browser.state()).state, features: readOnboarding(context.dataDir, suiteId).features } : {}),
  };
}

/** Loads the suite and checks what it needs; null when it doesn't load (the caller says why). */
export async function requirementsFor(
  context: ServiceContext,
  item: Pick<SuiteEntry, 'id' | 'folder'>,
  deps: ConnectDeps = {},
): Promise<{ suite: Suite; items: RequirementItem[] } | null> {
  const loaded = await loadSuite(item.folder).catch(() => null);
  if (!loaded?.ok) return null;
  return { suite: loaded.suite, items: checkRequirements(await requirementsInput(context, item.id, loaded.suite, deps)) };
}
