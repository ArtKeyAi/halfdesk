import type { AgentAuth, AgentId, AgentInfo, AgentInstall, DownloadProgress } from '@halfdesk/types';
import { type StatusTone } from '@halfdesk/ui';
import { canPickOn } from './models';

/** The one primary action an agent row offers in its current state. */
export type RowAction = 'install' | 'terminal' | 'signIn' | 'connect' | 'use' | 'recheck';

export const actionLabel: Record<RowAction, string> = {
  install: 'Install',
  terminal: 'Run it in Terminal',
  signIn: 'Sign in',
  connect: 'Connect',
  use: 'Use',
  recheck: 'Check again',
};

export interface AgentDisplay {
  tone: StatusTone;
  label: string;
  /** Plan and sign-in method, or a hint for the next step. */
  detail: string | null;
  action: RowAction | null;
  /** Signed in or connected: it can run a test and become the default. */
  ready: boolean;
  /** Use as default sits in the row's menu: Sign in leads, but the check couldn't tell, so it may work already. */
  useInMenu: boolean;
}

/** Every agent CLI has its own sign-in command (`signInScript`); the engine behind the model providers has none. */
const signsIn = (agent: AgentInfo) => agent.id !== 'opencode';

const downloading = (download: DownloadProgress | null) =>
  download?.state === 'downloading' || download?.state === 'verifying';

/** The installer's latest line, for the row's status: "Setting up Claude Code...". Leading symbols (✅, ==>) dropped. */
export function progressLine(output: string): string | null {
  const line = output.split('\n').findLast((each) => each.trim() !== '');
  return line?.trim().replace(/^[^\p{L}\p{N}]+/u, '') || null;
}

/** What a row shows for an agent: status, its detail and the one primary action, in precedence order. */
export function describeAgent(agent: AgentInfo, download: DownloadProgress | null, install: AgentInstall | null = null): AgentDisplay {
  const base = { ready: false, useInMenu: false };
  if (downloading(download)) {
    return { ...base, tone: 'idle', label: download?.state === 'verifying' ? 'Verifying' : 'Downloading', detail: null, action: null };
  }
  if (install?.state === 'running') {
    return { ...base, tone: 'running', label: 'Installing', detail: progressLine(install.output) ?? 'Starting the installer', action: null };
  }
  // An installed agent whose check failed is often just not signed in (Codex answers its account check with an error
  // then): Sign in moves it forward, and Check again stays in the row's menu. The engine has no sign-in of its own.
  if (agent.error) {
    const signIn = agent.installed && signsIn(agent);
    return { ...base, tone: 'failed', label: 'Check failed', detail: signIn ? 'Sign in, or check again from ⋯' : null, action: signIn ? 'signIn' : 'recheck' };
  }
  // A stopped install isn't a failure: the agent is simply not installed.
  if (!agent.installed && install?.state === 'failed' && install.reason !== 'stopped') {
    return { ...base, tone: 'failed', label: 'Install failed', detail: null, action: 'terminal' };
  }
  if (!agent.installed) {
    const failed = download?.state === 'failed';
    return { ...base, tone: failed ? 'failed' : 'idle', label: failed ? 'Download failed' : 'Not installed', detail: null, action: 'install' };
  }
  if (agent.auth.state === 'signedOut' && agent.providers.length === 0) {
    return { ...base, tone: 'idle', label: 'Signed out', detail: null, action: 'signIn' };
  }
  const signedIn = agent.auth.state === 'signedIn';
  const ready = signedIn || agent.providers.length > 0;
  // Sign-in couldn't be checked (a fresh install, say): Sign in moves it forward, and Use waits in the row's menu.
  const signIn = !ready && signsIn(agent);
  return {
    tone: ready ? 'running' : 'idle',
    label: signedIn ? 'Signed in' : ready ? 'Connected' : 'Installed',
    detail: ready ? planDetail(agent.auth) : "Sign-in couldn't be checked",
    action: signIn ? 'signIn' : agent.isDefault ? null : 'use',
    ready,
    useInMenu: signIn && !agent.isDefault,
  };
}

/**
 * Sign-in methods the adapters report, in plain words: Claude Code's `claude auth status` (`oauth_token` is a long-lived
 * token, such as one from `claude setup-token`) and Codex's account types. The engine's "providers" and "keys" say
 * nothing a row doesn't already show. An id not listed here is left out rather than shown raw.
 */
const methodNames: Record<string, string | null> = {
  'claude.ai': 'claude.ai',
  oauth_token: 'Sign-in token',
  api_key: 'API key',
  chatgpt: 'ChatGPT',
  'api key': 'API key',
  'amazon bedrock': 'Amazon Bedrock',
  providers: null,
  keys: null,
};

function planDetail(auth: AgentAuth): string | null {
  const plan = auth.plan ? auth.plan.charAt(0).toUpperCase() + auth.plan.slice(1) : null;
  const method = auth.method && Object.hasOwn(methodNames, auth.method) ? methodNames[auth.method] : null;
  return [plan, method].filter(Boolean).join(' · ') || null;
}

/**
 * Without a default agent, the screen's one primary button goes to the first choice that's ready to use: a signed-in
 * agent, then the model providers once one is connected (their section's Use; the engine has no row), then the first
 * agent that can be installed or signed in.
 */
export function recommendedAgent(agents: AgentInfo[], displays: Map<AgentId, AgentDisplay>): AgentId | null {
  if (agents.some((agent) => agent.isDefault)) return null;
  const clis = agents.filter((agent) => agent.id !== 'opencode');
  const usable = clis.find((agent) => displays.get(agent.id)?.action === 'use');
  if (usable) return usable.id;
  const engine = agents.find((agent) => agent.id === 'opencode');
  if (engine && canPickOn(engine)) return 'opencode';
  return clis.find((agent) => displays.get(agent.id)?.action !== 'recheck' && displays.get(agent.id)?.action)?.id ?? null;
}

/** Which providers each agent can be connected to with a stored key. */
export function connectableProviders(agentId: AgentId): string[] {
  return agentId === 'codex' ? ['openai'] : [];
}
