import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BROWSER_REQUIREMENT, checkInputs } from '@halfdesk/suite';
import { InputValues, KeyName, type KeyUse, type McpServer, type SuiteDeclares, type SuiteSetup } from '@halfdesk/types';
import { z } from 'zod';
import type { ServiceContext } from '../context';
import { writeJsonAtomic } from '../runs/files';

/**
 * A suite's onboarding answers, in app data: `<data>/suites/<suiteId>/setup.json`. It holds the setup
 * values and which keychain key each declared key is bound to (names only: values stay in the keychain).
 * A key is bound only when the user (or the import's accept) says so; a same-named stored key isn't used silently.
 */

export const SetupFile = z.object({
  version: z.literal(1),
  values: InputValues,
  /** Declared env name to the keychain key it reads from; null when the user picked none. */
  keys: z.record(z.string(), KeyName.nullable()),
  /** MCP need (`requirements.mcp`) to the shared server id it's linked to; null when the user picked none. */
  mcp: z.record(z.string(), z.string().nullable()).optional(),
  /** Requirement ids the user set to "Run without it" (`mcp:tinyfish`, `key:EXA_API_KEY`). */
  skip: z.array(z.string()).optional(),
});
export type SetupFile = z.infer<typeof SetupFile>;

/** A suite that links a shared server, and the needs it meets there (`McpServer.usedBy`). */
export type McpUse = NonNullable<McpServer['usedBy']>[number];

export const emptySetup = (): SetupFile => ({ version: 1, values: {}, keys: {} });

/** The keychain key a declared key is bound to. Own properties only, so a key named `toString` reads as unbound. */
export const boundKey = (setup: SetupFile, name: string): string | null => (Object.hasOwn(setup.keys, name) ? (setup.keys[name] ?? null) : null);

export const setupFile = (dataDir: string, suiteId: string) => join(dataDir, 'suites', suiteId, 'setup.json');

/**
 * The saved setup, or an empty one when there is none. A damaged file is reported and read as empty. A browser saved
 * as "Run without it" (before that applied to one run only) no longer counts.
 */
export function readSetup(dataDir: string, suiteId: string): SetupFile {
  const file = setupFile(dataDir, suiteId);
  if (!existsSync(file)) return emptySetup();
  try {
    const setup = SetupFile.parse(JSON.parse(readFileSync(file, 'utf8')));
    return setup.skip?.includes(BROWSER_REQUIREMENT) ? { ...setup, skip: setup.skip.filter((id) => id !== BROWSER_REQUIREMENT) } : setup;
  } catch (error) {
    const issue = (error as z.ZodError).issues?.[0];
    console.error(`[orchestrator] Read a damaged setup file as empty, ${file} (${issue ? `${issue.path.join('.')}: ${issue.message}` : (error as Error).message}).`);
    return emptySetup();
  }
}

export function saveSetup(dataDir: string, suiteId: string, setup: SetupFile): void {
  writeJsonAtomic(setupFile(dataDir, suiteId), SetupFile.parse(setup));
}

/** The shared server an MCP need is linked to. Own properties only, like `boundKey`. */
export const linkedServer = (setup: SetupFile, need: string): string | null =>
  setup.mcp && Object.hasOwn(setup.mcp, need) ? (setup.mcp[need] ?? null) : null;

/**
 * Adds links to the saved setup without touching anything else: declared keys to stored keys, MCP needs to shared
 * servers. For links the user asked for (an accepted import, "Import from Halfdesk", "Import from <project>");
 * the caller checks they're allowed.
 */
export function linkSetup(
  dataDir: string,
  suiteId: string,
  links: { keys?: Record<string, string | null>; mcp?: Record<string, string | null> },
): SetupFile {
  const current = readSetup(dataDir, suiteId);
  const next: SetupFile = {
    ...current,
    keys: { ...current.keys, ...(links.keys ?? {}) },
    ...(links.mcp || current.mcp ? { mcp: { ...(current.mcp ?? {}), ...(links.mcp ?? {}) } } : {}),
  };
  saveSetup(dataDir, suiteId, next);
  return next;
}

/**
 * What's still missing in the setup, in words: required setup fields (or ones with an invalid value), and required keys
 * that aren't bound to a stored key. `storedKeys` are the names in the keychain. (A run checks more: `requirements.ts`.)
 */
