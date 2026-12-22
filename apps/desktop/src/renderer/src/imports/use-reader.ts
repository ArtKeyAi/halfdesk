import { AGENT_NAMES } from '@halfdesk/types';
import { useEffect, useState } from 'react';
import { call } from '@/lib/data';

/** What having an agent turn a source into a suite takes, naming the agent once it's known. */
export function useReaderLine(): string {
  const [reader, setReader] = useState('Your default agent');
  useEffect(() => {
    let live = true;
    call('agents.list', {}).then(
      (agents) => {
        const agent = agents.find((candidate) => candidate.isDefault);
        if (!live || !agent) return;
        setReader(agent.id === 'opencode' ? 'A model from your providers' : `Your default agent, ${AGENT_NAMES[agent.id]},`);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  return `${reader} reads it. That takes a few minutes and uses tokens.`;
}
