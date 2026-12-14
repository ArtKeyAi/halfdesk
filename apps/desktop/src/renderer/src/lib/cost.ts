import type { AgentId, AgentInfo } from '@halfdesk/types';
import { useSyncExternalStore } from 'react';
import { call, listen } from '@/lib/data';

/**
 * Whether an agent's tokens are charged per use: signed in with an API key, or the model providers' engine with a
 * provider linked to a stored key (a local or key-less endpoint isn't: the Linux re-test's "$0.00" for "Price
 * unknown"). On a subscription (or when it can't be told) an agent's dollar figure is only an API-price equivalent, so
 * the app shows tokens instead (the Mac test: "$0.79" on a Claude Team plan read as a charge).
 */
export const chargedPerUse = (agent: AgentInfo | undefined): boolean =>
  !!agent && (agent.id === 'opencode' ? agent.connections.length > 0 : agent.auth.state === 'signedIn' && !agent.auth.plan && /api.?key/i.test(agent.auth.method ?? ''));

/** A dollar figure worth showing: a known price. Zero means the price isn't known (a local model), so tokens show. */
export const pricedUsd = (costUsd: number | null | undefined): costUsd is number => typeof costUsd === 'number' && costUsd > 0;

/** The agents as last listed, shared by every row that asks (one list, kept current by `agents.changed`). */
const agentsNow = (() => {
  let agents: AgentInfo[] | null = null;
  let stop: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const take = (list: AgentInfo[]) => {
    agents = list;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (!stop) {
        stop = listen((event) => {
          if (event.name === 'agents.changed') take(event.payload);
        });
        call('agents.list', {}).then(take, () => {});
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
        agents = null;
      };
    },
    get: () => agents,
  };
})();

/**
 * The rule for showing a dollar figure: only when every agent the work ran on is charged per use (none named: the
 * default agent). Unknown, or any subscription among them: no dollar figure.
 */
export function useCostRule(): (agentIds: ReadonlyArray<AgentId | null> | null | undefined) => boolean {
  const agents = useSyncExternalStore(agentsNow.subscribe, agentsNow.get);
  return (agentIds) => {
    if (!agents) return false;
    const named = (agentIds ?? []).filter((id): id is AgentId => id !== null);
    const ids = named.length > 0 ? named : agents.filter((agent) => agent.isDefault).map((agent) => agent.id);
    return ids.length > 0 && ids.every((id) => chargedPerUse(agents.find((agent) => agent.id === id)));
  };
}