export function missingSetup(declares: SuiteDeclares, setup: SetupFile, storedKeys: string[]): string[] {
  const missing: string[] = [];
  // What the user set to "Run without it" counts as done.
  const skipped = new Set(setup.skip ?? []);
  const checked = checkInputs(declares.setup, setup.values);
  if (!checked.ok) {
    for (const problem of checked.problems) {
      if (!skipped.has(`setup:${problem.id}`)) missing.push(declares.setup.find((field) => field.id === problem.id)?.title ?? problem.id);
    }
  }
  for (const key of declares.keys) {
    if (!key.required || skipped.has(`key:${key.name}`)) continue;
    const bound = boundKey(setup, key.name);
    const label = key.title === key.name ? `the ${key.name} key` : `the ${key.title} key (${key.name})`;
    if (!bound) missing.push(label);
    else if (!storedKeys.includes(bound)) missing.push(`${label}: ${bound} isn't in the keychain`);
  }
  return missing;
}

/**
 * Which suites link each stored key, by keychain key name, read from the registered suites' saved setups (a
 * removed suite's leftover file isn't read). Only declared keys count, so a binding left over from a key an update
 * dropped doesn't; a suite that doesn't load counts every binding, because it uses them again once it loads.
 */
export async function keyUses(dataDir: string, call: ServiceContext['call']): Promise<Map<string, KeyUse[]>> {
  const suites = await call('suites.list', {});
  const details = await Promise.all(suites.map((item) => call('suites.get', { suiteId: item.id }).catch(() => null)));
  const uses = new Map<string, KeyUse[]>();
  for (const suite of details) {
    if (!suite) continue;
    const declared = suite.problems.length > 0 ? null : suite.declares.keys.map((key) => key.name);
    const byKey = new Map<string, string[]>();
    for (const [name, bound] of Object.entries(readSetup(dataDir, suite.id).keys)) {
      if (bound === null || (declared && !declared.includes(name))) continue;
      byKey.set(bound, [...(byKey.get(bound) ?? []), name]);
    }
    for (const [key, keyNames] of byKey) {
      uses.set(key, [...(uses.get(key) ?? []), { suiteId: suite.id, name: suite.name, keyNames: keyNames.sort() }]);
    }
  }
  return uses;
}

/**
 * Which suites link each shared MCP server, by server id, read like `keyUses`: only declared needs count, except in
 * a suite that doesn't load, whose every link counts.
 */
export async function mcpUses(dataDir: string, call: ServiceContext['call']): Promise<Map<string, McpUse[]>> {
  const suites = await call('suites.list', {});
  const details = await Promise.all(suites.map((item) => call('suites.get', { suiteId: item.id }).catch(() => null)));
  const uses = new Map<string, McpUse[]>();
  for (const suite of details) {
    if (!suite) continue;
    const declared = suite.problems.length > 0 ? null : (suite.declares.requirements.mcp ?? []).map((need) => need.name);
    const byServer = new Map<string, string[]>();
    for (const [need, serverId] of Object.entries(readSetup(dataDir, suite.id).mcp ?? {})) {
      if (serverId === null || (declared && !declared.includes(need))) continue;
      byServer.set(serverId, [...(byServer.get(serverId) ?? []), need]);
    }
    for (const [serverId, needs] of byServer) {
      uses.set(serverId, [...(uses.get(serverId) ?? []), { suiteId: suite.id, name: suite.name, needs: needs.sort() }]);
    }
  }
  return uses;
}

/** Unlinks a shared server from every registered suite's setup, before it's removed from the app. */
export async function unlinkServer(dataDir: string, call: ServiceContext['call'], serverId: string): Promise<void> {
  for (const suite of await call('suites.list', {})) {
    const setup = readSetup(dataDir, suite.id);
    const needs = Object.entries(setup.mcp ?? {}).filter(([, linked]) => linked === serverId);
    if (needs.length > 0) linkSetup(dataDir, suite.id, { mcp: Object.fromEntries(needs.map(([need]) => [need, null])) });
  }
}

/** The setup as `suites.setup` shows it. */
export function setupState(declares: SuiteDeclares, setup: SetupFile, storedKeys: string[]): SuiteSetup {
  return {
    fields: declares.setup,
    values: setup.values,
    keys: declares.keys.map((key) => {
      const boundTo = boundKey(setup, key.name);
      return { ...key, boundTo, stored: boundTo !== null && storedKeys.includes(boundTo) };
    }),
    mcp: (declares.requirements.mcp ?? []).map((need) => ({
      name: need.name,
      title: need.title ?? need.name,
      why: need.why,
      required: need.required,
      linkedTo: linkedServer(setup, need.name),
      bundled: declares.mcpServers.some((server) => server.name === need.name),
    })),
    skip: setup.skip ?? [],
    complete: missingSetup(declares, setup, storedKeys).length === 0,
  };
}
