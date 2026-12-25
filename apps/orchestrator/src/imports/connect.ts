import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { copySource, listFiles, projectMcpEntries, projectMcpValues, regenerateNativeFiles } from '@halfdesk/importer';
import { loadSuite } from '@halfdesk/suite';
import { AGENT_PROGRAMS, type AgentServerMatch, type ConfigAgent, type McpServer, type McpTransport, type SuiteDeclares, type SuiteSetup } from '@halfdesk/types';
import type { CallOrigin, ServiceContext } from '../context';
import { meetsNeed, readAgentServers, type AgentFs, type AgentServer } from '../env/agent-config';
import { offersSignIn } from '../env/mcp';
import { renameKeys, transportKeys, transportPlaceholders } from '../env/mcp-test';
import {
  envNames,
  envValue,
  isInside,
  mcpEntryNames,
  mcpEntryValues,
  projectMcpPath,
  readProjectMcp,
  referencedName,
  sourcePlace,
  type SourcePlace,
} from '../env/source-values';
import type { HandlerGroup } from '../handlers';
import { KeychainError } from '../keychain';
import type { SuiteInternals } from '../suites';
import { openCheckpoints } from '../suites/checkpoints';
import { findPackages } from '../suites/deps';
import { noteAppWrite } from '../suites/edit/app-writes';
import { requirementIds } from '../suites/requirements';
import { boundKey, linkedServer, linkSetup, readSetup, saveSetup, type SetupFile } from '../suites/setup';
import { removeTree } from '../remove-tree';

/**
 * Connecting what an imported suite needs (import gaps, "Onboarding: Connect"): link same-named shared servers and
 * stored keys ("Import from Halfdesk"), import values from the source project on the user's click ("Import from
 * <project>"), copy back files switched off at accept ("Include from source"), and say which items the source project
 * could meet (`sourceHas`, names only). Values go from the project's files to the keychain and nowhere else: never into
 * a result, an error, a log, app data or the suite folder.
 */

export type ConnectMethods = 'env.importFromHalfdesk' | 'env.importFromSource' | 'imports.includeFromSource';

export interface ConnectOptions {
  context: Pick<ServiceContext, 'dataDir' | 'settings' | 'keychain' | 'call'>;
  suites: Pick<SuiteInternals, 'entry' | 'setSource'>;
  homeDir?: string;
  now?: () => number;
}

/** How long `sourceHas` reuses what it read: the requirements check asks for every item, often. */
const SOURCE_CACHE_MS = 5_000;
const MAX_VALUE = 4096;

const fromDashboard = (origin?: CallOrigin) => origin?.by === 'dashboard' || !!origin?.fromDashboard;

/**
 * The stored keys a server reads, each with the name the server knows it by: the env variable or header of a slot, or
 * the key name of a `{{key:NAME}}` placeholder.
 */
function slotsOf(transport: McpTransport): Array<{ slot: string; variable: string }> {
  const values = transport.type === 'stdio' ? transport.env : transport.headers;
  return [
    ...Object.entries(values).flatMap(([variable, value]) => ('key' in value ? [{ slot: value.key, variable }] : [])),
    ...transportPlaceholders(transport).map((slot) => ({ slot, variable: slot })),
  ];
}

type ConnectContext = Pick<ServiceContext, 'dataDir' | 'settings' | 'keychain' | 'call'>;

/** Listed in the settings and really in the keychain. */
async function isStored(context: ConnectContext, name: string): Promise<boolean> {
  return context.settings.get().keys.some((key) => key.name === name) && (await context.keychain.get(name)) !== null;
}

async function declaresOf(folder: string): Promise<SuiteDeclares> {
  const loaded = await loadSuite(folder);
  if (!loaded.ok) throw new Error(`This suite doesn't load: ${loaded.problems.map((problem) => `${problem.file}: ${problem.message}`).join(' ')}`);
  return loaded.suite.declares;
}

/** Never the value, nor an error that might quote it: only a missing or locked keyring (Linux) says why. */
const notStored = (name: string, error: unknown) =>
  new Error(`Couldn't store ${name} in the keychain.${error instanceof KeychainError ? ` ${error.message}` : ''}`);

/**
 * Stores a value under `name`, or under the same value's existing name; a name holding a different value is never
 * overwritten (`NAME_2` then). Returns the name used, or null when the value can't be stored.
 */
