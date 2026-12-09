import { AGENT_NAMES, type AgentInfo } from '@halfdesk/types';
import { Badge, Button, plural } from '@halfdesk/ui';
import { contextText, priceText, roleInfo, roleOrder } from './models';
import { useModels } from './use-models';

/**
 * An agent's models (M6b), replacing M2's tiers form: each model's name, family, price (or "Plan") and context, and
 * the kinds of work Automatic gives it now. Read only: picks live in Settings → Models, so the user pins work, not tiers.
 */
export function AgentModels({ agent, onDone }: { agent: AgentInfo; onDone: () => void }) {
  const { models } = useModels();
  const autoFor = (modelId: string) =>
    roleOrder.filter((role) => {
      const auto = models?.roles.find((row) => row.role === role)?.auto;
      return auto?.agentId === agent.id && auto.model === modelId;
    });

  return (
    <div className="flex max-h-[min(520px,calc(100vh-120px))] min-h-0 flex-col">
      <h2 className="text-body font-medium text-fg">{AGENT_NAMES[agent.id]}’s models</h2>
      <p className="text-caption text-fg-secondary">
        Halfdesk picks among these for each kind of work. To pin one, use Settings → Models.
      </p>
      <ul aria-label={`${AGENT_NAMES[agent.id]}’s models`} className="mt-3 min-h-0 overflow-y-auto border-t border-border">
        {agent.models.map((model) => {
          const roles = autoFor(model.id);
          const facts = [model.family, priceText(model), contextText(model.contextTokens)].filter(Boolean).join(' · ');
          return (
            <li key={model.id} className="flex min-w-0 items-start gap-3 border-b border-border py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-body text-fg" title={model.label === model.id ? model.id : `${model.label} (${model.id})`}>
                  {model.label}
                </p>
                {facts && <p className="truncate text-caption text-fg-tertiary tabular-nums" title={facts}>{facts}</p>}
              </div>
              {roles.length > 0 && (
                <span className="flex max-w-[50%] shrink-0 flex-wrap justify-end gap-1 pt-0.5" aria-label={`Automatic for ${roles.map((role) => roleInfo[role].short).join(', ')}`}>
                  {roles.map((role) => (
                    <Badge key={role}>{roleInfo[role].short}</Badge>
                  ))}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-caption text-fg-tertiary tabular-nums">{plural(agent.models.length, 'model', 'models')}</span>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Close
        </Button>
      </div>
    </div>
  );
}
