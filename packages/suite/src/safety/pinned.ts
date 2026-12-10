import { createHash } from 'node:crypto';
import type { GateSpec, McpNeed, SuiteMcpServer, SafetyChange } from '@halfdesk/types';
import type { Suite } from '../load';
import { gateFor, mergeGates, targetKey, type GateTarget } from './gates';
import { reservations } from './reserve';

/**
 * Pinned safety settings (M5b D10). The app keeps the settings an accepted import or update review saw. Until the
 * user confirms a change in the app, the pinned settings stay in force: a gate can only get stricter, a reservation
 * can't be dropped, a rewritten gated action doesn't run, and a newly declared domain gets no key headers. That holds
 * whoever changed the files: a dashboard, an edit job, the chat agent, a run's agent or the user's own editor.
 */

export interface SafetySettings {
  version: 1;
  /** Target key (`agent:<name>`, `action:<name>`) to its gate. Ungated targets are absent. */
  gates: Record<string, GateSpec>;
  /** Reserved key or MCP server name to its owner's target key. */
  reservedKeys: Record<string, string>;
  reservedServers: Record<string, string>;
  /** M6d: gated script actions, by name, to their file's sha256 (null when missing). Kept for pins made before `actions`. */
  actionHashes: Record<string, string | null>;
  /**
   * M6d: every action, by name, to the sha256 of its declaration (what it runs, its args or MCP call, `quick`, its keys)
   * and its file's sha256. Since a click never asks, any change, a new action included, waits for the user's confirm.
   * Absent in pins made before this field existed (then only `actionHashes` is compared).
   */
  actions?: Record<string, string>;
  /**
   * M6d: every `mcp.<server>.tools.<tool>` override, keyed `<server>/<tool>`, as stable JSON: `send_email: read` would
   * ungate a send, so a changed, added or removed override blocks that tool until confirmed. Absent in older pins.
   */
  toolOverrides?: Record<string, string>;
  /**
   * Every agent file's sha256. Only the subagents gated when pinned are compared, so a gated subagent's rewritten
   * instructions don't run unconfirmed. Absent in pins made before this field existed.
   */
  agentHashes?: Record<string, string>;
  /**
   * Each reserved MCP server as reviewed: a reserved server holds keys only its owner may use, so a rewritten command
   * or code must not run with them unconfirmed. Absent in pins made before this field existed (nothing is compared).
   */
  servers?: Record<string, PinnedServer>;
  /** Hosts `net.fetch` may send key headers to: the declared `domains:`. */
  keyDomains: string[];
  /**
   * M10: `browser:` as reviewed: `on`, or `vision` with the clicks by position. Absent when the suite has none (so the
   * settings of a suite without it are what they were before M10). Gaining it waits for the user's confirm.
   */
  browser?: BrowserAccess;
}

/** M10: what the browser setting allows. */
export type BrowserAccess = 'on' | 'vision';

/** A reserved MCP server as pinned. */
export interface PinnedServer {
  /**
   * Stable JSON of its name, type, command or URL, args, and env or header names (never their values). For a reserved
   * MCP need met by a linked shared server: its name, the server id and the server's env or header names.
   */
  entry: string;
  /** Files under the suite folder its command or args point to, with their sha256 (null when missing). */
  files: Record<string, string | null>;
}

type SafetySuite = Pick<Suite, 'agentPolicies' | 'actions' | 'declares' | 'agents'> & { mcp?: McpNeed[] };

const PLUGIN_ROOT_REF = '${CLAUDE_PLUGIN_ROOT}';

/**
 * The file in the suite folder a command or argument names, relative with `/`: through `${CLAUDE_PLUGIN_ROOT}`, or
 * as a relative path with a folder in it (`./server.mjs`, `bin/server.mjs`). Null for anything else (`node`, `-y`, a URL).
 */
function folderFile(value: string): string | null {
  let path: string;
  const at = value.indexOf(PLUGIN_ROOT_REF);
  if (at !== -1) path = value.slice(at + PLUGIN_ROOT_REF.length).replace(/^[\\/]+/, '');
  else if (/^\.[\\/]/.test(value)) path = value.slice(2);
  else if (/^[A-Za-z0-9_.-]+[\\/]/.test(value)) path = value;
  else return null;
  path = path.replaceAll('\\', '/');
  const parts = path.split('/');
  if (!path || path.includes(':') || parts.includes('..') || parts.includes('')) return null;
  return path;
}