async function storeKey(context: ConnectContext, name: string, value: string, label: string): Promise<string | null> {
  if (value.length < 1 || value.length > MAX_VALUE) return null;
  const listed = () => context.settings.get().keys.map((key) => key.name);
  for (let n = 1; n <= 9; n++) {
    const candidate = n === 1 ? name : `${name.slice(0, 61)}_${n}`;
    const current = listed().includes(candidate) ? await context.keychain.get(candidate) : null;
    if (current === value) return candidate;
    if (current !== null) continue;
    try {
      await context.call('keys.set', { name: candidate, value, label });
    } catch (error) {
      throw notStored(candidate, error);
    }
    return candidate;
  }
  return null;
}

/**
 * Puts a new value in a stored key, keeping its name and label ("Import again"): every suite that links it reads the
 * new value. False when the value can't be stored.
 */
async function replaceKey(context: ConnectContext, name: string, value: string): Promise<boolean> {
  if (value.length < 1 || value.length > MAX_VALUE) return false;
  const label = context.settings.get().keys.find((key) => key.name === name)?.label ?? null;
  try {
    await context.call('keys.set', { name, value, label });
  } catch (error) {
    throw notStored(name, error);
  }
  return true;
}

/**
 * Saves links through `suites.setSetup` (which checks them against reservations) and takes them off "Run without
 * it". Returns the setup; with nothing to link, the setup as it is.
 */
async function saveLinks(
  context: ConnectContext,
  suiteId: string,
  folder: string,
  declares: SuiteDeclares,
  keys: Record<string, string>,
  mcp: Record<string, string>,
): Promise<SuiteSetup> {
  if (Object.keys(keys).length + Object.keys(mcp).length === 0) return context.call('suites.setup', { suiteId });
  const saved = readSetup(context.dataDir, suiteId).skip ?? [];
  const cleared = new Set([...Object.keys(keys).map((name) => `key:${name}`), ...Object.keys(mcp).map((name) => `mcp:${name}`)]);
  const known = requirementIds(declares, findPackages(folder));
  const skip = saved.some((id) => cleared.has(id)) ? { skip: saved.filter((id) => !cleared.has(id) && known.has(id)) } : {};
  return context.call('suites.setSetup', { suiteId, keys, mcp, ...skip });
}

/**
 * Adds links to a suite's setup and takes what it links off "Run without it" (a linked item is meant to be used).
 * Accept and the connect handlers' callers check the links are allowed.
 */
export function linkAndClear(dataDir: string, suiteId: string, links: { keys?: Record<string, string>; mcp?: Record<string, string> }): void {
  const keys = links.keys ?? {};
  const mcp = links.mcp ?? {};
  if (Object.keys(keys).length + Object.keys(mcp).length === 0) return;
  const setup = linkSetup(dataDir, suiteId, { keys, mcp });
  const cleared = new Set([...Object.keys(keys).map((name) => `key:${name}`), ...Object.keys(mcp).map((name) => `mcp:${name}`)]);
  if (setup.skip?.some((id) => cleared.has(id))) saveSetup(dataDir, suiteId, { ...setup, skip: setup.skip.filter((id) => !cleared.has(id)) });
}

