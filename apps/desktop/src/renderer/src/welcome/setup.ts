import { AGENT_NAMES, type AgentId, type AgentInfo, type SuiteSummary } from '@halfdesk/types';

/** How far the user is on the way to a first run: the Welcome page's checklist and the sidebar's Getting started. */
export interface Setup {
  /** The default agent's name, once one is chosen. */
  agent: string | null;
  agentId: AgentId | null;
  /** Every agent was checked once: until then, one with no pick of its own (a model provider's, say) may still turn up. */
  checked: boolean;
  suites: SuiteSummary[];
  /** The suite that ran last, once any has run. */
  ran: SuiteSummary | null;
}

/** Every step is done: an agent is chosen, a suite is in, and one has run. */
export const isSetUp = (setup: Setup) => setup.agent !== null && setup.suites.length > 0 && setup.ran !== null;

export function setupOf(agents: AgentInfo[], suites: SuiteSummary[]): Setup {
  const ran = suites.reduce<SuiteSummary | null>((last, suite) => (suite.lastRunAt !== null && suite.lastRunAt > (last?.lastRunAt ?? 0) ? suite : last), null);
  const agent = agents.find((candidate) => candidate.isDefault);
  return { agent: agent ? AGENT_NAMES[agent.id] : null, agentId: agent?.id ?? null, checked: agents.every((item) => item.checkedAt > 0), suites, ran };
}

/**
 * Where a later start opens: AI Suites, or while nothing is set up to run them the Welcome page (Agents once the user
 * hid Getting started). Null while that isn't known yet.
 */
export function startPage(setup: Setup, welcomeHidden: boolean): 'suites' | 'welcome' | 'agents' | null {
  if (setup.agent !== null) return 'suites';
  if (!setup.checked) return null;
  return welcomeHidden ? 'agents' : 'welcome';
}
