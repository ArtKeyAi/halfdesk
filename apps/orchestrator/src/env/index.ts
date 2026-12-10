import type { HandlerGroup } from '../handlers';
import type { Keychain } from '../keychain';
import type { SettingsStore } from '../settings';
import type { LaunchTerminal } from '../terminal';
import { createKeys, type KeyUses } from './keys';
import { createMcp, type McpDeps } from './mcp';
import { createTools } from './tools';

/** The shared environment: keys, company basics, MCP servers and shared tools (M2 task 10). */

export type EnvironmentMethods =
  | 'keys.list'
  | 'keys.set'
  | 'keys.delete'
  | 'keys.keychain'
  | 'company.get'
  | 'company.set'
  | 'mcp.list'
  | 'mcp.search'
  | 'mcp.add'
  | 'mcp.remove'
  | 'mcp.test'
  | 'mcp.probe'
  | 'tools.check'
  | 'tools.install';

export interface EnvironmentDeps {
  settings: SettingsStore;
  keychain: Keychain;
  launchTerminal: LaunchTerminal;
  /** Which suites link each key, for `keys.list`. */
  keyUses?: KeyUses;
  /** What `mcp.*` needs from the rest of the app (uses, unlinking, sign-in). */
  mcp?: McpDeps;
  /** M11: a key was saved or deleted. */
  keysChanged?: () => void;
}

export function createEnvironment({ settings, keychain, launchTerminal, keyUses, mcp, keysChanged }: EnvironmentDeps): HandlerGroup<EnvironmentMethods> {
  return {
    ...createKeys(settings, keychain, keyUses, undefined, keysChanged),
    'company.get': () => settings.get().company,
    'company.set': async (company) => (await settings.update((current) => ({ ...current, company }))).company,
    ...createMcp(settings, keychain, undefined, mcp),
    ...createTools(launchTerminal),
  };
}