/** The reserved MCP servers the suite declares. */
function reservedServers(suite: SafetySuite): SuiteMcpServer[] {
  const reserved = reservations(suite).servers;
  return suite.declares.mcpServers.filter((server) => reserved.has(server.name));
}

/** What an MCP need (`requirements.mcp`) is linked to in setup: a shared server's id and its slot names, never values. */
export interface NeedLink {
  server: string | null;
  slots: string[];
}

/** Reserved names that are MCP needs with no bundled server: a shared server linked in setup meets them. */
function reservedNeeds(suite: SafetySuite): string[] {
  const reserved = reservations(suite).servers;
  return (suite.declares.requirements?.mcp ?? [])
    .map((need) => need.name)
    .filter((name) => reserved.has(name) && !suite.declares.mcpServers.some((server) => server.name === name));
}

function serverFiles(server: SuiteMcpServer): string[] {
  if (server.type !== 'stdio') return [];
  return [...new Set([server.command, ...server.args].map(folderFile).filter((path): path is string => path !== null))];
}

/** Files the reserved MCP servers run from the suite folder: the caller hashes them. */
export function reservedServerFiles(suite: SafetySuite): string[] {
  return [...new Set(reservedServers(suite).flatMap(serverFiles))];
}

function serverEntry(server: SuiteMcpServer): string {
  return JSON.stringify(
    server.type === 'stdio'
      ? { name: server.name, type: server.type, command: server.command, args: server.args, env: Object.keys(server.env).sort() }
      : { name: server.name, type: server.type, url: server.url, headers: Object.keys(server.headers).sort() },
  );
}

/** An action's fingerprint: what it runs and how, with its file's hash. Title, description and inputs don't count. */
function actionFingerprint(action: Suite['actions'][number]): string {
  const { kind, run, args, mcp, quick, keys, hash } = action;
  return createHash('sha256').update(JSON.stringify({ kind, run, args, mcp, quick, keys: [...keys].sort(), hash })).digest('hex');
}

/** The manifest's MCP tool overrides, `<server>/<tool>` to stable JSON. */
function toolOverrides(suite: SafetySuite): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const need of suite.mcp ?? suite.declares.requirements?.mcp ?? []) {
    for (const [tool, override] of Object.entries(need.tools ?? {})) {
      overrides[`${need.name}/${tool}`] = JSON.stringify(override === 'read' ? 'read' : { kind: override.gate.kind, label: override.gate.label, cost: override.gate.cost });
    }
  }
  return overrides;
}

/** Every subagent and action that could run. */
function targets(suite: SafetySuite): GateTarget[] {
  return [...suite.agents.map((agent) => ({ kind: 'agent' as const, name: agent.name })), ...suite.actions.map((action) => ({ kind: 'action' as const, name: action.name }))];
}

/**
 * The suite's settings now. `hashes` covers `reservedServerFiles`; `links` says what each
 * MCP need is linked to, so relinking a reserved need holds its owner until the user confirms, like a changed server.
 */
