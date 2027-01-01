import type { AgentInfo, SuiteSummary } from '@halfdesk/types';
import { useEffect, useMemo, useState } from 'react';
import { call, listen, useDataMode } from '@/lib/data';
import { setupOf, type Setup } from './setup';

/**
 * `agents.list` and `suites.list`, kept current by their events, and read again when the background service comes back.
 * Null until both answer (or while the service is down). App reads it outside a page's data scope, so it follows the
 * development data switch itself.
 */
export function useSetup(): Setup | null {
  const mode = useDataMode();
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  const [suites, setSuites] = useState<SuiteSummary[] | null>(null);

  useEffect(() => {
    let live = true;
    // An event newer than a list call's answer wins, so a late answer never puts back an older list.
    let freshAgents = false;
    let freshSuites = false;
    setAgents(null);
    setSuites(null);
    const load = () => {
      freshAgents = false;
      freshSuites = false;
      call('agents.list', {}).then((list) => live && !freshAgents && setAgents(list), () => {});
      call('suites.list', {}).then((list) => live && !freshSuites && setSuites(list), () => {});
    };
    const stop = listen((event) => {
      if (event.name === 'agents.changed') {
        freshAgents = true;
        setAgents(event.payload);
      } else if (event.name === 'suites.changed') {
        freshSuites = true;
        setSuites(event.payload);
      } else if (event.name === 'orchestrator.status' && event.payload.state === 'running') {
        load();
      }
    });
    load();
    return () => {
      live = false;
      stop();
    };
  }, [mode]);

  return useMemo(() => (agents === null || suites === null ? null : setupOf(agents, suites)), [agents, suites]);
}