export function createConnect({ context, suites, homeDir = homedir(), now = Date.now }: ConnectOptions) {
  const { dataDir } = context;
  const listedKeys = () => context.settings.get().keys.map((key) => key.name);
  const servers = () => context.settings.get().mcpServers;
  const keyStored = (name: string) => isStored(context, name);

  // ---- Import from Halfdesk ----------------------------------------------------------------------

  /** Links every missing MCP need to a shared server of its name, and every missing key to a stored key of its name. */
  async function importFromHalfdesk({ suiteId }: { suiteId: string }, origin?: CallOrigin): Promise<SuiteSetup> {
    if (fromDashboard(origin)) throw new Error('Only you can link servers and keys, from the app or in your own words in the chat.');
    const item = suites.entry(suiteId);
    const declares = await declaresOf(item.folder);
    const setup = readSetup(dataDir, item.id);
    const stored = listedKeys();
    const mcp: Record<string, string> = {};
    for (const need of declares.requirements.mcp ?? []) {
      if (declares.mcpServers.some((server) => server.name === need.name)) continue;
      const linked = linkedServer(setup, need.name);
      if (linked && servers().some((server) => server.id === linked)) continue;
      const same = servers().find((server) => server.name === need.name);
      if (same) mcp[need.name] = same.id;
    }
    const keys: Record<string, string> = {};
    for (const key of declares.keys) {
      const bound = boundKey(setup, key.name);
      if (bound && stored.includes(bound)) continue;
      if (stored.includes(key.name)) keys[key.name] = key.name;
    }
    return saveLinks(context, item.id, item.folder, declares, keys, mcp);
  }

  // ---- Import from the source project -------------------------------------------------------------

  /**
   * Reads, on this call only, the values the named requirements need from the source project, stores them in the
   * keychain and links them. `key:NAME` reads the `.env` line; `mcp:<need>` reads the env or header values of that entry
   * in the project `.mcp.json`, and the key its URL or arguments carry (a `{{key:NAME}}` placeholder), and adds the entry
   * as a shared server when the app has none of its name. A script's key with the same name as a server's key slot
   * links to that slot's stored key, so the value is imported once. A named item that was met already ("Import again")
   * is read again, and its values replace the stored keys it uses, under the same names.
   */
  async function importFromSource(
    { suiteId, items }: { suiteId: string; items: string[] },
    origin?: CallOrigin,
  ): Promise<{ imported: string[]; missing: string[]; setup: SuiteSetup }> {
    if (fromDashboard(origin)) throw new Error('Only you can import values from the source project, from the app or in your own words in the chat.');
    const item = suites.entry(suiteId);
    const place = sourcePlace(item.source);
    if (!place) throw new Error("This suite wasn't imported from a folder on this computer, so there's no project to import values from.");
    const declares = await declaresOf(item.folder);
    const setup = readSetup(dataDir, item.id);
    const mcpPath = projectMcpPath(place, homeDir);
    const mcpText = readProjectMcp(mcpPath);
    const mcpFile = mcpPath ? relative(place.sourceDir, mcpPath).split(sep).join('/') : '.mcp.json';
    const label = `Imported from ${basename(place.sourceDir)}`;
    const imported = new Set<string>();
    const missing = new Set<string>();
    const keyLinks: Record<string, string> = {};
    const mcpLinks: Record<string, string> = {};

    /**
     * A value from the project entry: a `${NAME}` reference reads NAME from the `.env` files instead. A value that still
     * holds a placeholder (`Bearer ${KEY}`, `${KEY:-x}`) isn't a value, so it's never stored.
     */
    const entryValue = (need: string, variable: string): string | null => {
      // An env variable or header by its name, else a placeholder's key by its slot.
      const raw = mcpText ? (mcpEntryValues(mcpText, need)[variable] ?? projectMcpValues(mcpText, need)[variable]) : undefined;
      if (raw === undefined) return null;
      const name = referencedName(raw);
      const value = name ? envValue(place, homeDir, name) : raw;
      return value === null || value.includes('${') ? null : value;
    };

    const store = (name: string, value: string) => storeKey(context, name, value, label);

    /** The shared server each need is linked to now (saved links and this call's). */
    const linkedServers = (): Array<{ need: string; server: McpServer }> =>
      (declares.requirements.mcp ?? []).flatMap((need) => {
        const id = mcpLinks[need.name] ?? linkedServer(setup, need.name);
        const server = id ? servers().find((candidate) => candidate.id === id) : undefined;
        return server ? [{ need: need.name, server }] : [];
      });

    // The named items met before this call: a key bound to a stored key, a need linked to a server whose keys are stored.
    const again = new Set<string>();
    for (const id of items) {
      const name = id.slice(id.indexOf(':') + 1);
      const bound = id.startsWith('key:') ? boundKey(setup, name) : null;
      const linked = id.startsWith('mcp:') ? servers().find((server) => server.id === linkedServer(setup, name)) : undefined;
      const keys = bound ? [bound] : linked ? slotsOf(linked.transport).map(({ slot }) => slot) : null;
      if (keys && (await Promise.all(keys.map(keyStored))).every(Boolean)) again.add(id);
    }

    // MCP needs first, so a script's key with a slot's name can share the slot's key.
    for (const id of items.filter((value) => value.startsWith('mcp:'))) {
      const name = id.slice(4);
      const need = (declares.requirements.mcp ?? []).find((candidate) => candidate.name === name);
      if (!need) {
        missing.add(name);
        continue;
      }
      if (declares.mcpServers.some((server) => server.name === name)) continue;
      const linkedId = linkedServer(setup, name);
      const existing = servers().find((server) => server.id === linkedId) ?? servers().find((server) => server.name === name);
      let server: McpServer;
      if (existing) {
        // Fill the key slots it still lacks, by variable or header name, or by placeholder; asked again, replace them all.
        server = existing;
        const replace = again.has(id);
        for (const { slot, variable } of slotsOf(existing.transport)) {
          if (!replace && (await keyStored(slot))) continue;
          const found = entryValue(name, variable);
          const storedAs = found === null ? null : replace ? ((await replaceKey(context, slot, found)) ? slot : null) : await store(slot, found);
          if (storedAs) imported.add(storedAs);
          else missing.add(slot);
        }
      } else {
        const entry = mcpText ? projectMcpEntries(mcpText, mcpFile, [name])[0] : undefined;
        if (!entry?.transport) {
          missing.add(name);
          continue;
        }
        // Each slot reads the project's value, or the stored key a declared key of its name is linked to already.
        const renames = new Map<string, string>();
        for (const { slot, variable } of slotsOf(entry.transport)) {
          const declared = boundKey(setup, slot);
          if (declares.keys.some((key) => key.name === slot) && declared && (await keyStored(declared))) {
            renames.set(slot, declared);
            continue;
          }
          const found = entryValue(name, variable);
          const storedAs = found === null ? null : await store(slot, found);
          if (storedAs) {
            renames.set(slot, storedAs);
            imported.add(storedAs);
          } else {
            missing.add(slot);
          }
        }
        server = await context.call('mcp.add', { name, title: need.title ?? null, registryName: null, transport: renameKeys(entry.transport, renames) });
      }
      mcpLinks[name] = server.id;
      imported.add(name);
    }

    /** The stored key of a linked server's slot named like a declared key (by slot or variable name), filling it if it can. */
    async function slotKey(name: string, fill: boolean): Promise<string | null> {
      for (const { need, server } of linkedServers()) {
        for (const { slot, variable } of slotsOf(server.transport)) {
          if (slot !== name && variable !== name) continue;
          if (await keyStored(slot)) return slot;
          if (!fill) continue;
          const found = entryValue(need, variable);
          const storedAs = found === null ? null : await store(slot, found);
          if (storedAs) {
            imported.add(storedAs);
            return storedAs;
          }
        }
      }
      return null;
    }

    /** A declared key's value in the project: its `.env` line, else the variable in the entry of a server the suite needs. */
    const projectValue = (name: string): string | null => {
      const fromEnv = envValue(place, homeDir, name);
      if (fromEnv !== null) return fromEnv;
      for (const need of declares.requirements.mcp ?? []) {
        const value = entryValue(need.name, name);
        if (value !== null) return value;
      }
      return null;
    };

    /** A met key's value read again: from the entry of the linked server whose slot it uses, as it was imported, else the project. */
    const valueAgain = (name: string, bound: string): string | null => {
      for (const { need, server } of linkedServers()) {
        for (const { slot, variable } of slotsOf(server.transport)) {
          const found = slot === bound || variable === name ? entryValue(need, variable) : null;
          if (found !== null) return found;
        }
      }
      return projectValue(name);
    };

    for (const id of items.filter((value) => value.startsWith('key:'))) {
      const name = id.slice(4);
      if (!declares.keys.some((key) => key.name === name)) {
        missing.add(name);
        continue;
      }
      const bound = keyLinks[name] ?? boundKey(setup, name);
      if (bound && again.has(id)) {
        const value = valueAgain(name, bound);
        if (value !== null && (await replaceKey(context, bound, value))) imported.add(name);
        else missing.add(name);
        continue;
      }
      if (bound && (await keyStored(bound))) continue;
      let storedAs = await slotKey(name, true);
      if (!storedAs) {
        const value = projectValue(name);
        storedAs = value === null ? null : await store(name, value);
      }
      if (storedAs) {
        keyLinks[name] = storedAs;
        imported.add(name);
      } else {
        missing.add(name);
      }
    }

    // Every other declared key still unlinked shares a linked server's slot of its name.
    for (const key of declares.keys) {
      if (keyLinks[key.name]) continue;
      const bound = boundKey(setup, key.name);
      if (bound && (await keyStored(bound))) continue;
      const slot = await slotKey(key.name, false);
      if (slot) {
        keyLinks[key.name] = slot;
        imported.add(key.name);
      }
    }

    const saved = await saveLinks(context, item.id, item.folder, declares, keyLinks, mcpLinks);
    cache.delete(item.id);
    return { imported: [...imported], missing: [...missing].filter((name) => !imported.has(name)), setup: saved };
  }

  // ---- Include from source ------------------------------------------------------------------------

  /**
   * Copies suite paths from where the suite was imported from, through the safe copy's filter: an outside file or
   * skill by the source record's mapping (the whole skill folder), anything else from the source folder (a gitignored
   * file a step needs, say). A file already in the suite folder stays as it is.
   */
  async function includeFromSource({ suiteId, paths }: { suiteId: string; paths: string[] }, origin?: CallOrigin): Promise<{ included: string[]; missing: string[] }> {
    if (fromDashboard(origin)) throw new Error('Only you can copy files from the source project, from the app or in your own words in the chat.');
    const item = suites.entry(suiteId);
    const record = item.source;
    const place = sourcePlace(record);
    if (!record || !place) throw new Error("This suite wasn't imported from a folder on this computer, so there's nothing to include from it. Update it from source instead.");
    const asked: Array<{ path: string; from: string; to: string; outside: boolean }> = [];
    const missing: string[] = [];
    let skill = false;
    for (const raw of paths) {
      const path = raw.replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
      const parts = path.split('/');
      if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || parts.some((part) => part === '' || part === '.' || part === '..')) {
        missing.push(raw);
        continue;
      }
      const entry = (record.outside ?? []).find((candidate) => path === candidate.to || path.startsWith(`${candidate.to}/`));
      const from = entry ? resolve(place.sourceDir, ...entry.from.split('/')) : resolve(place.sourceDir, ...parts);
      if ((!entry && !isInside(from, place.sourceDir)) || !existsSync(from)) {
        missing.push(raw);
        continue;
      }
      if (entry?.kind === 'skill') skill = true;
      asked.push({ path: raw, from, to: entry ? entry.to : path, outside: !!entry });
    }

    const written: string[] = [];
    const temp = join(dataDir, 'imports', `include-${randomUUID().slice(0, 8)}`);
    try {
      // Outside files follow the repo's .gitignore as the import did; a file from the folder itself is asked for by name.
      for (const outside of [true, false]) {
        const items = asked.filter((wanted) => wanted.outside === outside).map(({ from, to }) => ({ path: from, to }));
        if (items.length === 0) continue;
        const dest = join(temp, outside ? 'o' : 'f');
        await copySource({ type: 'paths', items }, dest, undefined, outside ? { gitignoreRoot: place.repoRoot ?? place.sourceDir } : {});
        for (const path of await listFiles(dest)) {
          const target = join(item.folder, ...path.split('/'));
          if (existsSync(target)) continue;
          mkdirSync(dirname(target), { recursive: true });
          copyFileSync(join(dest, ...path.split('/')), target);
          written.push(path);
        }
      }
    } finally {
      removeTree(temp);
    }
    if (skill && written.length > 0) {
      const work = join(dataDir, 'imports', `include-${randomUUID().slice(0, 8)}-rs`);
      const generated = await regenerateNativeFiles(item.folder, work, record.generated.filter((path) => existsSync(join(item.folder, ...path.split('/')))));
      removeTree(work);
      suites.setSource(item.id, { ...suites.entry(item.id).source!, generated });
      written.push(...generated);
    }
    // The app's own write: a chat turn going on now doesn't sweep it into a review (M6).
    if (written.length > 0) {
      noteAppWrite(item.id, written);
      // Committed at once: a run waiting for these files must not count them as its own.
      const checkpoints = openCheckpoints({ dataDir, suiteId: item.id, folder: item.folder });
      await checkpoints.ensureRepo();
      await checkpoints.commitPaths(written, 'Files brought in from the source');
    }
    const included: string[] = [];
    for (const wanted of asked) {
      if (existsSync(join(item.folder, ...wanted.to.split('/'))) && existsSync(join(item.folder, ...wanted.path.replaceAll('\\', '/').split('/')))) included.push(wanted.path);
      else missing.push(wanted.path);
    }
    return { included, missing };
  }

  // ---- What the source project holds (names only) -------------------------------------------------

  const cache = new Map<string, { at: number; env: Set<string>; mcp: Set<string>; slots: Set<string> }>();

  /** What the source project could meet: `.env` names, and project `.mcp.json` entries the app can add (keys as placeholders). */
  function readNames(place: SourcePlace | null): { env: Set<string>; mcp: Set<string>; slots: Set<string> } {
    if (!place) return { env: new Set(), mcp: new Set(), slots: new Set() };
    const text = readProjectMcp(projectMcpPath(place, homeDir));
    const addable = text ? projectMcpEntries(text, '.mcp.json', mcpEntryNames(text)).filter((entry) => entry.transport !== null) : [];
    return {
      env: envNames(place, homeDir),
      mcp: new Set(addable.map((entry) => entry.name)),
      slots: new Set(addable.flatMap((entry) => slotsOf(entry.transport!).map((slot) => slot.variable))),
    };
  }

  /**
   * True when the source project holds what a requirement needs: a `.env` line (or a project server's variable) for
   * `key:NAME`, a project `.mcp.json` entry the app can add for `mcp:<need>`. Reads names only, reused for a few seconds,
   * and never throws: the requirements check calls it for every item.
   */
  function sourceHas(suiteId: string, id: string): boolean {
    try {
      let known = cache.get(suiteId);
      if (!known || now() - known.at > SOURCE_CACHE_MS) {
        known = { at: now(), ...readNames(sourcePlace(suites.entry(suiteId).source)) };
        cache.set(suiteId, known);
      }
      const name = id.slice(id.indexOf(':') + 1);
      if (id.startsWith('key:')) return known.env.has(name) || known.slots.has(name);
      if (id.startsWith('mcp:')) return known.mcp.has(name);
      return false;
    } catch {
      return false;
    }
  }

  const handlers: HandlerGroup<ConnectMethods> = {
    'env.importFromHalfdesk': importFromHalfdesk,
    'env.importFromSource': importFromSource,
    'imports.includeFromSource': includeFromSource,
  };
  return { handlers, sourceHas };
}