export function safetySettings(suite: SafetySuite, hashes: Record<string, string | null> = {}, links: Record<string, NeedLink> = {}): SafetySettings {
  const gates: Record<string, GateSpec> = {};
  for (const target of targets(suite)) {
    const gate = gateFor(suite, target);
    if (gate) gates[targetKey(target)] = gate;
  }
  const actionHashes: Record<string, string | null> = {};
  for (const action of suite.actions) if (action.kind === 'script' && gates[`action:${action.name}`]) actionHashes[action.name] = action.hash;
  const agentHashes: Record<string, string> = {};
  for (const agent of suite.agents) agentHashes[agent.name] = agent.hash;
  const reserved = reservations(suite);
  const servers: Record<string, PinnedServer> = {};
  for (const server of reservedServers(suite)) {
    servers[server.name] = { entry: serverEntry(server), files: sortKeys(Object.fromEntries(serverFiles(server).map((path) => [path, hashes[path] ?? null]))) };
  }
  for (const name of reservedNeeds(suite)) {
    const link = Object.hasOwn(links, name) ? links[name] : undefined;
    servers[name] = { entry: JSON.stringify({ name, link: link?.server ?? null, slots: [...(link?.slots ?? [])].sort() }), files: {} };
  }
  return {
    version: 1,
    gates: sortKeys(gates),
    agentHashes: sortKeys(agentHashes),
    servers: sortKeys(servers),
    reservedKeys: sortKeys(Object.fromEntries(reserved.keys)),
    reservedServers: sortKeys(Object.fromEntries(reserved.servers)),
    actionHashes: sortKeys(actionHashes),
    actions: sortKeys(Object.fromEntries(suite.actions.map((action) => [action.name, actionFingerprint(action)]))),
    toolOverrides: sortKeys(toolOverrides(suite)),
    keyDomains: [...new Set(suite.declares.domains.map((domain) => domain.host.toLowerCase()))].sort(),
    ...(suite.declares.browser ? { browser: suite.declares.browser.vision ? ('vision' as const) : ('on' as const) } : {}),
  };
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

export function fingerprintOf(settings: SafetySettings): string {
  return createHash('sha256').update(JSON.stringify(settings)).digest('hex');
}

/** What applies now: the pinned settings, tightened by any stricter current ones. */
export interface EffectiveSafety {
  gate(targetKey: string): GateSpec | null;
  reservedKeys: Map<string, string>;
  reservedServers: Map<string, string>;
  keyDomains: Set<string>;
  /**
   * Actions (by name) changed since they were pinned, new ones included (M6d: every action; older pins, gated ones
   * whose file changed): they don't run until the user confirms.
   */
  changedActions: Set<string>;
  /** M6d: MCP tools (`<server>/<tool>`) whose manifest override changed, came or went: blocked until the user confirms. */
  changedTools: Set<string>;
  /** Gated subagents whose agent file changed since it was pinned: they don't run until the user confirms. */
  changedAgents: Set<string>;
  /** Reserved MCP servers whose entry or files changed since they were pinned: their owner doesn't run until the user confirms. */
  changedServers: Set<string>;
  /** M10: the browser access that applies: the pinned one, narrowed by the current one. Null: no browser. */
  browser: BrowserAccess | null;
}

/** The browser access both allow: gaining it, or `vision`, waits for the user's confirm; losing it applies at once. */
export function browserAllowed(pinned: BrowserAccess | undefined, current: BrowserAccess | undefined): BrowserAccess | null {
  if (!pinned || !current) return null;
  return pinned === 'vision' && current === 'vision' ? 'vision' : 'on';
}

export function effectiveSafety(pinned: SafetySettings | null, current: SafetySettings): EffectiveSafety {
  if (!pinned) {
    return {
      gate: (key) => current.gates[key] ?? null,
      reservedKeys: new Map(Object.entries(current.reservedKeys)),
      reservedServers: new Map(Object.entries(current.reservedServers)),
      keyDomains: new Set(current.keyDomains),
      changedActions: new Set(),
      changedAgents: new Set(),
      changedServers: new Set(),
      changedTools: new Set(),
      browser: current.browser ?? null,
    };
  }
  const changedAgents = new Set(changedGatedAgents(pinned, current));
  const changedServers = new Set(changedReservedServers(pinned, current));
  const changedActions = new Set(
    pinned.actions
      ? changedNames(pinned.actions, current.actions ?? {})
      : Object.entries(current.actionHashes)
          .filter(([name, hash]) => name in pinned.actionHashes && pinned.actionHashes[name] !== hash)
          .map(([name]) => name),
  );
  const changedTools = new Set(pinned.toolOverrides ? changedNames(pinned.toolOverrides, current.toolOverrides ?? {}) : []);
  return {
    gate: (key) => mergeGates([pinned.gates[key], current.gates[key]]),
    reservedKeys: new Map([...Object.entries(current.reservedKeys), ...Object.entries(pinned.reservedKeys)]),
    reservedServers: new Map([...Object.entries(current.reservedServers), ...Object.entries(pinned.reservedServers)]),
    keyDomains: new Set(current.keyDomains.filter((host) => pinned.keyDomains.includes(host))),
    changedActions,
    changedAgents,
    changedServers,
    changedTools,
    browser: browserAllowed(pinned.browser, current.browser),
  };
}

/** Names in either record whose value differs: changed, added or removed. */
function changedNames(pinned: Record<string, string>, current: Record<string, string>): string[] {
  return [...new Set([...Object.keys(pinned), ...Object.keys(current)])].filter((name) => (Object.hasOwn(pinned, name) ? pinned[name] : null) !== (Object.hasOwn(current, name) ? current[name] : null));
}

/** Reserved servers pinned whose entry or files differ now, or that are gone. */
function changedReservedServers(pinned: SafetySettings, current: SafetySettings): string[] {
  if (!pinned.servers) return [];
  return Object.entries(pinned.servers)
    .filter(([name, server]) => JSON.stringify(server) !== JSON.stringify(current.servers?.[name] ?? null))
    .map(([name]) => name);
}

/** Subagents gated when pinned whose agent file changed or went away since. */
function changedGatedAgents(pinned: SafetySettings, current: SafetySettings): string[] {
  if (!pinned.agentHashes) return [];
  return Object.entries(pinned.agentHashes)
    .filter(([name, hash]) => pinned.gates[`agent:${name}`] && (current.agentHashes?.[name] ?? null) !== hash)
    .map(([name]) => name);
}

const gateText = (gate: GateSpec | undefined) =>
  gate ? `${gate.kind}${gate.label ? ` (${gate.label})` : ''}${gate.cost ? `, ${gate.cost.amount} ${gate.cost.currency}` : ''}` : null;
/** An override as the safety card says it: `read`, its gate, or the server's own hints when there's none. */
function overrideText(json: string | undefined): string {
  if (json === undefined) return "the server's own hints";
  const value = JSON.parse(json) as 'read' | GateSpec;
  return value === 'read' ? 'read, never asks' : `${gateText(value)}`;
}
const targetText = (key: string) => key.replace(/^agent:/, 'the subagent ').replace(/^action:/, 'the action ');

const browserText = (access: BrowserAccess | undefined) => (access === 'vision' ? 'on, with clicks by position' : access === 'on' ? 'on' : 'off');

/** The differences the user confirms, in plain words. Empty when nothing changed. */
export function safetyChanges(pinned: SafetySettings, current: SafetySettings): SafetyChange[] {
  const changes: SafetyChange[] = [];
  for (const key of new Set([...Object.keys(pinned.gates), ...Object.keys(current.gates)])) {
    const before = gateText(pinned.gates[key]);
    const after = gateText(current.gates[key]);
    if (before !== after) changes.push({ what: `Gate on ${targetText(key)}`, before, after });
  }
  const reservedText = (kind: string, before: Record<string, string>, after: Record<string, string>) => {
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[name] !== after[name]) {
        changes.push({
          what: `${kind} ${name}`,
          before: before[name] ? `reserved for ${targetText(before[name])}` : 'not reserved',
          after: after[name] ? `reserved for ${targetText(after[name])}` : 'not reserved',
        });
      }
    }
  };
  reservedText('Key', pinned.reservedKeys, current.reservedKeys);
  reservedText('MCP server', pinned.reservedServers, current.reservedServers);
  if (pinned.actions) {
    for (const name of changedNames(pinned.actions, current.actions ?? {})) {
      const before = Object.hasOwn(pinned.actions, name);
      const after = Object.hasOwn(current.actions ?? {}, name);
      changes.push({ what: `The action ${name}`, before: before ? 'as reviewed' : 'not reviewed', after: !after ? 'removed' : before ? 'changed' : 'new, not reviewed yet' });
    }
  }
  if (pinned.toolOverrides) {
    for (const key of changedNames(pinned.toolOverrides, current.toolOverrides ?? {})) {
      changes.push({ what: `The MCP tool ${key}`, before: overrideText(pinned.toolOverrides[key]), after: overrideText(current.toolOverrides?.[key]) });
    }
  }
  for (const name of pinned.actions ? [] : new Set([...Object.keys(pinned.actionHashes), ...Object.keys(current.actionHashes)])) {
    const before = name in pinned.actionHashes;
    const after = name in current.actionHashes;
    if (before && after && pinned.actionHashes[name] !== current.actionHashes[name]) {
      changes.push({ what: `The gated action ${name}'s file`, before: 'as reviewed', after: 'changed' });
    } else if (before && !after) {
      changes.push({ what: `The gated action ${name}'s file`, before: 'as reviewed', after: 'no longer gated, moved or removed' });
    } else if (!before && after) {
      changes.push({ what: `The gated action ${name}'s file`, before: 'not reviewed', after: 'gated, not reviewed yet' });
    }
  }
  for (const name of changedGatedAgents(pinned, current)) {
    changes.push({ what: `The gated subagent ${name}'s instructions`, before: 'as reviewed', after: current.agentHashes?.[name] ? 'changed' : 'removed' });
  }
  for (const name of changedReservedServers(pinned, current)) {
    changes.push({ what: `The reserved MCP server ${name}`, before: 'as reviewed', after: current.servers?.[name] ? 'changed' : 'removed' });
  }
  for (const host of current.keyDomains.filter((item) => !pinned.keyDomains.includes(item))) {
    changes.push({ what: `Key headers to ${host}`, before: 'not allowed', after: 'allowed' });
  }
  if ((pinned.browser ?? null) !== (current.browser ?? null)) {
    changes.push({ what: 'Uses your browser, with your logins', before: browserText(pinned.browser), after: browserText(current.browser) });
  }
  return changes;
}