// ---- Import from the agents' own MCP config (Connect, round 2) ----------------------------------------

export type AgentImportMethods = 'env.agentServers' | 'env.importFromAgents';

export interface AgentImportOptions {
  context: ConnectContext & Pick<ServiceContext, 'emit'>;
  suites: Pick<SuiteInternals, 'entry'>;
  /** The home folder whose agent config is read (`agentHome()`); null reads nothing. */
  homeDir: string | null;
  /** Where `${NAME}` references in the agents' config are read from. */
  env?: NodeJS.ProcessEnv;
  /** True when an HTTP URL answers that it offers sign-in (the sign-in module's `detectSignIn`). */
  detectSignIn?: (url: string) => Promise<boolean>;
  /** Tests: the readers' file system. */
  fs?: AgentFs;
}

const hostOf = (url: string) => /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url)?.[1]?.toLowerCase() ?? '';

/** True when a shared server is the one an import added from this agent server: its name and its URL's host. */
function sameServer(shared: McpServer, server: AgentServer, need: string): boolean {
  if (shared.transport.type !== 'http' || server.transport.type !== 'http') return false;
  return (shared.name === need || shared.name === server.name) && hostOf(shared.transport.url) === hostOf(server.transport.url);
}

/**
 * "Look in Claude Code" (and Codex, OpenCode, Antigravity): the servers in the agents' own MCP config that meet a
 * suite's unmet needs, names only (`env.agentServers`), and adding the chosen ones to Halfdesk with their values
 * straight to the keychain (`env.importFromAgents`). Both read the config on this call only, and both refuse a
 * dashboard. An HTTP server that offers sign-in, with no credential Halfdesk can read (none, or only ones its agent
 * fills), is added with Halfdesk's own sign-in instead.
 */
export function createAgentImport({ context, suites, homeDir, env = process.env, detectSignIn, fs }: AgentImportOptions) {
  const servers = () => context.settings.get().mcpServers;
  const keyStored = (name: string) => isStored(context, name);
  const read = (agent?: ConfigAgent): AgentServer[] => (homeDir ? readAgentServers(homeDir, agent, { env, ...(fs ? { fs } : {}) }) : []);
  /** Whether a URL offers sign-in, asked once per URL for the call that makes it. */
  const prober = () => {
    const probes = new Map<string, Promise<boolean>>();
    return (url: string): Promise<boolean> => {
      if (!probes.has(url)) probes.set(url, offersSignIn(url, detectSignIn));
      return probes.get(url)!;
    };
  };

  /** The needs not met yet: not bundled, and not linked to a server whose keys are all stored (sign-in aside). */
  async function unmetNeeds(declares: SuiteDeclares, suiteId: string): Promise<string[]> {
    const setup = readSetup(context.dataDir, suiteId);
    const unmet: string[] = [];
    for (const need of declares.requirements.mcp ?? []) {
      if (declares.mcpServers.some((server) => server.name === need.name)) continue;
      const linked = servers().find((server) => server.id === linkedServer(setup, need.name));
      if (linked && (await Promise.all(transportKeys(linked.transport).map(keyStored))).every(Boolean)) continue;
      unmet.push(need.name);
    }
    return unmet;
  }

  async function agentServers({ suiteId, agent }: { suiteId: string; agent?: ConfigAgent }, origin?: CallOrigin): Promise<AgentServerMatch[]> {
    if (fromDashboard(origin)) throw new Error("Only you can look in your agents' MCP config, from the app or in your own words in the chat.");
    const item = suites.entry(suiteId);
    const declares = await declaresOf(item.folder);
    const needs = await unmetNeeds(declares, item.id);
    if (needs.length === 0) return [];
    const setup = readSetup(context.dataDir, item.id);
    const found = read(agent);
    const probe = prober();
    return Promise.all(
      needs.flatMap((need) =>
        found
          .filter((server) => meetsNeed(server, need))
          .map(async (server) => {
            const { via, complete } = await planImport(server, need, setup, declares, probe);
            return {
              agent: server.agent,
              file: server.file,
              name: server.name,
              need,
              type: server.type,
              target: server.target,
              slots: via ? [] : server.slots,
              signIn: via !== null,
              complete,
            };
          }),
      ),
    );
  }

  /** The agent server's value for a slot of a server already in Halfdesk: by its variable or header, else by slot name. */
  function valueFor(server: AgentServer, slot: string, variable: string): string | null {
    const values = server.transport.type === 'stdio' ? server.transport.env : server.transport.headers;
    const bound = Object.hasOwn(values, variable) ? values[variable] : undefined;
    const byVariable = bound && 'key' in bound && !bound.template ? server.secrets[bound.key] : undefined;
    return byVariable ?? server.secrets[slot] ?? null;
  }

  /**
   * How importing an agent server meets a need. `existing` is the shared server it fills: the need's linked one, else
   * one of its name. `via` is the transport it signs in with, when it offers sign-in: as a new server, or in place of
   * the transport of the shared server an earlier import added from it (same name and host, keys still empty), so its
   * links stay. `complete` is false when a key would stay empty.
   */
  async function planImport(
    server: AgentServer,
    need: string,
    setup: SetupFile,
    declares: SuiteDeclares,
    probe: (url: string) => Promise<boolean>,
    links: Record<string, string> = {},
  ): Promise<{ existing: McpServer | undefined; via: AgentServer['signIn']; complete: boolean }> {
    const linkedId = links[need] ?? linkedServer(setup, need);
    const existing = servers().find((candidate) => candidate.id === linkedId) ?? servers().find((candidate) => candidate.name === need);
    const via = server.signIn && (await probe(server.signIn.url)) ? server.signIn : null;
    if (existing) {
      const empty: Array<{ slot: string; variable: string }> = [];
      for (const each of slotsOf(existing.transport)) if (!(await keyStored(each.slot))) empty.push(each);
      if (via && empty.length > 0 && sameServer(existing, server, need)) return { existing, via, complete: true };
      return { existing, via: null, complete: empty.every(({ slot, variable }) => valueFor(server, slot, variable) !== null) };
    }
    if (via) return { existing, via, complete: true };
    for (const { slot } of slotsOf(server.transport)) {
      if (Object.hasOwn(server.secrets, slot)) continue;
      const declared = boundKey(setup, slot);
      if (declares.keys.some((key) => key.name === slot) && declared && (await keyStored(declared))) continue;
      return { existing, via, complete: false };
    }
    return { existing, via, complete: true };
  }

  async function importFromAgents(
    { suiteId, items }: { suiteId: string; items: Array<{ agent: ConfigAgent; name: string; need: string }> },
    origin?: CallOrigin,
  ): Promise<{ imported: string[]; missing: string[]; setup: SuiteSetup }> {
    if (fromDashboard(origin)) throw new Error("Only you can import servers from your agents' MCP config, from the app or in your own words in the chat.");
    const item = suites.entry(suiteId);
    const declares = await declaresOf(item.folder);
    const setup = readSetup(context.dataDir, item.id);
    // Only the chosen agents' config is read again.
    const found = [...new Set(items.map((wanted) => wanted.agent))].flatMap((agent) => read(agent));
    const imported = new Set<string>();
    const missing = new Set<string>();
    const mcpLinks: Record<string, string> = {};
    /** The stored key each slot of the servers linked here reads, by slot and by variable name. */
    const slotKeys = new Map<string, string>();
    const probe = prober();

    for (const wanted of items) {
      const need = (declares.requirements.mcp ?? []).find((candidate) => candidate.name === wanted.need);
      const server = found.find((candidate) => candidate.agent === wanted.agent && candidate.name === wanted.name);
      if (!need || !server) {
        missing.add(need ? wanted.name : wanted.need);
        continue;
      }
      if (declares.mcpServers.some((bundled) => bundled.name === need.name)) continue;
      // The user's own config file, so its program is named (OpenCode too, though the app's engine never is).
      const label = `Imported from ${AGENT_PROGRAMS[server.agent]}`;
      const { existing, via } = await planImport(server, need.name, setup, declares, probe, mcpLinks);
      let shared: McpServer;
      if (existing && via) {
        // An earlier import's copy, whose keys only its agent could fill: it signs in now, under the same id and links.
        const repaired: McpServer = { ...existing, transport: via, auth: 'oauth' };
        await context.settings.update((current) => ({ ...current, mcpServers: current.mcpServers.map((each) => (each.id === repaired.id ? repaired : each)) }));
        context.emit({ name: 'mcp.changed', payload: await context.call('mcp.list', {}) });
        shared = repaired;
      } else if (via) {
        shared = await context.call('mcp.add', { name: need.name, title: need.title ?? null, registryName: null, transport: via, auth: 'oauth' });
      } else if (existing) {
        // Fill the key slots it still lacks from the agent's entry.
        shared = existing;
        for (const { slot, variable } of slotsOf(existing.transport)) {
          if (!(await keyStored(slot))) {
            const value = valueFor(server, slot, variable);
            const storedAs = value === null ? null : await storeKey(context, slot, value, label);
            if (storedAs !== slot) {
              missing.add(slot);
              continue;
            }
            imported.add(slot);
          }
          slotKeys.set(slot, slot).set(variable, slot);
        }
      } else {
        // Each slot reads the agent's value, or the stored key a declared key of its name is linked to already.
        const renames = new Map<string, string>();
        for (const { slot, variable } of slotsOf(server.transport)) {
          const declared = boundKey(setup, slot);
          let storedAs: string | null = null;
          if (declares.keys.some((key) => key.name === slot) && declared && (await keyStored(declared))) storedAs = declared;
          else if (Object.hasOwn(server.secrets, slot)) {
            storedAs = await storeKey(context, slot, server.secrets[slot]!, label);
            if (storedAs) imported.add(storedAs);
          }
          if (!storedAs) {
            missing.add(slot);
            continue;
          }
          renames.set(slot, storedAs);
          slotKeys.set(slot, storedAs).set(variable, storedAs);
        }
        const transport = renameKeys(server.transport, renames);
        // `auth` is always given for an HTTP server, so `mcp.add` never probes a URL that carries credentials.
        const auth = transport.type === 'http' ? { auth: 'none' as const } : {};
        shared = await context.call('mcp.add', { name: need.name, title: need.title ?? null, registryName: null, transport, ...auth });
      }
      mcpLinks[need.name] = shared.id;
      imported.add(need.name);
    }

    // A declared key named like a linked server's slot (or its variable) shares that slot's stored key, as with the source.
    const keyLinks: Record<string, string> = {};
    for (const key of declares.keys) {
      const bound = boundKey(setup, key.name);
      if (bound && (await keyStored(bound))) continue;
      const shared = slotKeys.get(key.name);
      if (shared && (await keyStored(shared))) {
        keyLinks[key.name] = shared;
        imported.add(key.name);
      }
    }

    const saved = await saveLinks(context, item.id, item.folder, declares, keyLinks, mcpLinks);
    return { imported: [...imported], missing: [...missing].filter((name) => !imported.has(name)), setup: saved };
  }

  const handlers: HandlerGroup<AgentImportMethods> = {
    'env.agentServers': agentServers,
    'env.importFromAgents': importFromAgents,
  };
  return { handlers };
}
